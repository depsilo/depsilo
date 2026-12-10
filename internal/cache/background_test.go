package cache

import (
	"bytes"
	"context"
	"io"
	"sync"
	"testing"

	"depsilo/internal/traffic"
)

// meteredBody stands in for an upstream body that the upstream package
// meters: every read adds to the request's attribution.
type meteredBody struct {
	io.Reader
	attr *traffic.Attribution
}

func (b *meteredBody) Read(p []byte) (int, error) {
	n, err := b.Reader.Read(p)
	b.attr.AddOriginBytes(int64(n))
	return n, err
}

func (b *meteredBody) Close() error { return nil }

type backgroundEvents struct {
	mu     sync.Mutex
	events []BackgroundTraffic
}

func (r *backgroundEvents) record(event BackgroundTraffic) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, event)
}

func (r *backgroundEvents) recorded() []BackgroundTraffic {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]BackgroundTraffic(nil), r.events...)
}

// A client that leaves mid-download does not stop the fill; what the fill
// reads after the client's access row was written becomes one background
// traffic event, so the upstream bytes still reach the rollups.
func TestManagerReportsBytesReadAfterTheClientLeftAsBackground(t *testing.T) {
	m := freshTestManager(t)
	events := &backgroundEvents{}
	m.SetBackgroundTrafficRecorder(events.record)
	attr := traffic.NewAttribution()
	ctx := traffic.WithAttribution(context.Background(), attr)
	content := bytes.Repeat([]byte("x"), 4*missStreamChunkSize)
	result, err := m.Get(ctx, "pypi/files/large-1.0.tar.gz", "pypi", func(fetchCtx context.Context) (io.ReadCloser, string, int64, string, error) {
		fetchAttr := traffic.AttributionFromContext(fetchCtx)
		return &meteredBody{Reader: bytes.NewReader(content), attr: fetchAttr}, "application/gzip", int64(len(content)), "mirror", nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// The client reads one chunk, its access row is written, and it leaves.
	if _, err := io.ReadFull(result.Reader, make([]byte, missStreamChunkSize)); err != nil {
		t.Fatal(err)
	}
	requests, served := attr.Seal()
	_ = result.Reader.Close()
	waitForNoInflight(t, m)
	waitFor(t, func() bool { return len(events.recorded()) == 1 })
	event := events.recorded()[0]
	if requests != 0 || served+event.Bytes != int64(len(content)) || event.AdapterType != "pypi" || event.Upstream != "mirror" {
		t.Fatalf("client share %d bytes + background %+v; want %d bytes in total", served, event, len(content))
	}
}

// Prefetch carries its caller's attribution across the lifecycle seam, so a
// warmup's upstream bytes are measured.
func TestManagerPrefetchCarriesTheCallersAttribution(t *testing.T) {
	m := freshTestManager(t)
	attr := traffic.NewBackgroundAttribution()
	ctx := traffic.WithAttribution(context.Background(), attr)
	if err := m.Prefetch(ctx, "pypi/simple/warm/index.html", "pypi", func(fetchCtx context.Context) (io.ReadCloser, string, int64, string, error) {
		return &meteredBody{Reader: bytes.NewReader([]byte("index")), attr: traffic.AttributionFromContext(fetchCtx)}, "text/html", 5, "mirror", nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, bytes := attr.Seal(); bytes != 5 {
		t.Fatalf("prefetch attribution = %d bytes, want 5", bytes)
	}
}
