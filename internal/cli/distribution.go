package cli

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"time"

	"depsilo/internal/distribution"
)

// A valid 1 MiB manifest can expand up to sixfold when HTTP JSON encoding
// escapes HTML characters in source URLs. Leave room for the Set envelope
// while still bounding responses from a misconfigured or untrusted endpoint.
const distributionResponseLimit = 8 << 20

func printDistributionHelp() {
	fmt.Println("Usage: depsilo distribution prepare --requirements FILE (--python X.Y | --image IMAGE) [--name NAME] [--url URL] [--json]\n" +
		"       depsilo distribution stage --manifest FILE --objects DIR [--url URL] [--json]\n" +
		"       depsilo distribution list [--page N] [--per-page N] [--url URL] [--json]\n" +
		"       depsilo distribution prune [--url URL] [--json]\n" +
		"       depsilo distribution inspect|verify|delete|activate ID [--url URL] [--json]\n" +
		"       depsilo distribution deactivate NAME [--url URL] [--json]\n" +
		"       depsilo distribution active [--url URL] [--json]\n" +
		"       depsilo distribution export ID --out FILE [--url URL] [--json]\n" +
		"       depsilo distribution import --bundle FILE [--activate] [--url URL] [--json]\n" +
		"       depsilo distribution keygen --out FILE [--json]\n\n" +
		"Prepare resolves a requirements file with pip in a linux/amd64 container\n" +
		"through this instance and stages the wheels (see distribution prepare --help).\n" +
		"Objects are regular files named by their SHA-256 in DIR. Stage is repeatable.\n" +
		"Delete removes the catalog entry; prune reclaims unreferenced object bytes.\n" +
		"Activate serves a content-verified set on /pypi/simple/, replacing the active\n" +
		"revision of the same name; every project in an active set is answered only\n" +
		"from the active sets. Deactivate stops serving a name; active lists them.\n" +
		"Export writes a signed full transfer bundle; import accepts it only from a\n" +
		"configured trusted transfer key and activates it only with --activate.")
}

// distributionArgs holds the options and the one positional argument of a
// distribution subcommand. An empty string means the option was not given,
// except for serverURL, which defaults to the configured server.
type distributionArgs struct {
	serverURL     string
	manifestPath  string
	objectsPath   string
	outPath       string
	bundlePath    string
	id            string
	page, perPage int
	activate      bool
}

// parseDistributionArgs reads the options of every subcommand but prepare.
// It rejects misplaced pagination, --out, --bundle and --activate, but accepts
// --manifest and --objects for any command: one that does not take them has to
// refuse them itself, see hasStageInput.
func parseDistributionArgs(command string, args []string) (distributionArgs, error) {
	parsed := distributionArgs{serverURL: getServerURL(), page: 1, perPage: 20}
	paginationSet := false
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--activate":
			parsed.activate = true
		case "--url", "--manifest", "--objects", "--page", "--per-page", "--out", "--bundle":
			option := args[i]
			i++
			if i >= len(args) || strings.TrimSpace(args[i]) == "" {
				return distributionArgs{}, errors.New("option requires a value")
			}
			switch option {
			case "--url":
				parsed.serverURL = args[i]
			case "--manifest":
				parsed.manifestPath = args[i]
			case "--objects":
				parsed.objectsPath = args[i]
			case "--out":
				parsed.outPath = args[i]
			case "--bundle":
				parsed.bundlePath = args[i]
			case "--page", "--per-page":
				value, err := strconv.Atoi(args[i])
				if err != nil || value < 1 || (option == "--page" && value > 1_000_000) || (option == "--per-page" && value > 100) {
					return distributionArgs{}, errors.New("page must be 1–1000000 and per-page must be 1–100")
				}
				paginationSet = true
				if option == "--page" {
					parsed.page = value
				} else {
					parsed.perPage = value
				}
			}
		default:
			if strings.HasPrefix(args[i], "-") || parsed.id != "" {
				return distributionArgs{}, errors.New("unexpected argument; use distribution --help")
			}
			parsed.id = args[i]
		}
	}
	if command != "list" && paginationSet {
		return distributionArgs{}, errors.New("pagination options are only available for list")
	}
	if (parsed.outPath != "" && command != "export" && command != "keygen") || ((parsed.bundlePath != "" || parsed.activate) && command != "import") {
		return distributionArgs{}, errors.New("--out is only for export and keygen; --bundle and --activate are only for import")
	}
	return parsed, nil
}

// distributionCommand is a subcommand that sends a request and prints the
// JSON it gets back.
type distributionCommand struct {
	name     string
	validate func(distributionArgs) error
	// run returns the JSON to print; an empty body prints {"deleted":true}.
	run func(context.Context, *distributionClient, distributionArgs) ([]byte, error)
	// succeeded judges a printed result for the exit code. Nil accepts any.
	succeeded func(result []byte, args distributionArgs) bool
}

// distributionCommands lists every subcommand but keygen, which sends no
// request, and prepare, which has options of its own. A new entry also
// belongs in printDistributionHelp, and an option of its own in
// parseDistributionArgs.
var distributionCommands = []distributionCommand{
	{
		name: "stage",
		validate: func(args distributionArgs) error {
			if args.id != "" || args.manifestPath == "" || args.objectsPath == "" {
				return errors.New("stage requires --manifest and --objects")
			}
			return nil
		},
		run: func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
			return client.stage(ctx, args.manifestPath, args.objectsPath)
		},
		succeeded: contentVerified,
	},
	{
		name:     "list",
		validate: requireNoSet,
		run: func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
			return client.request(ctx, http.MethodGet, fmt.Sprintf("/sets?page=%d&per_page=%d", args.page, args.perPage), nil)
		},
	},
	{name: "prune", validate: requireNoSet, run: catalogRequest(http.MethodPost, "/prune")},
	{name: "active", validate: requireNoSet, run: catalogRequest(http.MethodGet, "/active")},
	{name: "inspect", validate: requireSetID, run: setRequest(http.MethodGet, "")},
	{name: "verify", validate: requireSetID, run: setRequest(http.MethodPost, "/verify"), succeeded: contentVerified},
	{name: "delete", validate: requireSetID, run: setRequest(http.MethodDelete, "")},
	{name: "activate", validate: requireSetID, run: setRequest(http.MethodPost, "/activate")},
	{
		name: "deactivate",
		validate: func(args distributionArgs) error {
			if !distributionSetName(args.id) || args.hasStageInput() {
				return errors.New("deactivate requires one set name")
			}
			return nil
		},
		run: func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
			if _, err := client.request(ctx, http.MethodDelete, "/active/"+args.id, nil); err != nil {
				return nil, err
			}
			return []byte(`{"deactivated":true}`), nil
		},
	},
	{
		name: "export",
		validate: func(args distributionArgs) error {
			if !distributionSHA256(args.id) || args.hasStageInput() || args.outPath == "" {
				return errors.New("export requires one lowercase SHA-256 identifier and --out")
			}
			return nil
		},
		run: func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
			return exportDistribution(ctx, client.http, client.endpoint("/sets/"+args.id+"/bundle"), args.outPath)
		},
	},
	{
		name: "import",
		validate: func(args distributionArgs) error {
			if args.id != "" || args.hasStageInput() || args.bundlePath == "" {
				return errors.New("import requires --bundle")
			}
			return nil
		},
		run: func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
			endpoint := client.endpoint("/import")
			if args.activate {
				endpoint += "?activate=true"
			}
			return importDistribution(ctx, client.http, endpoint, args.bundlePath)
		},
		succeeded: func(result []byte, args distributionArgs) bool {
			return contentVerified(result, args) && (!args.activate || setActivated(result))
		},
	},
}

func lookupDistributionCommand(name string) (distributionCommand, bool) {
	for _, command := range distributionCommands {
		if command.name == name {
			return command, true
		}
	}
	return distributionCommand{}, false
}

// hasStageInput reports whether the options that only stage takes were given.
func (a distributionArgs) hasStageInput() bool {
	return a.manifestPath != "" || a.objectsPath != ""
}

func requireNoSet(args distributionArgs) error {
	if args.id != "" || args.hasStageInput() {
		return errors.New("list, prune, and active do not accept a manifest, objects, or identifier")
	}
	return nil
}

func requireSetID(args distributionArgs) error {
	if !distributionSHA256(args.id) || args.hasStageInput() {
		return errors.New("expected one lowercase SHA-256 dependency-set identifier")
	}
	return nil
}

func catalogRequest(method, path string) func(context.Context, *distributionClient, distributionArgs) ([]byte, error) {
	return func(ctx context.Context, client *distributionClient, _ distributionArgs) ([]byte, error) {
		return client.request(ctx, method, path, nil)
	}
}

func setRequest(method, action string) func(context.Context, *distributionClient, distributionArgs) ([]byte, error) {
	return func(ctx context.Context, client *distributionClient, args distributionArgs) ([]byte, error) {
		return client.request(ctx, method, "/sets/"+args.id+action, nil)
	}
}

// contentVerified reads a verification report, or a result that carries one.
func contentVerified(result []byte, _ distributionArgs) bool {
	var report struct {
		ContentStatus string `json:"content_status"`
		Verification  struct {
			ContentStatus string `json:"content_status"`
		} `json:"verification"`
	}
	_ = json.Unmarshal(result, &report)
	return report.ContentStatus == "content_verified" || report.Verification.ContentStatus == "content_verified"
}

func setActivated(result []byte) bool {
	var report struct {
		Activated bool `json:"activated"`
	}
	return json.Unmarshal(result, &report) == nil && report.Activated
}

func runDistribution(args []string) int {
	jsonMode, args := stripJSONFlag(args)
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		printDistributionHelp()
		if len(args) == 0 {
			return 1
		}
		return 0
	}
	name := args[0]
	if name == "prepare" {
		return runDistributionPrepare(jsonMode, args[1:])
	}
	parsed, err := parseDistributionArgs(name, args[1:])
	if err != nil {
		return distributionCLIError(jsonMode, err)
	}
	if name == "keygen" {
		if parsed.id != "" || parsed.hasStageInput() || parsed.outPath == "" {
			return distributionCLIError(jsonMode, errors.New("keygen requires --out"))
		}
		return distributionKeygen(jsonMode, parsed.outPath)
	}
	command, ok := lookupDistributionCommand(name)
	if !ok {
		return distributionCLIError(jsonMode, errors.New("unknown distribution command; use distribution --help"))
	}
	if err := command.validate(parsed); err != nil {
		return distributionCLIError(jsonMode, err)
	}
	client, err := newDistributionClient(parsed.serverURL)
	if err != nil {
		return distributionCLIError(jsonMode, err)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	result, err := command.run(ctx, client, parsed)
	if err != nil {
		return distributionCLIError(jsonMode, err)
	}
	if len(result) == 0 {
		result = []byte(`{"deleted":true}`)
	}
	if !jsonMode {
		fmt.Println("Dependency-set catalog (installation validation is not provided):")
	}
	var formatted bytes.Buffer
	if json.Indent(&formatted, result, "", "  ") != nil {
		return distributionCLIError(jsonMode, errors.New("server returned an invalid JSON response"))
	}
	fmt.Println(formatted.String())
	if command.succeeded != nil && !command.succeeded(result, parsed) {
		return 1
	}
	return 0
}

// distributionDetailError keeps server diagnostics, such as a failed import's
// signed identity and verification issues, so the operator can inspect and retry.
type distributionDetailError struct {
	message string
	detail  json.RawMessage
}

func (e *distributionDetailError) Error() string { return e.message }

func distributionCLIError(jsonMode bool, err error) int {
	var detailed *distributionDetailError
	if errors.As(err, &detailed) {
		if jsonMode {
			_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"error": detailed.message, "import": detailed.detail})
			return 1
		}
		var formatted bytes.Buffer
		_ = json.Indent(&formatted, detailed.detail, "", "  ")
		fmt.Fprintln(os.Stderr, "Error:", detailed.message)
		fmt.Fprintln(os.Stderr, "Import state (retry the same bundle to resume):")
		fmt.Fprintln(os.Stderr, formatted.String())
		return 1
	}
	if jsonMode {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"error": err.Error()})
	} else {
		fmt.Fprintln(os.Stderr, "Error:", err)
	}
	return 1
}

// distributionServerURL returns the instance's URL without a trailing slash.
func distributionServerURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" ||
		strings.ContainsAny(raw, "\r\n\t ") {
		return "", errors.New("server URL must be HTTP(S) without credentials, query, fragment, or whitespace")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

// distributionClient sends authenticated requests to one Depsilo instance.
type distributionClient struct {
	http *http.Client
	// server is the instance's URL without a trailing slash.
	server string
}

func newDistributionClient(rawURL string) (*distributionClient, error) {
	server, err := distributionServerURL(rawURL)
	if err != nil {
		return nil, err
	}
	// Large object uploads need a separate client from the short JSON helpers.
	// No redirects are followed, so bearer credentials and local file contents
	// cannot be replayed to another endpoint by a 30x response.
	return &distributionClient{server: server, http: &http.Client{Timeout: 30 * time.Minute, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}}}, nil
}

// endpoint returns the URL of a path under the distribution Admin API.
func (c *distributionClient) endpoint(path string) string {
	return c.server + "/api/v1/admin/distribution" + path
}

func (c *distributionClient) request(ctx context.Context, method, path string, body io.Reader) ([]byte, error) {
	return distributionRequest(ctx, c.http, method, c.endpoint(path), body)
}

func (c *distributionClient) stage(ctx context.Context, manifestPath, objectsPath string) ([]byte, error) {
	return stageDistribution(func(method, path string, body io.Reader) ([]byte, error) {
		return c.request(ctx, method, "/sets"+path, body)
	}, manifestPath, objectsPath)
}

func distributionRequest(ctx context.Context, client *http.Client, method, endpoint string, body io.Reader) ([]byte, error) {
	contentType := "application/json"
	if method == http.MethodPut {
		contentType = "application/octet-stream"
	}
	resp, err := distributionSend(ctx, client, method, endpoint, contentType, body, -1)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return distributionResponse(resp)
}

// distributionSend never follows redirects (see the client) and only reports
// fixed transport messages, so credentials and local paths stay local.
func distributionSend(ctx context.Context, client *http.Client, method, endpoint, contentType string, body io.Reader, length int64) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return nil, errors.New("cannot create dependency-set request")
	}
	if length >= 0 {
		req.ContentLength = length
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(getToken()))
	req.Header.Set("Content-Type", contentType)
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New("dependency-set request failed or timed out; retry the same command to resume")
	}
	return resp, nil
}

func distributionResponse(resp *http.Response) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(resp.Body, distributionResponseLimit+1))
	if err != nil || len(data) > distributionResponseLimit {
		return nil, errors.New("server response could not be read within the response limit")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var failure struct {
			apiError
			Import json.RawMessage `json:"import"`
		}
		if json.Unmarshal(data, &failure) == nil && failure.Message != "" {
			message := fmt.Sprintf("HTTP %d: %s", resp.StatusCode, failure.Message)
			if len(failure.Import) > 0 && json.Valid(failure.Import) {
				return nil, &distributionDetailError{message: message, detail: failure.Import}
			}
			return nil, errors.New(message)
		}
		return nil, fmt.Errorf("HTTP %d; redirects are not followed", resp.StatusCode)
	}
	return data, nil
}

func stageDistribution(request func(string, string, io.Reader) ([]byte, error), manifestPath, objectsPath string) ([]byte, error) {
	f, err := os.Open(manifestPath)
	if err != nil {
		return nil, errors.New("cannot open manifest file")
	}
	raw, err := io.ReadAll(io.LimitReader(f, distribution.MaxManifestBytes+1))
	_ = f.Close()
	if err != nil || len(raw) > distribution.MaxManifestBytes {
		return nil, errors.New("manifest exceeds the limit or could not be read")
	}
	manifest, err := distribution.ParseManifest(raw)
	if err != nil {
		return nil, errors.New("invalid dependency-set manifest")
	}
	directoryInfo, err := os.Lstat(objectsPath)
	if err != nil || !directoryInfo.IsDir() {
		return nil, errors.New("objects must be a directory, not a symlink")
	}
	root, err := os.OpenRoot(objectsPath)
	if err != nil {
		return nil, errors.New("cannot open objects directory")
	}
	defer root.Close()
	// Preflight all files before mutating the remote catalog. Reopen and check
	// identity again immediately before upload to detect replacement by a link.
	for _, object := range manifest.Objects {
		file, err := distributionObject(root, object.SHA256, object.Size)
		if err != nil {
			return nil, err
		}
		_ = file.Close()
	}
	data, err := request(http.MethodPost, "", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var staged distribution.Set
	sum := sha256.Sum256(raw)
	if json.Unmarshal(data, &staged) != nil || staged.ID != hex.EncodeToString(sum[:]) {
		return nil, errors.New("server returned an invalid dependency-set identifier")
	}
	for _, object := range manifest.Objects {
		file, err := distributionObject(root, object.SHA256, object.Size)
		if err != nil {
			return nil, err
		}
		_, uploadErr := request(http.MethodPut, "/"+staged.ID+"/objects/"+object.SHA256, file)
		_ = file.Close()
		if uploadErr != nil {
			return nil, uploadErr
		}
	}
	verified, err := request(http.MethodPost, "/"+staged.ID+"/verify", nil)
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"id": staged.ID, "serving": false,
		"provenance_status": "operator_declared", "install_validation": "not_run", "verification": json.RawMessage(verified)})
}

func distributionObject(root *os.Root, digest string, size int64) (*os.File, error) {
	if !distributionSHA256(digest) || size < 0 {
		return nil, errors.New("invalid declared object")
	}
	info, err := root.Lstat(digest)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return nil, errors.New("a declared object is missing, is not a regular file, or has the wrong size")
	}
	file, err := root.Open(digest)
	if err != nil {
		return nil, errors.New("cannot open declared object")
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) || opened.Size() != size {
		_ = file.Close()
		return nil, errors.New("declared object changed during upload preparation")
	}
	return file, nil
}

// distributionSetName matches the manifest's name rule, so a name never
// carries path separators into the request URL.
func distributionSetName(value string) bool {
	if len(value) == 0 || len(value) > 128 || value[0] == '.' || value[0] == '_' || value[0] == '-' {
		return false
	}
	for _, r := range value {
		if !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9') && r != '.' && r != '_' && r != '-' {
			return false
		}
	}
	return true
}

func distributionSHA256(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, r := range value {
		if !(r >= '0' && r <= '9') && !(r >= 'a' && r <= 'f') {
			return false
		}
	}
	return true
}
