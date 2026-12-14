import { describe, expect, it } from 'vitest'

import { groupTone, layoutGroups } from '../src/admin/upstreams/upstreamLayout'
import type { UpstreamItem } from '../src/components/UpstreamCard'

function item(name: string, overrides: Partial<UpstreamItem> = {}): UpstreamItem {
  return { name, adapter: 'pypi', healthy: true, avg_latency_ms: 40, success_rate: 1, has_observations: true, ...overrides }
}

function members(count: number): UpstreamItem[] {
  return Array.from({ length: count }, (_, index) => item(`m${index}`))
}

function wideness(entries: Array<[string, number]>) {
  return layoutGroups(entries.map(([adapter, count]) => [adapter, members(count)])).map(group => `${group.adapter}:${group.wide ? 'wide' : 'half'}`)
}

describe('layoutGroups', () => {
  it('pairs small ecosystems two to a row', () => {
    expect(wideness([['npm', 2], ['go', 2], ['cargo', 1], ['maven', 2]])).toEqual(['npm:half', 'go:half', 'cargo:half', 'maven:half'])
  })

  it('keeps a large ecosystem a half panel, like the others', () => {
    expect(wideness([['apt', 5], ['npm', 2], ['go', 2], ['pypi', 3]])).toEqual(['apt:half', 'npm:half', 'go:half', 'pypi:half'])
  })

  it('keeps a lone last ecosystem a half panel in its column', () => {
    expect(wideness([['pypi', 2], ['apt', 5], ['hf', 2]])).toEqual(['pypi:half', 'apt:half', 'hf:half'])
  })

  it('lets the only ecosystem take the whole row', () => {
    expect(wideness([['pypi', 1]])).toEqual(['pypi:wide'])
  })

  it('keeps the server order', () => {
    expect(layoutGroups([['b', members(1)], ['a', members(1)]]).map(group => group.adapter)).toEqual(['b', 'a'])
  })
})

describe('groupTone', () => {
  it('is quiet when every member is healthy', () => {
    expect(groupTone([item('a'), item('b')])).toBeUndefined()
  })

  it('warns for a slow member and alarms for a failed one', () => {
    expect(groupTone([item('a'), item('b', { avg_latency_ms: 5000 })])).toBe('warning')
    expect(groupTone([item('a', { avg_latency_ms: 5000 }), item('b', { healthy: false })])).toBe('danger')
  })
})
