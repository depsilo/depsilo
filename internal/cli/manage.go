package cli

import (
	"fmt"
	"net/http"
	"os"
)

// ── runWarmup ───────────────────────────────────────────────────

func runWarmup(args []string) int {
	jsonMode, args := stripJSONFlag(args)
	if len(args) < 2 {
		if jsonMode {
			printJSON(map[string]any{"ok": false, "error": "missing_args", "usage": "depsilo warmup <ecosystem> <package> [package...]"})
			return 1
		}
		fmt.Fprintln(os.Stderr, "Usage: depsilo warmup <ecosystem> <package> [package...]")
		fmt.Fprintln(os.Stderr)
		fmt.Fprintln(os.Stderr, "Examples:")
		fmt.Fprintln(os.Stderr, "  depsilo warmup pypi requests")
		fmt.Fprintln(os.Stderr, "  depsilo warmup pypi requests numpy torch")
		fmt.Fprintln(os.Stderr, "  depsilo warmup npm express react")
		return 1
	}

	eco := args[0]
	pkgs := args[1:]

	body := map[string]any{
		"ecosystem": eco,
		"packages":  pkgs,
	}

	var result struct {
		Message  string `json:"message"`
		Packages int    `json:"packages"`
		JobID    string `json:"job_id"`
		Status   string `json:"status"`
	}

	status, err := postJSON(getServerURL()+"/api/v1/admin/cache/warmup", body, &result)
	if err != nil {
		if jsonMode {
			printJSON(map[string]any{"ok": false, "error": err.Error()})
			return 1
		}
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return 1
	}
	// The endpoint queues a background job and answers 202 Accepted.
	if status != http.StatusOK && status != http.StatusAccepted {
		if jsonMode {
			printJSON(map[string]any{"ok": false, "http_status": status})
			return 1
		}
		fmt.Fprintf(os.Stderr, "Error: server returned HTTP %d\n", status)
		return 1
	}

	if jsonMode {
		printJSON(map[string]any{
			"ok":        true,
			"ecosystem": eco,
			"packages":  result.Packages,
			"message":   result.Message,
			"job_id":    result.JobID,
			"status":    result.Status,
		})
		return 0
	}
	fmt.Printf("✓ Warmup started for %d package(s) in %s\n", result.Packages, eco)
	if result.JobID != "" {
		fmt.Printf("  Job %s: %s\n", result.JobID, result.Status)
	}
	fmt.Println("  Pre-fetching in background. Use 'depsilo status' to check cache progress.")
	return 0
}

// ── runFlush ────────────────────────────────────────────────────

// runFlush frees cache space now: with no arguments it evicts the least
// recently used entries down to the cleanup target; "flush <ecosystem>
// <package>" purges one package, which also asks cascade parents to
// revalidate their copies of it.
func runFlush(args []string) int {
	jsonMode, rest := stripJSONFlag(args)
	switch len(rest) {
	case 0:
		return runFlushCleanup(jsonMode)
	case 2:
		return runFlushPackage(jsonMode, rest[0], rest[1])
	default:
		fmt.Fprintln(os.Stderr, "Usage: depsilo flush [<ecosystem> <package>] [--json]")
		return 2
	}
}

func runFlushCleanup(jsonMode bool) int {
	var result struct {
		Message        string `json:"message"`
		Deleted        int    `json:"deleted"`
		ReclaimedBytes int64  `json:"reclaimed_bytes"`
	}
	status, err := postJSON(getServerURL()+"/api/v1/admin/cache/cleanup", nil, &result)
	if code := reportFlushFailure(jsonMode, status, err); code != 0 {
		return code
	}
	if jsonMode {
		printJSON(map[string]any{
			"ok":              true,
			"message":         result.Message,
			"deleted":         result.Deleted,
			"reclaimed_bytes": result.ReclaimedBytes,
		})
		return 0
	}
	fmt.Printf("✓ %s (freed %d entries, %s)\n", result.Message, result.Deleted, formatBytes(result.ReclaimedBytes))
	return 0
}

func runFlushPackage(jsonMode bool, ecosystem, pkg string) int {
	var result struct {
		Message       string `json:"message"`
		Entries       int    `json:"entries"`
		SafeToRestore bool   `json:"safe_to_restore"`
	}
	body := map[string]string{"ecosystem": ecosystem, "package": pkg}
	status, err := postJSON(getServerURL()+"/api/v1/admin/cache/packages/purge", body, &result)
	if code := reportFlushFailure(jsonMode, status, err); code != 0 {
		return code
	}
	code := 0
	if !result.SafeToRestore {
		code = 1
	}
	if jsonMode {
		printJSON(map[string]any{
			"ok":              result.SafeToRestore,
			"message":         result.Message,
			"entries":         result.Entries,
			"safe_to_restore": result.SafeToRestore,
		})
		return code
	}
	if !result.SafeToRestore {
		fmt.Fprintf(os.Stderr, "! %s %s %s (%d entries); run the command again to remove the rest\n", result.Message, ecosystem, pkg, result.Entries)
		return code
	}
	fmt.Printf("✓ %s %s %s (%d entries)\n", result.Message, ecosystem, pkg, result.Entries)
	return code
}

func reportFlushFailure(jsonMode bool, status int, err error) int {
	if err != nil {
		if jsonMode {
			printJSON(map[string]any{"ok": false, "error": err.Error()})
			return 1
		}
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return 1
	}
	if status != 200 {
		if jsonMode {
			printJSON(map[string]any{"ok": false, "http_status": status})
			return 1
		}
		fmt.Fprintf(os.Stderr, "Error: server returned HTTP %d\n", status)
		return 1
	}
	return 0
}
