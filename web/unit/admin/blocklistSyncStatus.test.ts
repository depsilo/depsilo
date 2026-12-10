import { describe, expect, it } from 'vitest'

import {
  ecosystemAction,
  ecosystemStateView,
  errorHintKey,
  formatInterval,
  importPercent,
  syncAvailable,
  syncInFlight,
} from '../../src/admin/blocklist/syncStatus'
import en from '../../src/i18n/en'
import zh from '../../src/i18n/zh'
import type {
  BlocklistEcosystem,
  BlocklistEcosystemState,
  BlocklistErrorKind,
  BlocklistImportPhase,
  BlocklistSourceLayout,
} from '../../src/lib/adminApi.types'

const locales = { en: en.translation, zh: zh.translation }

function copy(key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(locales).map(([name, translation]) => [name, key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown> | undefined)?.[part], translation)]))
}

function expectCopy(key: string) {
  for (const [name, value] of Object.entries(copy(key))) {
    expect(typeof value === 'string' && value !== '', `${name}: ${key}`).toBe(true)
  }
}

function ecosystem(patch: Partial<BlocklistEcosystem>): BlocklistEcosystem {
  return {
    ecosystem: 'npm', state: 'current', layout: 'full', entries: 0, advisories: 0,
    activated_at: null, imported_at: null, data_as_of: null, checked_at: null, last_full_check_at: null, next_check_at: null,
    last_error: '', held_deletions: 0, bytes_last_run: 0, bytes_total: 0,
    ...patch,
  }
}

const states: BlocklistEcosystemState[] = ['not_served', 'waiting', 'importing', 'current', 'failing', 'offline']
const kinds: BlocklistErrorKind[] = [
  'egress_fake_ip', 'egress_shared_address', 'egress_reserved', 'egress_private', 'egress_proxy',
  'dns', 'timeout', 'tls', 'connection_refused', 'http_status', 'network', 'missing_layout', 'invalid_data', 'store',
]
const phases: BlocklistImportPhase[] = ['archive', 'records', 'feed']
const layouts: BlocklistSourceLayout[] = ['full', 'archive_only', 'records_only']

describe('blocklist sync status', () => {
  it('reads a waiting ecosystem as queued once it is activated, and a failing one by whether it has data', () => {
    expect(ecosystemStateView(ecosystem({ state: 'waiting' }))).toMatchObject({
      labelKey: 'quarantine.blocklist.state.waiting', variant: 'neutral', noteKey: 'quarantine.blocklist.state_note.first_use',
    })
    expect(ecosystemStateView(ecosystem({ state: 'waiting', activated_at: '2026-12-10T08:00:00Z' }))).toMatchObject({
      labelKey: 'quarantine.blocklist.state.queued', noteKey: 'quarantine.blocklist.state_note.queued',
    })
    // Imported data keeps blocking while checks fail; without data nothing is blocked.
    expect(ecosystemStateView(ecosystem({ state: 'failing', imported_at: '2026-12-09T08:00:00Z' }))).toMatchObject({
      variant: 'warning', noteKey: 'quarantine.blocklist.state_note.keeps_blocking',
    })
    expect(ecosystemStateView(ecosystem({ state: 'failing' }))).toMatchObject({
      variant: 'destructive', noteKey: 'quarantine.blocklist.state_note.no_data',
    })
    expect(ecosystemStateView(ecosystem({ state: 'current' }))).toMatchObject({ variant: 'success', noteKey: null })
    expect(ecosystemStateView(ecosystem({ state: 'current', layout: 'archive_only' })).noteKey).toBe('quarantine.blocklist.layout.archive_only')
    expect(ecosystemStateView(ecosystem({ state: 'not_served' })).noteKey).toBeNull()
  })

  it('shows the percent of an import whose total is known, and its phase', () => {
    const archive = ecosystemStateView(ecosystem({ state: 'importing', progress: { phase: 'archive', done: 98_317_146, total: 196_634_293 } }))
    expect(archive).toMatchObject({ labelKey: 'quarantine.blocklist.state.importing_progress', percent: 49, noteKey: 'quarantine.blocklist.phase.archive' })
    const feed = ecosystemStateView(ecosystem({ state: 'importing', progress: { phase: 'feed', done: 0, total: 0 } }))
    expect(feed).toMatchObject({ labelKey: 'quarantine.blocklist.state.importing', percent: null, noteKey: 'quarantine.blocklist.phase.feed' })
    expect(importPercent({ phase: 'records', done: 12, total: 10 })).toBe(100)
    expect(importPercent({ phase: 'records', done: -1, total: 10 })).toBe(0)
    expect(importPercent(undefined)).toBeNull()
  })

  it('chooses a remedy by error kind and falls back for a kind this build does not know', () => {
    for (const kind of ['dns', 'timeout', 'connection_refused', 'network'] as const) {
      expect(errorHintKey({ last_error: 'x', error_kind: kind })).toBe('quarantine.blocklist.hint.unreachable')
    }
    expect(errorHintKey({ last_error: 'x', error_kind: 'egress_fake_ip' })).toBe('quarantine.blocklist.hint.egress_fake_ip')
    expect(errorHintKey({ last_error: 'x', error_kind: 'missing_layout' })).toBe('quarantine.blocklist.hint.missing_layout')
    expect(errorHintKey({ last_error: 'x', error_kind: 'quota' as BlocklistErrorKind })).toBe('quarantine.blocklist.hint.unknown')
    expect(errorHintKey({ last_error: 'x' })).toBe('quarantine.blocklist.hint.unknown')
    expect(errorHintKey({ last_error: '' })).toBeNull()
  })

  it('offers Download now only before first use and Retry now only for a failing ecosystem', () => {
    expect(ecosystemAction({ state: 'waiting', activated_at: null })).toBe('download')
    expect(ecosystemAction({ state: 'waiting', activated_at: '2026-12-10T08:00:00Z' })).toBeNull()
    expect(ecosystemAction({ state: 'failing', activated_at: '2026-12-10T08:00:00Z' })).toBe('retry')
    for (const state of ['current', 'importing', 'not_served', 'offline'] as const) {
      expect(ecosystemAction({ state, activated_at: null })).toBeNull()
    }
  })

  it('polls quickly only while a sync runs, and syncs only when not isolated and something is served', () => {
    expect(syncInFlight({ running: false, ecosystems: [ecosystem({ state: 'current' })] })).toBe(false)
    expect(syncInFlight({ running: true, ecosystems: [] })).toBe(true)
    expect(syncInFlight({ running: false, ecosystems: [ecosystem({ state: 'importing' })] })).toBe(true)
    expect(syncAvailable({ offline: false, ecosystems: [ecosystem({ state: 'waiting' })] })).toBe(true)
    expect(syncAvailable({ offline: true, ecosystems: [ecosystem({ state: 'offline' })] })).toBe(false)
    expect(syncAvailable({ offline: false, ecosystems: [ecosystem({ state: 'not_served' })] })).toBe(false)
  })

  it('formats the check interval in its largest whole unit', () => {
    expect(formatInterval(3_600)).toBe('1h')
    expect(formatInterval(900)).toBe('15m')
    expect(formatInterval(5_400)).toBe('90m')
    expect(formatInterval(86_400)).toBe('1d')
    expect(formatInterval(45)).toBe('45s')
    expect(formatInterval(0)).toBe('—')
  })

  // The keys are built from API values, so `make lint-i18n`, which reads only
  // literal t('...') calls, cannot report a missing one.
  it('has copy in both languages for every state, phase, layout and error kind', () => {
    for (const state of states) {
      const view = ecosystemStateView(ecosystem({ state, progress: { phase: 'archive', done: 1, total: 2 } }))
      expectCopy(view.labelKey)
      if (view.noteKey) expectCopy(view.noteKey)
    }
    for (const key of ['quarantine.blocklist.state.importing', 'quarantine.blocklist.state.queued']) expectCopy(key)
    for (const phase of phases) expectCopy(`quarantine.blocklist.phase.${phase}`)
    for (const layout of layouts) {
      const noteKey = ecosystemStateView(ecosystem({ layout })).noteKey
      if (layout === 'full') expect(noteKey).toBeNull()
      else expectCopy(noteKey!)
    }
    for (const kind of kinds) {
      const key = errorHintKey({ last_error: 'x', error_kind: kind })!
      expectCopy(key)
      for (const [name, value] of Object.entries(copy(key))) {
        expect((value as string).includes('{{status}}'), `${name}: ${key} status placeholder`).toBe(kind === 'http_status')
      }
    }
    expectCopy('quarantine.blocklist.hint.unknown')
    for (const source of ['own', 'egress', 'environment']) expectCopy(`quarantine.blocklist.proxy_via.${source}`)
  })

  it('tells operators in mainland China how to reach the dataset', () => {
    const remedy: Record<string, string[]> = {
      en: ['mainland China', '[egress]', 'upstream_proxy', 'supply_chain.blocklist.mirror_url'],
      zh: ['中国大陆', '[egress]', 'upstream_proxy', 'supply_chain.blocklist.mirror_url'],
    }
    for (const [name, value] of Object.entries(copy('quarantine.blocklist.hint.unreachable'))) {
      for (const part of remedy[name]) expect(value, `${name}: unreachable remedy`).toContain(part)
    }
  })
})
