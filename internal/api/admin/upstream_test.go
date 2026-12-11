package admin

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"depsilo/internal/api/contract"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
	"depsilo/internal/upstream"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func upstreamRouterFixtureWithPrincipal(t *testing.T, count int, canWrite bool, firstURL, firstProxy string) (*upstream.Registry, *gin.Engine) {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "upstream-handler.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < count; i++ {
		urlValue := fmt.Sprintf("https://source-%d.example", i+1)
		proxyValue := ""
		if i == 0 && firstURL != "" {
			urlValue = firstURL
		}
		if i == 0 {
			proxyValue = firstProxy
		}
		record := db.UpstreamRecord{AdapterType: "pypi", Name: fmt.Sprintf("source-%d", i+1), URL: urlValue, Proxy: proxyValue, Priority: i + 1, ProbeMode: "passive", ProbeInterval: "30m", Healthy: true, SuccessRate: 1}
		if err := database.Create(&record).Error; err != nil {
			t.Fatal(err)
		}
	}
	registry, err := upstream.NewRegistry(database, []string{"pypi"})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewUpstreamHandler(registry)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Username: "operator", Role: "admin", Enabled: true, AuthMethod: middleware.AuthMethodJWT, CanWrite: canWrite})
		c.Next()
	})
	router.GET("/upstreams", handler.List)
	router.POST("/upstreams", handler.Create)
	router.PUT("/upstreams/:id", handler.Update)
	router.DELETE("/upstreams/:id", handler.Delete)
	router.POST("/upstreams/:id/check", handler.Check)
	return registry, router
}

func upstreamRouterFixture(t *testing.T, count int) (*upstream.Registry, *gin.Engine) {
	return upstreamRouterFixtureWithPrincipal(t, count, true, "", "")
}

func upstreamRouterFixtureWithURL(t *testing.T, firstURL string) (*upstream.Registry, *gin.Engine) {
	return upstreamRouterFixtureWithPrincipal(t, 1, true, firstURL, "")
}

func performJSON(router http.Handler, method, path, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}

func TestUpstreamHandlerListEnvelopeAndCreateContract(t *testing.T) {
	registry, router := upstreamRouterFixture(t, 1)
	body := `{"adapter_type":"pypi","name":"secondary","url":"https://secondary.example","proxy":"","priority":2,"probe_mode":"passive","probe_interval":"30m"}`
	w := performJSON(router, http.MethodPost, "/upstreams", body)
	if w.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var created contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == 0 || created.AdapterType != "pypi" || created.WorkerRunning || created.LastCheckedAt != nil || created.HasObservations || created.RuntimeSampleCount != 0 {
		t.Fatalf("created=%#v", created)
	}
	if _, ok := registry.Pools()["pypi"].Find(created.ID); !ok {
		t.Fatal("HTTP success did not publish runtime source")
	}

	w = performJSON(router, http.MethodGet, "/upstreams", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var list contract.AdminUpstreamListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Total != 2 || len(list.Items) != 2 {
		t.Fatalf("list=%#v", list)
	}
}

func TestUpstreamHandlerObservationEvidenceLifecycle(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	registry, router := upstreamRouterFixtureWithURL(t, server.URL)

	// Routing defaults are exposed unchanged, with explicit evidence fields so
	// a client does not mistake those defaults for a successful observation.
	w := performJSON(router, http.MethodGet, "/upstreams", "")
	var initial struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || len(initial.Items) != 1 {
		t.Fatalf("initial status=%d body=%s", w.Code, w.Body.String())
	}
	if item := initial.Items[0]; item["has_observations"] != false || item["runtime_sample_count"] != float64(0) || item["healthy"] != true {
		t.Fatalf("initial evidence=%#v", item)
	}

	// Passive traffic is evidence even though it does not set last_checked_at.
	u := registry.Pools()["pypi"].Snapshot()[0]
	u.Report(12*time.Millisecond, true)
	w = performJSON(router, http.MethodGet, "/upstreams", "")
	var listed contract.AdminUpstreamListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || len(listed.Items) != 1 {
		t.Fatalf("passive status=%d body=%s", w.Code, w.Body.String())
	}
	if item := listed.Items[0]; !item.HasObservations || item.RuntimeSampleCount != 1 || item.LastCheckedAt != nil || !item.Healthy {
		t.Fatalf("passive evidence=%#v", item)
	}

	w = performJSON(router, http.MethodPost, "/upstreams/1/check", "")
	var checked contract.CheckUpstreamResponse
	if err := json.Unmarshal(w.Body.Bytes(), &checked); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || !checked.Check.Healthy || !checked.Upstream.HasObservations || checked.Upstream.RuntimeSampleCount != 2 || checked.Upstream.LastCheckedAt == nil {
		t.Fatalf("probe status=%d body=%s", w.Code, w.Body.String())
	}

	// Replacing the runtime object restores durable probe evidence, but its
	// request/probe counter starts from zero rather than claiming lifetime data.
	body := fmt.Sprintf(`{"adapter_type":"pypi","name":"source-1","url":%q,"proxy":"","priority":2,"probe_mode":"passive","probe_interval":"30m"}`, server.URL)
	w = performJSON(router, http.MethodPut, "/upstreams/1", body)
	var updated contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || !updated.HasObservations || updated.RuntimeSampleCount != 0 || updated.LastCheckedAt == nil || !updated.LastCheckedAt.Equal(*checked.Upstream.LastCheckedAt) {
		t.Fatalf("restored status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestUpstreamHandlerExactErrors(t *testing.T) {
	_, router := upstreamRouterFixture(t, 1)
	cases := []struct {
		method, path, body string
		status             int
		code               string
		// message, when set, is the exact message the registry error maps to.
		message string
	}{
		{http.MethodPost, "/upstreams", `{`, 400, "BAD_REQUEST", ""},
		{http.MethodDelete, "/upstreams/not-a-number", ``, 400, "BAD_REQUEST", ""},
		{http.MethodPost, "/upstreams", `{"adapter_type":"npm","name":"x","url":"https://x.example","priority":1,"probe_mode":"passive","probe_interval":"30m"}`, 409, "ECOSYSTEM_NOT_ACTIVE", "ecosystem not active"},
		{http.MethodPost, "/upstreams", `{"adapter_type":"pypi","name":"bad","url":"file:///tmp/source","proxy":"","priority":1,"probe_mode":"passive","probe_interval":"30m"}`, 422, "INVALID_UPSTREAM", "invalid upstream"},
		{http.MethodPost, "/upstreams", `{"adapter_type":"pypi","name":"source-1","url":"https://duplicate.example","proxy":"","priority":2,"probe_mode":"passive","probe_interval":"30m"}`, 409, "CONFLICT", "upstream conflict"},
		{http.MethodPut, "/upstreams/1", `{"adapter_type":"npm","name":"x","url":"https://x.example","proxy":"","priority":1,"probe_mode":"passive","probe_interval":"30m"}`, 422, "IMMUTABLE_ECOSYSTEM", "immutable ecosystem"},
		{http.MethodDelete, "/upstreams/1", ``, 409, "LAST_UPSTREAM", "last upstream"},
		{http.MethodPut, "/upstreams/999", `{"adapter_type":"pypi","name":"x","url":"https://x.example","proxy":"","priority":1,"probe_mode":"passive","probe_interval":"30m"}`, 404, "NOT_FOUND", "upstream not found"},
	}
	for _, tc := range cases {
		w := performJSON(router, tc.method, tc.path, tc.body)
		var response struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if w.Code != tc.status || response.Code != tc.code || (tc.message != "" && response.Message != tc.message) {
			t.Fatalf("%s %s: status=%d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}

func TestWriteUpstreamErrorMatrix(t *testing.T) {
	cases := []struct {
		err     error
		status  int
		code    string
		message string
	}{
		// The client errors are pinned through the handler by
		// TestUpstreamHandlerExactErrors; these two must not leak the path.
		{fmt.Errorf("%w: reload /srv/private.db", upstream.ErrReconcileFailed), 500, "REGISTRY_RECONCILE_FAILED", "registry reconciliation failed"},
		{errors.New("database unavailable at /srv/private.db"), 500, "INTERNAL_ERROR", "internal server error"},
	}
	logger, logs := observer.New(zap.ErrorLevel)
	restore := zap.ReplaceGlobals(zap.New(logger))
	defer restore()
	for _, tc := range cases {
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		writeUpstreamError(context, tc.err)
		var response struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if recorder.Code != tc.status || response.Code != tc.code || response.Message != tc.message {
			t.Fatalf("err=%v status=%d body=%s", tc.err, recorder.Code, recorder.Body.String())
		}
	}
	if logs.Len() != 2 {
		t.Fatalf("server error log count=%d, want 2", logs.Len())
	}
}

func TestUpstreamMutationRejectsMalformedBodiesBeforeRegistryCall(t *testing.T) {
	valid := `{"adapter_type":"pypi","name":"secondary","url":"https://secondary.example","proxy":"","priority":2,"probe_mode":"passive","probe_interval":"30m"}`
	cases := map[string]string{
		"duplicate key":      strings.Replace(valid, `"name":"secondary"`, `"name":"secondary","name":"other"`, 1),
		"null":               strings.Replace(valid, `"proxy":""`, `"proxy":null`, 1),
		"unknown key":        strings.Replace(valid, `"proxy":""`, `"proxy":"","extra":true`, 1),
		"case alias":         strings.Replace(valid, `"name":"secondary"`, `"Name":"secondary"`, 1),
		"trailing value":     valid + ` {}`,
		"missing field":      strings.Replace(valid, `,"probe_interval":"30m"`, ``, 1),
		"wrong string type":  strings.Replace(valid, `"name":"secondary"`, `"name":7`, 1),
		"wrong integer type": strings.Replace(valid, `"priority":2`, `"priority":"2"`, 1),
		"not object":         `[]`,
		"oversize":           `{"adapter_type":"pypi","name":"` + strings.Repeat("x", (1<<20)+1) + `","url":"https://secondary.example","priority":2,"probe_mode":"passive","probe_interval":"30m"}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			handler := &UpstreamHandler{}
			router := gin.New()
			router.POST("/upstreams", handler.Create)
			recorder := performJSON(router, http.MethodPost, "/upstreams", body)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}

	handler := &UpstreamHandler{}
	router := gin.New()
	router.PUT("/upstreams/:id", handler.Update)
	recorder := performJSON(router, http.MethodPut, "/upstreams/1", `{"adapter_type":"pypi","name":"x","url":"https://x.example","priority":1,"probe_mode":"passive","probe_interval":"30m","URL":"https://alias.example"}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("update status=%d body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestUpstreamIDOverflowRejectedBeforeRegistryCall(t *testing.T) {
	handler := &UpstreamHandler{}
	router := gin.New()
	router.DELETE("/upstreams/:id", handler.Delete)
	recorder := performJSON(router, http.MethodDelete, "/upstreams/18446744073709551616", "")
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestUpstreamHandlerDeleteResponseIsExact(t *testing.T) {
	registry, router := upstreamRouterFixture(t, 2)
	id := registry.Pools()["pypi"].Snapshot()[1].ID
	w := performJSON(router, http.MethodDelete, fmt.Sprintf("/upstreams/%d", id), "")
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var response map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response) != 2 || uint(response["deleted_id"].(float64)) != id || response["adapter_type"] != "pypi" {
		t.Fatalf("response=%#v", response)
	}
}

func TestUpstreamHandlerCheckReturns200ForUnhealthyNetwork(t *testing.T) {
	_, router := upstreamRouterFixtureWithURL(t, "http://127.0.0.1:1")
	w := performJSON(router, http.MethodPost, "/upstreams/1/check", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var response contract.CheckUpstreamResponse
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Check.Healthy {
		t.Fatal("check unexpectedly healthy")
	}
	if response.Upstream.Healthy || !response.Upstream.HasObservations || response.Upstream.RuntimeSampleCount != 1 {
		t.Fatalf("failed probe evidence=%#v", response.Upstream)
	}
	if response.Check.Error == nil || *response.Check.Error == "" {
		t.Fatal("missing network error")
	}
}

func TestUpstreamHandlerMasksCredentialsForReadonlyResponses(t *testing.T) {
	registry, readonly := upstreamRouterFixtureWithPrincipal(t, 1, false, "http://source-user:source-secret@source.example", "http://proxy-user:proxy-secret@proxy.example:8080")
	w := performJSON(readonly, http.MethodGet, "/upstreams", "")
	var list contract.AdminUpstreamListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Items[0].URL != "http://source.example/***" || list.Items[0].Proxy != "http://proxy.example:8080/***" {
		t.Fatalf("readonly=%#v", list.Items[0])
	}
	// Masking is a view: the stored credentials stay as they were.
	if stored, err := registry.Get(list.Items[0].ID); err != nil ||
		stored.URL != "http://source-user:source-secret@source.example" || stored.Proxy != "http://proxy-user:proxy-secret@proxy.example:8080" {
		t.Fatalf("stored upstream after a readonly list = %#v, err=%v", stored, err)
	}

	createBody := `{"adapter_type":"pypi","name":"masked","url":"https://alice:secret@masked.example","proxy":"http://bob:secret@proxy.example","priority":2,"probe_mode":"passive","probe_interval":"30m"}`
	w = performJSON(readonly, http.MethodPost, "/upstreams", createBody)
	var created contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.URL != "https://masked.example/***" || created.Proxy != "http://proxy.example/***" {
		t.Fatalf("created=%#v", created)
	}

	updateBody := `{"adapter_type":"pypi","name":"masked","url":"http://carol:secret@127.0.0.1:1","proxy":"http://dave:secret@127.0.0.1:1","priority":2,"probe_mode":"passive","probe_interval":"30m"}`
	w = performJSON(readonly, http.MethodPut, fmt.Sprintf("/upstreams/%d", created.ID), updateBody)
	var updated contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.URL != "http://127.0.0.1:1/***" || updated.Proxy != "http://127.0.0.1:1/***" {
		t.Fatalf("updated=%#v", updated)
	}
	// An unencoded "/" after a password's digits ends the authority early:
	// the proxy's host reads as the user name and those digits, so none of
	// it is shown.
	misreadBody := `{"adapter_type":"pypi","name":"masked","url":"http://127.0.0.1:1","proxy":"http://erin:2024/x9@proxy.example:3128","priority":2,"probe_mode":"passive","probe_interval":"30m"}`
	w = performJSON(readonly, http.MethodPut, fmt.Sprintf("/upstreams/%d", created.ID), misreadBody)
	var misread contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &misread); err != nil {
		t.Fatal(err)
	}
	if misread.Proxy != "***" || strings.Contains(w.Body.String(), "erin") || strings.Contains(w.Body.String(), "2024") {
		t.Fatalf("misread proxy shown to a readonly principal: %s", w.Body.String())
	}
	w = performJSON(readonly, http.MethodPut, fmt.Sprintf("/upstreams/%d", created.ID), updateBody)
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil || updated.Proxy != "http://127.0.0.1:1/***" {
		t.Fatalf("restored=%#v, err=%v", updated, err)
	}

	w = performJSON(readonly, http.MethodPost, fmt.Sprintf("/upstreams/%d/check", created.ID), "")
	var checked contract.CheckUpstreamResponse
	if err := json.Unmarshal(w.Body.Bytes(), &checked); err != nil {
		t.Fatal(err)
	}
	if checked.Upstream.URL != "http://127.0.0.1:1/***" || checked.Upstream.Proxy != "http://127.0.0.1:1/***" {
		t.Fatalf("checked=%#v", checked.Upstream)
	}
	if checked.Check.Error == nil || *checked.Check.Error != "upstream check failed" || strings.Contains(w.Body.String(), "carol") || strings.Contains(w.Body.String(), "dave") || strings.Contains(w.Body.String(), "secret") {
		t.Fatalf("readonly check leaked operational error: %s", w.Body.String())
	}

	_, writable := upstreamRouterFixtureWithPrincipal(t, 1, true, "http://source-user:source-secret@source.example", "http://proxy-user:proxy-secret@proxy.example:8080")
	w = performJSON(writable, http.MethodGet, "/upstreams", "")
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Items[0].URL != "http://source-user:source-secret@source.example" {
		t.Fatalf("writable url=%q", list.Items[0].URL)
	}
}

func TestWritableUpstreamCheckRetainsOperationalError(t *testing.T) {
	_, router := upstreamRouterFixtureWithPrincipal(t, 1, true, "http://127.0.0.1:1", "")
	recorder := performJSON(router, http.MethodPost, "/upstreams/1/check", "")
	var response contract.CheckUpstreamResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Check.Error == nil || *response.Check.Error == "" || *response.Check.Error == "upstream check failed" {
		t.Fatalf("response=%s", recorder.Body.String())
	}
}

func TestUpstreamCheckExplainsEgressDenialToEveryRole(t *testing.T) {
	// An Upstream URL written with a fake-IP address is refused before any
	// connection, whatever [egress] allow_fake_ip says; the bounded
	// explanation is visible even where raw error text is withheld.
	_, readonly := upstreamRouterFixtureWithPrincipal(t, 1, false, "http://198.18.0.65", "")
	recorder := performJSON(readonly, http.MethodPost, "/upstreams/1/check", "")
	var checked contract.CheckUpstreamResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &checked); err != nil {
		t.Fatal(err)
	}
	want := contract.UpstreamFailure{Code: "egress_fake_ip", Address: "198.18.0.65", Range: "198.18.0.0/15"}
	if checked.Check.Healthy || checked.Check.Failure == nil || *checked.Check.Failure != want ||
		checked.Check.Error == nil || *checked.Check.Error != "upstream check failed" {
		t.Fatalf("check response = %s", recorder.Body.String())
	}
	if checked.Upstream.LastFailure == nil || *checked.Upstream.LastFailure != want {
		t.Fatalf("upstream last_failure = %+v", checked.Upstream.LastFailure)
	}

	recorder = performJSON(readonly, http.MethodGet, "/upstreams", "")
	var list contract.AdminUpstreamListResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Items[0].LastFailure == nil || *list.Items[0].LastFailure != want || list.Items[0].ProxySource != "" {
		t.Fatalf("listed upstream = %+v", list.Items[0])
	}
	if !strings.Contains(recorder.Body.String(), `"proxy_source":""`) || !strings.Contains(recorder.Body.String(), `"last_failure":{"code":"egress_fake_ip"`) {
		t.Fatalf("list JSON lacks the failure contract: %s", recorder.Body.String())
	}
}
