package cache

import (
	"context"
	"time"

	"depsilo/internal/traffic"
)

// BackgroundTraffic is upstream traffic no client request carried: bytes a
// fill read after its client's access row was written (the client left, or a
// metadata refresh outlived its requester's wait), an index refresh, or a
// warmup. It reaches the rollups as upstream traffic without a request.
type BackgroundTraffic struct {
	AdapterType string
	Upstream    string
	Requests    int64
	Bytes       int64
	At          time.Time
}

// SetBackgroundTrafficRecorder attaches the sink for background traffic. A
// nil sink drops it.
func (m *Manager) SetBackgroundTrafficRecorder(record func(BackgroundTraffic)) {
	m.componentMu.Lock()
	defer m.componentMu.Unlock()
	m.background = record
}

func (m *Manager) backgroundTrafficRecorder() func(BackgroundTraffic) {
	m.componentMu.RLock()
	defer m.componentMu.RUnlock()
	return m.background
}

// RecordBackgroundTraffic reports background traffic measured outside the
// cache, such as an index refresh or a warmup, to the configured sink.
func (m *Manager) RecordBackgroundTraffic(background BackgroundTraffic) {
	if background.Requests == 0 && background.Bytes == 0 {
		return
	}
	if background.At.IsZero() {
		background.At = time.Now().UTC()
	}
	if record := m.backgroundTrafficRecorder(); record != nil {
		record(background)
	}
}

// recordLateTraffic reports what the fetch read after its request's access
// row was written. It runs once the fetch's body is done.
func (m *Manager) recordLateTraffic(ctx context.Context, adapterType, upstream string) {
	requests, bytes := traffic.AttributionFromContext(ctx).TakeLate()
	if requests == 0 && bytes == 0 {
		return
	}
	if record := m.backgroundTrafficRecorder(); record != nil {
		record(BackgroundTraffic{
			AdapterType: adapterType, Upstream: upstream,
			Requests: requests, Bytes: bytes, At: time.Now().UTC(),
		})
	}
}
