package huggingface

import (
	"bufio"
	"errors"
	"net"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

// maxHeldBody bounds the error body a pass keeps for replay.
const maxHeldBody = 1 << 20

// localFailureKey marks, on the gin context, that the answer of the current
// pass is one Depsilo wrote itself because no upstream answered.
const localFailureKey = "depsilo.huggingface.local_failure"

// failLocal writes an answer Depsilo produces when no upstream answered, as
// opposed to an upstream's own answer, so credential routing can tell them
// apart.
func failLocal(c *gin.Context, status int, message string) {
	c.Set(localFailureKey, true)
	c.String(status, message)
}

// deferredWriter lets one pass of a credentialed request decide, at its first
// body write, header flush or end, whether its answer reaches the client.
// A committed answer streams through unbuffered; a held one keeps its status,
// headers and at most maxHeldBody bytes of body for a later replay.
type deferredWriter struct {
	underlying gin.ResponseWriter
	c          *gin.Context
	commits    func(status int, localFailure bool) bool

	header  http.Header
	status  int
	decided bool
	commit  bool
	held    []byte
	size    int
}

var _ gin.ResponseWriter = (*deferredWriter)(nil)

func newDeferredWriter(c *gin.Context, commits func(status int, localFailure bool) bool) *deferredWriter {
	c.Set(localFailureKey, false)
	return &deferredWriter{
		underlying: c.Writer,
		c:          c,
		commits:    commits,
		header:     make(http.Header),
		status:     http.StatusOK,
		size:       -1,
	}
}

func (w *deferredWriter) decide() {
	if w.decided {
		return
	}
	w.decided = true
	w.commit = w.commits(w.status, w.c.GetBool(localFailureKey))
	if !w.commit {
		return
	}
	target := w.underlying.Header()
	for name := range target {
		delete(target, name)
	}
	for name, values := range w.header {
		target[name] = append([]string(nil), values...)
	}
	w.underlying.WriteHeader(w.status)
}

// finish decides a pass that wrote no body, such as a HEAD answer, and
// reports whether its answer was committed to the client.
func (w *deferredWriter) finish() bool {
	w.decide()
	if w.commit {
		w.underlying.WriteHeaderNow()
	}
	return w.commit
}

// heldAnswer is what a pass that was not committed answered.
func (w *deferredWriter) heldAnswer() *heldResponse {
	return &heldResponse{status: w.status, header: w.header.Clone(), body: append([]byte(nil), w.held...)}
}

func (w *deferredWriter) Header() http.Header {
	if w.decided && w.commit {
		return w.underlying.Header()
	}
	return w.header
}

func (w *deferredWriter) WriteHeader(code int) {
	if w.decided {
		if w.commit {
			w.underlying.WriteHeader(code)
		}
		return
	}
	if code > 0 {
		w.status = code
	}
}

func (w *deferredWriter) WriteHeaderNow() {
	w.decide()
	if w.commit {
		w.underlying.WriteHeaderNow()
	}
}

func (w *deferredWriter) Write(data []byte) (int, error) {
	w.decide()
	if w.commit {
		return w.underlying.Write(data)
	}
	if room := maxHeldBody - len(w.held); room > 0 {
		w.held = append(w.held, data[:min(room, len(data))]...)
	}
	w.size = max(w.size, 0) + len(data)
	return len(data), nil
}

func (w *deferredWriter) WriteString(data string) (int, error) {
	return w.Write([]byte(data))
}

func (w *deferredWriter) Flush() {
	w.decide()
	if w.commit {
		w.underlying.Flush()
	}
}

func (w *deferredWriter) Status() int {
	if w.decided && w.commit {
		return w.underlying.Status()
	}
	return w.status
}

func (w *deferredWriter) Size() int {
	if w.decided && w.commit {
		return w.underlying.Size()
	}
	return w.size
}

func (w *deferredWriter) Written() bool {
	if w.decided && w.commit {
		return w.underlying.Written()
	}
	return w.decided
}

func (w *deferredWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return nil, nil, errors.New("a Hugging Face pass cannot hijack the connection")
}

//lint:ignore SA1019 gin.ResponseWriter still requires CloseNotifier.
func (w *deferredWriter) CloseNotify() <-chan bool {
	return w.underlying.CloseNotify()
}

func (w *deferredWriter) Pusher() http.Pusher { return nil }

// heldResponse is an answer kept back from the client, replayed when no
// trusted upstream can answer instead.
type heldResponse struct {
	status int
	header http.Header
	body   []byte
}

func (held *heldResponse) replay(c *gin.Context, message string) {
	copyHTTPHeaders(c.Writer.Header(), held.header)
	c.Header("Content-Length", strconv.Itoa(len(held.body)))
	c.Header("X-Error-Message", message)
	c.Status(held.status)
	if c.Request.Method != http.MethodHead {
		_, _ = c.Writer.Write(held.body)
	}
}
