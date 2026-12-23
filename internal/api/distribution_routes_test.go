package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDisabledDistributionRoutesNameTheSettingThatEnablesThem(t *testing.T) {
	router, jwtToken, _ := newReadAuthRouter(t) // has no distribution store
	id := strings.Repeat("a", 64)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/sets"}, {http.MethodGet, "/sets/" + id}, {http.MethodGet, "/active"},
		{http.MethodPost, "/sets/" + id + "/activate"}, {http.MethodDelete, "/active/python"},
		{http.MethodPost, "/sets"}, {http.MethodPut, "/sets/" + id + "/objects/" + id},
		{http.MethodPost, "/sets/" + id + "/verify"}, {http.MethodDelete, "/sets/" + id},
		{http.MethodPost, "/prune"},
		{http.MethodGet, "/sets/" + id + "/bundle"}, {http.MethodPost, "/import"},
	} {
		t.Run(route.method+route.path, func(t *testing.T) {
			request := httptest.NewRequest(route.method, "/api/v1/admin/distribution"+route.path, nil)
			request.Header.Set("Authorization", "Bearer "+jwtToken)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != http.StatusServiceUnavailable {
				t.Fatalf("status=%d want=503 body=%s", response.Code, response.Body)
			}
			if !strings.Contains(response.Body.String(), "DISTRIBUTION_DISABLED") ||
				!strings.Contains(response.Body.String(), "set [distribution] enabled = true in config.toml") {
				t.Fatalf("missing disabled state or the setting that enables it: %s", response.Body)
			}
		})
	}
}
