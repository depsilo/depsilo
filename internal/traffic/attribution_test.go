package traffic

import "testing"

func TestAttributionSealSendsLaterObservationsToLateTraffic(t *testing.T) {
	attr := NewAttribution()
	attr.AddOriginExchange()
	attr.AddOriginBytes(10)
	if attr.Background() {
		t.Fatal("an unsealed request attribution counts as background")
	}
	if requests, bytes := attr.Seal(); requests != 1 || bytes != 10 {
		t.Fatalf("Seal = %d, %d; want 1, 10", requests, bytes)
	}
	if !attr.Background() {
		t.Fatal("a sealed attribution does not count later reads as background")
	}
	attr.AddOriginBytes(5)
	attr.AddOriginExchange()
	if requests, bytes := attr.Seal(); requests != 1 || bytes != 10 {
		t.Fatalf("second Seal = %d, %d; want the sealed totals", requests, bytes)
	}
	if requests, bytes := attr.TakeLate(); requests != 1 || bytes != 5 {
		t.Fatalf("TakeLate = %d, %d; want 1, 5", requests, bytes)
	}
	if requests, bytes := attr.TakeLate(); requests != 0 || bytes != 0 {
		t.Fatalf("late traffic reported twice: %d, %d", requests, bytes)
	}
	if !NewBackgroundAttribution().Background() {
		t.Fatal("a background attribution does not count as background")
	}
	var missing *Attribution
	missing.AddOriginBytes(1)
	if requests, bytes := missing.TakeLate(); requests != 0 || bytes != 0 || missing.Background() {
		t.Fatal("a nil attribution recorded traffic")
	}
}

func TestMeterCountsTheBackgroundSubset(t *testing.T) {
	meter := NewMeter()
	meter.ObserveUpstreamExchange(RouteDirect, false)
	meter.ObserveUpstreamBytes(RouteDirect, 100, false)
	meter.ObserveBackgroundExchange(RouteDirect, false)
	meter.ObserveBackgroundBytes(RouteDirect, 40, false)
	meter.ObserveBackgroundBytes(RoutePeer, 7, true)
	totals := meter.Totals()
	if totals.Direct.Bytes != 100 || totals.BackgroundDirect != (UpstreamTotals{Exchanges: 1, Bytes: 40}) {
		t.Fatalf("direct totals = %+v, background %+v", totals.Direct, totals.BackgroundDirect)
	}
	if totals.BackgroundPeer != (UpstreamTotals{Bytes: 7, RedirectBytes: 7}) {
		t.Fatalf("peer background = %+v", totals.BackgroundPeer)
	}
}
