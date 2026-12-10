package blocklist

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestIdleTimeoutAbortsAStallButASlowBodyCompletes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher := w.(http.Flusher)
		switch r.URL.Path {
		case "/slow":
			// Twenty small writes over a second: several idle periods in
			// all, but never one without data.
			for range 20 {
				_, _ = io.WriteString(w, "0123456789")
				flusher.Flush()
				time.Sleep(50 * time.Millisecond)
			}
		case "/stall":
			_, _ = io.WriteString(w, "partial")
			flusher.Flush()
			<-r.Context().Done()
		}
	}))
	defer server.Close()
	tr := &transfer{client: server.Client(), base: server.URL, idle: 200 * time.Millisecond}

	response, err := tr.send(context.Background(), http.MethodGet, "slow", nil)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || len(body) != 200 {
		t.Fatalf("slow body = %d bytes, %v", len(body), err)
	}

	response, err = tr.send(context.Background(), http.MethodGet, "stall", nil)
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	_, err = io.ReadAll(response.Body)
	response.Body.Close()
	if !errors.Is(err, errIdleTimeout) || time.Since(started) > 5*time.Second {
		t.Fatalf("stalled body = %v after %s, want the idle timeout", err, time.Since(started))
	}
	if kind, _ := errorKind(fmt.Errorf("read: %w", err), nil); kind != kindTimeout {
		t.Fatalf("idle timeout kind = %q", kind)
	}
	if tr.bytes.Load() != 200+int64(len("partial")) {
		t.Fatalf("metered %d bytes", tr.bytes.Load())
	}
}

// A proxy that answers only after buffering a whole range times out on large
// ranges; the import halves its range until the answers arrive in time.
func TestImportHalvesItsRangeBehindABufferingProxy(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipSized
	packages := fillArchive(fake, "npm", 10, 120)
	fake.headerDelay = func(n int64) time.Duration {
		if n > 16<<10 {
			return time.Second
		}
		return 0
	}
	store := testStore(t)
	r := newTestRun(t, store, fake, "npm")
	r.cfg.bulkChunkMax = 64 << 10
	r.t.client = &http.Client{Transport: &http.Transport{ResponseHeaderTimeout: 150 * time.Millisecond}}
	done, err := r.importBlock(context.Background(), time.Now().Add(time.Minute))
	if err != nil || !done {
		t.Fatalf("import = %v, %v", done, err)
	}
	if got := len(ledgerOf(t, store, "npm")); got != len(packages) {
		t.Fatalf("ledger holds %d advisories, want %d", got, len(packages))
	}
	small := 0
	for _, line := range fake.requestLog() {
		fields := strings.Fields(line)
		if len(fields) < 3 || fields[1] != "npm/all.zip" {
			continue
		}
		if from, to, ok := requestedRange(fields[2], 1<<30); ok && to-from == 16<<10 {
			small++
		}
	}
	if small == 0 {
		t.Fatalf("no range shrank to 16 KiB: %v", fake.requestLog())
	}
}

func TestErrorKinds(t *testing.T) {
	classify := func(error) string { return "dns" }
	for _, test := range []struct {
		err    error
		kind   string
		status int
	}{
		{&layoutError{path: "npm/modified_id.csv"}, kindMissingLayout, http.StatusNotFound},
		{&statusError{path: "npm/all.zip", status: 503}, kindHTTPStatus, 503},
		{invalidData("bad"), kindInvalidData, 0},
		{&storeError{err: errors.New("locked")}, kindStore, 0},
		{fmt.Errorf("GET x: %w", errIdleTimeout), kindTimeout, 0},
		{errors.New("lookup failed"), "dns", 0},
	} {
		if kind, status := errorKind(test.err, classify); kind != test.kind || status != test.status {
			t.Errorf("errorKind(%v) = %q, %d; want %q, %d", test.err, kind, status, test.kind, test.status)
		}
	}
	if kind, _ := errorKind(errors.New("other"), nil); kind != kindNetwork {
		t.Errorf("unclassified kind = %q", kind)
	}
}

func TestSanitizeURLDropsCredentialsAndQuery(t *testing.T) {
	if got := sanitizeURL("https://user:secret@mirror.lan/osv?token=x#top"); got != "https://mirror.lan/osv" {
		t.Fatalf("sanitizeURL = %q", got)
	}
}
