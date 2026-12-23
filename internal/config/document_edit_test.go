package config

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

// The editors change a file that holds secrets, so these tests compare whole
// documents. An edit of a CRLF document must be the CRLF form of the same
// edit: a mixed file would show every later change as a whole-file diff.
func requireDocumentEdit(t *testing.T, document, want string, edit func([]byte) ([]byte, error)) {
	t.Helper()
	crlf := func(text string) string { return strings.ReplaceAll(text, "\n", "\r\n") }
	for _, form := range []struct{ name, document, want string }{
		{"LF", document, want},
		{"CRLF", crlf(document), crlf(want)},
	} {
		got, err := edit([]byte(form.document))
		if err != nil {
			t.Fatalf("%s: %v", form.name, err)
		}
		if string(got) != form.want {
			t.Fatalf("%s document:\n%q\nwant:\n%q", form.name, got, form.want)
		}
	}
}

const nestedLDAPDocument = `# operator notes
[auth.sources.directory]
protocol = "ldap" # keep
display_name = "Old"

[auth.sources.directory.ldap]
url = "ldaps://old.example" # keep
bind_password = "saved-password"

# notes about the next table
[custom]
note = "keep"
`

func TestPatchAuthenticationDocumentEditsOnlyTheSource(t *testing.T) {
	for _, test := range []struct {
		name     string
		document string
		entries  []oidcEntry
		remove   bool
		want     string
	}{
		{
			name:     "replaces and adds in both tables",
			document: nestedLDAPDocument,
			entries: []oidcEntry{
				{"enabled", true},
				{"display_name", `New "name"`},
				{"ldap", map[string]string{"bind_dn": "cn=reader", "url": "ldaps://new.example"}},
				{"admin_groups", []string{"ops", "admins"}},
			},
			want: `# operator notes
[auth.sources.directory]
protocol = "ldap" # keep
display_name = "New \"name\""
enabled = true
admin_groups = ["ops", "admins"]

[auth.sources.directory.ldap]
url = "ldaps://new.example" # keep
bind_password = "saved-password"
bind_dn = "cn=reader"

# notes about the next table
[custom]
note = "keep"
`,
		},
		{
			name:     "removes the source and its nested table",
			document: nestedLDAPDocument,
			entries:  []oidcEntry{{"display_name", "ignored"}},
			remove:   true,
			want: `# operator notes


# notes about the next table
[custom]
note = "keep"
`,
		},
		{
			name:     "replaces a multi-line array and an inline table",
			document: "[auth.sources.directory]\nadmin_groups = [\n  \"a]\", # first\n  \"b\",\n]\nldap = { url = \"ldaps://old.example\", bind_dn = \"}\" } # keep\n",
			entries: []oidcEntry{
				{"admin_groups", []string{}},
				{"ldap", map[string]string{"url": "ldaps://new.example"}},
			},
			want: "[auth.sources.directory]\nadmin_groups = []\nldap = { url = \"ldaps://new.example\" } # keep\n",
		},
		{
			name:     "adds to empty tables that end the document",
			document: "[auth.sources.directory.ldap]\n[auth.sources.directory]",
			entries: []oidcEntry{
				{"protocol", "ldap"},
				{"ldap", map[string]string{"url": "ldaps://new.example"}},
			},
			want: "[auth.sources.directory.ldap]\nurl = \"ldaps://new.example\"\n[auth.sources.directory]\nprotocol = \"ldap\"\n",
		},
		{
			name:     "adds a source after a document without a final newline",
			document: "[custom]\nnote = \"keep\"",
			entries:  []oidcEntry{{"protocol", "oidc"}, {"enabled", false}},
			want:     "[custom]\nnote = \"keep\"\n[auth.sources.directory]\nprotocol = \"oidc\"\nenabled = false\n",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			requireDocumentEdit(t, test.document, test.want, func(document []byte) ([]byte, error) {
				return patchAuthenticationDocument(document, "directory", test.entries, test.remove)
			})
		})
	}
}

func TestAuthenticationDocumentRefusesShapesItCannotOwn(t *testing.T) {
	for _, test := range []struct{ document, want string }{
		{"[auth.sources.directory.extra]\n", "nested authentication source tables cannot be edited here"},
		{"[[auth.sources.directory.ldap]]\n", "LDAP settings must be an explicit table"},
		{"[[auth.sources.directory]]\n", "authentication source must be an explicit table"},
		{"auth = {}\n", "convert authentication configuration to explicit source tables before editing it here"},
		{"[auth]\nsources = {}\n", "convert authentication configuration to explicit source tables before editing it here"},
		{"[auth.sources]\ndirectory.enabled = true\n", "convert authentication configuration to explicit source tables before editing it here"},
		{"[auth.sources.directory]\nldap.url = \"ldaps://example\"\n", "dotted authentication source fields cannot be edited here"},
		{"[auth.sources.directory\n", "cannot parse authentication configuration"},
	} {
		if _, err := patchAuthenticationDocument([]byte(test.document), "directory", nil, false); err == nil || err.Error() != test.want {
			t.Errorf("%q: patch error = %v, want %q", test.document, err, test.want)
		}
		if _, err := authenticationSourceExplicitFields([]byte(test.document), "directory"); err == nil || err.Error() != test.want {
			t.Errorf("%q: explicit fields error = %v, want %q", test.document, err, test.want)
		}
		if authenticationDocumentWritable([]byte(test.document), map[string]AuthenticationSourceConfig{"directory": {}}) {
			t.Errorf("%q is reported as editable", test.document)
		}
	}
}

// The LDAP settings count as one field in either form; the keys of the nested
// table are not fields of the source.
func TestAuthenticationSourceExplicitFieldsReportLDAPAsOneField(t *testing.T) {
	want := map[string]bool{"protocol": true, "ldap": true}
	for _, document := range []string{
		"[auth.sources.directory]\nprotocol = \"ldap\"\nldap = { url = \"ldaps://example\" }\n[auth.sources.other]\nenabled = true\n",
		"[auth.sources.directory]\nprotocol = \"ldap\"\n[auth.sources.directory.ldap]\nurl = \"ldaps://example\"\n",
		"[auth.sources.directory]\nprotocol = \"ldap\"\n[auth.sources.directory.ldap]\n",
	} {
		got, err := authenticationSourceExplicitFields([]byte(document), "directory")
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%q: fields = %v, %v; want %v", document, got, err, want)
		}
	}
}

func TestPatchCascadeDocumentEditsOnlyTheCascadeSection(t *testing.T) {
	enabled, hops, noToken := true, 3, ""
	peers := []CascadePeerInput{}
	settings := CascadeConfig{Enabled: true, MaxHops: 3, MaxTTL: time.Hour, Peers: []CascadePeerConfig{{Name: "hq", URL: "https://hq.example", Token: "peer-token"}}}
	for _, test := range []struct{ name, document, want string }{
		{
			name:     "existing section",
			document: "[cascade]\nenabled = false # keep\ntoken = \"shared-token\"\n\n[[cascade.peers]]\nname = \"old\"\nurl = \"https://old.example\"\n\n[custom]\nnote = \"keep\"\n",
			want:     "[cascade]\nenabled = true # keep\nmax_hops = 3\n\n[[cascade.peers]]\nname = \"hq\"\nurl = \"https://hq.example\"\ntoken = \"peer-token\"\n\n[custom]\nnote = \"keep\"\n",
		},
		{
			name:     "missing section",
			document: "[custom]\nnote = \"keep\"",
			want:     "[custom]\nnote = \"keep\"\n\n[cascade]\nenabled = true\nmax_hops = 3\n\n[[cascade.peers]]\nname = \"hq\"\nurl = \"https://hq.example\"\ntoken = \"peer-token\"\n",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			requireDocumentEdit(t, test.document, test.want, func(document []byte) ([]byte, error) {
				return patchCascadeDocument(document, settings, CascadeConfigPatch{Enabled: &enabled, MaxHops: &hops, SharedToken: &noToken, Peers: &peers})
			})
		})
	}
}

// Peer tables may stand anywhere in the file. Replacing them must leave every
// table and comment around them as the operator wrote it.
func TestPatchCascadeDocumentKeepsWhatStandsBetweenPeers(t *testing.T) {
	const old = "[[cascade.peers]]\nname = \"old\"\nurl = \"https://old.example\"\n"
	const hq = "[[cascade.peers]]\nname = \"hq\"\nurl = \"https://hq.example\"\n"
	const lab = "[[cascade.peers]]\nname = \"lab\"\nurl = \"https://lab.example\"\n"
	const server = "# the listener\n[server]\nport = 1\n"
	peers := func(names ...string) []CascadePeerConfig {
		out := []CascadePeerConfig{}
		for _, name := range names {
			out = append(out, CascadePeerConfig{Name: name, URL: "https://" + name + ".example"})
		}
		return out
	}
	for _, test := range []struct {
		name, document string
		peers          []CascadePeerConfig
		want           string
	}{
		{"another table between, same count", "[cascade]\n\n" + old + "\n" + server + "\n" + old + "\n[custom]\n", peers("hq", "lab"), "[cascade]\n\n" + hq + "\n" + server + "\n" + lab + "\n[custom]\n"},
		{"another table between, fewer peers", "[cascade]\n\n" + old + "\n" + server + "\n" + old + "\n[custom]\n", peers("hq"), "[cascade]\n\n" + hq + "\n" + server + "\n[custom]\n"},
		{"another table between, more peers", "[cascade]\n\n" + old + "\n" + server, peers("hq", "lab"), "[cascade]\n\n" + hq + "\n" + lab + "\n" + server},
		{"another table between, no peers", "[cascade]\n\n" + old + "\n" + server + "\n" + old + "\n[custom]\n", nil, "[cascade]\n\n" + server + "\n[custom]\n"},
		{"the section itself between", old + "\n[cascade]\nenabled = true\n" + old, peers("hq", "lab"), hq + "\n[cascade]\nenabled = true\nmax_hops = 3\n" + lab},
		{"peers without the section", server + "\n" + old, peers("hq"), server + "\n" + hq + "\n[cascade]\nmax_hops = 3\n"},
		{"comments above the next table", "[cascade]\n\n" + old + "# inside\nforward_credentials = true\n\n# next\n\n" + server, peers("hq"), "[cascade]\n\n" + hq + "\n# next\n\n" + server},
		{"a value whose last line looks like a comment", "[cascade]\n\n" + old + "token = \"\"\"\\\n#0123456789abcdef\"\"\"\n\n" + server, nil, "[cascade]\n\n" + server},
		{"no final newline", "[cascade]\nenabled = true", peers("hq"), "[cascade]\nenabled = true\nmax_hops = 3\n\n" + hq},
	} {
		t.Run(test.name, func(t *testing.T) {
			hops := 3
			patch := CascadeConfigPatch{Peers: &[]CascadePeerInput{}}
			if strings.Contains(test.want, "max_hops") {
				patch.MaxHops = &hops
			}
			requireDocumentEdit(t, test.document, test.want, func(document []byte) ([]byte, error) {
				return patchCascadeDocument(document, CascadeConfig{MaxHops: hops, Peers: test.peers}, patch)
			})
		})
	}
}

// Whatever the order of the tables, a saved peer list decodes to exactly the
// new peers and every line outside the cascade tables survives in its order.
func TestPatchCascadeDocumentInEveryTableOrder(t *testing.T) {
	outside := []string{"# listener", "[server]", "port = 24000", "# notes", "[custom]", `note = "keep"`}
	tables := []string{
		"[cascade]\nenabled = true # on\ntoken = \"0123456789abcdef\"\n",
		"[[cascade.peers]]\nname = \"one\"\nurl = \"https://one.example\"\n",
		"[[cascade.peers]]\nname = \"two\"\nurl = \"https://two.example\"\n",
		strings.Join(outside[:3], "\n") + "\n",
		strings.Join(outside[3:], "\n") + "\n",
	}
	var orders [][]string
	var permute func(done, rest []string)
	permute = func(done, rest []string) {
		orders = append(orders, append([]string(nil), done...)) // a missing table is a case too
		for i, table := range rest {
			others := append(append([]string(nil), rest[:i]...), rest[i+1:]...)
			permute(append(done[:len(done):len(done)], table), others)
		}
	}
	permute(nil, tables)

	hops := 3
	for _, order := range orders {
		for _, separator := range []string{"", "\n"} {
			for _, end := range []string{"", "\n"} {
				document := strings.TrimSuffix(strings.Join(order, separator), "\n") + end
				for count := 0; count <= 3; count++ {
					peers := []CascadePeerConfig{}
					for _, name := range []string{"a", "b", "c"}[:count] {
						peers = append(peers, CascadePeerConfig{Name: name, URL: "https://" + name + ".example"})
					}
					got, err := patchCascadeDocument([]byte(document), CascadeConfig{MaxHops: hops, Peers: peers}, CascadeConfigPatch{MaxHops: &hops, Peers: &[]CascadePeerInput{}})
					if err != nil {
						t.Fatalf("%q: %v", document, err)
					}
					decoded, err := decodeConfigDocument(got)
					if err != nil {
						t.Fatalf("%q became %q: %v", document, got, err)
					}
					if decoded.Cascade.MaxHops != hops || len(decoded.Cascade.Peers) != count || count > 0 && !reflect.DeepEqual(decoded.Cascade.Peers, peers) {
						t.Fatalf("%q became %q: cascade = %+v", document, got, decoded.Cascade)
					}
					kept := func(text string) (lines []string) {
						for _, line := range strings.Split(text, "\n") {
							for _, candidate := range outside {
								if line == candidate {
									lines = append(lines, line)
								}
							}
						}
						return lines
					}
					if want := kept(document); !reflect.DeepEqual(kept(string(got)), want) {
						t.Fatalf("%q became %q: lines outside the cascade tables changed", document, got)
					}
				}
			}
		}
	}
}

func TestSingleInsertionEditorsKeepTheDocumentsNewline(t *testing.T) {
	requireDocumentEdit(t, "[server]\nport = 1\n[custom]\nnote = \"keep\"", "auth.token_ttl = \"2h\"\n[server]\nport = 1\nlog_level = \"warn\"\n[custom]\nnote = \"keep\"", func(document []byte) ([]byte, error) {
		level, ttl := "warn", "2h"
		updated, _, err := patchSettingsDocument(document, "", SettingsPatch{
			Server: &SettingsServerPatch{LogLevel: &level}, Auth: &SettingsAuthPatch{TokenTTL: &ttl},
		})
		return updated, err
	})
	requireDocumentEdit(t, "[docker]\nenabled = true\n[custom]\nnote = \"keep\"\n", "[docker]\nenabled = true\n\n[[docker.registries]]\nname = \"dockerhub\"\nurl = \"https://registry-1.docker.io\"\n\n[custom]\nnote = \"keep\"\n", appendDockerHub)
	requireDocumentEdit(t, "[custom]\nnote = \"keep\"", "[custom]\nnote = \"keep\"\n[docker]\ndefault_registry = \"docker.io\"\n\n[[docker.registries]]\nname = \"dockerhub\"\nurl = \"https://registry-1.docker.io\"\n", appendDockerHub)
	requireDocumentEdit(t, "[database]\nmax_conns = 1\n[custom]\nnote = \"keep\"\n", "[database]\nmax_conns = 1\ndsn = \"/state/depsilo.db\"\n[custom]\nnote = \"keep\"\n", func(document []byte) ([]byte, error) {
		return patchDatabaseDSN(document, "/state/depsilo.db")
	})
}
