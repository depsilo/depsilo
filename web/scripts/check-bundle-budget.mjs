import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(webRoot, 'dist')
const assetsDir = path.join(distDir, 'assets')
const entryBudgetBytes = 450_000
const chunkBudgetBytes = 500_000
// Raised from 650 kB by the Portal brand surface (docs/brand tokens scoped to
// the anonymous Portal) plus the code-block scroll affordance, and to 655 kB by
// the SIEM audit-routing surface (exporter API client + audit-page section).
// The standard React Router data router adds ~55 kB uncompressed for navigation
// blocking across tabs/sidebar/history. This deliberately replaces partial,
// page-local leave prompts; no dependency version or lazy route seam changes.
// Raised to 713 kB by the shared UI layer: the base border-colour reset, the
// shared <details> chevron, and the Admin brand/filter/severity utilities.
// Raised to 714 kB for headroom by the first-run surface (browser-language
// default, first-run and loopback hints, client notes), which measured
// 712.99 kB after reshaping.
// Raised to 726 kB by security upgrades with no application change:
// react-router 8.3.0 -> 8.5.3 (+7.5 kB) and i18next 26.0.1 -> 26.7.2 (+7.9 kB),
// measured 724.12 kB.
// Raised to 738 kB on 2026-12-15 by the Admin visual language, measured
// 736.72 kB: the Tailwind utilities its components use (+10.4 kB), which
// share index.css's single utilities layer, and the token defaults the shared
// primitives read. Splitting the utilities layer per surface would reorder it
// and change which class wins.
// Its follow-up fixes read more tokens in the shared primitives through
// arbitrary classes, all in the entry CSS (the --ui-transition-* durations,
// the outline button's colour, the idle-tab hover), measured 737.43 kB, which
// left 0.57 kB of headroom.
// Lowered to 659 kB on 2026-12-16 by the single web app. The single console token set on :root replaced
// the Portal values and the lazily loaded Admin token layer instead of adding
// beside them, one shell replaced the Portal and Admin shells, the Quick
// Start-only rules left the entry stylesheet for its lazy chunk, and dead
// Portal-era rules and tokens were deleted: measured 657.66 kB / 288.81 kB
// estimated transfer. Never re-lazy the tokens; that brings back a palette
// flash on Setup and the loading views.
// Keep <2 kB headroom; the existing 320 kB transfer limit remains unchanged.
const initialAssetsBudgetBytes = 659_000
const initialAssetsTransferBudgetBytes = 320_000
const lazyModules = ['AppShell-', 'SetupWizard-', 'QuickStart-', 'StatusPage-']
// Anonymous visitors download the shell and the public pages but never a
// management page or Quick Start's signed-in client check: no page under
// src/admin/pages (except sign-in and SSO completion) and no VerifyStep chunk
// may be referenced by dist/index.html or reached through the static imports
// of the shell or a public page.
const publicAdminPages = new Set(['Login', 'AuthComplete'])
const signedInOnlyModules = ['VerifyStep']
const anonymousRoots = ['AppShell-', 'QuickStart-', 'StatusPage-']
const adminPagesDir = path.join(webRoot, 'src', 'admin', 'pages')

function formatBytes(bytes) {
  return `${(bytes / 1000).toFixed(2)} kB`
}

function cssAssetReferences(css, ownerName) {
  const references = []
  for (const match of css.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^'")\s]+))\s*\)/g)) {
    const reference = match[1] || match[2] || match[3]
    if (!reference || /^(?:data:|https?:|\/\/|#)/.test(reference)) continue

    const withoutSuffix = reference.split(/[?#]/, 1)[0]
    const name = withoutSuffix.startsWith('/assets/')
      ? withoutSuffix.slice('/assets/'.length)
      : path.posix.normalize(path.posix.join(path.posix.dirname(ownerName), withoutSuffix))
    if (name && !name.startsWith('../')) references.push(name)
  }
  return references
}

// Static imports of a built chunk (`import{a as b}from"./x.js"`, `import"./x.js"`);
// dynamic `import("./x.js")` calls are lazy and deliberately not matched.
function staticImports(code) {
  return [...code.matchAll(/\bimport\s*(?![\s(])(?:[\w$*{}\s,]+?from\s*)?["']\.\/([^"']+\.js)["']/g)].map((match) => match[1])
}

async function signedInOnlyFailures(html, chunkNames) {
  const pageNames = (await readdir(adminPagesDir))
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => name.slice(0, -'.tsx'.length))
    .filter((name) => !publicAdminPages.has(name))
  const signedInOnly = [...pageNames, ...signedInOnlyModules]
  const isSignedInOnly = (chunk) => signedInOnly.some((module) => chunk.startsWith(`${module}-`))
  const failures = []
  for (const chunk of chunkNames.filter(isSignedInOnly)) {
    if (html.includes(`/assets/${chunk}`)) failures.push(`signed-in chunk ${chunk} is referenced by dist/index.html`)
  }
  for (const prefix of anonymousRoots) {
    const root = chunkNames.find((name) => name.startsWith(prefix))
    if (!root) continue
    const seen = new Set()
    const pending = [root]
    while (pending.length > 0) {
      const name = pending.shift()
      if (!name || seen.has(name)) continue
      seen.add(name)
      if (name !== root && isSignedInOnly(name)) {
        failures.push(`signed-in chunk ${name} is a static import of ${root}`)
        continue
      }
      pending.push(...staticImports(await readFile(path.join(assetsDir, name), 'utf8')))
    }
  }
  for (const module of signedInOnlyModules) {
    if (!chunkNames.some((name) => name.startsWith(`${module}-`))) failures.push(`expected lazy chunk ${module}-*.js was not emitted`)
  }
  return failures
}

function estimatedTransferBytes(name, contents) {
  return /\.(?:css|html|js|json|svg|txt)$/.test(name)
    ? gzipSync(contents).byteLength
    : contents.byteLength
}

async function main() {
  const html = await readFile(path.join(distDir, 'index.html'), 'utf8')
  const entryMatch = html.match(/<script\b[^>]*\bsrc="\/assets\/([^"?]+\.js)"/)
  if (!entryMatch) {
    throw new Error('could not find the production entry script in dist/index.html')
  }

  const assetNames = await readdir(assetsDir)
  const assetNameSet = new Set(assetNames)
  const chunkNames = assetNames.filter((name) => name.endsWith('.js'))
  const chunks = await Promise.all(chunkNames.map(async (name) => ({
    name,
    bytes: (await stat(path.join(assetsDir, name))).size,
  })))
  chunks.sort((left, right) => right.bytes - left.bytes)

  const failures = []
  const directInitialAssetNames = [
    ...new Set(
      [...html.matchAll(/(?:src|href)="\/assets\/([^"?]+)"/g)].map((match) => match[1]),
    ),
  ]
  const initialAssets = []
  const pendingInitialAssetNames = [...directInitialAssetNames]
  const seenInitialAssetNames = new Set()
  while (pendingInitialAssetNames.length > 0) {
    const name = pendingInitialAssetNames.shift()
    if (!name || seenInitialAssetNames.has(name)) continue
    if (!assetNameSet.has(name)) {
      throw new Error(`initial asset ${name} is missing from dist/assets`)
    }

    seenInitialAssetNames.add(name)
    const contents = await readFile(path.join(assetsDir, name))
    initialAssets.push({
      name,
      bytes: contents.byteLength,
      transferBytes: estimatedTransferBytes(name, contents),
    })
    if (name.endsWith('.css')) {
      pendingInitialAssetNames.push(...cssAssetReferences(contents.toString('utf8'), name))
    }
  }
  const initialBytes = initialAssets.reduce((total, asset) => total + asset.bytes, 0)
  const initialTransferBytes = initialAssets.reduce((total, asset) => total + asset.transferBytes, 0)

  if (initialBytes > initialAssetsBudgetBytes) {
    failures.push(
      `initial asset graph is ${formatBytes(initialBytes)}; budget is ${formatBytes(initialAssetsBudgetBytes)}`,
    )
  }
  if (initialTransferBytes > initialAssetsTransferBudgetBytes) {
    failures.push(
      `initial asset graph is ${formatBytes(initialTransferBytes)} estimated transfer; budget is ${formatBytes(initialAssetsTransferBudgetBytes)}`,
    )
  }

  const entryName = entryMatch[1]
  const entry = chunks.find((chunk) => chunk.name === entryName)
  if (!entry) {
    failures.push(`entry chunk ${entryName} is missing from dist/assets`)
  } else if (entry.bytes > entryBudgetBytes) {
    failures.push(
      `entry chunk ${entry.name} is ${formatBytes(entry.bytes)}; budget is ${formatBytes(entryBudgetBytes)}`,
    )
  }

  for (const chunk of chunks) {
    if (chunk.bytes > chunkBudgetBytes) {
      failures.push(
        `chunk ${chunk.name} is ${formatBytes(chunk.bytes)}; budget is ${formatBytes(chunkBudgetBytes)}`,
      )
    }
  }

  for (const modulePrefix of lazyModules) {
    const chunk = chunks.find(({ name }) => name.startsWith(modulePrefix))
    if (!chunk) {
      failures.push(`expected lazy module chunk ${modulePrefix}*.js was not emitted`)
      continue
    }
    if (html.includes(`/assets/${chunk.name}`)) {
      failures.push(`lazy module ${chunk.name} is eagerly referenced by dist/index.html`)
    }
  }

  failures.push(...await signedInOnlyFailures(html, chunkNames))

  if (failures.length > 0) {
    throw new Error(`bundle budget failed:\n- ${failures.join('\n- ')}`)
  }

  const largest = chunks[0]
  console.log(
    `bundle budget OK: entry ${entry.name} ${formatBytes(entry.bytes)}, ` +
      `initial ${formatBytes(initialBytes)} / ${formatBytes(initialTransferBytes)} estimated transfer, ` +
      `largest ${largest.name} ${formatBytes(largest.bytes)}, ${lazyModules.length} lazy seams preserved`,
  )
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
