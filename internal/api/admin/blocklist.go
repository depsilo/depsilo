package admin

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/api/contract"
	"depsilo/internal/blocklist"
	"depsilo/internal/db"
)

// BlocklistHandler serves the known-malicious blocklist admin
// endpoints: sync status, manual sync trigger, and override CRUD. Blocked,
// warned, and bypassed request events flow through the quarantine
// events endpoint (action = malware_blocked / malware_warned /
// malware_bypassed).
type BlocklistHandler struct {
	store   *blocklist.Store
	syncer  *blocklist.Syncer
	mode    string
	offline bool
	served  []string
}

// NewBlocklistHandler serves the blocklist endpoints. syncer is nil in
// isolated mode and when this instance serves no dataset ecosystem; served
// lists the dataset ecosystems it serves.
func NewBlocklistHandler(store *blocklist.Store, syncer *blocklist.Syncer, mode string, offline bool, served []string) *BlocklistHandler {
	return &BlocklistHandler{
		store:   store,
		syncer:  syncer,
		mode:    mode,
		offline: offline,
		served:  append([]string(nil), served...),
	}
}

// disabled guards the read endpoints: when [supply_chain.blocklist]
// enabled = false the server wires a nil store, and status answers
// with an explicit state instead of a panic or a misleading 500.
func (h *BlocklistHandler) disabled(c *gin.Context) bool {
	if h.store == nil {
		c.JSON(http.StatusOK, contract.BlocklistDisabled{Enabled: false})
		return true
	}
	return false
}

// disabledMutation guards the write endpoints — a mutation against a
// disabled subsystem is a client error, not a 200 no-op (v0.8.0
// review finding).
func (h *BlocklistHandler) disabledMutation(c *gin.Context) bool {
	if h.store == nil {
		c.JSON(http.StatusConflict, gin.H{"code": "BLOCKLIST_DISABLED", "message": "the malicious blocklist is disabled in config ([supply_chain.blocklist])"})
		return true
	}
	return false
}

// ── GET /admin/blocklist/status ───────────────────────────────────

func (h *BlocklistHandler) Status(c *gin.Context) {
	if h.disabled(c) {
		return
	}
	ctx := c.Request.Context()
	var status blocklist.Status
	var err error
	if h.syncer != nil {
		status, err = h.syncer.Status(ctx)
	} else {
		status.Ecosystems, err = h.store.EcosystemStatuses(ctx, h.served, h.offline)
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": err.Error()})
		return
	}
	resp := contract.BlocklistStatus{
		Enabled: true, Mode: h.mode, Offline: h.offline, Source: status.Source,
		Running: status.Running, SyncIntervalSeconds: int64(status.Interval.Seconds()),
		Ecosystems: make([]contract.BlocklistEcosystem, 0, len(status.Ecosystems)),
	}
	if h.syncer != nil {
		resp.ProxySource, resp.Proxy = contract.BlocklistProxySource(status.ProxySource), status.ProxyOrigin
	}
	for _, ecosystem := range status.Ecosystems {
		resp.EntryCount += ecosystem.Entries
		resp.Ecosystems = append(resp.Ecosystems, toBlocklistEcosystem(ecosystem))
	}
	c.JSON(http.StatusOK, resp)
}

func toBlocklistEcosystem(status blocklist.EcosystemStatus) contract.BlocklistEcosystem {
	out := contract.BlocklistEcosystem{
		Ecosystem: status.Ecosystem, State: contract.BlocklistEcosystemState(status.State),
		Layout: contract.BlocklistSourceLayout(status.Layout), Entries: status.Entries, Advisories: status.Advisories,
		ActivatedAt: status.ActivatedAt, ImportedAt: status.ImportedAt, DataAsOf: status.DataAsOf,
		CheckedAt: status.CheckedAt, LastFullCheckAt: status.LastFullAt, NextCheckAt: status.NextCheckAt,
		LastError: status.LastError, ErrorKind: contract.BlocklistErrorKind(status.ErrorKind), HTTPStatus: status.HTTPStatus,
		HeldDeletions: status.HeldDeletions, BytesLastRun: status.BytesLastRun, BytesTotal: status.BytesTotal,
	}
	if status.Progress != nil {
		out.Progress = &contract.BlocklistImportProgress{
			Phase: contract.BlocklistImportPhase(status.Progress.Phase), Done: status.Progress.Done, Total: status.Progress.Total,
		}
	}
	return out
}

// ── POST /admin/blocklist/sync ────────────────────────────────────
//
// Asks the background sync to check one ecosystem, or every served one, now
// and returns at once; it activates an ecosystem that is still waiting for
// its first use. full also reads the whole change feed and applies the
// deletions the usual cap held back. Requests coalesce, so a second click
// while a sync runs is accepted too; the UI polls /status for the outcome.

func (h *BlocklistHandler) TriggerSync(c *gin.Context) {
	if h.offline {
		c.JSON(http.StatusConflict, gin.H{"code": "OFFLINE", "message": "this instance runs in isolated mode and never downloads the blocklist"})
		return
	}
	if h.disabledMutation(c) {
		return
	}
	var request contract.BlocklistSyncRequest
	if c.Request.ContentLength != 0 {
		if err := c.ShouldBindJSON(&request); err != nil && !errors.Is(err, io.EOF) {
			c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": err.Error()})
			return
		}
	}
	if h.syncer == nil {
		c.JSON(http.StatusConflict, gin.H{"code": "NOT_SERVED", "message": "this instance serves no ecosystem that the known-malicious dataset covers"})
		return
	}
	err := h.syncer.Trigger(request.Ecosystem, request.Full)
	switch {
	case err == nil:
	case errors.Is(err, blocklist.ErrUnknownEcosystem):
		c.JSON(http.StatusBadRequest, gin.H{"code": "UNKNOWN_ECOSYSTEM", "message": fmt.Sprintf("the blocklist covers: %s", strings.Join(blocklist.SyncedEcosystems(), ", "))})
		return
	case errors.Is(err, blocklist.ErrNotServed):
		c.JSON(http.StatusConflict, gin.H{"code": "NOT_SERVED", "message": fmt.Sprintf("this instance does not serve %s", request.Ecosystem)})
		return
	case errors.Is(err, blocklist.ErrSyncUnavailable):
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "SERVER_SHUTTING_DOWN", "message": "blocklist sync is unavailable"})
		return
	default:
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": err.Error()})
		return
	}
	zap.L().Info("blocklist: manual sync requested", zap.Uint("actor", userIDFromContext(c)),
		zap.String("ecosystem", request.Ecosystem), zap.Bool("full", request.Full))
	c.JSON(http.StatusAccepted, contract.BlocklistSyncResponse{Status: "sync started"})
}

// ── GET /admin/blocklist/overrides ────────────────────────────────

func (h *BlocklistHandler) ListOverrides(c *gin.Context) {
	if h.disabled(c) {
		return
	}
	items, err := h.store.ListOverrides(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": err.Error()})
		return
	}
	overrides := make([]contract.MalwareOverride, len(items))
	for i, item := range items {
		overrides[i] = toMalwareOverride(item)
	}
	c.JSON(http.StatusOK, contract.BlocklistOverrideListResponse{Items: overrides, Now: time.Now().UTC()})
}

// ── POST /admin/blocklist/overrides ───────────────────────────────

type createOverrideReq struct {
	Ecosystem string `json:"ecosystem" binding:"required"`
	Package   string `json:"package" binding:"required"`
	Version   string `json:"version"` // empty = every version
	Reason    string `json:"reason" binding:"required"`
}

func (h *BlocklistHandler) CreateOverride(c *gin.Context) {
	if h.disabledMutation(c) {
		return
	}
	var req createOverrideReq
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": err.Error()})
		return
	}
	if len(strings.TrimSpace(req.Reason)) < 3 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "reason must be at least 3 characters — overrides are audited decisions"})
		return
	}
	// Canonicalize + validate the ecosystem: an override stored under
	// an OSV spelling ("PyPI", "crates.io") would return 201 but never
	// match a request — a silently dead exemption during an incident
	// is the worst failure mode (v0.8.0 review finding).
	eco := blocklist.CanonicalEcosystem(strings.ToLower(strings.TrimSpace(req.Ecosystem)))
	if !blocklist.IsSyncedEcosystem(eco) {
		c.JSON(http.StatusBadRequest, gin.H{
			"code":    "BAD_ECOSYSTEM",
			"message": fmt.Sprintf("unknown ecosystem %q — the blocklist covers: %s", req.Ecosystem, strings.Join(blocklist.SyncedEcosystems(), ", ")),
		})
		return
	}
	ov, err := h.store.CreateOverride(
		c.Request.Context(),
		eco,
		strings.TrimSpace(req.Package),
		strings.TrimSpace(req.Version),
		strings.TrimSpace(req.Reason),
		userIDFromContext(c),
	)
	if err != nil {
		zap.L().Error("blocklist: create override",
			zap.String("ecosystem", eco),
			zap.String("package", req.Package),
			zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": err.Error()})
		return
	}
	// Tell the operator whether the exemption actually corresponds to
	// a blocklist entry — a typo'd package name would otherwise show a
	// live countdown while the 451 keeps firing.
	matches, mErr := h.store.HasEntries(c.Request.Context(), eco, req.Package)
	if mErr != nil {
		zap.L().Warn("blocklist: HasEntries", zap.Error(mErr))
	}
	c.JSON(http.StatusCreated, contract.CreatedMalwareOverride{MalwareOverride: toMalwareOverride(*ov), MatchesBlocklist: matches})
}

// ── DELETE /admin/blocklist/overrides/:id ─────────────────────────

type revokeOverrideReq struct {
	Reason string `json:"reason" binding:"required"`
}

func (h *BlocklistHandler) RevokeOverride(c *gin.Context) {
	if h.disabledMutation(c) {
		return
	}
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "invalid override id"})
		return
	}
	var req revokeOverrideReq
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": err.Error()})
		return
	}
	if len(strings.TrimSpace(req.Reason)) < 3 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "reason must be at least 3 characters"})
		return
	}
	if err := h.store.RevokeOverride(c.Request.Context(), uint(id), strings.TrimSpace(req.Reason), userIDFromContext(c)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": err.Error()})
		return
	}
	c.JSON(http.StatusOK, contract.BlocklistRevokeOverrideResponse{Revoked: id})
}

func toMalwareOverride(override db.MalwareOverride) contract.MalwareOverride {
	return contract.MalwareOverride{
		ID: override.ID, Ecosystem: override.Ecosystem, Package: override.Package,
		Version: override.Version, Reason: override.Reason, ActorID: override.ActorID,
		CreatedAt: override.CreatedAt, ExpiresAt: override.ExpiresAt,
	}
}
