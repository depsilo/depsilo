import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { AdminGrid } from '../src/admin/components/AdminGrid'
import { AdminPanel, PanelChip, PanelLink } from '../src/admin/components/AdminPanel'
import { KeyValueList } from '../src/admin/components/KeyValueList'
import { ListPanel } from '../src/admin/components/ListPanel'
import { Notice } from '../src/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '../src/admin/components/PanelState'
import SegmentedFilter from '../src/admin/components/SegmentedFilter'

// The shared Admin page parts (Phase C): their contract is the markup the
// pages and the e2e specs read (landmarks, names, data hooks, tones), so the
// tests render them to static markup and read that.

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element)
const inRouter = (element: Parameters<typeof renderToStaticMarkup>[0]) => html(createElement(MemoryRouter, null, element))

describe('AdminPanel', () => {
  it('is a section named by its visible title', () => {
    const markup = html(createElement(AdminPanel, { title: 'Storage', chip: createElement(PanelChip, null, '24 h') }, 'body'))
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(markup)?.[1]
    expect(markup.startsWith('<section')).toBe(true)
    expect(markup).toContain('data-admin-panel')
    expect(labelledBy).toBeTruthy()
    expect(markup).toMatch(new RegExp(`id="${labelledBy}"[^>]*>Storage<`))
    expect(markup).toContain('24 h')
  })

  it('drops the body padding when flush and draws a footer only when given', () => {
    const flush = html(createElement(AdminPanel, { title: 'T', flush: true }, 'rows'))
    expect(flush).toContain('data-flush="true"')
    expect(flush).not.toContain('data-slot="card-footer"')
    const footed = html(createElement(AdminPanel, { title: 'T', footer: 'pager' }, 'rows'))
    expect(footed).toContain('data-slot="card-footer"')
    expect(footed).toContain('pager')
  })

  it('tones a chip by the soft badge variants', () => {
    expect(html(createElement(PanelChip, { tone: 'danger' }, '2'))).toContain('danger-fill')
    expect(html(createElement(PanelChip, null, '2'))).toContain('ui-badge-neutral-bg')
  })

  it('links in-app or to an external address in a new tab', () => {
    expect(inRouter(createElement(PanelLink, { to: '/admin/logs' }, 'All logs'))).toContain('href="/admin/logs"')
    const external = html(createElement(PanelLink, { href: 'https://example.test/guide' }, 'Guide'))
    expect(external).toContain('target="_blank"')
    expect(external).toContain('rel="noreferrer"')
  })
})

describe('ListPanel', () => {
  it('holds the toolbar, count, body and footer in one named section', () => {
    const markup = html(createElement(ListPanel, {
      label: 'Access logs',
      toolbar: createElement('input', { 'aria-label': 'Search' }),
      count: '48,211',
      footer: 'pager',
    }, createElement('table')))
    expect(markup).toMatch(/^<section[^>]*aria-label="Access logs"/)
    expect(markup).toContain('data-list-toolbar')
    expect(markup).toContain('data-list-count')
    expect(markup.indexOf('data-list-toolbar')).toBeLessThan(markup.indexOf('data-list-body'))
    expect(markup.indexOf('data-list-body')).toBeLessThan(markup.indexOf('data-list-footer'))
  })

  it('omits the toolbar, count and footer it was not given', () => {
    const markup = html(createElement(ListPanel, { label: 'Rules', count: 0 }, 'rows'))
    expect(markup).toMatch(/data-list-count="true">0</)
    expect(markup).not.toMatch(/data-list-panel="true">0/)
    const bare = html(createElement(ListPanel, { label: 'Rules' }, 'rows'))
    expect(bare).not.toContain('data-list-toolbar')
    expect(bare).not.toContain('data-list-footer')
  })
})

describe('KeyValueList', () => {
  const items = [
    { label: 'Host', value: 'cache-01', mono: true },
    { label: 'Uptime', value: '3 d 4 h', rowProps: { 'data-kv': 'uptime' } },
  ]

  it('renders a description list with mono only where asked', () => {
    const markup = html(createElement(KeyValueList, { items, 'aria-label': 'Runtime' }))
    expect(markup).toContain('<dl')
    expect(markup).toContain('aria-label="Runtime"')
    expect(markup).toContain('data-layout="rows"')
    expect(markup).toMatch(/<dd class="font-mono">cache-01<\/dd>/)
    expect(markup).toMatch(/<dd>3 d 4 h<\/dd>/)
    expect(markup).toContain('data-kv="uptime"')
  })

  it('marks the pairs layout and its label width', () => {
    const markup = html(createElement(KeyValueList, { items, layout: 'pairs', labelWidth: 'narrow', ruled: false }))
    expect(markup).toContain('data-layout="pairs"')
    expect(markup).toContain('data-label-width="narrow"')
    expect(markup).toContain('data-ruled="false"')
  })
})

describe('Notice', () => {
  it('announces danger as an alert and keeps the other tones quiet', () => {
    expect(html(createElement(Notice, { tone: 'danger' }, 'Failed'))).toContain('role="alert"')
    const info = html(createElement(Notice, { tone: 'info' }, 'Note'))
    expect(info).toContain('data-notice="info"')
    expect(info).not.toContain('role=')
    expect(html(createElement(Notice, { tone: 'warning', role: 'status' }, 'Stale'))).toContain('role="status"')
  })

  it('carries the tone in a glyph as well as the colour, unless dropped', () => {
    expect(html(createElement(Notice, { tone: 'warning' }, 'Stale'))).toContain('aria-hidden="true"')
    expect(html(createElement(Notice, { tone: 'warning', icon: false }, 'Stale'))).not.toContain('aria-hidden="true"')
  })
})

describe('AdminGrid', () => {
  it('names its layout for the container-query columns', () => {
    const markup = html(createElement(AdminGrid, { layout: 'main-side' }, createElement('div')))
    expect(markup).toContain('data-layout="main-side"')
    expect(markup).toContain('data-admin-grid')
  })
})

describe('panel states', () => {
  it('loads as a busy status with skeleton rows at the loaded height', () => {
    const markup = html(createElement(PanelLoading, { rows: 3, head: true }))
    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('data-panel-state="loading"')
    expect(markup.match(/data-slot="skeleton"/g)?.length).toBe(3)
  })

  it('fails as a danger alert with a retry, the same for a denied read', () => {
    const failed = html(createElement(PanelError, { message: 'Could not load', onRetry: () => {} }))
    expect(failed).toContain('data-query-state="error"')
    expect(failed).toContain('data-notice="danger"')
    expect(failed).toContain('<button')
    expect(failed).toContain('role="alert"')
  })

  it('is empty inside the panel with one phrase and an optional hint', () => {
    const markup = html(createElement(PanelEmpty, { icon: 'inventory_2', title: 'No rules', hint: 'Add one' }))
    expect(markup).toContain('data-panel-state="empty"')
    expect(markup).toContain('No rules')
    expect(markup).toContain('Add one')
  })
})

describe('SegmentedFilter', () => {
  it('is a named group with exactly one pressed item carrying its hook', () => {
    const markup = html(createElement(SegmentedFilter, {
      label: 'Result',
      value: 'hit',
      options: [{ value: 'all', label: 'All' }, { value: 'hit', label: 'Hit' }],
      onChange: () => {},
      itemHook: 'data-result-filter',
      'data-view-switch': true,
    }))
    expect(markup).toMatch(/role="group"[^>]*aria-label="Result"|aria-label="Result"[^>]*role="group"/)
    expect(markup).toContain('data-view-switch')
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(markup).toMatch(/aria-pressed="true"[^>]*data-result-filter="hit"|data-result-filter="hit"[^>]*aria-pressed="true"/)
  })
})
