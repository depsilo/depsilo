package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"
)

// The process log must not grow with traffic: the access log already records
// every request. An ordinary answer is a debug line, a server error a warning.
func TestLoggerKeepsOrdinaryRequestsOutOfTheDefaultLog(t *testing.T) {
	gin.SetMode(gin.TestMode)
	core, logs := observer.New(zapcore.DebugLevel)
	restore := zap.ReplaceGlobals(zap.New(core))
	defer restore()

	router := gin.New()
	router.Use(Logger())
	router.GET("/ok", func(c *gin.Context) { c.Status(http.StatusOK) })
	router.GET("/missing", func(c *gin.Context) { c.Status(http.StatusNotFound) })
	router.GET("/broken", func(c *gin.Context) { c.Status(http.StatusBadGateway) })
	for _, path := range []string{"/ok", "/missing", "/broken"} {
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
	}

	want := map[string]zapcore.Level{"/ok": zapcore.DebugLevel, "/missing": zapcore.DebugLevel, "/broken": zapcore.WarnLevel}
	entries := logs.FilterMessage("request").All()
	if len(entries) != len(want) {
		t.Fatalf("logged %d request lines, want %d", len(entries), len(want))
	}
	for _, entry := range entries {
		path := entry.ContextMap()["path"]
		if level, ok := want[path.(string)]; !ok || entry.Level != level {
			t.Errorf("%v logged at %v, want %v", path, entry.Level, level)
		}
	}
}
