import { describe, expect, it } from 'vitest'
import {
  defaultForwardCredentials,
  forwardsCredentialsToThirdParty,
  isHTTPURL,
  missingBuiltins,
  needsAttention,
  parseRepos,
  priorityTiers,
  unreachableByRole,
  upstreamBadges,
  upstreamRole,
  validRepos,
  validUpstreamURL,
} from '../src/lib/upstreamGroups'

describe('upstream priority groups', () => {
  it('splits an ecosystem into tiers, lowest number first, keeping the declared order within one', () => {
    const tiers = priorityTiers([
      { id: 3, priority: 10, name: 'tuna' },
      { id: 1, priority: 1, name: 'campus' },
      { id: 4, priority: 10, name: 'official' },
      { id: 9, priority: 20, name: 'fallback' },
    ])
    expect(tiers.map(tier => [tier.priority, tier.members.map(member => member.name)])).toEqual([
      [1, ['campus']],
      [10, ['tuna', 'official']],
      [20, ['fallback']],
    ])
  })

  it('names the role and the badges of a row', () => {
    expect(upstreamRole({})).toBeUndefined()
    expect(upstreamRole({ inUse: true })).toBe('in_use')
    expect(upstreamRole({ inUse: false })).toBe('standby')
    expect(upstreamBadges({ inUse: false, builtin: true, official: true, forwardCredentials: true }))
      .toEqual(['standby', 'builtin', 'official', 'forwards_credentials'])
    expect(upstreamBadges({})).toEqual([])
  })

  it('asks for attention only for a member in use', () => {
    const down = { healthy: false, avg_latency_ms: 0, has_observations: true }
    expect(needsAttention({ ...down, inUse: true })).toBe(true)
    expect(needsAttention({ ...down, inUse: false })).toBe(false)
    expect(needsAttention(down)).toBe(true)
    expect(needsAttention({ healthy: true, avg_latency_ms: 2500, has_observations: true, inUse: false })).toBe(false)
    expect(needsAttention({ healthy: true, avg_latency_ms: 40, has_observations: true, inUse: true })).toBe(false)
  })

  it('splits unreachable upstreams into faults in use and standbys', () => {
    const rows = [
      { name: 'goproxy-cn', healthy: true, in_use: true },
      { name: 'official', healthy: false, in_use: false },
      { name: 'campus', healthy: false, in_use: true },
      { name: 'unreported', healthy: false },
      { name: 'spare', healthy: true, in_use: false },
    ]
    const { inUse, standby } = unreachableByRole(rows)
    expect(inUse.map(row => row.name)).toEqual(['campus', 'unreported'])
    expect(standby.map(row => row.name)).toEqual(['official'])
    expect(unreachableByRole([])).toEqual({ inUse: [], standby: [] })
  })

  it('warns about any host but the official Hub that receives client tokens', () => {
    expect(defaultForwardCredentials('https://huggingface.co/')).toBe(true)
    expect(defaultForwardCredentials('https://hf-mirror.com')).toBe(false)
    expect(forwardsCredentialsToThirdParty('https://huggingface.co', true)).toBe(false)
    expect(forwardsCredentialsToThirdParty('https://hf.internal.example', true)).toBe(true)
    expect(forwardsCredentialsToThirdParty('https://hf.internal.example', false)).toBe(false)
    expect(forwardsCredentialsToThirdParty('http://huggingface.co', true)).toBe(true)
  })

  it('lists the built-ins whose names no row of the ecosystem holds', () => {
    expect(missingBuiltins(['tuna', 'official'], [{ name: 'tuna' }])).toEqual(['official'])
    // A built-in an operator changed keeps its name: Restore cannot add it
    // back, so it is not missing.
    expect(missingBuiltins(['tuna', 'official'], [{ name: 'tuna' }, { name: 'official' }])).toEqual([])
    expect(missingBuiltins([], [{ name: 'charts' }])).toEqual([])
  })

  it('parses and checks repository lists as the server does', () => {
    expect(parseRepos(' debian, debian-security  debian ')).toEqual(['debian', 'debian-security'])
    expect(parseRepos('')).toEqual([])
    expect(validRepos(['debian', 'ubuntu-ports'])).toBe(true)
    expect(validRepos(['Debian'])).toBe(false)
    expect(validRepos(['debian/'])).toBe(false)
  })

  // Cases from TestValidateUpstreamURL in internal/config: the server
  // refuses each of the second list at setup, at every start and in Admin.
  it('checks an Upstream URL as the server does', () => {
    for (const accepted of [
      'https://pypi.org',
      'https://pypi.org/simple/',
      'http://127.0.0.1:8081/repository/pypi/simple',
      'https://[::1]:8443/simple',
      'HTTPS://Mirrors.Example.edu/pypi/web/simple',
      'https://user:private%2Ftoken@registry.example/npm/',
      'https://registry.example/a%20b',
    ]) {
      expect(validUpstreamURL(accepted), accepted).toBe(true)
    }
    for (const refused of [
      '',
      'pypi.org/simple',
      '/simple',
      'ftp://mirror.example/pypi',
      'file:///srv/pypi',
      'https:mirror.example',
      'https:///simple',
      'https://:8443/simple',
      'https://mirror.example/simple?team=web',
      'https://mirror.example/simple?',
      'https://mirror.example/simple#frag',
      'https://mirror.example/simple#',
    ]) {
      expect(validUpstreamURL(refused), refused).toBe(false)
    }
  })

  it('checks a proxy URL by its scheme and host alone', () => {
    for (const accepted of ['http://127.0.0.1:7890', 'https://user:secret@proxy.example', 'http://proxy.example/?a=b']) {
      expect(isHTTPURL(accepted), accepted).toBe(true)
    }
    for (const refused of ['', 'proxy.example:3128', '127.0.0.1:7890', 'socks5://127.0.0.1:1080', 'http://']) {
      expect(isHTTPURL(refused), refused).toBe(false)
    }
  })
})
