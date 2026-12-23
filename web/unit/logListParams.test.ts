import { describe, expect, it } from 'vitest'

import { canonicalizeLogParams, parsePositiveInteger, type LogListOptions } from '../src/admin/logviews/useLogListParams'

const options: LogListOptions = {
  defaultRange: '24h',
  results: ['hit', 'miss'],
  allowEcosystem: id => id === 'pypi' || id === 'npm',
}

function canonical(query: string, overrides: Partial<LogListOptions> = {}) {
  return canonicalizeLogParams(new URLSearchParams(query), { ...options, ...overrides }).toString()
}

describe('canonical log list URL', () => {
  it('keeps what the page can show and drops the rest', () => {
    expect(canonical('package=%20requests%20&ecosystem=pypi,nope,npm,pypi&result=hit&page=2'))
      .toBe('package=requests&ecosystem=pypi%2Cnpm&result=hit&page=2')
    expect(canonical('package=%20&ecosystem=nope&result=blocked&range=forever&page=2tail')).toBe('')
    expect(canonical('page=1')).toBe('')
  })

  it('writes the time range last and leaves the page default out', () => {
    expect(canonical('range=7d&result=hit&package=requests&page=3')).toBe('result=hit&package=requests&page=3&range=7d')
    expect(canonical('range=24h')).toBe('')
    expect(canonical('range=24h', { defaultRange: 'all' })).toBe('range=24h')
    expect(canonical('end=2026-11-11T00:00:00Z&range=custom&start=nope&result=miss'))
      .toBe('result=miss&range=custom&end=2026-11-11T00%3A00%3A00.000Z')
    // Bounds mean nothing without a custom range.
    expect(canonical('start=2026-11-10T00:00:00Z&end=2026-11-11T00:00:00Z')).toBe('')
  })

  it('keeps parameters the list does not own unless the page cleans them up', () => {
    expect(canonical('view=delivery&detail=x')).toBe('view=delivery&detail=x')
    expect(canonical('view=delivery&detail=x', { canonicalizeExtra: next => next.delete('detail') })).toBe('view=delivery')
  })

  it('is stable and does not change its input', () => {
    const input = new URLSearchParams('range=7d&package=requests')
    const once = canonicalizeLogParams(input, options)
    expect(canonicalizeLogParams(once, options).toString()).toBe(once.toString())
    expect(input.toString()).toBe('range=7d&package=requests')
  })
})

it('reads only plain positive whole numbers', () => {
  expect(parsePositiveInteger('17')).toBe(17)
  for (const value of [null, '', '0', '-1', '1.5', '2tail', '01', '9007199254740992']) {
    expect(parsePositiveInteger(value)).toBeNull()
  }
})
