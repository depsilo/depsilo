import { describe, expect, it } from 'vitest'

import { fitTile, MARK_WIDTH } from '@/admin/components/overview/kpi/fit'

const base = { row1: 132.5, label: 48, delta: 30, row2: 132.5, value: 70, hasMark: true }

describe('KPI tile fit rule (spec §6)', () => {
  it('keeps everything when both rows fit', () => {
    expect(fitTile(base)).toEqual({ markYields: false, deltaYields: false })
  })

  it('yields the mark when the value and mark overflow row 2; the value never shrinks', () => {
    expect(fitTile({ ...base, row2: 110.5, value: 70 })).toEqual({ markYields: true, deltaYields: false })
    expect(fitTile({ ...base, row2: 70 + 6 + MARK_WIDTH })).toEqual({ markYields: false, deltaYields: false })
  })

  it('yields the delta when label and delta overflow row 1 (trouble failures at 1440)', () => {
    // 14px glyph + 4 + 48 label = 66; ↑1,670 needs 45; 37 are free in 110.5.
    expect(fitTile({ ...base, row1: 110.5, label: 66, delta: 45 })).toEqual({ markYields: false, deltaYields: true })
  })

  it('tolerates half a pixel of layout noise', () => {
    expect(fitTile({ ...base, row1: 48 + 8 + 30 - 0.4 }).deltaYields).toBe(false)
    expect(fitTile({ ...base, row1: 48 + 8 + 30 - 0.6 }).deltaYields).toBe(true)
  })

  it('never yields what the tile does not have', () => {
    expect(fitTile({ ...base, delta: 0, row1: 10, hasMark: false, row2: 10 })).toEqual({ markYields: false, deltaYields: false })
  })
})
