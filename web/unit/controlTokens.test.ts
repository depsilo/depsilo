import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The control primitives read their Admin look from tokens (brief R-SYS-2,
// R-SYS-4). A misspelt or Admin-only name would leave a declaration invalid
// on the Portal and Setup, which render through :root, so every token a
// control reads must have a :root default, and the shared primitives must
// never select on [data-surface] themselves.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

const index = read('../src/index.css')
// The Admin's re-pointed values load with the Admin chunk.
const adminTheme = read('../src/admin/admin-theme.css')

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

const controlToken = /^--ui-(btn|focus|field|seg|tooltip|transition)-/
// Tokens that only the Admin defines, each read by an inherited property
// (colour, line height): undefined, var() computes as `unset`, which
// inherits, exactly as the primitive did before it read the token.
const inheritedWhenUnset = new Set([
  '--ui-btn-ghost-fg',
  '--ui-btn-ghost-icon-fg',
  '--ui-btn-outline-fg',
  '--ui-btn-leading-sm',
  '--ui-empty-title-leading',
  '--ui-empty-title-fg',
])
const rootTokens = declaredIn(index, ':root')
const adminTokens = [...declaredIn(adminTheme, ":root[data-surface='admin']")].filter(name => controlToken.test(name))

const uiDir = '../src/components/ui/'
const controlFiles = [
  ...readdirSync(fileURLToPath(new URL(uiDir, import.meta.url)))
    .filter(name => /^(button|toggle|toggle-group|segmented|input|select|native-select|textarea|field|label|tabs|tooltip|popover|dialog|sheet|switch|checkbox|sonner)\.tsx?$/.test(name))
    .map(name => `${uiDir}${name}`),
  '../src/components/SearchField.tsx',
  '../src/components/ThemeToggle.tsx',
  '../src/components/LangToggle.tsx',
  '../src/components/Toast.tsx',
  '../src/admin/components/TimeRangeControl.tsx',
]

describe('control tokens', () => {
  it('give the --ui-btn/--ui-field/--ui-seg/--ui-tooltip/--ui-transition tokens :root defaults and Admin values', () => {
    const own = [...rootTokens].filter(name => controlToken.test(name))
    expect(own.length).toBeGreaterThan(20)
    expect(adminTokens.length).toBeGreaterThan(15)
  })

  it('only re-point names the :root block defines', () => {
    for (const name of adminTokens) {
      if (!inheritedWhenUnset.has(name)) expect(rootTokens, name).toContain(name)
    }
  })

  it('map the Admin button and field sizes onto the --ui-control scale', () => {
    const value = (name: string) => adminTheme.match(new RegExp(`:root\\[data-surface='admin'\\] \\{[^}]*${name}:\\s*([^;]+);`))?.[1]
    expect(value('--ui-btn-xs')).toBe('var(--ui-control-xs)')
    expect(value('--ui-btn-sm')).toBe('var(--ui-control-sm)')
    expect(value('--ui-btn-md')).toBe('var(--ui-control-md)')
    expect(value('--ui-btn-lg')).toBe('var(--ui-control-lg)')
    expect(value('--ui-btn-icon')).toBe('var(--ui-control-md)')
    expect(value('--ui-field-h')).toBe('var(--ui-control-md)')
    expect(value('--ui-field-h-sm')).toBe('var(--ui-control-sm)')
  })

  it.each(controlFiles)('%s reads only defined --ui-* tokens and no [data-surface] selector', path => {
    const source = read(path)
    expect(source).not.toMatch(/data-surface|data-\[surface/)
    const used = new Set([...source.matchAll(/var\((--ui-[\w-]+)/g)].map(match => match[1]))
    for (const name of used) {
      if (!inheritedWhenUnset.has(name)) expect(rootTokens, `${path}: ${name}`).toContain(name)
    }
  })
})

// Badge, Empty and EcosystemIcon are shared with the Portal and Setup too, so
// they follow the same seam (brief R-SYS-4). The --eco-tint-* names exist only
// under the Admin; EcosystemIcon reads them with the brand colour as fallback.
const displayToken = /^--(ui-(badge|empty)|eco-tint)-/
const displayFiles = [
  '../src/components/ui/badge.tsx',
  '../src/components/ui/empty.tsx',
  '../src/components/EcosystemIcon.tsx',
]

describe('display tokens', () => {
  it('only re-point names the :root block defines, apart from inherited ones', () => {
    const admin = [...declaredIn(adminTheme, ":root[data-surface='admin']")].filter(name => /^--ui-(badge|empty)-/.test(name))
    expect(admin.length).toBeGreaterThan(15)
    for (const name of admin) {
      if (!inheritedWhenUnset.has(name)) expect(rootTokens, name).toContain(name)
    }
  })

  it.each(displayFiles)('%s reads only known display tokens and no [data-surface] selector', path => {
    const source = read(path)
    expect(source).not.toMatch(/data-surface|data-\[surface/)
    const used = new Set([...source.matchAll(/(?:var\(|')(--[\w-]+)/g)].map(match => match[1]).filter(name => displayToken.test(name)))
    for (const name of used) {
      if (name.startsWith('--eco-tint-')) expect(adminTheme, `${path}: ${name}`).toContain(`${name}:`)
      else if (!inheritedWhenUnset.has(name)) expect(rootTokens, `${path}: ${name}`).toContain(name)
    }
  })
})

// Every shared component file, its stylesheets included, leaves the Admin's
// look to admin/admin-theme.css: the Portal loads these files too, so none
// may select on [data-surface] itself.
const sharedDir = fileURLToPath(new URL('../src/components/', import.meta.url))
const sharedFiles = readdirSync(sharedDir, { recursive: true, encoding: 'utf8' }).filter(name => /\.(css|tsx?)$/.test(name))

describe('shared components', () => {
  it('include their stylesheets', () => {
    expect(sharedFiles).toContain('heartbeat.css')
  })

  it.each(sharedFiles)('%s selects on no [data-surface]', name => {
    expect(readFileSync(`${sharedDir}${name}`, 'utf8')).not.toMatch(/data-surface|data-\[surface/)
  })

  // A var() with no fallback whose name :root lacks is invalid at computed-
  // value time on the Portal and Setup: a transition-duration falls back to
  // 0s and the controls stop easing. Tables, cards, badges and every other
  // shared file count, not only the control list above; an Admin-only token
  // read with a fallback (`var(--ui-panel-head,44px)`) is safe everywhere.
  it.each(sharedFiles)('%s reads --ui-* tokens that :root defines, or with a fallback', name => {
    const source = readFileSync(`${sharedDir}${name}`, 'utf8')
    for (const [, token, next] of source.matchAll(/var\((--ui-[\w-]+)\s*([,)])/g)) {
      if (next === ',' || inheritedWhenUnset.has(token)) continue
      expect(rootTokens, `${name}: ${token}`).toContain(token)
    }
  })

  it('see the transition tokens that the tables and badges read', () => {
    const reads = sharedFiles.flatMap(name => [...readFileSync(`${sharedDir}${name}`, 'utf8').matchAll(/var\((--ui-transition-[\w-]+)\)/g)].map(match => `${name} ${match[1]}`))
    expect(reads).toEqual(expect.arrayContaining(['ui/table.tsx --ui-transition-duration', 'ui/badge.tsx --ui-transition-duration']))
  })
})
