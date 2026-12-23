// Package audit owns the audit log: Logger appends hash-chained rows,
// Forwarder delivers them to external collectors, Anchor checkpoints the
// chain head outside the database, and Retention deletes only a verified,
// delivered prefix. The chain functions prove that no row was changed or
// removed.
package audit

import (
	"context"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

// Logger batches and writes audit log entries asynchronously.
type Logger struct {
	database *gorm.DB
	queue    chan db.AuditLog
}

// NewLogger creates a new audit Logger.
func NewLogger(database *gorm.DB) *Logger {
	return &Logger{
		database: database,
		queue:    make(chan db.AuditLog, 1000),
	}
}

// Start runs the background flush loop. It blocks until ctx is cancelled.
func (l *Logger) Start(ctx context.Context) {
	batch := make([]db.AuditLog, 0, 100)
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			// HTTP requests are drained before the server cancels this context.
			// Consume everything accepted by Log before returning so cleanup can
			// safely close the database without losing the tail of the audit log.
			for {
				select {
				case entry := <-l.queue:
					batch = append(batch, entry)
					if len(batch) >= 100 {
						l.flush(batch)
						batch = make([]db.AuditLog, 0, 100)
					}
				default:
					if len(batch) > 0 {
						l.flush(batch)
					}
					return
				}
			}
		case entry := <-l.queue:
			batch = append(batch, entry)
			if len(batch) >= 100 {
				l.flush(batch)
				batch = make([]db.AuditLog, 0, 100)
			}
		case <-ticker.C:
			if len(batch) > 0 {
				l.flush(batch)
				batch = make([]db.AuditLog, 0, 100)
			}
		}
	}
}

func (l *Logger) flush(batch []db.AuditLog) {
	// The chain appender inserts the same batch, assigning prev_hash/hash in
	// order. It waits for other writers to release the write lock.
	if err := AppendAuditRows(context.Background(), l.database, batch); err != nil {
		zap.L().Error("failed to write audit logs", zap.Int("count", len(batch)), zap.Error(err))
	}
}

// Log enqueues an audit log entry.
func (l *Logger) Log(entry db.AuditLog) {
	select {
	case l.queue <- entry:
	default:
		zap.L().Warn("audit log queue full, dropping entry")
	}
}
