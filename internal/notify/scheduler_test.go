package notify

import (
	"context"
	"errors"
	"testing"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"depsilo/internal/asyncruntime"
)

func TestLogDispatchAdmissionOnlyLogsOperationalFailures(t *testing.T) {
	core, logs := observer.New(zap.WarnLevel)
	undo := zap.ReplaceGlobals(zap.New(core))
	t.Cleanup(undo)
	event := Event{Type: EventUpstreamDown}

	logDispatchAdmission(context.Background(), event, nil)
	logDispatchAdmission(context.Background(), event, asyncruntime.ErrClosed)
	logDispatchAdmission(context.Background(), event, context.Canceled)
	cancelledContext, cancel := context.WithCancel(context.Background())
	cancel()
	logDispatchAdmission(cancelledContext, event, errors.New("ignored during shutdown"))
	logDispatchAdmission(context.Background(), event, errors.New("submitter failed"))

	if got := logs.Len(); got != 1 {
		t.Fatalf("warning logs = %d, want 1", got)
	}
	if got := logs.All()[0].ContextMap()["event_type"]; got != EventUpstreamDown {
		t.Fatalf("event_type field = %v, want %q", got, EventUpstreamDown)
	}
}
