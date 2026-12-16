import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../src/lib/adminApi.types'
import { AUTH_SESSION_EXPIRED_EVENT } from '../src/lib/api'
import {
  AUTH_SESSION_CHANGED_EVENT,
  announceSessionChange,
  clearPrivateQueries,
  clearPrivateQueriesOnForeignSessionChange,
  principalQuery,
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

function storageEvent(key: string | null, oldValue: string | null = null, newValue: string | null = null) {
  return Object.assign(new Event('storage'), { key, oldValue, newValue })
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
  it('drops every principal-owned query and mutation and keeps the public reads and token-scoped principals', () => {
    const queryClient = new QueryClient()
    for (const root of PUBLIC_QUERY_ROOTS) queryClient.setQueryData([root, 'detail'], root)
    queryClient.setQueryData(principalQuery('token-a').queryKey, principal)
    queryClient.setQueryData(['auth', 'identities'], [])
    queryClient.setQueryData(['admin', 'capabilities', 'summary'], {})
    queryClient.setQueryData(['upstreams'], [])
    queryClient.getMutationCache().build(queryClient, { mutationKey: ['admin', 'save'] })

    clearPrivateQueries(queryClient)

    expect(queryClient.getQueryCache().getAll().map(query => query.queryKey.slice(0, 2).join('/')).sort())
      .toEqual(['auth/principal', 'integration-prompt/detail', 'latency-series/detail', 'setup-status/detail', 'stats-status/detail'])
    // The principal entry belongs to token A: a session with another token reads another key.
    expect(principalQuery('token-b').queryKey).not.toEqual(principalQuery('token-a').queryKey)
    expect(queryClient.getMutationCache().getAll()).toEqual([])
  })

  it('keeps exactly the anonymous endpoints\' query roots public', () => {
    expect([...PUBLIC_QUERY_ROOTS].sort()).toEqual(['integration-prompt', 'latency-series', 'setup-status', 'stats-status'])
  })
})

describe('clearPrivateQueriesOnForeignSessionChange', () => {
  function cachedClient() {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['stats-status'], {})
    queryClient.setQueryData(['projects'], [])
    return queryClient
  }
  const roots = (queryClient: QueryClient) => queryClient.getQueryCache().getAll().map(query => query.queryKey[0]).sort()

  it('drops the previous principal\'s data when another tab swaps or removes the token', () => {
    const target = stubWindow()
    for (const event of [storageEvent('token', 'token-a', 'token-b'), storageEvent('token', 'token-a', null), storageEvent(null), new Event(AUTH_SESSION_EXPIRED_EVENT)]) {
      const queryClient = cachedClient()
      const unsubscribe = clearPrivateQueriesOnForeignSessionChange(queryClient)
      target.dispatchEvent(event)
      expect(roots(queryClient)).toEqual(['stats-status'])
      unsubscribe()
    }
  })

  it('keeps the session for an unrelated key, an unchanged token and after unsubscribing', () => {
    const target = stubWindow()
    const queryClient = cachedClient()
    const unsubscribe = clearPrivateQueriesOnForeignSessionChange(queryClient)
    target.dispatchEvent(storageEvent('lang', 'zh', 'en'))
    target.dispatchEvent(storageEvent('token', 'token-a', 'token-a'))
    expect(roots(queryClient)).toEqual(['projects', 'stats-status'])
    unsubscribe()
    target.dispatchEvent(storageEvent('token', 'token-a', 'token-b'))
    expect(roots(queryClient)).toEqual(['projects', 'stats-status'])
  })
})

describe('principalQuery', () => {
  it('keys the principal on a fingerprint of the token, never the token itself', () => {
    const first = principalQuery('token-a').queryKey
    expect(first.slice(0, 2)).toEqual(['auth', 'principal'])
    expect(principalQuery('token-a').queryKey).toEqual(first)
    expect(principalQuery('token-b').queryKey).not.toEqual(first)
    expect(JSON.stringify(first)).not.toContain('token-a')
  })

  it('never asks who the visitor is without a token', () => {
    expect(principalQuery(null).enabled).toBe(false)
    expect(principalQuery('token-a').enabled).toBe(true)
  })
})
