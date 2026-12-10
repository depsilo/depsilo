package admin

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/upstream"
)

type UpstreamHandler struct {
	registry *upstream.Registry
}

func NewUpstreamHandler(registry *upstream.Registry) *UpstreamHandler {
	return &UpstreamHandler{registry: registry}
}

func (h *UpstreamHandler) List(c *gin.Context) {
	items := h.registry.List()
	response := make([]contract.AdminUpstream, 0, len(items))
	canViewCredentials := principalCanViewCredentials(c)
	for _, item := range items {
		response = append(response, mapAdminUpstream(item, canViewCredentials))
	}
	c.JSON(http.StatusOK, contract.AdminUpstreamListResponse{Items: response, Total: len(response)})
}

func (h *UpstreamHandler) Create(c *gin.Context) {
	request, err := decodeUpstreamMutationRequest(c)
	if err != nil {
		writeBadUpstreamRequest(c, err)
		return
	}
	item, err := h.registry.Create(c.Request.Context(), request.toMutation())
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	c.JSON(http.StatusCreated, mapAdminUpstream(item, principalCanViewCredentials(c)))
}

func parseUpstreamID(c *gin.Context) (uint, bool) {
	parsed, err := strconv.ParseUint(c.Param("id"), 10, strconv.IntSize)
	if err != nil || parsed == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "invalid upstream id"})
		return 0, false
	}
	return uint(parsed), true
}

func (h *UpstreamHandler) Update(c *gin.Context) {
	id, ok := parseUpstreamID(c)
	if !ok {
		return
	}
	request, err := decodeUpstreamMutationRequest(c)
	if err != nil {
		writeBadUpstreamRequest(c, err)
		return
	}
	item, err := h.registry.Update(c.Request.Context(), id, request.toMutation())
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	c.JSON(http.StatusOK, mapAdminUpstream(item, principalCanViewCredentials(c)))
}

func (h *UpstreamHandler) Delete(c *gin.Context) {
	id, ok := parseUpstreamID(c)
	if !ok {
		return
	}
	item, err := h.registry.Delete(c.Request.Context(), id)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	c.JSON(http.StatusOK, contract.DeleteUpstreamResponse{DeletedID: item.ID, AdapterType: item.AdapterType})
}

// RestoreBuiltin adds back the built-in Upstreams an ecosystem lacks and lets
// later releases keep them current again.
func (h *UpstreamHandler) RestoreBuiltin(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUpstreamRequestBodyBytes)
	var request contract.RestoreBuiltinUpstreamsRequest
	if err := c.ShouldBindJSON(&request); err != nil || request.AdapterType == "" {
		writeBadUpstreamRequest(c, errors.New("request body must name adapter_type"))
		return
	}
	items, err := h.registry.RestoreBuiltin(c.Request.Context(), request.AdapterType)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	canViewCredentials := principalCanViewCredentials(c)
	response := make([]contract.AdminUpstream, 0, len(items))
	for _, item := range items {
		response = append(response, mapAdminUpstream(item, canViewCredentials))
	}
	c.JSON(http.StatusOK, contract.AdminUpstreamListResponse{Items: response, Total: len(response)})
}

func (h *UpstreamHandler) Check(c *gin.Context) {
	id, ok := parseUpstreamID(c)
	if !ok {
		return
	}
	item, result, err := h.registry.Check(c.Request.Context(), id)
	if err != nil {
		writeUpstreamError(c, err)
		return
	}
	canViewCredentials := principalCanViewCredentials(c)
	var errorText *string
	if result.Err != nil {
		text := "upstream check failed"
		if canViewCredentials {
			text = result.Err.Error()
		}
		errorText = &text
	}
	c.JSON(http.StatusOK, contract.CheckUpstreamResponse{
		Upstream: mapAdminUpstream(item, canViewCredentials),
		Check: contract.UpstreamCheckResult{
			Healthy:   result.Healthy,
			LatencyMS: upstream.LatencyMilliseconds(result.Latency),
			CheckedAt: result.CheckedAt,
			Error:     errorText,
			Failure:   mapUpstreamFailure(failureOf(result)),
		},
	})
}

// failureOf explains an unhealthy check result, including one without an
// error value, so the response never reports a failure without a reason.
func failureOf(result upstream.ProbeResult) *upstream.Failure {
	if result.Healthy {
		return nil
	}
	if failure := upstream.ClassifyFailure(result.Err); failure != nil {
		return failure
	}
	return &upstream.Failure{Code: upstream.FailureNetwork}
}
