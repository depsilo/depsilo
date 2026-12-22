package servetls

import (
	"crypto/tls"
	"io"
	"net"
	"sync"
	"time"
)

// recordTypeHandshake is the first byte of every TLS connection. No HTTP
// request starts with it.
const recordTypeHandshake = 0x16

// Listener accepts plain HTTP and HTTPS on one port: a connection that opens
// with a TLS handshake comes out as a *tls.Conn, which http.Server serves as
// HTTPS, and any other as it is.
//
// While no certificate is loaded a TLS handshake also goes to the HTTP server
// as it is, and gets that server's plain-text refusal. Docker reads it from an
// insecure registry as the sign to go on with plain HTTP; a TLS alert would
// end the pull.
type Listener struct {
	net.Listener
	certificate *Certificate
	config      *tls.Config
	timeout     time.Duration

	start    sync.Once
	accepted chan acceptResult
	closed   chan struct{}

	mu sync.Mutex
	// waiting holds the connections that have not been handed out, so Close
	// can end them. It is nil once the listener is closed.
	waiting map[net.Conn]struct{}
}

type acceptResult struct {
	conn net.Conn
	err  error
}

// NewListener wraps inner. A connection has timeout to send its first byte;
// a server passes its ReadHeaderTimeout, which starts again afterwards.
// config must come from certificate.TLSConfig.
func NewListener(inner net.Listener, certificate *Certificate, config *tls.Config, timeout time.Duration) *Listener {
	return &Listener{
		Listener:    inner,
		certificate: certificate,
		config:      config,
		timeout:     timeout,
		accepted:    make(chan acceptResult),
		closed:      make(chan struct{}),
		waiting:     make(map[net.Conn]struct{}),
	}
}

// Accept returns the next connection that has sent its first byte. A silent
// connection never holds up the others.
func (l *Listener) Accept() (net.Conn, error) {
	l.start.Do(func() { go l.acceptAll() })
	// A closed listener hands out nothing, even with a connection ready.
	select {
	case <-l.closed:
		return nil, net.ErrClosed
	default:
	}
	select {
	case <-l.closed:
		return nil, net.ErrClosed
	case result := <-l.accepted:
		return result.conn, result.err
	}
}

func (l *Listener) acceptAll() {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			// The unbuffered send keeps the server's back-off between
			// attempts after a passing error, such as too many open files.
			select {
			case l.accepted <- acceptResult{err: err}:
				continue
			case <-l.closed:
				return
			}
		}
		if !l.hold(conn) {
			_ = conn.Close()
			return
		}
		go l.classify(conn)
	}
}

func (l *Listener) classify(conn net.Conn) {
	first := make([]byte, 1)
	_ = conn.SetReadDeadline(time.Now().Add(l.timeout))
	if _, err := io.ReadFull(conn, first); err != nil {
		l.release(conn)
		_ = conn.Close()
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	var ready net.Conn = &replayConn{Conn: conn, first: first}
	if first[0] == recordTypeHandshake && l.certificate.serving() != nil {
		ready = tls.Server(ready, l.config)
	}
	select {
	case l.accepted <- acceptResult{conn: ready}:
		l.release(conn)
	case <-l.closed:
		_ = conn.Close()
	}
}

// hold records a connection that waits to be handed out. It reports false
// when the listener is closed.
func (l *Listener) hold(conn net.Conn) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.waiting == nil {
		return false
	}
	l.waiting[conn] = struct{}{}
	return true
}

func (l *Listener) release(conn net.Conn) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.waiting, conn)
}

// Close stops accepting and ends the connections that were not handed out.
func (l *Listener) Close() error {
	l.mu.Lock()
	waiting := l.waiting
	if waiting != nil {
		l.waiting = nil
		close(l.closed)
	}
	l.mu.Unlock()
	for conn := range waiting {
		_ = conn.Close()
	}
	return l.Listener.Close()
}

// replayConn gives back the byte that classify read.
type replayConn struct {
	net.Conn
	first []byte
}

func (c *replayConn) Read(buffer []byte) (int, error) {
	if len(c.first) == 0 || len(buffer) == 0 {
		return c.Conn.Read(buffer)
	}
	count := copy(buffer, c.first)
	c.first = c.first[count:]
	return count, nil
}

// ReadFrom and CloseWrite keep what http.Server uses of a *net.TCPConn: the
// kernel's file copy, and ending an answer before the connection.
func (c *replayConn) ReadFrom(source io.Reader) (int64, error) { return io.Copy(c.Conn, source) }

func (c *replayConn) CloseWrite() error {
	if half, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return half.CloseWrite()
	}
	return nil
}
