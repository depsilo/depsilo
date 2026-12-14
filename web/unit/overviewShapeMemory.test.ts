import { describe, expect, it } from 'vitest'

import { contextReserve, parseShape } from '@/admin/components/overview/shapeMemory'

const base = { layout: 'busy', compact: false, liveTop: 74, groups: 6, background: true, fetchesRows: 4, context: 24 }

describe('shape memory (spec §8 cold load)', () => {
  it('remembers the baseline line that stood alone under B2, and nothing of B2 itself', () => {
    const trouble = { ...base, baseline: 24 }
    expect(parseShape(JSON.stringify(trouble))).toEqual(trouble)
    // R-STATE-5: B2 reserves nothing while the status loads, so no panel geometry is kept.
    expect(Object.keys(parseShape(JSON.stringify(trouble)) ?? {}).some(key => key.startsWith('attention'))).toBe(false)
  })

  it('reads an older shape as no baseline line, and rejects impossible values', () => {
    expect(parseShape(JSON.stringify(base))).toMatchObject({ baseline: 0 })
    for (const baseline of [30, -1, 12.5, 'x']) expect(parseShape(JSON.stringify({ ...base, baseline }))).toBeNull()
    expect(parseShape(null)).toBeNull()
    expect(parseShape('{')).toBeNull()
  })

  it('reserves one line for a measured context or baseline line', () => {
    expect([contextReserve(0), contextReserve(20), contextReserve(24), contextReserve(28), contextReserve(58)]).toEqual([0, 24, 24, 28, 28])
  })
})
