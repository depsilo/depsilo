package pypi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestPackageRedirectStaysUnderTheRequestedAddress(t *testing.T) {
	h := &Handler{pathPrefix: "/pypi"}
	router := gin.New()
	router.GET("/pypi/simple/:package", h.handlePackageRedirect)
	router.GET("/p/:slug/pypi/simple/:package", func(c *gin.Context) {
		// The project middleware takes the prefix off the request URL.
		c.Request.URL.Path = strings.TrimPrefix(c.Request.URL.Path, "/p/team")
	}, h.handlePackageRedirect)
	for path, want := range map[string]string{
		"/pypi/simple/demo":             "/pypi/simple/demo/",
		"/p/team/pypi/simple/demo":      "/p/team/pypi/simple/demo/",
		"/pypi/simple/https:evil.test":  "/pypi/simple/https:evil.test/",
		"/pypi/simple/demo%3Fnext=evil": "/pypi/simple/demo%3Fnext=evil/",
	} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if got := response.Header().Get("Location"); response.Code != http.StatusMovedPermanently || got != want {
			t.Errorf("GET %s = %d %q, want %q", path, response.Code, got, want)
		}
	}
}
