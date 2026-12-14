import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import { buildStatusCapsule } from '../src/lib/overviewState'
import { isTextRef, resolveText } from '../src/lib/textRef'

const zh: Record<string, string> = {
  'overview.serviceAttention': '服务需关注',
  'overview.statusWithItems': '{{status}} · {{items}}',
  'overview.openItems': '{{count}} 项待处理',
}

/** A tiny interpolating t over a fixed table, enough to show nesting. */
const t = ((key: string, params: Record<string, string | number> = {}) => (
  (zh[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name]))
)) as unknown as TFunction

describe('TextRef', () => {
  it('tells a key from a literal', () => {
    expect(isTextRef({ key: 'overview.noHitsYet' })).toBe(true)
    expect(isTextRef('12.6 KB')).toBe(false)
    expect(isTextRef(null)).toBe(false)
    expect(isTextRef(undefined)).toBe(false)
  })

  it('resolves nested parameters before the outer key (B0 trouble label)', () => {
    const capsule = buildStatusCapsule({ health: 'partial', pending: false, items: Array.from({ length: 9 }, () => ({ tone: 'warning' as const })) })
    expect(resolveText(capsule.label, t)).toBe('服务需关注 · 9 项待处理')
    expect(resolveText('0 B', t)).toBe('0 B')
  })
})
