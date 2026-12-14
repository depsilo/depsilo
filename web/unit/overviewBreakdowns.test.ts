import { describe, expect, it } from 'vitest'

import type { DashboardBreakdownEcosystem, DashboardBreakdownPackage } from '../src/lib/adminApi.types'
import { NBSP, PLACEHOLDER } from '../src/lib/numberFormat'
import { buildCompositionRows, buildEcosystemTable, buildPackageRows, capRows, ROW_CAPS } from '../src/lib/overviewBreakdowns'

const nb = (text: string) => text.replaceAll(' ', NBSP)
const GB = 1024 ** 3

function pkg(name: string, total: number, hit: number, requests = 1): DashboardBreakdownPackage {
  return { ecosystem: 'pypi', package_name: name, requests, total_bytes: total, hit_bytes: hit }
}

function eco(ecosystem: string, hitBytes: number, missBytes: number, overrides: Partial<DashboardBreakdownEcosystem> = {}): DashboardBreakdownEcosystem {
  return {
    ecosystem, hit_requests: 10, miss_requests: 2, hit_bytes: hitBytes, miss_bytes: missBytes,
    avg_hit_latency_ms: 5, avg_miss_latency_ms: 1870, ...overrides,
  }
}

describe('capRows (R-MOD-31)', () => {
  it('folds everything past the cap into the last visible slot', () => {
    expect(capRows([1, 2, 3], 4)).toEqual({ rows: [1, 2, 3], rest: [] })
    expect(capRows([1, 2, 3, 4], 4)).toEqual({ rows: [1, 2, 3, 4], rest: [] })
    expect(capRows([1, 2, 3, 4, 5], 4)).toEqual({ rows: [1, 2, 3], rest: [4, 5] })
    expect(capRows([], 4)).toEqual({ rows: [], rest: [] })
    expect(ROW_CAPS).toEqual({ packages: 8, ecosystems: 8, composition: 7, fetches: 4 })
  })
})

describe('buildPackageRows (R-MOD-19 to R-MOD-21)', () => {
  it('shows the sparse single row without a bar', () => {
    expect(buildPackageRows([pkg('six', 12_902, 0)])).toEqual([{
      key: 'pypi:six', name: 'six', ecosystem: 'pypi', requests: '1', downloaded: nb('12.6 KB'), share: '0%', bar: null,
    }])
  })

  it('keeps server order, eight rows, no aggregate, and split rank bars by fetched bytes', () => {
    const rows = buildPackageRows([pkg('Qwen', 2 * GB, 1.24 * GB, 14), pkg('torch', 1 * GB, 0.97 * GB), ...Array.from({ length: 9 }, (_, index) => pkg(`p${index}`, 1000, 999))])
    expect(rows).toHaveLength(8)
    expect(rows.map(row => row.name).slice(0, 3)).toEqual(['Qwen', 'torch', 'p0'])
    expect(rows[0]).toMatchObject({ requests: '14', downloaded: nb('2.0 GB'), share: '62%' })
    expect(rows[0].bar?.hit).toBeCloseTo(0.62, 6)
    expect(rows[0].bar?.fetched).toBeCloseTo(0.38, 6)
    expect(rows[1].bar?.fetched).toBeCloseTo(0.015, 6)
    expect(rows[2].share).toBe('>99%')
    expect(rows.some(row => row.name === null)).toBe(false)
  })

  it('handles no rows and a row without bytes', () => {
    expect(buildPackageRows(undefined)).toEqual([])
    expect(buildPackageRows([pkg('empty', 0, 0), pkg('x', 10, 10)])[0]).toMatchObject({ share: PLACEHOLDER, bar: { hit: 0, fetched: 0 } })
  })
})

describe('buildEcosystemTable (R-MOD-30 to R-MOD-32)', () => {
  it('shows the sparse row with a muted hit latency and no bar or legend', () => {
    const table = buildEcosystemTable([eco('pypi', 0, 12_902, { hit_requests: 0, miss_requests: 1, avg_miss_latency_ms: 115 })])
    expect(table).toEqual({
      legend: false,
      rows: [{
        key: 'pypi', ecosystem: 'pypi', aggregate: null, requests: '1', downloaded: nb('12.6 KB'), share: '0%', bar: null,
        hitLatency: PLACEHOLDER, fetchedLatency: '115',
      }],
    })
  })

  it('sorts by hit plus fetched bytes and folds the ninth ecosystem onward into one row', () => {
    const source = Array.from({ length: 10 }, (_, index) => eco(`e${index}`, (index + 1) * 100, 0))
    const table = buildEcosystemTable(source)
    expect(table.legend).toBe(true)
    expect(table.rows).toHaveLength(8)
    expect(table.rows.slice(0, 2).map(row => row.ecosystem)).toEqual(['e9', 'e8'])
    expect(table.rows[0]).toMatchObject({ hitLatency: '5', fetchedLatency: '1,870', bar: { hit: 1, fetched: 0 } })
    expect(table.rows[7]).toMatchObject({
      ecosystem: null, aggregate: { key: 'overview.moreEcosystems', params: { count: 3, value: '3' } },
      requests: '36', downloaded: nb('600 B'), share: '100%', bar: null, hitLatency: PLACEHOLDER, fetchedLatency: PLACEHOLDER,
    })
  })
})

describe('buildCompositionRows (R-MOD-33)', () => {
  it('sorts by used bytes, caps at seven with the aggregate, and ranks only with two rows', () => {
    const types = Array.from({ length: 9 }, (_, index) => ({ type: `t${index}`, size: (index + 1) * GB, file_count: 1000 * (index + 1) }))
    const rows = buildCompositionRows(types)
    expect(rows).toHaveLength(7)
    expect(rows[0]).toMatchObject({ type: 't8', used: nb('9.0 GB'), objects: '9,000', rank: 1 })
    expect(rows[6]).toMatchObject({
      type: null, aggregate: { key: 'overview.moreTypes', params: { count: 3, value: '3' } }, used: nb('6.0 GB'), objects: '6,000', rank: null,
    })
    expect(buildCompositionRows([{ type: 'pypi', size: 10, file_count: 1 }])[0].rank).toBeNull()
    expect(buildCompositionRows(undefined)).toEqual([])
  })
})
