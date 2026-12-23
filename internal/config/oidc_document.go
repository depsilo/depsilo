package config

import (
	"errors"
	"strconv"
	"strings"

	"github.com/pelletier/go-toml/v2/unstable"
)

// authenticationSourceIndex records the byte ranges one source owns in the
// document: its [auth.sources.<id>] table and, for LDAP, the nested
// [auth.sources.<id>.ldap] table.
type authenticationSourceIndex struct {
	// values holds the value range of each field; a field of the nested table
	// is named "ldap.<field>".
	values map[string]documentRange
	// removals holds the lines to delete with the source.
	removals []documentEdit
	// sectionEnd and ldapSectionEnd are where a missing field is inserted, -1
	// without that table.
	sectionEnd     int
	ldapSectionEnd int
	newline        string
}

// indexAuthenticationSource accepts only explicit [auth.sources.<id>] tables.
// Alternative TOML shapes remain readable but require operator normalization:
// guessing at inline/dotted ownership could overwrite unrelated secrets.
func indexAuthenticationSource(document []byte, id string) (authenticationSourceIndex, error) {
	target := "auth.sources." + id
	index := authenticationSourceIndex{
		values:         make(map[string]documentRange),
		sectionEnd:     -1,
		ldapSectionEnd: -1,
		newline:        documentNewline(document),
	}
	var parser unstable.Parser
	parser.KeepComments = true
	parser.Reset(document)
	var table []string
	for parser.NextExpression() {
		node := parser.Expression()
		switch node.Kind {
		case unstable.Table, unstable.ArrayTable:
			table = nodeKey(node)
			if strings.HasPrefix(strings.Join(table, "."), target+".") && strings.Join(table, ".") != target+".ldap" {
				return authenticationSourceIndex{}, errors.New("nested authentication source tables cannot be edited here")
			}
			if strings.Join(table, ".") == target+".ldap" {
				if node.Kind != unstable.Table {
					return authenticationSourceIndex{}, errors.New("LDAP settings must be an explicit table")
				}
				index.ldapSectionEnd = lineEndAt(document, lastNodeEnd(node))
				index.removals = append(index.removals, documentEdit{start: lineStartAt(document, firstKeyOffset(node)), end: index.ldapSectionEnd})
			}
			if strings.Join(table, ".") == target {
				if node.Kind != unstable.Table {
					return authenticationSourceIndex{}, errors.New("authentication source must be an explicit table")
				}
				index.sectionEnd = lineEndAt(document, lastNodeEnd(node))
				index.removals = append(index.removals, documentEdit{start: lineStartAt(document, firstKeyOffset(node)), end: index.sectionEnd})
			}
		case unstable.KeyValue:
			key := nodeKey(node)
			path := strings.Join(append(append([]string{}, table...), key...), ".")
			owner := strings.Join(table, ".")
			if path == "auth" || path == target || strings.HasPrefix(target, path+".") || strings.HasPrefix(path, target+".") && owner != target && owner != target+".ldap" {
				return authenticationSourceIndex{}, errors.New("convert authentication configuration to explicit source tables before editing it here")
			}
			if owner != target && owner != target+".ldap" {
				continue
			}
			if len(key) != 1 {
				return authenticationSourceIndex{}, errors.New("dotted authentication source fields cannot be edited here")
			}
			value := node.Value()
			start, end := int(value.Raw.Offset), int(value.Raw.Offset+value.Raw.Length)
			if end <= start || value.Kind == unstable.InlineTable {
				start, end = cascadeInlineValueRange(document, lineStartAt(document, firstKeyOffset(node)), lineEndAt(document, lastNodeEnd(node)))
				if value.Kind == unstable.Array || value.Kind == unstable.InlineTable {
					// Container nodes have no Raw range. Locate their closing
					// delimiter after the last child, including quoted string values.
					closing := byte(']')
					if value.Kind == unstable.InlineTable {
						closing = '}'
					}
					end = lastNodeEnd(value)
					if end < start+1 {
						end = start + 1
					}
					for end < len(document) && (document[end] == ' ' || document[end] == '\t' || document[end] == '\r' || document[end] == '\n' || document[end] == ',') {
						end++
					}
					if end >= len(document) || document[end] != closing {
						return authenticationSourceIndex{}, errors.New("cannot locate authentication setting container")
					}
					end++
				}
			}
			field := key[0]
			fieldEnd := lineEndAt(document, end)
			if owner == target+".ldap" {
				field = "ldap." + field
				index.ldapSectionEnd = fieldEnd
			} else {
				index.sectionEnd = fieldEnd
			}
			index.values[field] = documentRange{start, end}
			index.removals = append(index.removals, documentEdit{start: lineStartAt(document, firstKeyOffset(node)), end: fieldEnd})
		}
	}
	if parser.Error() != nil {
		return authenticationSourceIndex{}, errors.New("cannot parse authentication configuration")
	}
	return index, nil
}

// patchAuthenticationDocument sets the entries of one source, creating its
// table when the document has none, or removes the source.
func patchAuthenticationDocument(document []byte, id string, entries []oidcEntry, remove bool) ([]byte, error) {
	index, err := indexAuthenticationSource(document, id)
	if err != nil {
		return nil, err
	}
	edits := make([]documentEdit, 0, len(entries)+1)
	if remove {
		edits = index.removals
		entries = nil
	}
	if index.ldapSectionEnd >= 0 {
		var flattened []oidcEntry
		for _, entry := range entries {
			if entry.field != "ldap" {
				flattened = append(flattened, entry)
				continue
			}
			values := entry.value.(map[string]string)
			for _, field := range ldapFields {
				if value, exists := values[field]; exists {
					flattened = append(flattened, oidcEntry{"ldap." + field, value})
				}
			}
		}
		entries = flattened
	}
	var missing strings.Builder
	var missingLDAP strings.Builder
	for _, entry := range entries {
		value := renderOIDCValue(entry.value)
		if r, ok := index.values[entry.field]; ok {
			edits = append(edits, documentEdit{start: r.start, end: r.end, replacement: value})
		} else if strings.HasPrefix(entry.field, "ldap.") && index.ldapSectionEnd >= 0 {
			missingLDAP.WriteString(strings.TrimPrefix(entry.field, "ldap.") + " = " + string(value) + index.newline)
		} else {
			missing.WriteString(entry.field + " = " + string(value) + index.newline)
		}
	}
	if missingLDAP.Len() > 0 {
		insertion := missingLDAP.String()
		if index.ldapSectionEnd > 0 && document[index.ldapSectionEnd-1] != '\n' {
			insertion = index.newline + insertion
		}
		edits = append(edits, documentEdit{start: index.ldapSectionEnd, end: index.ldapSectionEnd, replacement: []byte(insertion)})
	}
	if missing.Len() > 0 {
		insertion := missing.String()
		at := index.sectionEnd
		if at < 0 {
			at = len(document)
			insertion = "[auth.sources." + id + "]" + index.newline + insertion
		}
		if at > 0 && document[at-1] != '\n' {
			insertion = index.newline + insertion
		}
		edits = append(edits, documentEdit{start: at, end: at, replacement: []byte(insertion)})
	}
	return applyDocumentEdits(document, edits), nil
}

func renderOIDCValue(value any) []byte {
	if fields, ok := value.(map[string]string); ok {
		return renderLDAPValue(fields)
	}
	if items, ok := value.([]string); ok {
		quoted := make([]string, 0, len(items))
		for _, item := range items {
			quoted = append(quoted, strconv.Quote(item))
		}
		return []byte("[" + strings.Join(quoted, ", ") + "]")
	}
	return renderCascadeScalar(value)
}

// Preserve which fields actually came from TOML during pending-removal restore.
// A field absent from the original file must not be filled from its environment.
func authenticationSourceExplicitFields(document []byte, id string) (map[string]bool, error) {
	if _, err := indexAuthenticationSource(document, id); err != nil {
		return nil, err
	}
	target := "auth.sources." + id
	fields := map[string]bool{}
	var parser unstable.Parser
	parser.Reset(document)
	table := ""
	for parser.NextExpression() {
		node := parser.Expression()
		switch node.Kind {
		case unstable.Table, unstable.ArrayTable:
			table = strings.Join(nodeKey(node), ".")
			if table == target+".ldap" {
				fields["ldap"] = true
			}
		case unstable.KeyValue:
			key := nodeKey(node)
			if table == target && len(key) == 1 {
				fields[key[0]] = true
			}
		}
	}
	if parser.Error() != nil {
		return nil, errors.New("cannot parse authentication configuration")
	}
	return fields, nil
}
