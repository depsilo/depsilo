import { describe, expect, it } from 'vitest'
import { ecosystemDefaults, setupEcosystemPayload, type UpstreamDefault } from '../src/setup/defaults'

const pypi = ecosystemDefaults.find(ecosystem => ecosystem.key === 'pypi')!
const copies = (rows: readonly UpstreamDefault[]) => rows.map(row => ({ ...row, repos: row.repos ? [...row.repos] : undefined }))

describe('setup ecosystem defaults', () => {
  it('lists Hugging Face with the official Hub as the only member trusted with tokens, and Helm without built-ins', () => {
    const huggingface = ecosystemDefaults.find(ecosystem => ecosystem.key === 'huggingface')
    expect(huggingface?.label).toBe('Hugging Face')
    expect(huggingface?.upstreams.filter(upstream => upstream.forward_credentials).map(upstream => upstream.url)).toEqual(['https://huggingface.co'])
    expect(ecosystemDefaults.find(ecosystem => ecosystem.key === 'helm')?.upstreams).toEqual([])
    expect(ecosystemDefaults.find(ecosystem => ecosystem.key === 'apt')?.upstreams.find(upstream => upstream.name === 'debian')?.repos)
      .toEqual(['debian', 'debian-security'])
  })

  it('submits untouched built-ins as builtin_upstreams', () => {
    expect(setupEcosystemPayload(pypi.upstreams, copies(pypi.upstreams))).toEqual({ builtin_upstreams: true, upstreams: [] })
  })

  it('keeps the built-ins and submits rows added after them', () => {
    const rows = [...copies(pypi.upstreams), { name: ' campus ', url: ' https://pypi.campus.example/ ', priority: 10 }]
    expect(setupEcosystemPayload(pypi.upstreams, rows)).toEqual({
      builtin_upstreams: true,
      upstreams: [{ name: 'campus', url: 'https://pypi.campus.example/', priority: 10 }],
    })
  })

  it('submits the rows themselves once a built-in is changed or removed', () => {
    const edited = copies(pypi.upstreams)
    edited[0] = { ...edited[0], priority: 1, official: undefined }
    const payload = setupEcosystemPayload(pypi.upstreams, edited)
    expect(payload.builtin_upstreams).toBe(false)
    expect(payload.upstreams.map(upstream => [upstream.name, upstream.priority])).toEqual([['tuna', 1], ['official', 10]])
    expect(payload.upstreams.every(upstream => !('official' in upstream))).toBe(true)

    expect(setupEcosystemPayload(pypi.upstreams, copies(pypi.upstreams).slice(1))).toMatchObject({ builtin_upstreams: false })
    expect(setupEcosystemPayload(pypi.upstreams, [])).toEqual({ builtin_upstreams: false, upstreams: [] })
  })

  it('submits repositories and token trust only where a row sets them', () => {
    expect(setupEcosystemPayload([], [
      { name: 'charts', url: 'https://charts.example', priority: 10, repos: [] },
      { name: 'hub', url: 'https://hf.example', priority: 10, forward_credentials: true, proxy: ' http://proxy.example:3128 ' },
    ])).toEqual({
      builtin_upstreams: false,
      upstreams: [
        { name: 'charts', url: 'https://charts.example', priority: 10 },
        { name: 'hub', url: 'https://hf.example', priority: 10, forward_credentials: true, proxy: 'http://proxy.example:3128' },
      ],
    })
  })
})
