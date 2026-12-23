package adapter

import (
	"net/url"

	"github.com/gin-gonic/gin"

	"depsilo/internal/requestorigin"
)

// BaseURL returns the address the client used for this service, without the
// ecosystem route. For a request under a project address it includes
// /p/<slug>, so the downloads that a rewritten document links to are
// attributed to that project too.
func BaseURL(c *gin.Context) string {
	return requestorigin.Scheme(c.Request) + "://" + c.Request.Host + ProjectPath(c)
}

// ProjectPath returns /p/<slug> for a request under a project address and ""
// for any other. The project middleware takes it off the request URL, so a
// redirect has to put it back.
func ProjectPath(c *gin.Context) string {
	if slug := c.Param("slug"); slug != "" {
		return "/p/" + url.PathEscape(slug)
	}
	return ""
}
