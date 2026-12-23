package adapter

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
)

// upstreamPathCharacters corrects what net/url escapes in a path: it leaves
// ";" as it is, and escapes characters that a path may hold.
var upstreamPathCharacters = strings.NewReplacer(";", "%3B",
	"%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*", "%5B", "[", "%5D", "]")

// UpstreamPath escapes the path an adapter read from a request for the fetch
// from an Upstream, so that the Upstream reads the same path. Without it a
// path with "%2569" passes policy as "%69" and is fetched as "i", and one with
// "%3F" ends at a query. A ";" would begin a parameter that Java servers cut
// from the path. At most one leading slash is implied: a path that
// begins with two is not a valid origin path, and the fetch refuses it.
//
// Characters a path may hold unescaped stay as they are, such as the "!" of
// Go module paths.
func UpstreamPath(path string) string {
	return upstreamPathCharacters.Replace((&url.URL{Path: "/" + strings.TrimPrefix(path, "/")}).EscapedPath())
}

// RefuseUnidentified answers a request for a package whose address does not
// name it as the protocol does, so that no policy can decide on it. The
// message completes the sentence with the address form that does.
func RefuseUnidentified(c *gin.Context, ecosystem, instead string) {
	LogPolicyBlock(c.Request.Context(), ecosystem, "", "", http.StatusForbidden, c.ClientIP())
	c.JSON(http.StatusForbidden, gin.H{
		"code": "PACKAGE_UNIDENTIFIED",
		"message": "this address does not name the package it delivers, so package policy cannot be applied; " +
			"download it from " + instead,
	})
}

// RequestPath returns the path of a request below its ecosystem's route,
// without the slashes before it. A client whose repository URL ends in a slash
// may send two, and every reader of the path must see the same one.
func RequestPath(c *gin.Context) string {
	return strings.TrimLeft(c.Param("path"), "/")
}
