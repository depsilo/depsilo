import { describe, expect, it } from 'vitest'

import { projectTimeText } from '../src/admin/projects/projectTime'

// Project activity times (Projects list, detail and package table): one age
// format for a whole column, and '—' for nothing to show.

const nowMs = new Date(2026, 11, 15, 18, 30).getTime()
const t = ((key: string, params?: Record<string, unknown>) => `${key}:${params?.count ?? ''}`) as Parameters<typeof projectTimeText>[2]
const ago = (seconds: number) => new Date(nowMs - seconds * 1000).toISOString()

describe('projectTimeText', () => {
  it('reads an empty or invalid time as an em dash', () => {
    expect(projectTimeText('', nowMs, t)).toBe('—')
    expect(projectTimeText('not-a-time', nowMs, t)).toBe('—')
  })

  it('reads today as minutes or hours, never a clock time', () => {
    expect(projectTimeText(ago(30), nowMs, t)).toBe('now.justNow:')
    expect(projectTimeText(ago(5 * 60), nowMs, t)).toBe('now.minutesAgo:5')
    expect(projectTimeText(ago(3 * 3600), nowMs, t)).toBe('now.hoursAgo:3')
  })

  it('counts whole days below 30 days, then shows the date', () => {
    expect(projectTimeText(ago(2 * 86400 + 60), nowMs, t)).toBe('now.daysAgo:2')
    expect(projectTimeText(ago(29 * 86400), nowMs, t)).toBe('now.daysAgo:29')
    expect(projectTimeText(ago(40 * 86400), nowMs, t)).toBe('11/5')
  })
})
