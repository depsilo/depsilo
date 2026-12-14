import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import EcosystemIcon from '../src/components/EcosystemIcon'
import StatusMark, { HealthMark, type StatusMarkKind } from '../src/components/StatusMark'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../src/components/ui/table'

function attr(markup: string, name: string) {
  return new RegExp(`${name}="([^"]*)"`).exec(markup)?.[1]
}

describe('StatusMark', () => {
  const kinds: StatusMarkKind[] = [
    'ok', 'hit', 'fetched', 'slow', 'down', 'down-warning', 'blocked',
    'failed', 'standby', 'unknown', 'standby-down', 'live',
  ]

  it('renders every kind as a hidden mark unless it is labelled', () => {
    for (const kind of kinds) {
      const hidden = renderToStaticMarkup(createElement(StatusMark, { kind, title: kind }))
      expect(attr(hidden, 'data-status-mark')).toBe(kind)
      expect(attr(hidden, 'aria-hidden')).toBe('true')
      expect(attr(hidden, 'title')).toBe(kind)
      const named = renderToStaticMarkup(createElement(StatusMark, { kind, label: 'Down' }))
      expect(attr(named, 'role')).toBe('img')
      expect(attr(named, 'aria-label')).toBe('Down')
      expect(named).not.toContain('aria-hidden')
    }
  })

  it('tells problem states apart by shape, not colour alone', () => {
    const classes = (kind: StatusMarkKind) => attr(renderToStaticMarkup(createElement(StatusMark, { kind })), 'class') ?? ''
    expect(classes('ok')).toContain('rounded-full')
    expect(classes('slow')).toContain('clip-path')
    expect(classes('down')).toContain('rounded-[2px]')
    expect(classes('failed')).toContain('rotate-45')
    expect(classes('standby')).toContain('inset_0_0_0_1.5px')
  })

  it('maps an Upstream health status to its mark', () => {
    const kindOf = (status: 'healthy' | 'degraded' | 'failed' | 'unknown') =>
      attr(renderToStaticMarkup(createElement(HealthMark, { status })), 'data-status-mark')
    expect(kindOf('healthy')).toBe('ok')
    expect(kindOf('degraded')).toBe('slow')
    expect(kindOf('failed')).toBe('down')
    expect(kindOf('unknown')).toBe('unknown')
  })
})

describe('Table density', () => {
  function render(density?: 'compact' | 'default') {
    return renderToStaticMarkup(createElement(Table, { density },
      createElement(TableHeader, null, createElement(TableRow, null,
        createElement(TableHead, null, 'Name'),
        createElement(TableHead, { numeric: true, 'data-optional': true } as never, 'Size'))),
      createElement(TableBody, null, createElement(TableRow, { 'data-aggregate': true } as never,
        createElement(TableCell, { rowHeader: true }, 'rest'),
        createElement(TableCell, { numeric: true }, '42')))))
  }

  it('defaults to the list-page table with a head band and 32px rows', () => {
    const markup = render()
    expect(attr(markup, 'data-density')).toBe('default')
    expect(markup).toContain('h-[var(--ui-head-default,32px)] bg-muted')
    expect(markup).toContain('h-[var(--ui-row-default,40px)]')
  })

  it('renders the compact table with a ruled head and a lead cell', () => {
    const markup = render('compact')
    expect(attr(markup, 'data-density')).toBe('compact')
    expect(markup).toContain('h-[var(--ui-head,28px)]')
    expect(markup).not.toContain('bg-muted')
    expect(markup).toMatch(/<th[^>]*scope="row"[^>]*class="[^"]*font-medium text-foreground/)
  })

  it('aligns numbers right, drops optional columns, and never hovers the head', () => {
    const markup = render('compact')
    expect(markup).toMatch(/<th[^>]*class="[^"]*text-right[^"]*"[^>]*>Size/)
    expect(markup).toContain('data-[optional]:@max-[400px]/table:hidden')
    const [head, body] = markup.split('<tbody')
    expect(head).not.toContain('hover:bg-accent')
    expect(body).toContain('hover:bg-accent')
    expect(body).toContain('data-aggregate')
  })
})

describe('EcosystemIcon tints', () => {
  it('reads the Admin ECO_TINT colours from tokens, falling back to the brand colour', () => {
    const go = renderToStaticMarkup(createElement(EcosystemIcon, { type: 'go' }))
    expect(attr(go, 'fill')).toBe('#00ADD8')
    expect(attr(go, 'style')).toBe('fill:var(--eco-tint-go, #00ADD8)')
    const nuget = renderToStaticMarkup(createElement(EcosystemIcon, { type: 'nuget' }))
    expect(attr(nuget, 'style')).toMatch(/^fill:var\(--eco-tint-nuget, #[0-9A-F]{6}\)$/)
  })

  it('leaves untinted and monochrome icons as they were', () => {
    const npm = renderToStaticMarkup(createElement(EcosystemIcon, { type: 'npm', className: 'x' }))
    expect(attr(npm, 'class')).toBe('x')
    expect(npm).not.toContain('style=')
    const mono = renderToStaticMarkup(createElement(EcosystemIcon, { type: 'go', useColor: false, className: 'x' }))
    expect(attr(mono, 'class')).toBe('x')
    expect(attr(mono, 'fill')).toBe('currentColor')
    expect(mono).not.toContain('style=')
  })
})
