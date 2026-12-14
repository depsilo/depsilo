import { describe, expect, it } from 'vitest'

import {
  attentionColumns, balanceColumns, fetchesCap, FINE_TOKENS, fleetGeometry, isActivityCompact, liveSlots, liveTop, widthClass,
} from '@/admin/components/overview/balance'

const points = (...requests: number[]) => requests.map(value => ({ requests: value }))

describe('overview balance', () => {
  it('classes the Overview width S ≤700, M 701-1143, L ≥1144', () => {
    expect([700, 701, 1143, 1144].map(widthClass)).toEqual(['S', 'M', 'M', 'L'])
    expect(attentionColumns('L')).toBe(3)
    expect(attentionColumns('M')).toBe(2)
    expect(attentionColumns('S')).toBe(1)
  })

  it('calls Activity compact under 20 requests or under 3 non-zero buckets', () => {
    expect(isActivityCompact(points(1))).toBe(true)
    expect(isActivityCompact(points(0, 30, 0, 0))).toBe(true)
    expect(isActivityCompact(points(10, 5, 5))).toBe(false)
  })

  it('lays out 8 Live slots, 6 beside a compact Activity with the idle line', () => {
    expect(liveSlots({ compact: false, top: 74, tokens: FINE_TOKENS })).toBe(8)
    expect(liveSlots({ compact: true, top: liveTop({ kind: 'loading' }), tokens: FINE_TOKENS })).toBe(6)
    expect(liveSlots({ compact: true, top: 74, tokens: FINE_TOKENS })).toBe(4)
  })

  it('balances fleet columns column-major', () => {
    expect(balanceColumns(13, 3)).toEqual([5, 4, 4])
    expect(balanceColumns(13, 4)).toEqual([4, 3, 3, 3])
    expect(balanceColumns(13, 2)).toEqual([7, 6])
  })

  it('caps Fetches so the band ends level with the fleet', () => {
    const at = (containerWidth: number, english = false) => {
      const fleet = fleetGeometry({ containerWidth, alone: false, groups: 13, english })
      return { fleet, cap: fetchesCap({ containerWidth, fleet, background: true, tokens: FINE_TOKENS }) }
    }
    expect(at(1568)).toMatchObject({ fleet: { span: 15, columns: 3, rows: 5, keyInBody: false }, cap: 4 })
    expect(at(1568, true).fleet.keyInBody).toBe(false)
    expect(at(1392, true).fleet.keyInBody).toBe(true)
    expect(at(976)).toMatchObject({ fleet: { span: 12, columns: 2, rows: 7, keyInBody: true }, cap: 6 })
    expect(at(900).cap).toBe(6)
    expect(at(358).cap).toBe(4)
    expect(fleetGeometry({ containerWidth: 1392, alone: true, groups: 13, english: false })).toMatchObject({ span: 24, columns: 4, rows: 4 })
  })
})
