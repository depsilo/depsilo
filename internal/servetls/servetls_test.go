package servetls

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

// authority issues test certificates.
type authority struct {
	certificate *x509.Certificate
	key         *ecdsa.PrivateKey
}

func newAuthority(t *testing.T) *authority {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Test root"},
		NotBefore: time.Now().Add(-1000 * time.Hour), NotAfter: time.Now().Add(100000 * time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return &authority{certificate: certificate, key: key}
}

type leafOptions struct {
	name                string
	notBefore, notAfter time.Time
	extensions          []pkix.Extension
}

func (a *authority) issue(t *testing.T, options leafOptions) (certificate, key []byte) {
	t.Helper()
	leafKey, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if options.notAfter.IsZero() {
		options.notBefore, options.notAfter = time.Now().Add(-time.Hour), time.Now().Add(90*24*time.Hour)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		// The issuer's URL is in certificates of private roots as well.
		IssuingCertificateURL: []string{"http://ca.example/ca.crt"},
		NotBefore:             options.notBefore, NotAfter: options.notAfter,
		ExtraExtensions: options.extensions,
	}
	if options.name != "" {
		template.DNSNames = []string{options.name}
	}
	der, err := x509.CreateCertificate(rand.Reader, template, a.certificate, leafKey.Public(), a.key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(leafKey)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
}

func testFiles(t *testing.T) Files {
	t.Helper()
	directory := t.TempDir()
	return Files{Certificate: filepath.Join(directory, "fullchain.pem"), Key: filepath.Join(directory, "privkey.pem"), Optional: true}
}

func write(t *testing.T, files Files, certificate, key []byte) {
	t.Helper()
	for path, content := range map[string][]byte{files.Certificate: certificate, files.Key: key} {
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// serve runs an http.Server behind a Listener, as the service does. The
// handler answers "<scheme> <protocol> <length of the body it read>".
func serve(t *testing.T, certificate *Certificate, timeout time.Duration) (address string, server *http.Server) {
	t.Helper()
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server = &http.Server{
		TLSConfig:         certificate.TLSConfig(),
		ReadHeaderTimeout: timeout,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
			scheme := "http"
			if request.TLS != nil {
				scheme = "https"
			}
			length, _ := io.Copy(io.Discard, request.Body)
			_, _ = fmt.Fprintf(w, "%s %s %d", scheme, request.Proto, length)
		}),
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = server.Serve(NewListener(inner, certificate, server.TLSConfig, timeout))
	}()
	t.Cleanup(func() {
		_ = server.Close()
		<-done
	})
	return inner.Addr().String(), server
}

// request asks url, whose host name resolves to address.
func request(t *testing.T, address, url string, roots *x509.CertPool, http2 bool, body []byte) (string, error) {
	t.Helper()
	transport := &http.Transport{
		TLSClientConfig:   &tls.Config{RootCAs: roots},
		ForceAttemptHTTP2: http2,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, address)
		},
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 10 * time.Second}
	response, err := client.Post(url, "application/octet-stream", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	answer, err := io.ReadAll(response.Body)
	return string(answer), err
}

func TestOnePortServesPlainHTTPAndHTTPS(t *testing.T) {
	issuer, files := newAuthority(t), testFiles(t)
	certificate, key := issuer.issue(t, leafOptions{name: "depsilo.example"})
	write(t, files, certificate, key)
	address, _ := serve(t, NewCertificate(files), 5*time.Second)
	roots := x509.NewCertPool()
	roots.AddCert(issuer.certificate)
	body := bytes.Repeat([]byte("x"), 3<<20)

	for _, tt := range []struct {
		name, url, want string
		http2           bool
	}{
		{name: "plain HTTP", url: "http://depsilo.example/", want: "http HTTP/1.1 3145728"},
		{name: "HTTPS", url: "https://depsilo.example/", want: "https HTTP/1.1 3145728"},
		{name: "HTTPS over HTTP/2", url: "https://depsilo.example/", want: "https HTTP/2.0 3145728", http2: true},
	} {
		if got, err := request(t, address, tt.url, roots, tt.http2, body); err != nil || got != tt.want {
			t.Errorf("%s: answer = %q, %v, want %q", tt.name, got, err, tt.want)
		}
	}
}

// Without a certificate a TLS handshake gets the HTTP server's plain-text
// answer, which tells Docker that an insecure registry speaks HTTP. Files that
// appear later turn HTTPS on, and a renewal replaces the certificate, both
// without a restart.
func TestHTTPSFollowsTheFilesWhileTheServiceRuns(t *testing.T) {
	issuer, files := newAuthority(t), testFiles(t)
	source := NewCertificate(files)
	address, _ := serve(t, source, 5*time.Second)
	roots := x509.NewCertPool()
	roots.AddCert(issuer.certificate)

	if status := source.Status(); status.Active || status.Problem != ProblemNone {
		t.Fatalf("status without files = %+v, want HTTPS off without a problem", status)
	}
	if _, err := request(t, address, "https://one.example/", roots, false, nil); err == nil || !strings.Contains(err.Error(), "server gave HTTP response to HTTPS client") {
		t.Fatalf("HTTPS without a certificate: %v, want an HTTP answer", err)
	}

	for _, name := range []string{"one.example", "two.example"} {
		certificate, key := issuer.issue(t, leafOptions{name: name})
		write(t, files, certificate, key)
		// Two renewals within one tick of the file clock still differ.
		changed := time.Now().Add(time.Duration(len(name)) * time.Second)
		if name == "two.example" {
			changed = changed.Add(time.Minute)
		}
		if err := os.Chtimes(files.Certificate, changed, changed); err != nil {
			t.Fatal(err)
		}
		source.Refresh()
		if status := source.Status(); !status.Active || status.Problem != ProblemNone || !slices.Equal(status.Names, []string{name}) {
			t.Fatalf("status with the certificate of %s = %+v", name, status)
		}
		if _, err := request(t, address, "https://"+name+"/", roots, false, nil); err != nil {
			t.Fatalf("HTTPS as %s: %v", name, err)
		}
	}
}

// A renewal that leaves unusable files keeps the certificate in use, says
// why, and is picked up once the files are right, even with the same times.
func TestUnusableRenewalKeepsTheCertificate(t *testing.T) {
	core, logs := observer.New(zap.WarnLevel)
	t.Cleanup(zap.ReplaceGlobals(zap.New(core)))
	issuer, files := newAuthority(t), testFiles(t)
	certificate, key := issuer.issue(t, leafOptions{name: "old.example"})
	write(t, files, certificate, key)
	source := NewCertificate(files)

	renewed, renewedKey := issuer.issue(t, leafOptions{name: "new.example"})
	write(t, files, append(renewed, '\n'), key)
	source.Refresh()
	source.Refresh()
	status := source.Status()
	if !status.Active || !slices.Equal(status.Names, []string{"old.example"}) || status.Problem != ProblemUnusable ||
		!strings.Contains(status.Detail, "private key does not match") {
		t.Fatalf("status with a mismatched pair = %+v", status)
	}
	if logged := logs.TakeAll(); len(logged) != 1 {
		t.Fatalf("logged %d lines for one lasting problem, want 1: %+v", len(logged), logged)
	}

	write(t, files, renewed, renewedKey)
	source.Refresh()
	if status := source.Status(); status.Problem != ProblemNone || !slices.Equal(status.Names, []string{"new.example"}) {
		t.Fatalf("status after the pair was completed = %+v", status)
	}

	// Files that vanish later are a problem, not the end of HTTPS.
	if err := os.Remove(files.Certificate); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(files.Key); err != nil {
		t.Fatal(err)
	}
	source.Refresh()
	if status := source.Status(); !status.Active || status.Problem != ProblemUnusable {
		t.Fatalf("status after the files vanished = %+v", status)
	}
}

func TestStatusNamesTheProblem(t *testing.T) {
	issuer := newAuthority(t)
	const day = 24 * time.Hour
	issued := time.Now().Truncate(time.Second)
	lasting := func(lifetime time.Duration) leafOptions {
		return leafOptions{name: "depsilo.example", notBefore: issued, notAfter: issued.Add(lifetime)}
	}
	for _, tt := range []struct {
		name string
		leaf leafOptions
		age  time.Duration
		want Problem
	}{
		{name: "fresh", leaf: lasting(90 * day), want: ProblemNone},
		{name: "within the renewal period of an ACME client", leaf: lasting(90 * day), age: 70 * day, want: ProblemNone},
		{name: "overdue", leaf: lasting(90 * day), age: 77 * day, want: ProblemExpiring},
		{name: "short-lived certificate before its last fifth", leaf: lasting(6 * day), age: 4 * day, want: ProblemNone},
		{name: "short-lived certificate in its last fifth", leaf: lasting(6 * day), age: 5 * day, want: ProblemExpiring},
		{name: "ended", leaf: lasting(90 * day), age: 91 * day, want: ProblemExpired},
		{name: "not yet valid", leaf: lasting(90 * day), age: -day, want: ProblemExpired},
		{name: "intermediate missing", leaf: leafOptions{name: "depsilo.example", extensions: []pkix.Extension{{Id: signedCertificateTimestamps, Value: []byte{4, 0}}}}, want: ProblemIncompleteChain},
	} {
		t.Run(tt.name, func(t *testing.T) {
			files := testFiles(t)
			certificate, key := issuer.issue(t, tt.leaf)
			write(t, files, certificate, key)
			source := newCertificate(files, func() time.Time { return issued.Add(tt.age) })
			if status := source.Status(); !status.Active || status.Problem != tt.want {
				t.Fatalf("status = %+v, want an active certificate with problem %q", status, tt.want)
			}
		})
	}

	t.Run("renewal unusable and the certificate in use ended", func(t *testing.T) {
		files := testFiles(t)
		certificate, key := issuer.issue(t, lasting(90*day))
		write(t, files, certificate, key)
		now := issued
		source := newCertificate(files, func() time.Time { return now })
		if err := os.Remove(files.Key); err != nil {
			t.Fatal(err)
		}
		now = issued.Add(91 * day)
		source.Refresh()
		if status := source.Status(); !status.Active || status.Problem != ProblemExpired || !strings.Contains(status.Detail, files.Key) {
			t.Fatalf("status = %+v, want an expired certificate and the missing key named", status)
		}
	})
	t.Run("no host name", func(t *testing.T) {
		files := testFiles(t)
		certificate, key := issuer.issue(t, leafOptions{})
		write(t, files, certificate, key)
		if status := NewCertificate(files).Status(); status.Active || status.Problem != ProblemUnusable || !strings.Contains(status.Detail, "subject alternative name") {
			t.Fatalf("status = %+v, want the missing name reported", status)
		}
	})
	t.Run("default files are links to nothing", func(t *testing.T) {
		files := testFiles(t)
		for _, path := range []string{files.Certificate, files.Key} {
			if err := os.Symlink("../../archive/depsilo.example/"+filepath.Base(path), path); err != nil {
				t.Skipf("symbolic links are not available: %v", err)
			}
		}
		if status := NewCertificate(files).Status(); status.Active || status.Problem != ProblemUnusable || !strings.Contains(status.Detail, files.Certificate) {
			t.Fatalf("status = %+v, want the dangling link named", status)
		}
	})
	t.Run("files of the configuration are missing", func(t *testing.T) {
		files := testFiles(t)
		files.Optional = false
		if status := NewCertificate(files).Status(); status.Active || status.Problem != ProblemUnusable || !strings.Contains(status.Detail, files.Certificate) {
			t.Fatalf("status = %+v, want the missing file named", status)
		}
	})
	t.Run("one of the two default files is missing", func(t *testing.T) {
		files := testFiles(t)
		certificate, _ := issuer.issue(t, leafOptions{name: "depsilo.example"})
		if err := os.WriteFile(files.Certificate, certificate, 0o600); err != nil {
			t.Fatal(err)
		}
		if status := NewCertificate(files).Status(); status.Active || status.Problem != ProblemUnusable || !strings.Contains(status.Detail, files.Key) {
			t.Fatalf("status = %+v, want the missing key named", status)
		}
	})
}

// A client that connects and says nothing neither holds up others nor stays
// past the timeout, and does not delay a shutdown.
func TestSilentConnections(t *testing.T) {
	silent := func(t *testing.T, address string) net.Conn {
		t.Helper()
		conn, err := net.Dial("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		return conn
	}
	ended := func(t *testing.T, conn net.Conn) {
		t.Helper()
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if _, err := conn.Read(make([]byte, 1)); err == nil || strings.Contains(err.Error(), "timeout") {
			t.Fatalf("read from a silent connection = %v, want it closed by the server", err)
		}
	}

	t.Run("timeout", func(t *testing.T) {
		address, _ := serve(t, NewCertificate(testFiles(t)), 200*time.Millisecond)
		conn := silent(t, address)
		if got, err := request(t, address, "http://depsilo.example/", nil, false, nil); err != nil || got != "http HTTP/1.1 0" {
			t.Fatalf("answer beside a silent connection = %q, %v", got, err)
		}
		ended(t, conn)
	})
	t.Run("shutdown", func(t *testing.T) {
		address, server := serve(t, NewCertificate(testFiles(t)), time.Minute)
		conn := silent(t, address)
		// An answered request proves that the listener has accepted the
		// silent connection, which came first.
		if _, err := request(t, address, "http://depsilo.example/", nil, false, nil); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			t.Fatalf("shutdown with a silent connection: %v", err)
		}
		ended(t, conn)
	})
}
