import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// One token set on :root (index.css) serves every page. A misspelt name
// leaves a declaration invalid at computed-value time (a transition falls
// back to 0s, a colour to `unset`), so every token a shared component reads
// must be declared there, and nothing may scope tokens per surface again.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const index = read('../src/index.css')

/** Body of the first top-level `selector {` block after `from`. */
function blockAfter(css: string, selector: string, from = 0): string {
  const start = css.indexOf(`\n${selector} {`, from)
  if (start < 0) throw new Error(`no ${selector} block`)
  return css.slice(start, css.indexOf('\n}', start))
}

/** Custom properties declared in every `selector { ... }` block, top level or nested one level (a media query). */
function declaredIn(css: string, selector: string): Set<string> {
  const names = new Set<string>()
  for (const indent of ['\n', '\n  ']) {
    for (let start = css.indexOf(`${indent}${selector} {`); start >= 0; start = css.indexOf(`${indent}${selector} {`, start + 1)) {
      const body = css.slice(start, css.indexOf(`${indent}}`, start))
      for (const match of body.matchAll(/(--[\w-]+)\s*:/g)) names.add(match[1])
    }
  }
  return names
}

/** `name: value` pairs of one block body. */
function values(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]))
}

const rootTokens = declaredIn(index, ':root')
const light = values(blockAfter(index, ':root', index.indexOf('the console tokens (light)')))
const dark = values(blockAfter(index, 'html.dark,\n[data-theme="dark"]'))
const literal = (value: string) => !value.startsWith('var(')

describe('the console token set', () => {
  it('lives on :root and in one dark block, with no surface scope', () => {
    expect(index).not.toMatch(/data-surface|@media \(prefers-color-scheme/)
    expect(index.match(/\[data-theme="dark"\] \{/g)).toHaveLength(1)
  })

  it('carries the console values on :root', () => {
    expect(light.get('--background')).toBe('#ffffff')
    expect(light.get('--foreground')).toBe('#0f1319')
    expect(light.get('--primary')).toBe('#2b5fda')
    expect(light.get('--accent')).toBe('#f3f5f7')
    expect(light.get('--font-display')).toBe('var(--font-sans)')
    expect(light.get('--radius')).toBe('var(--ui-radius-lg)')
    expect(light.get('--ui-radius-lg')).toBe('8px')
  })

  it('restates every literal colour of the light block in dark', () => {
    const colour = /^(#|rgb|oklch)/
    const literals = [...light].filter(([, value]) => literal(value) && colour.test(value)).map(([name]) => name)
    expect(literals.length).toBeGreaterThan(40)
    // Identity and code surfaces are the same in both themes.
    const same = /^--(logo-mark-accent|code-(bg|header|line|fg|muted|accent|danger))/
    for (const name of literals.filter(name => !same.test(name))) expect(dark.has(name), name).toBe(true)
    expect(dark.get('--background')).toBe('#0b0d11')
    expect(dark.get('--card')).toBe('#15181d')
  })

  it('writes the aliases once, so dark never re-declares them', () => {
    const aliases = [...light].filter(([, value]) => !literal(value)).map(([name]) => name)
    expect(aliases).toEqual(expect.arrayContaining(['--ring', '--card-foreground', '--popover', '--shadow-card']))
    for (const name of aliases) expect(dark.has(name), name).toBe(false)
  })

  it('maps the button and field sizes onto the --ui-control scale', () => {
    const controls = values(blockAfter(index, ':root', index.indexOf('/* Control tokens:')))
    expect(controls.get('--ui-btn-xs')).toBe('var(--ui-control-xs)')
    expect(controls.get('--ui-btn-sm')).toBe('var(--ui-control-sm)')
    expect(controls.get('--ui-btn-md')).toBe('var(--ui-control-md)')
    expect(controls.get('--ui-btn-lg')).toBe('var(--ui-control-lg)')
    expect(controls.get('--ui-btn-icon')).toBe('var(--ui-control-md)')
    expect(controls.get('--ui-field-h')).toBe('var(--ui-control-md)')
    expect(controls.get('--ui-field-h-sm')).toBe('var(--ui-control-sm)')
    expect(controls.get('--ui-transition-duration')).toBe('120ms')
  })

  it('raises the control scale to touch size on coarse pointers and phones', () => {
    const touch = index.slice(index.indexOf('@media (pointer: coarse), (max-width: 700px) {'))
    const raised = values(touch.slice(0, touch.indexOf('\n}')))
    expect(raised.get('--ui-control-md')).toBe('40px')
    expect(raised.get('--ui-target')).toBe('40px')
    expect(raised.get('--ui-seg-item-min')).toBe('40px')
  })
})

// Every file a page renders through reads only names :root declares; a read
// with a fallback (`var(--x, 44px)`) is safe whatever the name.
const sourceDir = fileURLToPath(new URL('../src/', import.meta.url))
const sourceFiles = readdirSync(sourceDir, { recursive: true, encoding: 'utf8' }).filter(name => /\.(css|tsx?)$/.test(name))
// Names a stylesheet or component declares for its own subtree.
const locallyDeclared = new Set(sourceFiles.flatMap(name => [...readFileSync(`${sourceDir}${name}`, 'utf8').matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1])))

describe('token readers', () => {
  it('include the shared primitives and the shell', () => {
    expect(sourceFiles).toEqual(expect.arrayContaining(['components/ui/button.tsx', 'components/heartbeat.css', 'admin/admin-shell.css']))
  })

  it.each(sourceFiles)('%s selects on no [data-surface]', name => {
    expect(readFileSync(`${sourceDir}${name}`, 'utf8')).not.toMatch(/data-surface|data-\[surface/)
  })

  it.each(sourceFiles.filter(name => name.startsWith('components/')))('%s reads --ui-* and --eco-tint-* tokens that :root defines, or with a fallback', name => {
    const source = readFileSync(`${sourceDir}${name}`, 'utf8')
    for (const [, token, next] of source.matchAll(/var\((--(?:ui|eco-tint)-[\w-]+)\s*([,)])/g)) {
      if (next === ',') continue
      expect(rootTokens, `${name}: ${token}`).toContain(token)
    }
  })

  it.each(sourceFiles)('%s reads only declared --ui-* tokens', name => {
    const source = readFileSync(`${sourceDir}${name}`, 'utf8')
    for (const [, token, next] of source.matchAll(/var\((--ui-[\w-]+)\s*([,)])/g)) {
      if (next === ',' || rootTokens.has(token)) continue
      expect(locallyDeclared, `${name}: ${token}`).toContain(token)
    }
  })

  it('see the transition tokens that the tables and badges read', () => {
    const reads = sourceFiles.flatMap(name => [...readFileSync(`${sourceDir}${name}`, 'utf8').matchAll(/var\((--ui-transition-[\w-]+)\)/g)].map(match => `${name} ${match[1]}`))
    expect(reads).toEqual(expect.arrayContaining(['components/ui/table.tsx --ui-transition-duration', 'components/ui/badge.tsx --ui-transition-duration']))
  })
})
