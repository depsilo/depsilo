package middleware

import (
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

// Logger writes one line per request. The access log in the database already
// records every request for Admin, so an ordinary answer is logged at debug
// level and the process log does not grow with traffic; a server error is
// logged as a warning so it stays visible at the default level.
func Logger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		path := redactedRequestPath(c.Request.URL.Path)

		c.Next()

		status := c.Writer.Status()
		level := zapcore.DebugLevel
		if status >= 500 {
			level = zapcore.WarnLevel
		}
		if entry := zap.L().Check(level, "request"); entry != nil {
			entry.Write(
				zap.String("method", c.Request.Method),
				zap.String("path", path),
				zap.Int("status", status),
				zap.Duration("latency", time.Since(start)),
				zap.String("client_ip", c.ClientIP()),
				zap.Int("body_size", c.Writer.Size()),
			)
		}
	}
}
