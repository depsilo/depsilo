import { useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'

import { usePrincipal } from '@/hooks/usePrincipal'
import type { Principal } from './adminApi.types'
import { AUTH_SESSION_EXPIRED_EVENT } from './api'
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
  const { principal, isError, refetch } = usePrincipal(Boolean(token))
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

/**
 * Drops every query and mutation that belongs to a principal, keeping the
 * public roots. A different principal must never see another one's cache.
 */
export function clearPrivateQueries(queryClient: QueryClient) {
  queryClient.removeQueries({ predicate: query => !PUBLIC_QUERY_ROOTS.includes(String(query.queryKey[0])) })
  queryClient.getMutationCache().clear()
}
