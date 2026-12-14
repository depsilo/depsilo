import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { accessOutcome, auditOutcome, httpStatusMark, isSlow, updateOutcome } from '../src/admin/pages/logsOutcome'
import { HttpStatus } from '../src/admin/pages/logsWorkspace'
import { MarkWord } from '../src/admin/components/MarkWord'

// The logs workspace (access logs, metadata refresh records, audit log):
// one outcome vocabulary for the three lists, so a result reads with the
// same mark and word on each, and the shared cells' markup carries it.

describe('outcome rules', () => {
  it('maps a stored cache result to the Live panel marks and words', () => {
    expect(accessOutcome({ cache_result: 'hit', status_code: 200 })).toEqual({ kind: 'hit', word: 'overview.outcomeShort.hit' })
    expect(accessOutcome({ cache_result: 'miss', status_code: 200 })).toEqual({ kind: 'fetched', word: 'overview.outcomeShort.miss' })
    expect(accessOutcome({ cache_result: 'unknown', status_code: 200 })).toEqual({ kind: 'unknown', word: 'overview.outcomeShort.unknown' })
    expect(accessOutcome({ cache_result: '' })).toEqual({ kind: 'unknown', word: 'overview.outcomeShort.unknown' })
  })

  it('decides the outcome from the HTTP status first, as the Overview does', () => {
    expect(accessOutcome({ cache_result: 'unknown', status_code: 403 })).toEqual({ kind: 'blocked', word: 'overview.outcomeShort.blocked' })
    expect(accessOutcome({ cache_result: 'miss', status_code: 451 }).kind).toBe('blocked')
    expect(accessOutcome({ cache_result: 'miss', status_code: 504 })).toEqual({ kind: 'failed', word: 'overview.outcomeShort.failed' })
    expect(accessOutcome({ cache_result: 'hit', status_code: 404 }).kind).toBe('failed')
  })

  it('maps audit results, and leaves an unknown one to the caller', () => {
    expect(auditOutcome('success')?.kind).toBe('ok')
    expect(auditOutcome('error')?.kind).toBe('failed')
    expect(auditOutcome('blocked')).toEqual({ kind: 'blocked', word: 'quarantine.action.blocked' })
    expect(auditOutcome('other')).toBeNull()
  })

  it('maps metadata refresh results', () => {
    expect(updateOutcome('updated')).toBe('ok')
    expect(updateOutcome('unchanged')).toBe('standby')
    expect(updateOutcome('error')).toBe('failed')
  })

  it('marks only HTTP errors, policy refusals as blocked', () => {
    expect(httpStatusMark(200)).toBeNull()
    expect(httpStatusMark(304)).toBeNull()
    expect(httpStatusMark(403)).toBe('blocked')
    expect(httpStatusMark(451)).toBe('blocked')
    expect(httpStatusMark(404)).toBe('failed')
    expect(httpStatusMark(504)).toBe('failed')
    expect(httpStatusMark(Number.NaN)).toBeNull()
  })

  it('calls a request slow from one second', () => {
    expect(isSlow(999)).toBe(false)
    expect(isSlow(1000)).toBe(true)
    expect(isSlow(Number.NaN)).toBe(false)
  })
})

describe('shared cells', () => {
  it('pairs every outcome mark with its word', () => {
    const markup = renderToStaticMarkup(createElement(MarkWord, { kind: 'hit' }, '命中'))
    expect(markup).toContain('data-status-mark="hit"')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).toContain('命中')
  })

  it('shows a plain status below 400 and a toned, titled one above', () => {
    const ok = renderToStaticMarkup(createElement(HttpStatus, { code: 200, blockedTitle: 'Blocked', failedTitle: 'Failed' }))
    expect(ok).not.toContain('data-status-mark')
    expect(ok).toContain('>200<')
    const blocked = renderToStaticMarkup(createElement(HttpStatus, { code: 403, blockedTitle: 'Blocked', failedTitle: 'Failed' }))
    expect(blocked).toContain('data-tone="blocked"')
    expect(blocked).toContain('title="Blocked"')
    const failed = renderToStaticMarkup(createElement(HttpStatus, { code: 504, blockedTitle: 'Blocked', failedTitle: 'Failed' }))
    expect(failed).toContain('data-status-mark="failed"')
    expect(renderToStaticMarkup(createElement(HttpStatus, { code: 0, blockedTitle: '', failedTitle: '' }))).toContain('—')
  })
})
