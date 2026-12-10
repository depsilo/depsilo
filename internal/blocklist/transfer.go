package blocklist

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const userAgent = "depsilo-blocklist-sync"

var (
	// errIdleTimeout ends a response body that delivered no byte for the
	// idle timeout. A slow body that keeps delivering never times out.
	errIdleTimeout = errors.New("no data arrived within the idle timeout")
	// errSourceChanged reports a source object that changed between two
	// requests of one transfer: a Range request with If-Range answered 200.
	errSourceChanged = errors.New("the source changed during the transfer")
)

// Error kinds the status API reports, next to the transport codes of
// upstream.ClassifyFailure (egress_*, dns, timeout, tls,
// connection_refused, network).
const (
	kindTimeout       = "timeout"
	kindHTTPStatus    = "http_status"
	kindNetwork       = "network"
	kindMissingLayout = "missing_layout"
	kindInvalidData   = "invalid_data"
	kindStore         = "store"
)

// statusError is an HTTP status the sync cannot use.
type statusError struct {
	path   string
	status int
}

func (e *statusError) Error() string { return fmt.Sprintf("%s answered HTTP %d", e.path, e.status) }

// layoutError is a path of the dataset layout that the source does not serve.
type layoutError struct{ path string }

func (e *layoutError) Error() string { return e.path + " is missing (HTTP 404)" }

// dataError is content that fails the format, order or checksum checks.
type dataError struct{ message string }

func (e *dataError) Error() string { return e.message }

func invalidData(format string, args ...any) error {
	return &dataError{message: fmt.Sprintf(format, args...)}
}

// storeError is a database failure.
type storeError struct{ err error }

func (e *storeError) Error() string { return "store: " + e.err.Error() }
func (e *storeError) Unwrap() error { return e.err }

// errorKind maps a sync failure to its reported kind and, for an HTTP status,
// the status. classify supplies the transport codes; it may be nil.
func errorKind(err error, classify func(error) string) (string, int) {
	var store *storeError
	var data *dataError
	var layout *layoutError
	var status *statusError
	switch {
	case err == nil:
		return "", 0
	case errors.As(err, &store):
		return kindStore, 0
	case errors.As(err, &data):
		return kindInvalidData, 0
	case errors.As(err, &layout):
		return kindMissingLayout, http.StatusNotFound
	case errors.As(err, &status):
		return kindHTTPStatus, status.status
	case errors.Is(err, errIdleTimeout):
		return kindTimeout, 0
	}
	if classify != nil {
		if code := classify(err); code != "" {
			return code, 0
		}
	}
	return kindNetwork, 0
}

// transfer sends the sync's requests to one source and meters the body bytes
// they read.
type transfer struct {
	client *http.Client
	base   string
	idle   time.Duration
	bytes  atomic.Int64
}

// send issues method for path below the source. The response body counts
// its bytes and fails with errIdleTimeout when no byte arrives for t.idle;
// closing it releases the request. Errors carry the path, never the source
// URL, which may hold credentials.
func (t *transfer) send(ctx context.Context, method, path string, header http.Header) (*http.Response, error) {
	requestCtx, cancel := context.WithCancelCause(ctx)
	request, err := http.NewRequestWithContext(requestCtx, method, t.base+"/"+path, nil)
	if err != nil {
		cancel(err)
		return nil, fmt.Errorf("%s %s: %w", method, path, err)
	}
	for key, values := range header {
		request.Header[key] = values
	}
	request.Header.Set("User-Agent", userAgent)
	response, err := t.client.Do(request)
	if err != nil {
		cancel(err)
		var urlErr *url.Error
		if errors.As(err, &urlErr) {
			err = urlErr.Err
		}
		return nil, fmt.Errorf("%s %s: %w", method, path, err)
	}
	response.Body = newIdleBody(requestCtx, response.Body, t.idle, cancel, &t.bytes)
	return response, nil
}

// idleBody is a response body with an idle timeout and a byte meter.
type idleBody struct {
	ctx    context.Context
	body   io.ReadCloser
	idle   time.Duration
	timer  *time.Timer
	cancel context.CancelCauseFunc
	bytes  *atomic.Int64
}

func newIdleBody(ctx context.Context, body io.ReadCloser, idle time.Duration, cancel context.CancelCauseFunc, bytes *atomic.Int64) *idleBody {
	return &idleBody{
		ctx: ctx, body: body, idle: idle, cancel: cancel, bytes: bytes,
		timer: time.AfterFunc(idle, func() { cancel(errIdleTimeout) }),
	}
}

func (b *idleBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	if n > 0 {
		b.bytes.Add(int64(n))
		b.timer.Reset(b.idle)
	}
	if err != nil && err != io.EOF && errors.Is(context.Cause(b.ctx), errIdleTimeout) {
		err = errIdleTimeout
	}
	return n, err
}

func (b *idleBody) Close() error {
	b.timer.Stop()
	err := b.body.Close()
	b.cancel(context.Canceled)
	return err
}

// readBody reads a whole response body of at most limit bytes.
func readBody(response *http.Response, limit int64) ([]byte, error) {
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, invalidData("a response exceeded %d bytes", limit)
	}
	return data, nil
}

// contentRange parses a Content-Range header such as "bytes 0-1023/4096".
// total is -1 when the server writes "*".
func contentRange(header string) (start, last, total int64, err error) {
	spec, ok := strings.CutPrefix(header, "bytes ")
	rangePart, totalPart, found := strings.Cut(spec, "/")
	first, end, dash := strings.Cut(rangePart, "-")
	if !ok || !found || !dash {
		return 0, 0, 0, invalidData("unreadable Content-Range %q", header)
	}
	if start, err = strconv.ParseInt(first, 10, 64); err == nil {
		last, err = strconv.ParseInt(end, 10, 64)
	}
	if err != nil || start < 0 || last < start {
		return 0, 0, 0, invalidData("unreadable Content-Range %q", header)
	}
	total = -1
	if totalPart != "*" {
		if total, err = strconv.ParseInt(totalPart, 10, 64); err != nil || total <= last {
			return 0, 0, 0, invalidData("unreadable Content-Range %q", header)
		}
	}
	return start, last, total, nil
}

// validator returns the If-Range validator of a response: its strong ETag,
// or its Last-Modified date when it has no ETag.
func validator(response *http.Response) string {
	if etag := response.Header.Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
		return etag
	}
	return response.Header.Get("Last-Modified")
}

// lastModified returns the response's Last-Modified time, or the zero time.
func lastModified(response *http.Response) time.Time {
	modified, err := http.ParseTime(response.Header.Get("Last-Modified"))
	if err != nil {
		return time.Time{}
	}
	return modified.UTC()
}

// sanitizeURL removes credentials, query and fragment from a source URL, for
// logs and the status API.
func sanitizeURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	parsed.User, parsed.RawQuery, parsed.Fragment, parsed.ForceQuery = nil, "", "", false
	return parsed.String()
}

// transientError reports a failure that a retry of the same request may
// cure: a transport failure, a timeout, 408, 429 or a 5xx status.
func transientError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, errSourceChanged) {
		return false
	}
	var data *dataError
	var layout *layoutError
	var status *statusError
	switch {
	case errors.As(err, &data), errors.As(err, &layout):
		return false
	case errors.As(err, &status):
		return status.status == http.StatusRequestTimeout || status.status == http.StatusTooManyRequests || status.status >= 500
	}
	return true
}

// timeoutError reports a header or idle timeout, which a smaller range may
// cure behind a proxy that buffers whole responses.
func timeoutError(err error) bool {
	if errors.Is(err, errIdleTimeout) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var timeout interface{ Timeout() bool }
	return errors.As(err, &timeout) && timeout.Timeout()
}

// rangedReader reads [pos, end) of one object with sequential Range requests
// that carry If-Range, so every byte comes from one version of the object;
// a 200 answer ends it with errSourceChanged. The range size adapts: a header
// or idle timeout halves it down to minChunk, and four good ranges in a row
// restore maxChunk. No request asks for more than one range, so a buffering
// proxy or a slow link keeps making progress. Transient failures are retried
// from the current position, three times without progress at most.
type rangedReader struct {
	ctx       context.Context
	t         *transfer
	path      string
	validator string
	pos, end  int64

	chunk, minChunk, maxChunk int64
	good, failures            int
	lastErr                   error
	body                      io.ReadCloser
	bodyEnd                   int64
	backoff                   func(attempt int) time.Duration
}

const rangeAttempts = 3

func newRangedReader(ctx context.Context, t *transfer, path, validator string, pos, end, minChunk, maxChunk int64) *rangedReader {
	return &rangedReader{
		ctx: ctx, t: t, path: path, validator: validator, pos: pos, end: end,
		chunk: maxChunk, minChunk: minChunk, maxChunk: maxChunk,
		backoff: func(attempt int) time.Duration { return time.Duration(1<<(2*(attempt-1))) * time.Second },
	}
}

func (r *rangedReader) Read(p []byte) (int, error) {
	for {
		if r.pos >= r.end {
			r.closeBody()
			return 0, io.EOF
		}
		if r.body == nil {
			if r.lastErr != nil {
				err := r.lastErr
				r.lastErr = nil
				if err = r.retry(err); err != nil {
					return 0, err
				}
			}
			if err := r.open(); err != nil {
				r.lastErr = err
				continue
			}
		}
		if remaining := r.bodyEnd - r.pos; int64(len(p)) > remaining {
			p = p[:remaining]
		}
		n, err := r.body.Read(p)
		r.pos += int64(n)
		if n > 0 {
			r.failures = 0
		}
		if r.pos >= r.bodyEnd {
			r.closeBody()
			r.good++
			if r.good >= 4 {
				r.chunk = r.maxChunk
			}
		} else if err != nil {
			r.closeBody()
			if err == io.EOF {
				err = io.ErrUnexpectedEOF
			}
			r.lastErr = err
		}
		if n > 0 {
			return n, nil
		}
	}
}

// retry decides whether a failed range is tried again, after shrinking the
// range for a timeout or waiting for any other transient failure.
func (r *rangedReader) retry(err error) error {
	if ctxErr := r.ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if !transientError(err) {
		return err
	}
	r.good = 0
	if timeoutError(err) && r.chunk > r.minChunk {
		r.chunk = max(r.chunk/2, r.minChunk)
		return nil
	}
	r.failures++
	if r.failures >= rangeAttempts {
		return err
	}
	return sleepContext(r.ctx, r.backoff(r.failures))
}

func (r *rangedReader) open() error {
	last := min(r.pos+r.chunk, r.end) - 1
	header := http.Header{}
	header.Set("Range", fmt.Sprintf("bytes=%d-%d", r.pos, last))
	if r.validator != "" {
		header.Set("If-Range", r.validator)
	}
	response, err := r.t.send(r.ctx, http.MethodGet, r.path, header)
	if err != nil {
		return err
	}
	switch response.StatusCode {
	case http.StatusPartialContent:
		start, end, _, err := contentRange(response.Header.Get("Content-Range"))
		if err != nil || start != r.pos {
			response.Body.Close()
			return invalidData("%s answered range %q for bytes from %d", r.path, response.Header.Get("Content-Range"), r.pos)
		}
		r.body, r.bodyEnd = response.Body, min(end+1, r.end)
		return nil
	case http.StatusOK, http.StatusRequestedRangeNotSatisfiable:
		response.Body.Close()
		return errSourceChanged
	case http.StatusNotFound:
		response.Body.Close()
		return &layoutError{path: r.path}
	default:
		response.Body.Close()
		return &statusError{path: r.path, status: response.StatusCode}
	}
}

func (r *rangedReader) closeBody() {
	if r.body != nil {
		_ = r.body.Close()
		r.body = nil
	}
}

// Close releases an open range.
func (r *rangedReader) Close() error {
	r.closeBody()
	return nil
}
