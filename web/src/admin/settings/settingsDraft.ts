import { readSessionStorage, removeSessionStorage, writeSessionStorage } from '@/lib/storage'
import type {
  AdminSettingsSnapshot,
  EditableSettingPath,
  SettingPath,
  UpdateAdminSettingsRequest,
} from '@/lib/adminApi.types'

/*
 * The Settings page's draft model: the editable fields as strings, their
 * validation, the patch a save sends and how a draft follows a newer
 * snapshot. Pure functions, so the page stays a view.
 */

export type TabKey = 'basic' | 'cache' | 'storage' | 'auth' | 'publicAccess' | 'webhooks'

export interface SettingsDraft {
  logLevel: AdminSettingsSnapshot['server']['log_level']
  maxSizeGB: string
  metadataTTL: string
  lruThreshold: string
  tokenTTL: string
}

export type ValidatedDraftKey = Exclude<keyof SettingsDraft, 'logLevel'>
type SettingsValidationMessage =
  | 'settings.validation.nonNegativeInteger'
  | 'settings.validation.thresholdRange'
  | 'settings.validation.duration'
  | 'settings.validation.positiveDuration'
  | 'settings.validation.tokenNever'
export type SettingsValidationErrors = Partial<Record<ValidatedDraftKey, SettingsValidationMessage>>

const goDurationPattern = /^(?:0|[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+)$/
export const validationOrder: ValidatedDraftKey[] = ['maxSizeGB', 'lruThreshold', 'metadataTTL', 'tokenTTL']
export const validationLocations: Record<ValidatedDraftKey, { tab: TabKey; id: string }> = {
  maxSizeGB: { tab: 'cache', id: 'setting-cache-max-size' },
  lruThreshold: { tab: 'cache', id: 'setting-cache-lru-threshold' },
  metadataTTL: { tab: 'cache', id: 'setting-cache-metadata-ttl' },
  tokenTTL: { tab: 'auth', id: 'setting-auth-token-ttl' },
}
export const draftPaths: Record<keyof SettingsDraft, EditableSettingPath> = {
  logLevel: 'server.log_level', maxSizeGB: 'cache.max_size_gb', metadataTTL: 'cache.metadata_ttl',
  lruThreshold: 'cache.lru_threshold', tokenTTL: 'auth.token_ttl',
}
export const tabIcons = { basic: 'tune', cache: 'cached', storage: 'database', auth: 'shield', publicAccess: 'public', webhooks: 'notifications' } as const
export const tabLabels: Record<TabKey, string> = { basic: 'settings.basic', cache: 'settings.cachePolicy', storage: 'settings.storageBackend', auth: 'settings.authSecurity', publicAccess: 'publicClients.tab', webhooks: 'settings.webhooks' }
/** Tabs whose state lives in the database, so they stay usable when config.toml cannot be read. */
export const databaseTabs: readonly TabKey[] = ['publicAccess', 'webhooks']

export function restoreDraft(key: string, configured: SettingsDraft): SettingsDraft | null {
  try {
    const stored = JSON.parse(readSessionStorage(key) ?? 'null')
    if (!stored?.draft || !stored?.configured) return null
    const next = { ...configured }
    for (const field of Object.keys(draftPaths) as (keyof SettingsDraft)[]) {
      if (typeof stored.draft[field] !== 'string' || typeof stored.configured[field] !== 'string') return null
      if (field === 'logLevel' && !['debug', 'info', 'warn', 'error'].includes(stored.draft[field])) return null
      if (stored.draft[field] !== stored.configured[field]) Object.assign(next, { [field]: stored.draft[field] })
    }
    return next
  } catch { return null }
}

export function validateDraft(draft: SettingsDraft): SettingsValidationErrors {
  const errors: SettingsValidationErrors = {}
  const maxSize = Number(draft.maxSizeGB)
  const threshold = Number(draft.lruThreshold)
  // 0 sizes the cache automatically from the free space of its disk.
  if (!draft.maxSizeGB.trim() || !Number.isSafeInteger(maxSize) || maxSize < 0) {
    errors.maxSizeGB = 'settings.validation.nonNegativeInteger'
  }
  if (!draft.lruThreshold.trim() || !Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
    errors.lruThreshold = 'settings.validation.thresholdRange'
  }
  // A positive duration has a non-zero digit and no minus sign.
  if (!goDurationPattern.test(draft.metadataTTL) || draft.metadataTTL.startsWith('-') || !/[1-9]/.test(draft.metadataTTL)) {
    errors.metadataTTL = 'settings.validation.positiveDuration'
  }
  if (draft.tokenTTL === 'never') {
    errors.tokenTTL = 'settings.validation.tokenNever'
  } else if (!goDurationPattern.test(draft.tokenTTL)) {
    errors.tokenTTL = 'settings.validation.duration'
  }
  return errors
}

export const draftFrom = (settings: AdminSettingsSnapshot): SettingsDraft => ({
  logLevel: settings.server.log_level,
  maxSizeGB: String(settings.cache.max_size_gb),
  metadataTTL: settings.cache.metadata_ttl,
  lruThreshold: String(settings.cache.lru_threshold),
  tokenTTL: settings.auth.token_ttl,
})

export function rebaseDraft(
  draft: SettingsDraft,
  previous: AdminSettingsSnapshot,
  next: AdminSettingsSnapshot,
): SettingsDraft {
  return {
    logLevel: draft.logLevel !== previous.server.log_level ? draft.logLevel : next.server.log_level,
    maxSizeGB: draft.maxSizeGB !== String(previous.cache.max_size_gb) ? draft.maxSizeGB : String(next.cache.max_size_gb),
    metadataTTL: draft.metadataTTL !== previous.cache.metadata_ttl ? draft.metadataTTL : next.cache.metadata_ttl,
    lruThreshold: draft.lruThreshold !== String(previous.cache.lru_threshold) ? draft.lruThreshold : String(next.cache.lru_threshold),
    tokenTTL: draft.tokenTTL !== previous.auth.token_ttl ? draft.tokenTTL : next.auth.token_ttl,
  }
}

export function buildPatch(draft: SettingsDraft, base: AdminSettingsSnapshot): UpdateAdminSettingsRequest | null {
  const request: UpdateAdminSettingsRequest = {}
  if (draft.logLevel !== base.server.log_level) request.server = { log_level: draft.logLevel }
  const cache: NonNullable<UpdateAdminSettingsRequest['cache']> = {}
  if (draft.maxSizeGB !== String(base.cache.max_size_gb)) cache.max_size_gb = Number(draft.maxSizeGB)
  if (draft.metadataTTL !== base.cache.metadata_ttl) cache.metadata_ttl = draft.metadataTTL
  if (draft.lruThreshold !== String(base.cache.lru_threshold)) cache.lru_threshold = Number(draft.lruThreshold)
  if (Object.keys(cache).length) request.cache = cache
  if (draft.tokenTTL !== base.auth.token_ttl) request.auth = { token_ttl: draft.tokenTTL }
  return Object.keys(request).length ? request : null
}

export function valueAt(snapshot: AdminSettingsSnapshot, path: SettingPath): string {
  switch (path) {
    case 'server.host': return snapshot.server.host
    case 'server.port': return String(snapshot.server.port)
    case 'server.log_level': return snapshot.server.log_level
    case 'database.driver': return snapshot.database.driver
    case 'storage.type': return snapshot.storage.type
    case 'storage.path': return snapshot.storage.path
    case 'cache.max_size_gb': return String(snapshot.cache.max_size_gb)
    case 'cache.metadata_ttl': return snapshot.cache.metadata_ttl
    case 'cache.lru_threshold': return String(snapshot.cache.lru_threshold)
    case 'auth.token_ttl': return snapshot.auth.token_ttl
  }
}

export function mutationErrorMessage(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null || !('response' in error)) return fallback
  const response = (error as { response?: { data?: { code?: string; message?: string } } }).response
  const message = response?.data?.message
  const code = response?.data?.code
  if (message && code) return `${code}: ${message}`
  return message ?? fallback
}

/** The configuration sections a section Save and Reset act on. */
export type SettingsSectionKey = 'basic' | 'cache' | 'auth'
export const sectionFields: Record<SettingsSectionKey, (keyof SettingsDraft)[]> = {
  basic: ['logLevel'],
  cache: ['maxSizeGB', 'lruThreshold', 'metadataTTL'],
  auth: ['tokenTTL'],
}
export const allFields = Object.keys(draftPaths) as (keyof SettingsDraft)[]

/** The draft with only `fields` taken from `draft`; every other field keeps the saved value. */
export function scopeDraft(draft: SettingsDraft, base: AdminSettingsSnapshot, fields: readonly (keyof SettingsDraft)[]): SettingsDraft {
  const next = draftFrom(base)
  for (const field of fields) Object.assign(next, { [field]: draft[field] })
  return next
}

/** Validation errors of `fields` only (a section save checks its own fields). */
export function scopeErrors(errors: SettingsValidationErrors, fields: readonly (keyof SettingsDraft)[]): SettingsValidationErrors {
  const next: SettingsValidationErrors = {}
  for (const key of validationOrder) if (fields.includes(key) && errors[key]) next[key] = errors[key]
  return next
}

/**
 * The draft after a save of `fields`: those take the saved snapshot's values,
 * edits in other sections stay as they were.
 */
export function afterSave(draft: SettingsDraft | null, saved: AdminSettingsSnapshot, fields: readonly (keyof SettingsDraft)[]): SettingsDraft {
  const fresh = draftFrom(saved)
  if (!draft) return fresh
  const next = { ...draft }
  for (const field of fields) Object.assign(next, { [field]: fresh[field] })
  return next
}

/**
 * Keeps a settings draft with changes in session storage for a reload, or
 * removes it once nothing differs from `base`. Returns false when a draft with
 * changes could not be written (private window, blocked storage, full quota).
 */
export function storeDraft(key: string | null, draft: SettingsDraft | null, base: AdminSettingsSnapshot | undefined): boolean {
  if (!key || !draft || !base) return true
  if (!buildPatch(draft, base)) {
    removeSessionStorage(key)
    return true
  }
  return writeSessionStorage(key, JSON.stringify({ draft, configured: draftFrom(base) }))
}
