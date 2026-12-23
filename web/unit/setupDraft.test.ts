import { describe, expect, it } from 'vitest'

import { ecosystemDefaults } from '../src/setup/defaults'
import {
  addUpstream,
  buildSetupRequest,
  initialSetupDraft,
  removeUpstream,
  toggleEcosystem,
  updateUpstream,
  validateSetupDraft,
  type SetupDraft,
} from '../src/setup/setupDraft'

const initial = initialSetupDraft({ listenPort: 8080, cacheAutomaticSizeGB: null })
const complete: SetupDraft = { ...initial, adminPassword: 'Str0ng-passphrase', confirmPassword: 'Str0ng-passphrase' }
const validate = (change: Partial<SetupDraft> = {}, tokenRequired = false) =>
  validateSetupDraft({ ...complete, ...change }, { tokenRequired })
const helmOnly = (rows: SetupDraft['upstreams'][string]) =>
  ({ selected: new Set(['helm']), upstreams: { ...initial.upstreams, helm: rows } })
const charts = { name: 'charts', url: 'https://charts.example', priority: 10 }

describe('initial setup draft', () => {
  it('starts from the port in use and every ecosystem that ships Upstreams', () => {
    expect(initial.port).toBe(8080)
    expect(initial.selected.has('helm')).toBe(false)
    expect(initial.selected.size).toBe(ecosystemDefaults.length - 1)
  })

  it('suggests the automatic cache size as the fixed one, or 20 GB when the server reports none', () => {
    expect(initial.cacheMode).toBe('automatic')
    expect(initial.cacheSizeGB).toBe('20')
    expect(initialSetupDraft({ listenPort: 1, cacheAutomaticSizeGB: 0 }).cacheSizeGB).toBe('20')
    expect(initialSetupDraft({ listenPort: 1, cacheAutomaticSizeGB: 137 }).cacheSizeGB).toBe('137')
  })

  it('only lacks the password', () => {
    expect(Object.keys(validateSetupDraft(initial, { tokenRequired: false }).errors)).toEqual(['adminPassword', 'confirmPassword'])
    expect(validate()).toMatchObject({ valid: true, errors: {}, configurationIssue: undefined })
  })
})

describe('setup field rules', () => {
  it.each<[string, Partial<SetupDraft>, keyof ReturnType<typeof validate>['errors'], string | undefined]>([
    ['a two-character username', { adminUsername: 'ab' }, 'adminUsername', 'setup.admin_username_error'],
    ['a username with a space around it', { adminUsername: 'admin ' }, 'adminUsername', 'setup.admin_username_error'],
    ['a username in another script', { adminUsername: '管理员' }, 'adminUsername', undefined],
    ['no password', { adminPassword: '' }, 'adminPassword', 'setup.password_required'],
    ['a short password', { adminPassword: 'Sh0rt!' }, 'adminPassword', 'setup.password_too_short'],
    ['a password with the username', { adminPassword: 'Admin-passphrase-1' }, 'adminPassword', 'setup.password_contains_username'],
    ['no confirmation', { confirmPassword: '' }, 'confirmPassword', 'setup.confirm_password_required'],
    ['another confirmation', { confirmPassword: 'different' }, 'confirmPassword', 'setup.password_mismatch'],
    ['port 0', { port: 0 }, 'port', 'setup.port_error'],
    ['port 65536', { port: 65536 }, 'port', 'setup.port_error'],
    ['port 65535', { port: 65535 }, 'port', undefined],
    ['a blank storage path', { storagePath: '  ' }, 'storagePath', 'setup.storage_path_error'],
    ['a fixed cache of 0 GB', { cacheMode: 'fixed', cacheSizeGB: '0' }, 'cacheSizeGB', 'setup.cache_size_error'],
    ['a fixed cache of 1.5 GB', { cacheMode: 'fixed', cacheSizeGB: '1.5' }, 'cacheSizeGB', 'setup.cache_size_error'],
    ['a fixed cache of 100001 GB', { cacheMode: 'fixed', cacheSizeGB: '100001' }, 'cacheSizeGB', 'setup.cache_size_error'],
    ['a fixed cache of 100000 GB', { cacheMode: 'fixed', cacheSizeGB: '100000' }, 'cacheSizeGB', undefined],
    ['a size left behind by the automatic cache', { cacheSizeGB: '' }, 'cacheSizeGB', undefined],
    ['a proxy without a scheme', { egressProxy: '127.0.0.1:7890' }, 'egressProxy', 'setup.egress_proxy_error'],
    ['a SOCKS proxy', { egressProxy: 'socks5://127.0.0.1:7890' }, 'egressProxy', 'setup.egress_proxy_error'],
    ['a proxy with spaces around it', { egressProxy: ' http://127.0.0.1:7890 ' }, 'egressProxy', undefined],
    ['no ecosystem', { selected: new Set() }, 'selected', 'setup.ecosystem_required'],
  ])('%s', (_, change, field, key) => {
    const validation = validate(change)
    expect(validation.errors[field]?.key).toBe(key)
    expect(validation.valid).toBe(key === undefined)
  })

  it('quotes the limits in a password error', () => {
    expect(validate({ adminPassword: 'Sh0rt!' }).errors.adminPassword?.params).toEqual({ min: 12, passphrase: 20, maxBytes: 72 })
  })

  it('asks for the bootstrap token only when the server requires it', () => {
    expect(validate({ bootstrapToken: ' ' }).valid).toBe(true)
    expect(validate({ bootstrapToken: ' ' }, true).errors.bootstrapToken?.key).toBe('setup.bootstrap_token_required')
    expect(validate({ bootstrapToken: 'token' }, true).valid).toBe(true)
  })
})

describe('first configuration issue', () => {
  it('follows the order of the page and leaves account errors to their fields', () => {
    const fixes: [Partial<SetupDraft>, string | undefined][] = [
      [{}, 'setup.port_error'],
      [{ port: 23333 }, 'setup.storage_path_error'],
      [{ storagePath: '/data' }, 'setup.cache_size_error'],
      [{ cacheSizeGB: '5' }, 'setup.egress_proxy_error'],
      [{ egressProxy: '' }, 'setup.ecosystem_required'],
      [{ selected: new Set(['helm']) }, 'setup.repository_required'],
      [helmOnly([charts]), undefined],
    ]
    let draft: SetupDraft = {
      ...initial, port: 0, storagePath: '', cacheMode: 'fixed', cacheSizeGB: '', egressProxy: 'proxy', selected: new Set(),
    }
    for (const [fix, key] of fixes) {
      draft = { ...draft, ...fix }
      const validation = validateSetupDraft(draft, { tokenRequired: true })
      expect(validation.configurationIssue?.key).toBe(key)
      expect(validation.valid).toBe(false)
    }
  })

  it('names the ecosystem that has no Upstream left', () => {
    expect(validate(helmOnly([])).configurationIssue)
      .toEqual({ key: 'setup.repository_required', params: { name: 'Helm (Kubernetes)' }, ecosystemKey: 'helm' })
    expect(validate({ upstreams: { ...initial.upstreams, pypi: [] } }).configurationIssue)
      .toEqual({ key: 'setup.upstream_required', params: { name: 'PyPI (pip)' }, ecosystemKey: 'pypi' })
  })

  it.each([
    ['a blank name', { ...charts, name: ' ' }],
    ['priority 0', { ...charts, priority: 0 }],
    ['a refused repository name', { ...charts, repos: ['Debian'] }],
  ])('refuses a row with %s', (_, row) => {
    expect(validate(helmOnly([row])).configurationIssue).toMatchObject({ key: 'setup.upstream_invalid', ecosystemKey: 'helm' })
  })

  it('marks every refused URL and reports the first bad row', () => {
    const query = { ...charts, url: 'https://charts.example?team=web' }
    const urls = validate(helmOnly([query, charts, { ...query, name: '' }]))
    expect(urls.invalidUpstreamURLs).toEqual({ helm: [0, 2] })
    expect(urls.configurationIssue?.key).toBe('setup.upstream_url_invalid')
    // Within one row the name comes before the URL.
    expect(validate(helmOnly([{ ...query, name: '' }])).configurationIssue?.key).toBe('setup.upstream_invalid')
  })

  it('ignores the rows of an ecosystem that is off', () => {
    const upstreams = { ...initial.upstreams, helm: [{ name: '', url: '', priority: 0 }] }
    expect(validate({ upstreams })).toMatchObject({ valid: true, configurationIssue: undefined })
    expect(validate({ upstreams }).invalidUpstreamURLs).not.toHaveProperty('helm')
  })
})

describe('setup draft edits', () => {
  it('switches an ecosystem on and off', () => {
    const on = { ...initial, ...toggleEcosystem(initial, 'helm') }
    expect(on.selected.has('helm')).toBe(true)
    expect(toggleEcosystem(on, 'helm').selected).toEqual(initial.selected)
    expect(initial.selected.has('helm')).toBe(false)
  })

  it('edits, adds and removes rows without changing the built-in defaults', () => {
    const before = structuredClone(ecosystemDefaults)
    const rows = initial.upstreams.pypi
    const official = rows.findIndex(row => row.official)
    const edited = updateUpstream(initial, 'pypi', official, { priority: 3 }).upstreams!.pypi
    expect(edited[official]).toEqual({ ...rows[official], priority: 3, official: undefined })
    expect(edited.filter((_, index) => index !== official)).toEqual(rows.filter((_, index) => index !== official))
    expect(addUpstream(initial, 'pypi').upstreams!.pypi).toEqual([...rows, { name: '', url: '', priority: 10 }])
    expect(removeUpstream(initial, 'pypi', 0).upstreams!.pypi).toEqual(rows.slice(1))
    expect(ecosystemDefaults).toEqual(before)
  })
})

describe('setup request', () => {
  it('submits untouched defaults as built-in Upstreams and an automatic cache', () => {
    const request = buildSetupRequest(complete)
    expect(request).toMatchObject({
      server: { port: 8080 },
      storage: { path: './data/cache' },
      admin: { username: 'admin', password: 'Str0ng-passphrase' },
      cache: { max_size_gb: 0 },
      egress: { upstream_proxy: '' },
    })
    expect(Object.keys(request.ecosystems!)).toEqual(ecosystemDefaults.map(ecosystem => ecosystem.key))
    expect(request.ecosystems!.pypi).toEqual({ enabled: true, builtin_upstreams: true, upstreams: [] })
    expect(request.ecosystems!.helm).toEqual({ enabled: false, builtin_upstreams: false, upstreams: [] })
  })

  it('trims the path and the proxy, and sends the username and password as typed', () => {
    expect(buildSetupRequest({
      ...complete,
      ...helmOnly([charts]),
      adminUsername: ' admin ',
      adminPassword: ' pass ',
      storagePath: ' /data ',
      egressProxy: ' http://127.0.0.1:7890 ',
      cacheMode: 'fixed',
      cacheSizeGB: '50',
    })).toMatchObject({
      storage: { path: '/data' },
      admin: { username: ' admin ', password: ' pass ' },
      ecosystems: {
        helm: { enabled: true, builtin_upstreams: false, upstreams: [charts] },
        pypi: { enabled: false, builtin_upstreams: false, upstreams: [] },
      },
      cache: { max_size_gb: 50 },
      egress: { upstream_proxy: 'http://127.0.0.1:7890' },
    })
  })
})
