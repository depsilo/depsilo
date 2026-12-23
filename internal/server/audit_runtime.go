package server

import (
	"context"
	"fmt"
	"strings"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/audit"
	"depsilo/internal/config"
)

// auditRuntime is the running audit log and what Admin reads from it.
type auditRuntime struct {
	logger    *audit.Logger
	forwarder *audit.Forwarder
	anchor    *audit.Anchor
}

// startAudit starts the audit writer, then the consumers of the durable log.
func startAudit(database *gorm.DB, cfg config.AuditConfig, submit submitBackgroundFunc) (*auditRuntime, error) {
	logger := audit.NewLogger(database)
	if err := submit("audit logger", func(ctx context.Context) {
		logger.Start(ctx)
	}); err != nil {
		return nil, err
	}

	// SIEM audit routing (ADR-0004 T2): stream the durable audit log to
	// external collectors. The log table is the buffer; delivery never blocks a
	// request and resumes from each exporter's cursor after a restart.
	forwarder := audit.NewForwarder(database)
	if err := submit("audit forwarder", func(ctx context.Context) {
		forwarder.Start(ctx)
	}); err != nil {
		return nil, err
	}

	// Audit retention deletes the oldest audit rows past audit.retention_days,
	// never ahead of an enabled exporter's cursor, and records the chain base
	// so integrity checks keep verifying the retained chain.
	retention := audit.NewRetention(database, cfg.RetentionDays)
	if retention.Enabled() {
		if err := submit("audit retention", func(ctx context.Context) {
			retention.Start(ctx)
		}); err != nil {
			return nil, err
		}
	}

	// Audit chain anchor (threat model §5.8): checkpoint the chain head into an
	// operator-chosen file outside the database so a whole-database rewrite
	// contradicts a copy that already left the box.
	anchor, err := audit.NewAnchor(database, cfg.CheckpointFile, cfg.CheckpointURL, cfg.CheckpointToken, cfg.CheckpointInterval)
	if err != nil {
		return nil, fmt.Errorf("audit anchor: %w", err)
	}
	if anchor.Enabled() {
		if err := submit("audit anchor", func(ctx context.Context) {
			anchor.Start(ctx)
		}); err != nil {
			return nil, err
		}
		zap.L().Info("audit chain anchoring enabled",
			zap.String("file", cfg.CheckpointFile),
			zap.Bool("remote", strings.TrimSpace(cfg.CheckpointURL) != ""),
		)
	}
	return &auditRuntime{logger: logger, forwarder: forwarder, anchor: anchor}, nil
}
