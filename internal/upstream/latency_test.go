package upstream

import (
	"testing"
	"time"
)

func TestLatencyMillisecondsNeverReportsAMeasuredLatencyAsZero(t *testing.T) {
	for latency, want := range map[time.Duration]int64{
		0:                       0,
		-time.Millisecond:       0,
		300 * time.Microsecond:  1,
		time.Millisecond:        1,
		1500 * time.Microsecond: 1,
		402 * time.Millisecond:  402,
	} {
		if got := LatencyMilliseconds(latency); got != want {
			t.Errorf("LatencyMilliseconds(%v) = %d, want %d", latency, got, want)
		}
	}
}
