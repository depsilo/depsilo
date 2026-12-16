import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../src/lib/adminApi.types'
import { AUTH_SESSION_EXPIRED_EVENT } from '../src/lib/api'
import {
  AUTH_SESSION_CHANGED_EVENT,
  announceSessionChange,
  clearPrivateQueries,
  PUBLIC_QUERY_ROOTS,
  sessionStateOf,
  subscribeToSessionToken,
} from '../src/lib/session'

const principal = { id: 1, username: 'admin', role: 'admin', enabled: true, auth_method: 'jwt', can_write: true } as Principal

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubWindow() {
  const target = new EventTarget()
  vi.stubGlobal('window', target)
  return target
}

function storageEvent(key: string | null) {
  return Object.assign(new Event('storage'), { key })
}

describe('session token store', () => {
  it('re-reads the token on sign-in, sign-out, expiry and another tab\'s change', () => {
    const target = stubWindow()
    const onChange = vi.fn()
    const unsubscribe = subscribeToSessionToken(onChange)

    announceSessionChange()
    target.dispatchEvent(new Event(AUTH_SESSION_CHANGED_EVENT))
    target.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT))
    target.dispatchEvent(storageEvent('token'))
    target.dispatchEvent(storageEvent(null))
    expect(onChange).toHaveBeenCalledTimes(5)

    // Another tab's unrelated preference is not a session change.
    target.dispatchEvent(storageEvent('lang'))
    expect(onChange).toHaveBeenCalledTimes(5)

    unsubscribe()
    announceSessionChange()
    target.dispatchEvent(storageEvent('token'))
    expect(onChange).toHaveBeenCalledTimes(5)
  })
})

describe('session state', () => {
  it('never reports a session from the token alone', () => {
    expect(sessionStateOf(null, undefined, false)).toBe('anonymous')
    // A principal left in the cache does not outlive the token.
    expect(sessionStateOf(null, principal, false)).toBe('anonymous')
    expect(sessionStateOf('token', undefined, false)).toBe('checking')
    expect(sessionStateOf('token', principal, false)).toBe('signed-in')
    expect(sessionStateOf('token', undefined, true)).toBe('unverified')
    // A failed refresh of a known principal keeps the session.
    expect(sessionStateOf('token', principal, true)).toBe('signed-in')
  })
})

describe('clearPrivateQueries', () => {
  it('drops every principal-owned query and mutation and keeps the public reads', () => {
    const queryClient = new QueryClient()
    for (const root of PUBLIC_QUERY_ROOTS) queryClient.setQueryData([root, 'detail'], root)
    queryClient.setQueryData(['auth', 'principal'], principal)
    queryClient.setQueryData(['admin', 'capabilities', 'summary'], {})
    queryClient.setQueryData(['upstreams'], [])
    queryClient.getMutationCache().build(queryClient, { mutationKey: ['admin', 'save'] })

    clearPrivateQueries(queryClient)

    expect(queryClient.getQueryCache().getAll().map(query => query.queryKey[0]).sort())
      .toEqual(['integration-prompt', 'latency-series', 'setup-status', 'stats-status'])
    expect(queryClient.getMutationCache().getAll()).toEqual([])
  })

  it('keeps exactly the anonymous endpoints\' query roots public', () => {
    expect([...PUBLIC_QUERY_ROOTS].sort()).toEqual(['integration-prompt', 'latency-series', 'setup-status', 'stats-status'])
  })
})
