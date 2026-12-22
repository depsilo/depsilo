import { describe, expect, it } from 'vitest'

import type { PolicyStatus, PublicClientNetwork, PublicClientOther } from '../src/lib/adminApi.types'
import { NBSP } from '../src/lib/numberFormat'
import en from '../src/i18n/en'
import zh from '../src/i18n/zh'
import {
  attentionOverflowText, boundedList, cacheAttentionText, diskAttentionText, httpsAttentionText, policyAttentionText, protectionAttentionText, publicClientsFact,
} from '../src/lib/overviewAttention'
import type { TextRef } from '../src/lib/textRef'

const nb = (text: string) => text.replaceAll(' ', NBSP)
// Local wall-clock instants, so anchors and clock times hold in any time zone.
const NOW = new Date(2026, 11, 13, 12, 0).getTime()
const GB = 1024 ** 3

function policy(overrides: Partial<PolicyStatus> = {}): PolicyStatus {
  return {
    status: 'degraded', degraded: true, using_stale_snapshot: true, refresh_failures: 3, on_load_error: '',
    snapshot_loaded_at: new Date(2026, 11, 13, 9, 0).toISOString(), snapshot_age_seconds: 3 * 3600 + 120, ...overrides,
  }
}

function network(name: string, requests: number, lastSeen: Date): PublicClientNetwork {
  return { network: name, first_seen_at: new Date(2026, 11, 13, 8, 0).toISOString(), last_seen_at: lastSeen.toISOString(), requests, routes: ['package'] }
}

describe('policyAttentionText (R-COPY-3 problemPolicyStale, policyImpact)', () => {
  it('names the snapshot age, the failed refreshes and the rules still in force', () => {
    expect(policyAttentionText(policy(), { nowMs: NOW })).toEqual({
      title: { key: 'overview.problemPolicyStale', params: { age: { key: 'overview.durationHours', params: { value: '3' } } } },
      detail: { key: 'overview.policyImpact', params: { count: 3, value: '3', time: '12/13 09:00' } },
    })
    expect(policyAttentionText(policy({ refresh_failures: 0 }), { nowMs: NOW }).detail).toEqual({
      key: 'overview.policyImpactNoFailures', params: { time: '12/13 09:00' },
    })
  })

  it('falls back to the load time for the age, and states no rules without a loaded snapshot', () => {
    const unreported = policyAttentionText(policy({ snapshot_age_seconds: Number.NaN }), { nowMs: NOW })
    expect(unreported.title.params?.age).toEqual({ key: 'overview.durationHours', params: { value: '3' } })
    const never = policy({ using_stale_snapshot: false, snapshot_loaded_at: null, snapshot_age_seconds: 0 })
    expect(policyAttentionText(never, { nowMs: NOW })).toEqual({ title: { key: 'overview.problemPolicy' }, detail: null })
    expect(policyAttentionText(undefined)).toEqual({ title: { key: 'overview.problemPolicy' }, detail: null })
  })
})

describe('publicClientsFact (R-COPY-3 publicClients.factOne / factMore)', () => {
  it('states one network with its requests and the latest request time', () => {
    const fact = publicClientsFact({ networks: [network('203.0.113.0/24', 1, new Date(2026, 11, 13, 11, 58, 7))], other: null }, { nowMs: NOW })
    expect(fact).toEqual({ key: 'publicClients.factOne', params: { network: '203.0.113.0/24', count: 1, value: '1', time: '11:58:07' } })
  })

  it('sums every network, names the most recent one and counts the rest', () => {
    // The server lists the most recent first (exposure.Monitor.Report); the model does not rely on it.
    const networks = [
      network('203.0.113.0/24', 1_200, new Date(2026, 11, 13, 11, 0)),
      network('198.51.100.0/24', 30, new Date(2026, 11, 12, 20, 15)),
      network('192.0.2.0/24', 4, new Date(2026, 11, 13, 11, 30, 5)),
    ]
    expect(publicClientsFact({ networks, other: null }, { nowMs: NOW })).toEqual({
      key: 'publicClients.factMore',
      params: { network: '192.0.2.0/24', networks: '3', more: '2', count: 1_234, value: '1,234', time: '11:30:05' },
    })
    // Beyond the listed networks the server sums the rest, so their number is a lower bound.
    const other: PublicClientOther = { first_seen_at: networks[0].first_seen_at, last_seen_at: new Date(2026, 11, 13, 11, 59).toISOString(), requests: 6, routes: ['portal'] }
    expect(publicClientsFact({ networks: networks.slice(0, 2), other }, { nowMs: NOW })?.params).toEqual({
      network: '203.0.113.0/24', networks: '3+', more: '2+', count: 1_236, value: '1,236', time: '11:59:00',
    })
    expect(publicClientsFact({ networks: [], other: null })).toBeNull()
  })
})

describe('disk and cache item texts (R-COPY-3 problemDisk, diskImpact, problemCache)', () => {
  it('uses the disk line percent and states free of total', () => {
    expect(diskAttentionText({ percent: '93', freeBytes: 71.4 * GB, totalBytes: 954 * GB })).toEqual({
      title: { key: 'overview.problemDisk', params: { percent: '93' } },
      detail: { key: 'overview.diskImpact', params: { free: nb('71.4 GB'), total: nb('954 GB') } },
    })
  })

  it('states cache usage in whole percent and names the cleanup threshold in force', () => {
    expect(cacheAttentionText({ percent: 96.4, lruThresholdPercent: 90 })).toEqual({
      title: { key: 'overview.problemCache', params: { percent: '96', threshold: '90' } },
      detail: { key: 'overview.cacheImpact' },
    })
    expect(cacheAttentionText({ percent: 99.7, lruThresholdPercent: undefined }).title.params).toEqual({ percent: '>99', threshold: '90' })
  })
})

type Dict = { translation: object }

/** The real copy for a TextRef: nested refs first, then `_other` when count is not 1 (as i18next picks it). */
function render(dict: Dict, ref: TextRef | string | null): string {
  if (ref === null) return ''
  if (typeof ref === 'string') return ref
  const lookup = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dict.translation)
  const count = ref.params?.count
  const copy = (typeof count === 'number' && count !== 1 ? lookup(`${ref.key}_other`) : undefined) ?? lookup(ref.key)
  expect(typeof copy, ref.key).toBe('string')
  return String(copy).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = ref.params?.[name]
    return typeof value === 'object' ? render(dict, value) : String(value)
  })
}

describe('httpsAttentionText', () => {
  const item = { problem: 'expiring', active: true, notAfter: new Date(2026, 11, 20, 8, 30).toISOString(), detail: '' } as const
  const time = '12/20 08:30'

  it('names the end of the certificate, and what clients see once it has ended', () => {
    expect(httpsAttentionText(item, NOW)).toEqual({
      title: { key: 'overview.httpsExpiring', params: { time } }, detail: { key: 'overview.httpsExpiringImpact' },
    })
    expect(httpsAttentionText({ ...item, problem: 'expired' }, NOW).detail).toEqual({ key: 'overview.httpsExpiredImpact', params: { time } })
    expect(httpsAttentionText({ ...item, problem: 'expired', detail: 'stat privkey.pem: no such file or directory' }, NOW).detail).toEqual({
      key: 'overview.httpsExpiredUnusable', params: { reason: 'stat privkey.pem: no such file or directory', time },
    })
    expect(httpsAttentionText({ ...item, problem: 'incomplete_chain' }, NOW).title).toEqual({ key: 'overview.httpsIncompleteChain' })
  })

  it('quotes why the files cannot be used, and whether HTTPS still answers', () => {
    const detail = 'open /root/.depsilo/tls/privkey.pem: permission denied'
    expect(httpsAttentionText({ ...item, problem: 'unusable', detail }, NOW).detail).toEqual({
      key: 'overview.httpsUnusableActive', params: { reason: detail, time },
    })
    expect(httpsAttentionText({ problem: 'unusable', active: false, notAfter: null, detail }, NOW).detail).toMatchObject({
      key: 'overview.httpsUnusableOff', params: { reason: detail },
    })
  })
})

describe('protectionAttentionText (R-COPY-3, open point 19)', () => {
  const two = new Date(2026, 11, 13, 10, 0).toISOString()
  const text = (issue: 'missing' | 'stale' | 'error', warnOnly: boolean, locale: string, lastSuccessAt: string | null = two) => protectionAttentionText(
    { capability: 'malicious_blocklist', issue, lastSuccessAt, warnOnly }, { labels: ['npm', 'PyPI'], locale, nowMs: NOW },
  )
  const copy = (dict: Dict, value: { title: TextRef; detail: TextRef | null }) => `${render(dict, value.title)} ${render(dict, value.detail)}`
  const cases = [['zh', zh, 'zh-CN'], ['en', en, 'en']] as const

  for (const [lang, dict, locale] of cases) {
    it(`says a blocking list blocks in ${lang}: missing, stale and failed`, () => {
      expect(render(dict, text('missing', false, locale).title)).toBe(lang === 'zh' ? 'npm、PyPI 名单未到，暂不拦截' : 'npm, PyPI: list not downloaded, not blocking yet')
      expect(render(dict, text('stale', false, locale).title)).toBe(lang === 'zh' ? '恶意包名单数据过期（npm、PyPI）' : 'Malware blocklist data is stale (npm, PyPI)')
      expect(copy(dict, text('error', false, locale))).toMatch(lang === 'zh' ? /继续拦截/ : /keep blocking/)
      expect(copy(dict, text('error', false, locale, null))).toMatch(lang === 'zh' ? /暂不拦截/ : /not blocked/)
    })

    it(`says a warn-mode list warns in ${lang} (提醒 / warn), never that it blocks or alerts`, () => {
      for (const issue of ['missing', 'stale', 'error'] as const) {
        for (const since of [two, null]) {
          const words = copy(dict, text(issue, true, locale, since))
          expect(words, `${issue} ${since}`).not.toMatch(/拦截|阻断|告警|block|alert/i)
          expect(words, `${issue} ${since}`).toMatch(lang === 'zh' ? /提醒/ : /warn/i)
          expect(words).toContain(lang === 'zh' ? 'npm、PyPI' : 'npm, PyPI')
        }
      }
      expect(render(dict, text('missing', true, locale).title)).toBe(lang === 'zh' ? 'npm、PyPI 名单未到，暂不提醒' : 'npm, PyPI: list not downloaded, no warnings yet')
    })
  }

  it('keeps the warn forms to the blocklist: other capabilities name themselves with their last success as an age', () => {
    expect(protectionAttentionText({ capability: 'vulnerability_scanning', issue: 'stale', lastSuccessAt: two, warnOnly: true }, { labels: ['PyPI'], nowMs: NOW })).toEqual({
      title: { key: 'overview.attentionProtectionStaleTitle', params: { capability: { key: 'security.capability_vulnerability_scanning' }, ecosystems: 'PyPI' } },
      detail: { key: 'overview.protectionLastSuccess', params: { time: { key: 'now.hoursAgo', params: { count: 2 } } } },
    })
  })
})

describe('bounded lists in B2 texts (R-IA-14)', () => {
  const labels = ['npm', 'PyPI', 'Go', 'Maven', 'NuGet']

  // The tail (等 N 个 / and N more) is joined with no-break spaces so it never splits across lines.
  it('names at most three ecosystems, then 等 N 个 (the total) / and N more (the rest)', () => {
    expect(boundedList(labels.slice(0, 3), 'zh-CN')).toBe('npm、PyPI、Go')
    expect(render(zh, boundedList(labels, 'zh-CN'))).toBe('npm、PyPI、Go 等\u00a05\u00a0个')
    expect(render(en, boundedList(labels, 'en'))).toBe('npm, PyPI, Go and\u00a02\u00a0more')
    expect(render(en, boundedList(labels.slice(0, 4), 'en'))).toBe('npm, PyPI, Go and\u00a01\u00a0more')
    const title = protectionAttentionText({ capability: 'malicious_blocklist', issue: 'error', lastSuccessAt: null, warnOnly: false }, { labels, locale: 'zh-CN' }).title
    expect(render(zh, title)).toBe('恶意包名单更新失败（npm、PyPI、Go 等\u00a05\u00a0个）')
  })

  it('names at most three hidden items on the overflow line and counts the rest', () => {
    const titles = ['A', 'B', 'C', 'D', 'E', 'F']
    expect(render(zh, attentionOverflowText(titles.slice(0, 2), 'zh-CN'))).toBe('另有 2 项：A、B')
    expect(render(en, attentionOverflowText(titles.slice(0, 1), 'en'))).toBe('1 more item: A')
    expect(render(zh, attentionOverflowText(['甲', '乙', '丙', '丁', '戊', '己'], 'zh-CN'))).toBe('另有 6 项：甲、乙、丙及另外\u00a03\u00a0项')
    expect(render(en, attentionOverflowText(titles, 'en'))).toBe('6 more items: A, B, C and\u00a03\u00a0more')
    expect(render(en, attentionOverflowText(titles.slice(0, 4), 'en'))).toBe('4 more items: A, B, C and\u00a01\u00a0more')
  })
})
