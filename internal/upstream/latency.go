package upstream

import "time"

// LatencyMilliseconds reports a measured latency in whole milliseconds, the
// unit the API, the health log and the Admin views use. A latency under one
// millisecond, common for an Upstream on the same LAN or host, reports 1:
// truncating it to 0 would read as "not measured" everywhere 0 means that.
func LatencyMilliseconds(latency time.Duration) int64 {
	if latency <= 0 {
		return 0
	}
	if milliseconds := latency.Milliseconds(); milliseconds > 0 {
		return milliseconds
	}
	return 1
}
