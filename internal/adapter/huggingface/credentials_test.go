package huggingface

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

// hubOrigin is a test origin that answers by whether a request carries the
// client's token, and records the Authorization of every request.
type hubOrigin struct {
	*httptest.Server
	mu             sync.Mutex
	authorizations []string
	paths          []string
}

func newHubOrigin(t *testing.T, answer func(w http.ResponseWriter, r *http.Request)) *hubOrigin {
	t.Helper()
	origin := &hubOrigin{}
	origin.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin.mu.Lock()
		origin.authorizations = append(origin.authorizations, r.Header.Get("Authorization"))
		origin.paths = append(origin.paths, r.URL.Path)
		origin.mu.Unlock()
		answer(w, r)
	}))
	t.Cleanup(origin.Close)
	return origin
}

func (origin *hubOrigin) seen() []string {
	origin.mu.Lock()
	defer origin.mu.Unlock()
	return append([]string(nil), origin.authorizations...)
}

func (origin *hubOrigin) sawToken() bool {
	for _, authorization := range origin.seen() {
		if authorization != "" {
			return true
		}
	}
	return false
}

// credentialFixture is a Hugging Face group of an untrusted mirror and a
// trusted official Hub, as the built-ins are.
type credentialFixture struct {
	router   http.Handler
	handler  *Handler
	pool     *upstream.Pool
	database *gorm.DB
}

func newCredentialFixture(t *testing.T, mirrorURL, officialURL string, scope ...*adapter.RequestScope) credentialFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "huggingface.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	// Close the database before its temporary directory is removed: an open
	// connection can still create journal files there while the directory is
	// being deleted, which fails the cleanup.
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "cache"))
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = manager.Close(ctx)
	})
	pool, err := upstream.NewPoolFromRecords([]db.UpstreamRecord{
		{ID: 1, AdapterType: "huggingface", Name: "hf-mirror", URL: mirrorURL, Priority: 10, ProbeMode: "passive", Healthy: true, SuccessRate: 1},
		{ID: 2, AdapterType: "huggingface", Name: "official", URL: officialURL, Priority: 10, ProbeMode: "passive", Healthy: true, SuccessRate: 1, ForwardCredentials: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: 5 * time.Minute}, database)
	router := gin.New()
	handler.Register(router.Group("/huggingface"))
	var served http.Handler = router
	if len(scope) > 0 {
		served = scope[0].Wrap(router)
	}
	return credentialFixture{router: served, handler: handler, pool: pool, database: database}
}

func (fixture credentialFixture) get(path, token string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	fixture.router.ServeHTTP(recorder, request)
	return recorder
}

func (fixture credentialFixture) member(name string) *upstream.Upstream {
	for _, member := range fixture.pool.Snapshot() {
		if member.Name == name {
			return member
		}
	}
	panic(name)
}

func publicAnswer(body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}
}

// gatedAnswer refuses an anonymous request as the Hub refuses a gated
// repository, and serves one with the token.
func gatedAnswer(body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer hf_user" {
			w.Header().Set("X-Error-Code", "GatedRepo")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, "gated")
			return
		}
		_, _ = io.WriteString(w, body)
	}
}

func waitForRows(t *testing.T, database *gorm.DB, want int64) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		var rows int64
		if err := database.Model(&db.CacheEntry{}).Count(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if rows == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("cache rows = %d, want %d", rows, want)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestATokenRequestForAPublicRepositoryIsServedFromTheSharedCache(t *testing.T) {
	mirror := newHubOrigin(t, publicAnswer(`{"source":"mirror"}`))
	official := newHubOrigin(t, publicAnswer(`{"source":"official"}`))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)

	first := fixture.get("/huggingface/api/models/acme/public", "hf_user")
	// Visibility is unknown, so the trusted official Hub is asked first
	// while it is healthy: a private repository name stays on it.
	if first.Code != http.StatusOK || first.Body.String() != `{"source":"official"}` {
		t.Fatalf("token request = %d %q", first.Code, first.Body.String())
	}
	waitForRows(t, fixture.database, 1)
	anonymous := fixture.get("/huggingface/api/models/acme/public", "")
	if anonymous.Code != http.StatusOK || anonymous.Body.String() != `{"source":"official"}` {
		t.Fatalf("anonymous request = %d %q", anonymous.Code, anonymous.Body.String())
	}
	if len(official.seen()) != 1 || official.sawToken() {
		t.Fatalf("official requests = %q, want one anonymous request", official.seen())
	}
	if len(mirror.seen()) != 0 {
		t.Fatalf("mirror requests = %q, want none", mirror.seen())
	}
	// Once the repository is known to be public, the normal order applies.
	if got := fixture.handler.visibility.get("acme/public"); got != visibilityPublic {
		t.Fatalf("visibility = %d, want public", got)
	}
}

func TestAGatedRepositoryIsRetriedWithTheTokenAtTheTrustedHubOnly(t *testing.T) {
	mirror := newHubOrigin(t, gatedAnswer("mirror body"))
	official := newHubOrigin(t, gatedAnswer(`{"gated":"official"}`))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)

	for range 2 {
		response := fixture.get("/huggingface/api/models/acme/gated", "hf_user")
		if response.Code != http.StatusOK || response.Body.String() != `{"gated":"official"}` {
			t.Fatalf("gated request = %d %q", response.Code, response.Body.String())
		}
	}
	// One anonymous try, then the token; the memo skips the anonymous try
	// for the second request.
	if got := official.seen(); len(got) != 3 || got[0] != "" || got[1] != "Bearer hf_user" || got[2] != "Bearer hf_user" {
		t.Fatalf("official Authorization = %q", got)
	}
	if mirror.sawToken() {
		t.Fatal("the mirror received the client's token")
	}
	// A gated answer is never stored.
	var rows int64
	if err := fixture.database.Model(&db.CacheEntry{}).Count(&rows).Error; err != nil || rows != 0 {
		t.Fatalf("cache rows = %d, %v; want none", rows, err)
	}
}

func TestATooManyRequestsAnswerIsRetriedWithTheTokenWithoutAMemo(t *testing.T) {
	official := newHubOrigin(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			w.Header().Set("RateLimit", `"api";r=0;t=120`)
			w.Header().Set("RateLimit-Policy", `"api";q=500;w=300`)
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = io.WriteString(w, "with token")
	})
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	for range 2 {
		response := fixture.get("/huggingface/api/models/acme/busy", "hf_user")
		if response.Code != http.StatusOK || response.Body.String() != "with token" {
			t.Fatalf("rate-limited request = %d %q", response.Code, response.Body.String())
		}
	}
	if got := official.seen(); len(got) != 4 {
		t.Fatalf("official requests = %q, want an anonymous try before each token request", got)
	}
	if got := fixture.handler.visibility.get("acme/busy"); got != visibilityUnknown {
		t.Fatalf("a 429 was memoized as %d", got)
	}
}

func TestRateLimitHeadersReachTheClient(t *testing.T) {
	official := newHubOrigin(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("RateLimit", `"resolvers";r=0;t=89`)
		w.Header().Set("RateLimit-Policy", `"fixed window";"resolvers";q=3000;w=300`)
		w.Header().Set("Retry-After", "89")
		w.WriteHeader(http.StatusTooManyRequests)
	})
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	response := fixture.get("/huggingface/api/models/acme/limited", "hf_user")
	if response.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d", response.Code)
	}
	for _, name := range []string{"RateLimit", "RateLimit-Policy", "Retry-After"} {
		if response.Header().Get(name) == "" {
			t.Errorf("%s did not reach the client: %v", name, response.Header())
		}
	}
}

func TestWithTheHubDownPublicFilesComeThroughTheMirrorAndGatedOnesAreExplained(t *testing.T) {
	mirror := newHubOrigin(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "gated") {
			gatedAnswer("never")(w, r)
			return
		}
		publicAnswer(`{"source":"mirror"}`)(w, r)
	})
	official := newHubOrigin(t, publicAnswer("unreachable"))
	official.Close()
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	// The official Hub has failed: it leaves selection.
	fixture.member("official").Report(time.Millisecond, false)

	public := fixture.get("/huggingface/api/models/acme/public", "hf_user")
	if public.Code != http.StatusOK || public.Body.String() != `{"source":"mirror"}` {
		t.Fatalf("public request with the Hub down = %d %q", public.Code, public.Body.String())
	}
	gated := fixture.get("/huggingface/api/models/acme/gated", "hf_user")
	if gated.Code != http.StatusUnauthorized || gated.Body.String() != "gated" {
		t.Fatalf("gated request with the Hub down = %d %q, want the anonymous 401 replayed", gated.Code, gated.Body.String())
	}
	if message := gated.Header().Get("X-Error-Message"); !strings.Contains(message, "huggingface.co") {
		t.Fatalf("X-Error-Message = %q", message)
	}
	if mirror.sawToken() {
		t.Fatal("the mirror received the client's token")
	}
}

func TestACredentialQueryGoesOnlyToTheTrustedHub(t *testing.T) {
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	official := newHubOrigin(t, publicAnswer("official"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	response := fixture.get("/huggingface/api/models/acme/private?token=hf_user", "")
	if response.Code != http.StatusOK || response.Body.String() != "official" {
		t.Fatalf("credential query = %d %q", response.Code, response.Body.String())
	}
	if len(mirror.seen()) != 0 {
		t.Fatal("a credential query reached the mirror")
	}

	// With no trusted member, the request is refused with an explanation.
	fixture.member("official").Report(time.Millisecond, false)
	official.Close()
	refused := fixture.get("/huggingface/api/models/acme/private?token=hf_user", "")
	if refused.Code != http.StatusServiceUnavailable || !strings.Contains(refused.Header().Get("X-Error-Message"), "huggingface.co") {
		t.Fatalf("credential query without a trusted member = %d %v", refused.Code, refused.Header())
	}
	if len(mirror.seen()) != 0 {
		t.Fatal("a credential query reached the mirror")
	}
}

type blockingChecker struct{ calls atomic.Int32 }

func (checker *blockingChecker) Check(context.Context, string, string, string, string) adapter.QuarantineDecision {
	checker.calls.Add(1)
	return adapter.QuarantineDecision{Code: "QUARANTINED", Reason: "too new"}
}

func TestAQuarantineBlockIsAnsweredOnceAndNeverRetriedWithTheToken(t *testing.T) {
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	official := newHubOrigin(t, publicAnswer("official"))
	checker := &blockingChecker{}
	fixture := newCredentialFixture(t, mirror.URL, official.URL, adapter.NewRequestScope(nil, nil, checker, nil))
	response := fixture.get("/huggingface/acme/model/resolve/0123456789abcdef0123456789abcdef01234567/model.bin", "hf_user")
	if response.Code != http.StatusUnavailableForLegalReasons {
		t.Fatalf("blocked request = %d %q", response.Code, response.Body.String())
	}
	if checker.calls.Load() != 1 || len(mirror.seen())+len(official.seen()) != 0 {
		t.Fatalf("checker calls = %d, origin requests = %d; want one check and no request", checker.calls.Load(), len(mirror.seen())+len(official.seen()))
	}
}

func TestAFileTooLargeForTheShareStreamsWithoutBeingStored(t *testing.T) {
	const commit = "0123456789abcdef0123456789abcdef01234567"
	official := newHubOrigin(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Repo-Commit", commit)
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = io.WriteString(w, "large weights")
	})
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	fixture.member("hf-mirror").Report(time.Millisecond, false)
	fixture.handler.SetCacheObjectGuard(func(size int64) bool { return size < 5 })
	response := fixture.get("/huggingface/acme/model/resolve/"+commit+"/weights.bin", "")
	if response.Code != http.StatusOK || response.Body.String() != "large weights" {
		t.Fatalf("oversize file = %d %q", response.Code, response.Body.String())
	}
	time.Sleep(50 * time.Millisecond)
	var rows int64
	if err := fixture.database.Model(&db.CacheEntry{}).Count(&rows).Error; err != nil || rows != 0 {
		t.Fatalf("cache rows = %d, %v; want the oversize file unstored", rows, err)
	}
}

func TestEveryCredentialedRequestWritesOneAccessLogRow(t *testing.T) {
	mirror := newHubOrigin(t, gatedAnswer("mirror"))
	official := newHubOrigin(t, gatedAnswer("official"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	if response := fixture.get("/huggingface/api/models/acme/gated", "hf_user"); response.Code != http.StatusOK {
		t.Fatalf("gated request = %d", response.Code)
	}
	var rows []db.AccessLog
	if err := fixture.database.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].StatusCode != http.StatusOK || rows[0].Upstream != "official" {
		t.Fatalf("access rows = %+v, want one 200 row from official", rows)
	}
}

// flushRecorder reports whether bytes reached the client before the
// handler finished.
type flushRecorder struct {
	*httptest.ResponseRecorder
	firstWrite chan struct{}
	once       sync.Once
}

func (recorder *flushRecorder) Write(data []byte) (int, error) {
	recorder.once.Do(func() { close(recorder.firstWrite) })
	return recorder.ResponseRecorder.Write(data)
}

func TestTheDeferredWriterStreamsACommittedAnswer(t *testing.T) {
	release := make(chan struct{})
	official := newHubOrigin(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "first part;")
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, "second part")
	})
	mirror := newHubOrigin(t, publicAnswer("mirror"))
	fixture := newCredentialFixture(t, mirror.URL, official.URL)
	recorder := &flushRecorder{ResponseRecorder: httptest.NewRecorder(), firstWrite: make(chan struct{})}
	request := httptest.NewRequest(http.MethodGet, "/huggingface/api/models/acme/stream?blobs=maybe", nil)
	request.Header.Set("Authorization", "Bearer hf_user")
	done := make(chan struct{})
	go func() {
		fixture.router.ServeHTTP(recorder, request)
		close(done)
	}()
	select {
	case <-recorder.firstWrite:
	case <-time.After(2 * time.Second):
		close(release)
		t.Fatal("a committed answer was buffered instead of streamed")
	}
	close(release)
	<-done
	if recorder.Body.String() != "first part;second part" {
		t.Fatalf("body = %q", recorder.Body.String())
	}
}

func TestResolverSendsCredentialsOnlyToTrustedUpstreams(t *testing.T) {
	var got []string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Header.Get("Authorization"))
		_, _ = io.WriteString(w, "ok")
	}))
	t.Cleanup(origin.Close)
	pool, err := upstream.NewPoolFromRecords([]db.UpstreamRecord{
		{ID: 1, AdapterType: "huggingface", Name: "mirror", URL: origin.URL, Priority: 1, ProbeMode: "passive", Healthy: true, SuccessRate: 1},
		{ID: 2, AdapterType: "huggingface", Name: "hub", URL: origin.URL, Priority: 1, ProbeMode: "passive", Healthy: true, SuccessRate: 1, ForwardCredentials: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	mirror, hub := pool.Snapshot()[0], pool.Snapshot()[1]
	request := httptest.NewRequest(http.MethodGet, "/api/models/acme/model", nil)
	request.Header.Set("Authorization", "Bearer hf_private")
	for _, selected := range []*upstream.Upstream{mirror, hub} {
		result, err := newResolver().resolve(context.Background(), selected, request, "/api/models/acme/model", false)
		if err != nil {
			t.Fatal(err)
		}
		_ = result.Body.Close()
	}
	if len(got) != 2 || got[0] != "" || got[1] != "Bearer hf_private" {
		t.Fatalf("Authorization seen = %q, want none at the mirror and the token at the hub", got)
	}
	if _, err := newResolver().resolve(context.Background(), mirror, request, "/api/models/acme/model?token=hf_private", false); !errors.Is(err, errUntrustedCredentialQuery) {
		t.Fatalf("credential query to an untrusted upstream = %v", err)
	}
	if len(got) != 2 {
		t.Fatal("a credential query reached the untrusted upstream")
	}
}
