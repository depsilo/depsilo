package contract

import "time"

// HTTPSProblem is why HTTPS needs an operator. unusable: the certificate
// files cannot be read or do not belong together, and an earlier certificate,
// if any, stays in use. expired: the certificate in use is not valid now, whatever the
// files are.
// expiring: it ends soon and should have been renewed. incomplete_chain: the
// file lacks the intermediate certificate, so package managers refuse it.
type HTTPSProblem string

const (
	HTTPSProblemUnusable        HTTPSProblem = "unusable"
	HTTPSProblemExpired         HTTPSProblem = "expired"
	HTTPSProblemExpiring        HTTPSProblem = "expiring"
	HTTPSProblemIncompleteChain HTTPSProblem = "incomplete_chain"
)

// HTTPSStatus is the https field of GET /admin/dashboard. Active reports that
// the service answers HTTPS from certificate files of its own; behind a
// reverse proxy that terminates TLS it is false. Names and NotAfter describe
// the certificate in use. Detail says why the files cannot be used, with the
// path of the file, and is empty while they are fine.
type HTTPSStatus struct {
	Active   bool          `json:"active"`
	Names    []string      `json:"names"`
	NotAfter *time.Time    `json:"not_after" tstype:"string | null,required"`
	Problem  *HTTPSProblem `json:"problem" tstype:"HTTPSProblem | null,required"`
	Detail   string        `json:"detail"`
}
