import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import AttentionQueuePanel from '../src/admin/attention/AttentionQueuePanel'
import type { AttentionQueue } from '../src/admin/attention/useAttentionQueue'
import type { OverviewAttentionItem } from '../src/lib/overviewCockpit'

// 全部事项 (/admin/attention): the Overview's attention items as rows, in the
// model's order, with the Overview's marks; a quiet system reads all-clear
// inside the panel, and a failed first read never does.

const items = [
  { kind: 'problem', key: 'database', tone: 'danger', code: 'database' },
  { kind: 'disk', key: 'disk', tone: 'warning', usedRatio: 0.93, percent: '93', freeBytes: 1, totalBytes: 10 },
  { kind: 'public-clients', key: 'public-clients', tone: 'warning', networks: [], other: null },
  { kind: 'security', key: 'security', tone: 'info', suggestions: 2, affectedPackages: null, critical: 0 },
] as unknown as OverviewAttentionItem[]

function queue(overrides: Partial<AttentionQueue> = {}): AttentionQueue {
  return {
    items,
    view: (item: OverviewAttentionItem) => ({ title: `title:${item.key}`, detail: item.kind === 'security' ? '' : `detail:${item.key}`, actions: null }),
    locale: 'en',
    loading: false,
    initialFailure: false,
    refreshFailure: false,
    fetching: false,
    refresh: () => undefined,
    standbyUpstreams: [],
    unobservedUpstreams: [],
    ...overrides,
  } as unknown as AttentionQueue
}

const render = (value: AttentionQueue) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AttentionQueuePanel, { queue: value })))

describe('AttentionQueuePanel', () => {
  it('lists every item in the model order with its kind, tone and texts', () => {
    const html = render(queue())
    const rows = [...html.matchAll(/data-attention-item="([^"]+)" data-attention-tone="([^"]+)"/g)].map(match => `${match[1]}:${match[2]}`)
    expect(rows).toEqual(['problem:danger', 'disk:warning', 'public-clients:warning', 'security:info'])
    expect(html).toContain('title:database')
    expect(html).toContain('detail:disk')
    expect(html).not.toContain('detail:security')
    expect(html).toContain('data-attention-queue="public-clients"')
  })

  it('is the section named by its title, with the count in the danger tone', () => {
    const html = render(queue())
    expect(html).toMatch(/<section[^>]*aria-labelledby="attention-queue-title"/)
    expect(html).toContain('id="attention-queue-title"')
    expect(html).toMatch(/data-variant="destructive"[^>]*>4</)
  })

  it('reads all-clear inside the panel only when the queue was read', () => {
    expect(render(queue({ items: [] }))).toContain('data-panel-state="empty"')
    const failed = render(queue({ items: [], initialFailure: true }))
    expect(failed).not.toContain('data-panel-state="empty"')
    expect(failed).toContain('data-notice="danger"')
  })

  it('shows skeleton rows while the first read is in flight', () => {
    const html = render(queue({ loading: true }))
    expect(html).toContain('data-panel-state="loading"')
    expect(html).not.toContain('data-attention-item')
  })
})
