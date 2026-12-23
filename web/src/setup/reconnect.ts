const reconnectTimeoutMs = 30_000
const reconnectInitialDelayMs = 1_500
const reconnectIntervalMs = 1_000
const reconnectAttemptTimeoutMs = 2_500

function abortableDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const handleAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', handleAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', handleAbort, { once: true })
  })
}

async function probeHealth(target: URL, signal: AbortSignal) {
  const attempt = new AbortController()
  const cancelAttempt = () => attempt.abort()
  signal.addEventListener('abort', cancelAttempt, { once: true })
  const timeout = window.setTimeout(cancelAttempt, reconnectAttemptTimeoutMs)
  try {
    const response = await fetch(target, {
      cache: 'no-store',
      mode: 'cors',
      signal: attempt.signal,
    })
    return response.ok
  } catch {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    return false
  } finally {
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', cancelAttempt)
  }
}

/**
 * Resolves once the restarted server answers its health check. Rejects with
 * SETUP_RECONNECT_TIMEOUT when it does not in time, and with an AbortError
 * when the signal aborts first.
 */
export async function waitForReconnect(reconnectURL: string, signal: AbortSignal) {
  const deadline = Date.now() + reconnectTimeoutMs
  const healthURL = new URL('/health', reconnectURL)
  await abortableDelay(reconnectInitialDelayMs, signal)
  while (Date.now() < deadline) {
    if (await probeHealth(healthURL, signal)) return
    const remaining = deadline - Date.now()
    if (remaining > 0) {
      await abortableDelay(Math.min(reconnectIntervalMs, remaining), signal)
    }
  }
  throw new Error('SETUP_RECONNECT_TIMEOUT')
}
