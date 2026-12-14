import type { TFunction } from 'i18next'

import { getApiError } from '@/lib/apiError'
import { defaultForwardCredentials } from '@/lib/upstreamGroups'
import type { AdminUpstream, UpstreamMutationRequest } from '@/lib/adminApi.types'

export interface UpstreamFieldErrors {
  name?: string
  url?: string
  proxy?: string
  repos?: string
}

export type SaveConfirmation = 'detach' | 'trust'

export const emptyForm = (ecosystem: string): UpstreamMutationRequest => ({
  adapter_type: ecosystem,
  name: '', url: '', proxy: '', priority: 1,
  probe_mode: 'active', probe_interval: '30m', via: '',
})

// The rule for an Upstream's proxy. Its URL has its own, validUpstreamURL.
export function isHTTPURL(value: string): boolean {
  try {
    const parsed = new URL(value)
    return Boolean(parsed.host) && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
  } catch {
    return false
  }
}

// Whether an edit changes where a built-in points or what it is trusted with,
// which makes it the operator's row (the server clears builtin).
export function identityChanged(saved: AdminUpstream, next: UpstreamMutationRequest): boolean {
  const nextTrust = next.forward_credentials ?? defaultForwardCredentials(next.url)
  return saved.name !== next.name || saved.url !== next.url || saved.priority !== next.priority
    || (saved.adapter_type === 'apt' && (saved.repos ?? []).join(',') !== (next.repos ?? []).join(','))
    || (saved.adapter_type === 'huggingface' && saved.forward_credentials !== nextTrust)
}

export function upstreamEndpointLabel(value: string): string {
  try {
    const parsed = new URL(value)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return value
  }
}

export function upstreamErrorMessage(error: unknown, t: TFunction): string {
  const apiError = getApiError(error)
  if (apiError.status === 403) return t('common.permissionDenied')
  switch (apiError.code) {
    case 'CONFLICT':
      return t('upstreams.errors.conflict')
    case 'LAST_UPSTREAM':
      return t('upstreams.errors.lastUpstream')
    case 'ECOSYSTEM_NOT_ACTIVE':
      return t('upstreams.errors.ecosystemInactive')
    case 'IMMUTABLE_ECOSYSTEM':
      return t('upstreams.errors.immutableEcosystem')
    case 'INVALID_UPSTREAM':
      return t('upstreams.errors.invalid')
    case 'REGISTRY_RECONCILE_FAILED':
      return t('upstreams.errors.reconcile')
    case 'NOT_FOUND':
      return t('upstreams.errors.notFound')
    default:
      return t('upstreams.errors.generic', { reason: apiError.message })
  }
}

export function summarizeSearch(value: string, maxLength = 48): string {
  const characters = Array.from(value)
  return characters.length <= maxLength
    ? value
    : `${characters.slice(0, maxLength - 1).join('')}…`
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length
}
