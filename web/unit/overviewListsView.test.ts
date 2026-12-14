import { describe, expect, it } from 'vitest'

import { listBody, rangeChipKey, skeletonRows } from '@/admin/components/overview/lists/listBody'
import {
  joinEcosystems, protectionText, securityBodyKind, splitSentence,
} from '@/admin/components/overview/resources/securityView'
import { compositionBody, compositionRestCount, showInventoryCounts } from '@/admin/components/overview/resources/storageView'
import type { CompositionRow } from '@/lib/overviewBreakdowns'
import type { ProtectionRow } from '@/lib/overviewResources'

const composition = (...types: (string | null)[]): CompositionRow[] => types.map(type => ({
  key: type ?? 'more', type, aggregate: type ? null : { key: 'overview.moreTypes' }, used: '1 KB', objects: '1', rank: null,
}))

const protection = (over: Partial<ProtectionRow>): ProtectionRow => ({
  key: 'malicious_blocklist',
  labelKey: 'security.capability_malicious_blocklist',
  mark: 'ok',
  coverage: { key: 'overview.protectionArmed', params: { mode: { key: 'security.capabilityBlock' }, count: 8 } },
  issue: null,
  noteTitle: null,
  ...over,
})

describe('overview lists view', () => {
  it('keeps a payload on screen and separates a pending first read from a failed one', () => {
    expect(listBody({ hasData: false, pending: true }, 0)).toBe('loading')
    expect(listBody({ hasData: false, pending: false }, 0)).toBe('error')
    expect(listBody({ hasData: true, pending: true }, 0)).toBe('empty')
    expect(listBody({ hasData: true, pending: false }, 3)).toBe('rows')
  })

  it('holds the loaded geometry while loading: one row when sparse, the cap otherwise', () => {
    expect(skeletonRows('sparse', 8)).toBe(1)
    expect(skeletonRows('empty-period', 8)).toBe(1)
    expect(skeletonRows('busy', 8)).toBe(8)
    expect(skeletonRows('loading')).toBe(8)
  })

  it('names the all-time chip as B0 does', () => {
    expect(rangeChipKey('all')).toBe('filters.timeAll')
    expect(rangeChipKey('24h')).toBe('overview.range24h')
    expect(rangeChipKey('7d')).toBe('overview.range7d')
  })
})

describe('overview security view', () => {
  it('never claims no vulnerabilities before a finished scan', () => {
    expect(securityBodyKind({ total_vulnerabilities: 0, last_scan_at: null })).toBe('not-scanned')
    expect(securityBodyKind({ total_vulnerabilities: 0, last_scan_at: '2026-12-13T10:00:00Z' })).toBe('clean')
    expect(securityBodyKind({ total_vulnerabilities: 3, last_scan_at: null })).toBe('findings')
  })

  it('joins ecosystem labels the way each language lists names', () => {
    expect(joinEcosystems(['npm', 'pypi'], 'zh-CN')).toBe('npm、PyPI')
    expect(joinEcosystems(['npm', 'pypi'], 'en')).toBe('npm, PyPI')
  })

  it('keeps the claim alone without an issue, the mode before a stale note, and the note alone otherwise', () => {
    expect(protectionText(protection({}), null, 'en')).toEqual({ claim: protection({}).coverage, note: null })
    const stale = protection({ mark: 'warning', issue: { capability: 'malicious_blocklist', issue: 'stale', ecosystems: ['npm'], lastSuccessAt: null, warnOnly: false } })
    expect(protectionText(stale, 'security.capabilityStale', 'zh-CN')).toEqual({
      claim: { key: 'security.capabilityBlock' },
      note: { key: 'security.capabilityStale', params: { ecosystems: 'npm' } },
    })
    const failed = protection({ mark: 'warning', issue: { capability: 'malicious_blocklist', issue: 'error', ecosystems: ['npm', 'pypi'], lastSuccessAt: null, warnOnly: false } })
    expect(protectionText(failed, 'overview.protectionUpdateFailed', 'zh-CN')).toEqual({
      claim: null,
      note: { key: 'overview.protectionUpdateFailed', params: { ecosystems: 'npm、PyPI' } },
    })
  })

  it('splits a sentence around its slots in reading order', () => {
    const zh = (p: Record<string, string>) => `${p.vulnerabilities} 个已知漏洞，涉及 ${p.packages} 个已缓存的包`
    expect(splitSentence(zh, ['vulnerabilities', 'packages'])).toEqual([
      { text: '', slot: 'vulnerabilities' },
      { text: ' 个已知漏洞，涉及 ', slot: null },
      { text: '', slot: 'packages' },
      { text: ' 个已缓存的包', slot: null },
    ])
    const en = (p: Record<string, string>) => `Disk used ${p.used} / ${p.total}`
    expect(splitSentence(en, ['used', 'total']).map(part => part.slot ?? part.text)).toEqual(['Disk used ', 'used', ' / ', 'total'])
  })
})

describe('overview storage view', () => {
  it('states the composition body like the lists', () => {
    expect(compositionBody({ hasData: false, pending: true }, 0)).toBe('loading')
    expect(compositionBody({ hasData: false, pending: false }, 0)).toBe('error')
    expect(compositionBody({ hasData: true, pending: false }, 0)).toBe('empty')
    expect(compositionBody({ hasData: true, pending: false }, 2)).toBe('rows')
  })

  it('trusts the composition: no rows is an empty cache, shown without the (memoized) inventory counts', () => {
    const empty = compositionBody({ hasData: true, pending: false }, 0)
    expect(empty).toBe('empty')
    expect(showInventoryCounts(empty)).toBe(false)
    for (const body of ['rows', 'loading', 'error'] as const) expect(showInventoryCounts(body)).toBe(true)
  })

  it('counts configured ecosystems without cached content under a short composition only', () => {
    const configured = ['pypi', 'pypi', 'npm', 'go', 'apt']
    expect(compositionRestCount(composition('pypi'), configured)).toBe(3)
    expect(compositionRestCount(composition('pypi', 'npm'), configured)).toBe(2)
    expect(compositionRestCount(composition('pypi', 'npm', 'go'), configured)).toBe(0)
    expect(compositionRestCount(composition('pypi', null), configured)).toBe(0)
    expect(compositionRestCount(composition('pypi'), undefined)).toBe(0)
    expect(compositionRestCount([], configured)).toBe(0)
  })
})
