import { useSyncExternalStore } from 'react'
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'

import { ADMIN_LOGIN_PATH } from '@/admin/routes'
import type { Principal } from './adminApi.types'
import { AUTH_SESSION_EXPIRED_EVENT, authApi } from './api'
import { readLocalStorage } from './storage'

/**
 * Dispatched after this tab stores or removes the session token (sign-in,
 * LDAP sign-in, SSO completion, first-run Setup sign-in, sign-out). Session
 * expiry has its own event (AUTH_SESSION_EXPIRED_EVENT, from the API client);
 * another tab's change arrives as a `storage` event.
 */
export const AUTH_SESSION_CHANGED_EVENT = 'depsilo:auth-session-changed'

export function announceSessionChange() {
  window.dispatchEvent(new Event(AUTH_SESSION_CHANGED_EVENT))
}

/** Calls `onChange` whenever any tab may have changed the stored token. */
export function subscribeToSessionToken(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    // `key` is null when another tab clears the whole store.
    if (event.key === null || event.key === 'token') onChange()
  }
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, onChange)
  window.addEventListener(AUTH_SESSION_CHANGED_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, onChange)
    window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}

/** The navigation state of this tab's sign-out (to the public Quick Start). */
export const SIGN_OUT_NAVIGATION_STATE = { signOut: true } as const

/**
 * Whether a navigation leaves because the session ends: sign-out, or sign-in
 * after the session expired. An editor guarding unsaved work lets it through,
 * since the work cannot be saved without the session anyway.
 */
export function endsSession(location: { pathname: string; state: unknown }) {
  if (location.pathname === ADMIN_LOGIN_PATH) return true
  const state = location.state as { signOut?: unknown } | null | undefined
  return state?.signOut === true
}

const readSessionToken = () => readLocalStorage('token')

/** The stored session token, re-read whenever any tab signs in or out. */
export function useSessionToken(): string | null {
  return useSyncExternalStore(subscribeToSessionToken, readSessionToken, () => null)
}

/**
 * - `anonymous`: no token; nothing asks who the visitor is.
 * - `checking`: a token, and `/auth/me` has not answered yet.
 * - `signed-in`: the principal resolved.
 * - `unverified`: a token, but `/auth/me` failed without rejecting it
 *   (network or 5xx). A 401 removes the token, which reads as `anonymous`.
 */
export type SessionState = 'anonymous' | 'checking' | 'signed-in' | 'unverified'

export function sessionStateOf(token: string | null, principal: Principal | undefined, principalFailed: boolean): SessionState {
  if (!token) return 'anonymous'
  if (principal) return 'signed-in'
  return principalFailed ? 'unverified' : 'checking'
}

/** A short, stable stand-in for the token in a query key (FNV-1a), so the key never holds the token itself. */
function tokenFingerprint(token: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

/**
 * GET /api/v1/auth/me for the stored token. The key carries the token's
 * fingerprint: whatever renders with a different token (another tab signed in
 * as someone else) reads a different entry, never the previous principal.
 * Without a token nothing asks who the visitor is.
 */
export function principalQuery(token: string | null) {
  return queryOptions({
    queryKey: ['auth', 'principal', token ? tokenFingerprint(token) : 'none'],
    queryFn: async ({ signal }) => (await authApi.me({ signal })).data,
    enabled: Boolean(token),
    retry: false,
    // The bar and the /admin gate read the principal at different moments; a
    // later mount must show a failed read (with its retry), not quietly
    // repeat it.
    retryOnMount: false,
    staleTime: 30_000,
  })
}

export interface Session {
  state: SessionState
  principal?: Principal
  isAdmin: boolean
  canWrite: boolean
  retry: () => void
}

/**
 * Who is looking at the app. Management chrome appears only once the
 * principal resolves, never from the token alone.
 */
export function useSession(): Session {
  const token = useSessionToken()
  const { data: principal, isError, refetch } = useQuery(principalQuery(token))
  const state = sessionStateOf(token, principal, isError)
  const signedIn = state === 'signed-in'
  return {
    state,
    principal: signedIn ? principal : undefined,
    isAdmin: signedIn && principal?.role === 'admin',
    canWrite: signedIn && principal?.can_write === true,
    retry: () => { void refetch() },
  }
}

/**
 * The query roots anonymous pages read. They describe the service, not the
 * visitor, so they survive sign-in, sign-out and expiry: the status strip
 * never blanks while a session changes.
 */
export const PUBLIC_QUERY_ROOTS: readonly string[] = ['stats-status', 'latency-series', 'integration-prompt', 'setup-status']

/** A principal read: keyed by its token's fingerprint (principalQuery). */
function isPrincipalQuery(queryKey: readonly unknown[]) {
  return queryKey[0] === 'auth' && queryKey[1] === 'principal'
}

/**
 * Drops every query and mutation that belongs to a principal, keeping the
 * public roots. A different principal must never see another one's cache.
 * The principal reads stay: each belongs to its own token, so no other
 * session can read it, and removing the one the bar observes would leave
 * the bar waiting on a cancelled read when another tab changed the token.
 */
export function clearPrivateQueries(queryClient: QueryClient) {
  queryClient.removeQueries({
    predicate: query => !PUBLIC_QUERY_ROOTS.includes(String(query.queryKey[0])) && !isPrincipalQuery(query.queryKey),
  })
  queryClient.getMutationCache().clear()
}

/**
 * Drops the private queries whenever the session ends or changes outside this
 * tab's own sign-in and sign-out (which clear them themselves): an expired
 * token, or another tab storing a different token or removing it, so a page
 * mounted for the next principal never starts from the previous one's
 * cache. The public reads stay, so a status strip never blanks. Returns the
 * unsubscribe.
 */
export function clearPrivateQueriesOnForeignSessionChange(queryClient: QueryClient) {
  const clear = () => clearPrivateQueries(queryClient)
  const onStorage = (event: StorageEvent) => {
    // `key` is null when another tab clears the whole store.
    if (event.key === null || (event.key === 'token' && event.oldValue !== event.newValue)) clear()
  }
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, clear)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, clear)
    window.removeEventListener('storage', onStorage)
  }
}
