package admin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/api/contract"
	"depsilo/internal/egress"
	"depsilo/internal/upstream"
)

const maxUpstreamRequestBodyBytes int64 = 1 << 20

var upstreamMutationFields = map[string]bool{
	"adapter_type":        true,
	"name":                true,
	"url":                 true,
	"proxy":               false,
	"priority":            true,
	"probe_mode":          true,
	"probe_interval":      true,
	"via":                 false,
	"repos":               false,
	"forward_credentials": false,
}

type upstreamMutationRequest struct {
	AdapterType   string `json:"adapter_type" binding:"required"`
	Name          string `json:"name" binding:"required"`
	URL           string `json:"url" binding:"required"`
	Proxy         string `json:"proxy"`
	Priority      int    `json:"priority" binding:"required"`
	ProbeMode     string `json:"probe_mode" binding:"required"`
	ProbeInterval string `json:"probe_interval" binding:"required"`
	Via           string `json:"via"`
	// Repos lists the APT repositories the Upstream serves; absent or empty
	// serves all.
	Repos []string `json:"repos"`
	// ForwardCredentials trusts a Hugging Face Upstream with client tokens;
	// absent derives it from the URL.
	ForwardCredentials *bool `json:"forward_credentials"`
}

func (request upstreamMutationRequest) toMutation() upstream.MutationInput {
	return upstream.MutationInput{
		AdapterType:   request.AdapterType,
		Name:          request.Name,
		URL:           request.URL,
		Proxy:         request.Proxy,
		Priority:      request.Priority,
		ProbeMode:     request.ProbeMode,
		ProbeInterval: request.ProbeInterval,
		Via:           request.Via,
		Repos:         request.Repos,
		// An absent value is derived from the URL by the registry.
		ForwardCredentials: request.ForwardCredentials,
	}
}

func decodeUpstreamMutationRequest(c *gin.Context) (upstreamMutationRequest, error) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUpstreamRequestBodyBytes)
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			return upstreamMutationRequest{}, errors.New("request body too large")
		}
		return upstreamMutationRequest{}, err
	}
	return parseUpstreamMutationRequest(body)
}

func parseUpstreamMutationRequest(body []byte) (upstreamMutationRequest, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	opening, err := decoder.Token()
	if err != nil {
		return upstreamMutationRequest{}, err
	}
	if opening != json.Delim('{') {
		return upstreamMutationRequest{}, errors.New("request body must be one JSON object")
	}

	values := make(map[string]json.RawMessage, len(upstreamMutationFields))
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return upstreamMutationRequest{}, err
		}
		key, ok := keyToken.(string)
		if !ok {
			return upstreamMutationRequest{}, errors.New("JSON object key must be a string")
		}
		if _, allowed := upstreamMutationFields[key]; !allowed {
			return upstreamMutationRequest{}, fmt.Errorf("unknown upstream field %q", key)
		}
		if _, duplicate := values[key]; duplicate {
			return upstreamMutationRequest{}, fmt.Errorf("duplicate upstream field %q", key)
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return upstreamMutationRequest{}, err
		}
		if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return upstreamMutationRequest{}, fmt.Errorf("upstream field %q cannot be null", key)
		}
		values[key] = value
	}
	closing, err := decoder.Token()
	if err != nil {
		return upstreamMutationRequest{}, err
	}
	if closing != json.Delim('}') {
		return upstreamMutationRequest{}, errors.New("malformed JSON object")
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return upstreamMutationRequest{}, errors.New("request body must contain one JSON object")
		}
		return upstreamMutationRequest{}, err
	}

	for field, required := range upstreamMutationFields {
		if _, exists := values[field]; required && !exists {
			return upstreamMutationRequest{}, fmt.Errorf("upstream field %q is required", field)
		}
	}

	var request upstreamMutationRequest
	stringFields := []struct {
		name     string
		target   *string
		required bool
	}{
		{name: "adapter_type", target: &request.AdapterType, required: true},
		{name: "name", target: &request.Name, required: true},
		{name: "url", target: &request.URL, required: true},
		{name: "proxy", target: &request.Proxy},
		{name: "probe_mode", target: &request.ProbeMode, required: true},
		{name: "probe_interval", target: &request.ProbeInterval, required: true},
		{name: "via", target: &request.Via},
	}
	for _, field := range stringFields {
		value, exists := values[field.name]
		if !exists {
			continue
		}
		if err := json.Unmarshal(value, field.target); err != nil {
			return upstreamMutationRequest{}, fmt.Errorf("upstream field %q must be a string", field.name)
		}
		if field.required && *field.target == "" {
			return upstreamMutationRequest{}, fmt.Errorf("upstream field %q is required", field.name)
		}
	}
	if value, exists := values["repos"]; exists {
		if err := json.Unmarshal(value, &request.Repos); err != nil {
			return upstreamMutationRequest{}, errors.New("upstream field \"repos\" must be an array of strings")
		}
	}
	if value, exists := values["forward_credentials"]; exists {
		var forward bool
		if err := json.Unmarshal(value, &forward); err != nil {
			return upstreamMutationRequest{}, errors.New("upstream field \"forward_credentials\" must be a boolean")
		}
		request.ForwardCredentials = &forward
	}
	if err := json.Unmarshal(values["priority"], &request.Priority); err != nil {
		return upstreamMutationRequest{}, errors.New("upstream field \"priority\" must be an integer")
	}
	if request.Priority == 0 {
		return upstreamMutationRequest{}, errors.New("upstream field \"priority\" is required")
	}
	return request, nil
}

func writeBadUpstreamRequest(c *gin.Context, err error) {
	c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": err.Error()})
}

func mapUpstreamFailure(failure *upstream.Failure) *contract.UpstreamFailure {
	if failure == nil {
		return nil
	}
	return &contract.UpstreamFailure{
		Code: contract.UpstreamFailureCode(failure.Code), Address: failure.Address, Range: failure.Range, Status: failure.Status,
	}
}

func mapAdminUpstream(item upstream.RuntimeUpstream, canViewCredentials bool) contract.AdminUpstream {
	urlValue, proxyValue := item.URL, item.Proxy
	if !canViewCredentials {
		urlValue = readableMaskedURL(urlValue)
		proxyValue = readableMaskedProxy(proxyValue)
	}

	var checkedAt *time.Time
	if !item.LastCheckedAt.IsZero() {
		value := item.LastCheckedAt
		checkedAt = &value
	}

	return contract.AdminUpstream{
		ID:                 item.ID,
		AdapterType:        item.AdapterType,
		Name:               item.Name,
		URL:                urlValue,
		Proxy:              proxyValue,
		Priority:           item.Priority,
		ProbeMode:          contract.UpstreamProbeMode(item.ProbeMode),
		ProbeInterval:      item.ProbeInterval,
		Via:                item.Via,
		Healthy:            item.Healthy,
		AvgLatencyMS:       item.AvgLatencyMS,
		SuccessRate:        item.SuccessRate,
		LastCheckedAt:      checkedAt,
		HasObservations:    item.HasObservations,
		RuntimeSampleCount: item.RuntimeSampleCount,
		WorkerRunning:      item.WorkerRunning,
		ProxySource:        contract.UpstreamProxySource(item.ProxySource),
		LastFailure:        mapUpstreamFailure(item.LastFailure),
		Repos:              append([]string{}, item.Repos...),
		ForwardCredentials: item.ForwardCredentials,
		Builtin:            item.Builtin,
		Official:           item.Official,
		InUse:              item.InUse,
		CreatedAt:          item.CreatedAt,
		UpdatedAt:          item.UpdatedAt,
	}
}

func readableMaskedURL(value string) string {
	return maskCredentialURL(value)
}

// readableMaskedProxy masks a proxy URL as readableMaskedURL does, and
// whole, as an unreadable URL is, when URL parsing misreads its userinfo
// (egress.MisreadsUserinfo): that host can be the user name and the start of
// the password.
func readableMaskedProxy(value string) string {
	if egress.MisreadsUserinfo(value) {
		return "***"
	}
	return maskCredentialURL(value)
}

func writeUpstreamError(c *gin.Context, err error) {
	status, code, message := http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"
	switch {
	case errors.Is(err, upstream.ErrNotFound):
		status, code, message = http.StatusNotFound, "NOT_FOUND", upstream.ErrNotFound.Error()
	case errors.Is(err, upstream.ErrConflict):
		status, code, message = http.StatusConflict, "CONFLICT", upstream.ErrConflict.Error()
	case errors.Is(err, upstream.ErrLastUpstream):
		status, code, message = http.StatusConflict, "LAST_UPSTREAM", upstream.ErrLastUpstream.Error()
	case errors.Is(err, upstream.ErrEcosystemNotActive):
		status, code, message = http.StatusConflict, "ECOSYSTEM_NOT_ACTIVE", upstream.ErrEcosystemNotActive.Error()
	case errors.Is(err, upstream.ErrImmutableEcosystem):
		status, code, message = http.StatusUnprocessableEntity, "IMMUTABLE_ECOSYSTEM", upstream.ErrImmutableEcosystem.Error()
	case errors.Is(err, upstream.ErrInvalidUpstream):
		status, code, message = http.StatusUnprocessableEntity, "INVALID_UPSTREAM", upstream.ErrInvalidUpstream.Error()
	case errors.Is(err, upstream.ErrReconcileFailed):
		code, message = "REGISTRY_RECONCILE_FAILED", "registry reconciliation failed"
	}
	if status == http.StatusInternalServerError {
		zap.L().Error("upstream request failed", zap.Error(err))
	}
	c.JSON(status, gin.H{"code": code, "message": message})
}
