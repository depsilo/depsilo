import { describe, expect, it } from 'vitest'

import { afterSave, buildPatch, draftFrom, scopeDraft, scopeErrors, sectionFields, validateDraft } from '@/admin/settings/settingsDraft'
import type { AdminSettingsSnapshot } from '@/lib/adminApi.types'

const saved: AdminSettingsSnapshot = {
  server: { host: '127.0.0.1', port: 23333, log_level: 'info' },
  database: { driver: 'sqlite' },
  storage: { type: 'local', path: './data/cache' },
  cache: { max_size_gb: 20, metadata_ttl: '15m', lru_threshold: 90 },
  auth: { token_ttl: '168h' },
}

describe('settings section save', () => {
  const draft = { ...draftFrom(saved), logLevel: 'debug' as const, metadataTTL: '10m', tokenTTL: 'never' }

  it('sends only the section’s own changes', () => {
    expect(buildPatch(scopeDraft(draft, saved, sectionFields.cache), saved)).toEqual({ cache: { metadata_ttl: '10m' } })
    expect(buildPatch(scopeDraft(draft, saved, sectionFields.basic), saved)).toEqual({ server: { log_level: 'debug' } })
  })

  it('checks only the section’s own fields', () => {
    const errors = validateDraft(draft)
    expect(errors.tokenTTL).toBe('settings.validation.tokenNever')
    expect(scopeErrors(errors, sectionFields.cache)).toEqual({})
    expect(scopeErrors(errors, sectionFields.auth)).toEqual({ tokenTTL: 'settings.validation.tokenNever' })
  })

  it('keeps other sections’ edits after a section save', () => {
    const next = { ...saved, cache: { ...saved.cache, metadata_ttl: '10m0s' } }
    expect(afterSave(draft, next, sectionFields.cache)).toEqual({ ...draft, metadataTTL: '10m0s' })
    expect(afterSave(draft, next, Object.keys(draft) as (keyof typeof draft)[])).toEqual(draftFrom(next))
  })
})
