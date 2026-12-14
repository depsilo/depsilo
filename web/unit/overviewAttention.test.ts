import { describe, expect, it } from 'vitest'

import type { PolicyStatus, PublicClientNetwork, PublicClientOther } from '../src/lib/adminApi.types'
import { NBSP } from '../src/lib/numberFormat'
import { cacheAttentionText, diskAttentionText, policyAttentionText, publicClientsFact } from '../src/lib/overviewAttention'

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
