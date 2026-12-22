// Package servetls serves HTTPS from certificate files on the port that also
// serves plain HTTP. Certificate reads the files, follows their renewal and
// reports their state; Listener tells the two protocols apart, connection by
// connection.
//
// HTTPS never takes plain HTTP away: without a usable certificate every
// connection is served as plain HTTP, exactly as if this package were absent.
package servetls

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"sync"
	"time"

	"go.uber.org/zap"
)

const (
	// PollInterval is how often the files are looked at. Polling, unlike a
	// file watch, sees a renewal through symbolic links and bind mounts.
	PollInterval = 10 * time.Second
	// maxExpiryNotice caps how long before its end a certificate is reported
	// as expiring. ACME clients renew with a third of the lifetime left, so a
	// certificate with less than a fifth left is overdue; see expiryNotice.
	maxExpiryNotice = 14 * 24 * time.Hour
	// expiryLogInterval is how often a persisting problem is logged again.
	expiryLogInterval = 24 * time.Hour
)

// Files names the PEM files of the certificate chain, the server's own
// certificate first, and of its private key.
type Files struct {
	Certificate, Key string
	// Optional marks the default location, where finding neither file means
	// that HTTPS is not set up. Files that the configuration names must exist.
	Optional bool
}

// Problem is why HTTPS needs an operator.
type Problem string

const (
	ProblemNone Problem = ""
	// ProblemUnusable: the files cannot be read or do not form a certificate.
	// An earlier certificate, if any, stays in use.
	ProblemUnusable Problem = "unusable"
	// ProblemExpired: the certificate in use is past its end, or before its
	// start, so clients refuse it. It comes before ProblemUnusable: Detail
	// then says why the files do not replace the certificate.
	ProblemExpired Problem = "expired"
	// ProblemExpiring: the certificate should have been renewed by now.
	ProblemExpiring Problem = "expiring"
	// ProblemIncompleteChain: the file holds the server's certificate alone,
	// though a public authority issued it, always through an intermediate. Browsers may fetch the
	// missing one; package managers do not.
	ProblemIncompleteChain Problem = "incomplete_chain"
)

// Status is the state of HTTPS at one moment.
type Status struct {
	// Active reports whether connections are served over TLS.
	Active bool
	// Names are the host names and addresses the certificate in use covers.
	Names []string
	// NotAfter is when the certificate in use ends; zero without one.
	NotAfter time.Time
	Problem  Problem
	// Detail says which file cannot be used, and why; empty while the files
	// are fine.
	Detail string
}

// fileStamp tells one version of a file from the next.
type fileStamp struct {
	modified time.Time
	size     int64
}

// Certificate is the certificate the service presents.
type Certificate struct {
	files Files
	now   func() time.Time

	mu      sync.RWMutex
	current *tls.Certificate
	stamps  [2]fileStamp
	loadErr error

	// Only the goroutine that calls Refresh uses these.
	loggedProblem Problem
	loggedDetail  string
	loggedAt      time.Time
}

// NewCertificate reads files once. Unusable files are a Status, not an error:
// the service starts and serves plain HTTP.
func NewCertificate(files Files) *Certificate {
	return newCertificate(files, time.Now)
}

func newCertificate(files Files, now func() time.Time) *Certificate {
	certificate := &Certificate{files: files, now: now}
	certificate.Refresh()
	return certificate
}

// Run follows the files until ctx ends.
func (c *Certificate) Run(ctx context.Context) {
	ticker := time.NewTicker(PollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.Refresh()
		}
	}
}

// Refresh loads the files when they changed, or when the last attempt failed:
// a renewal writes two files one after the other, and the pair does not match
// in between. A failed load keeps the certificate in use.
func (c *Certificate) Refresh() {
	stamps, err := c.stat()
	c.mu.RLock()
	unchanged := err == nil && c.loadErr == nil && c.current != nil && stamps == c.stamps
	hadCertificate := c.current != nil
	c.mu.RUnlock()
	if !unchanged {
		var loaded *tls.Certificate
		if err == nil {
			loaded, err = load(c.files)
		}
		if c.files.Optional && !hadCertificate && bothMissing(c.files) {
			err = nil
		}
		c.mu.Lock()
		c.loadErr = err
		if loaded != nil {
			c.current, c.stamps = loaded, stamps
		}
		c.mu.Unlock()
		if loaded != nil {
			status := c.Status()
			zap.L().Info("HTTPS certificate loaded",
				zap.Strings("names", status.Names),
				zap.Time("not_after", status.NotAfter),
				zap.String("certificate", c.files.Certificate))
		}
	}
	c.logProblem()
}

// logProblem reports a problem when it appears or changes, and once a day
// while it lasts.
func (c *Certificate) logProblem() {
	status, now := c.Status(), c.now()
	if status.Problem == c.loggedProblem && status.Detail == c.loggedDetail &&
		(status.Problem == ProblemNone || now.Sub(c.loggedAt) < expiryLogInterval) {
		return
	}
	c.loggedProblem, c.loggedDetail, c.loggedAt = status.Problem, status.Detail, now
	fields := []zap.Field{
		zap.String("certificate", c.files.Certificate),
		zap.String("key", c.files.Key),
		zap.Bool("https_active", status.Active),
	}
	if !status.NotAfter.IsZero() {
		fields = append(fields, zap.Time("not_after", status.NotAfter))
	}
	if status.Detail != "" {
		fields = append(fields, zap.String("error", status.Detail))
	}
	switch status.Problem {
	case ProblemUnusable:
		zap.L().Error("the HTTPS certificate files cannot be used", fields...)
	case ProblemExpired:
		zap.L().Error("the HTTPS certificate is not valid at this time; clients refuse it", fields...)
	case ProblemExpiring:
		zap.L().Warn("the HTTPS certificate ends soon and has not been renewed", fields...)
	case ProblemIncompleteChain:
		zap.L().Warn("the HTTPS certificate file lacks the intermediate certificate; package managers will not trust it. Use the full chain, which certbot calls fullchain.pem", fields...)
	}
}

// Status reports the state of HTTPS now.
func (c *Certificate) Status() Status {
	c.mu.RLock()
	defer c.mu.RUnlock()
	var status Status
	if c.current != nil {
		leaf := c.current.Leaf
		status.Active = true
		status.NotAfter = leaf.NotAfter
		status.Names = append(status.Names, leaf.DNSNames...)
		for _, address := range leaf.IPAddresses {
			status.Names = append(status.Names, address.String())
		}
		now := c.now()
		switch {
		case now.After(leaf.NotAfter) || now.Before(leaf.NotBefore):
			status.Problem = ProblemExpired
		case leaf.NotAfter.Sub(now) < expiryNotice(leaf):
			status.Problem = ProblemExpiring
		case len(c.current.Certificate) == 1 && publiclyIssued(leaf):
			status.Problem = ProblemIncompleteChain
		}
	}
	if c.loadErr != nil {
		status.Detail = c.loadErr.Error()
		if status.Problem != ProblemExpired {
			status.Problem = ProblemUnusable
		}
	}
	return status
}

// signedCertificateTimestamps is the extension that public authorities put
// into a certificate as proof that it is in the transparency logs (RFC 6962).
var signedCertificateTimestamps = asn1.ObjectIdentifier{1, 3, 6, 1, 4, 1, 11129, 2, 4, 2}

// publiclyIssued tells a certificate of a public authority from one of a
// private authority, whose root may have issued it directly: nothing else in
// the certificate says whether an intermediate is missing.
func publiclyIssued(leaf *x509.Certificate) bool {
	return slices.ContainsFunc(leaf.Extensions, func(extension pkix.Extension) bool {
		return extension.Id.Equal(signedCertificateTimestamps)
	})
}

// expiryNotice is how long before its end a certificate counts as overdue
// for renewal: a fifth of its lifetime, at most maxExpiryNotice.
func expiryNotice(leaf *x509.Certificate) time.Duration {
	return min(leaf.NotAfter.Sub(leaf.NotBefore)/5, maxExpiryNotice)
}

// serving returns the certificate in use, nil without one.
func (c *Certificate) serving() *tls.Certificate {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.current
}

// TLSConfig is the configuration for the http.Server and the Listener. The
// server needs h2 in NextProtos to speak HTTP/2 on connections that it did
// not wrap itself.
func (c *Certificate) TLSConfig() *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"h2", "http/1.1"},
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			if current := c.serving(); current != nil {
				return current, nil
			}
			return nil, errors.New("no HTTPS certificate is loaded")
		},
	}
}

func (c *Certificate) stat() (stamps [2]fileStamp, err error) {
	for index, path := range []string{c.files.Certificate, c.files.Key} {
		info, statErr := os.Stat(path)
		if statErr != nil {
			return stamps, statErr
		}
		stamps[index] = fileStamp{modified: info.ModTime(), size: info.Size()}
	}
	return stamps, nil
}

func load(files Files) (*tls.Certificate, error) {
	certificate, err := tls.LoadX509KeyPair(files.Certificate, files.Key)
	if err != nil {
		var pathErr *fs.PathError
		if errors.As(err, &pathErr) {
			return nil, err // names the file already
		}
		return nil, fmt.Errorf("%s and %s: %w", files.Certificate, files.Key, err)
	}
	if certificate.Leaf == nil {
		if certificate.Leaf, err = x509.ParseCertificate(certificate.Certificate[0]); err != nil {
			return nil, fmt.Errorf("%s: %w", files.Certificate, err)
		}
	}
	if len(certificate.Leaf.DNSNames) == 0 && len(certificate.Leaf.IPAddresses) == 0 {
		return nil, fmt.Errorf("%s: the certificate has no subject alternative name, so clients refuse it for every host", files.Certificate)
	}
	return &certificate, nil
}

// bothMissing does not follow links: a link to a file that is not there, such
// as certbot's when only its live directory is mounted, is a mistake to report.
func bothMissing(files Files) bool {
	_, certificateErr := os.Lstat(files.Certificate)
	_, keyErr := os.Lstat(files.Key)
	return errors.Is(certificateErr, fs.ErrNotExist) && errors.Is(keyErr, fs.ErrNotExist)
}
