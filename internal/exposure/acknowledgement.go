package exposure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/audit"
	"depsilo/internal/db"
)

// acknowledgementKey names the control-plane state row that holds the
// acknowledgement. The row is absent while there is none.
const acknowledgementKey = "public_clients_acknowledgement_v1"

// The management audit actions of the acknowledgement, recorded with the
// target "public_clients".
const (
	auditActionAcknowledge = "public_clients_acknowledge"
	auditActionWithdraw    = "public_clients_withdraw"
	auditTarget            = "public_clients"
)

// ErrUnavailable means the Monitor has no database to keep an
// acknowledgement in.
var ErrUnavailable = errors.New("the public client acknowledgement has no database")

// Acknowledgement records that an administrator accepted that this instance
// is reachable from public networks.
type Acknowledgement struct {
	UserID uint
	By     string
	At     time.Time
}

// Actor is the administrator an acknowledgement change is recorded for.
type Actor struct {
	UserID   uint
	Username string
	// ClientIP is the address the change came from, for the audit record.
	ClientIP string
}

// storedAcknowledgement is the JSON value of the control-plane state row.
type storedAcknowledgement struct {
	UserID   uint      `json:"user_id"`
	Username string    `json:"username"`
	At       time.Time `json:"at"`
}

func (m *Monitor) acknowledgement(ctx context.Context) (*Acknowledgement, error) {
	if m == nil || m.db == nil {
		return nil, nil
	}
	var state db.ControlPlaneState
	err := m.db.WithContext(ctx).First(&state, "key = ?", acknowledgementKey).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read the public client acknowledgement: %w", err)
	}
	var stored storedAcknowledgement
	if err := json.Unmarshal([]byte(state.Value), &stored); err != nil {
		return nil, fmt.Errorf("decode the public client acknowledgement: %w", err)
	}
	return &Acknowledgement{UserID: stored.UserID, By: stored.Username, At: stored.At}, nil
}

// Acknowledge records that an administrator accepts that this instance is
// reachable from public networks, replacing an earlier acknowledgement. The
// acknowledgement and its audit record commit together.
func (m *Monitor) Acknowledge(ctx context.Context, actor Actor) (Acknowledgement, error) {
	if m == nil || m.db == nil {
		return Acknowledgement{}, ErrUnavailable
	}
	acknowledgement := Acknowledgement{UserID: actor.UserID, By: actor.Username, At: m.now().UTC()}
	encoded, err := json.Marshal(storedAcknowledgement{UserID: actor.UserID, Username: actor.Username, At: acknowledgement.At})
	if err != nil {
		return Acknowledgement{}, fmt.Errorf("encode the public client acknowledgement: %w", err)
	}
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Save(&db.ControlPlaneState{Key: acknowledgementKey, Value: string(encoded), UpdatedAt: acknowledgement.At}).Error; err != nil {
			return err
		}
		return audit.RecordManagementEvent(ctx, tx, audit.ManagementEvent{
			ActorID: actor.UserID, Action: auditActionAcknowledge, Target: auditTarget,
			Success: true, ClientIP: actor.ClientIP, Detail: actor.Username,
		})
	})
	if err != nil {
		return Acknowledgement{}, fmt.Errorf("record the public client acknowledgement: %w", err)
	}
	return acknowledgement, nil
}

// Withdraw removes the acknowledgement; the removal and its audit record
// commit together. It reports whether there was one. Removing none writes
// nothing.
func (m *Monitor) Withdraw(ctx context.Context, actor Actor) (bool, error) {
	if m == nil || m.db == nil {
		return false, ErrUnavailable
	}
	withdrawn := false
	err := m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Where("key = ?", acknowledgementKey).Delete(&db.ControlPlaneState{})
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		withdrawn = true
		return audit.RecordManagementEvent(ctx, tx, audit.ManagementEvent{
			ActorID: actor.UserID, Action: auditActionWithdraw, Target: auditTarget,
			Success: true, ClientIP: actor.ClientIP, Detail: actor.Username,
		})
	})
	if err != nil {
		return false, fmt.Errorf("withdraw the public client acknowledgement: %w", err)
	}
	return withdrawn, nil
}
