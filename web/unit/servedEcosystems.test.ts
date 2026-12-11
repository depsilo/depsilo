import { describe, expect, it } from 'vitest'
import { LANGUAGES, languageAdapters, managerAdapter } from '../src/lib/ecosystemData'
import { languageNotServedReason, notServedReason, servedEcosystems, servesLanguage } from '../src/lib/servedEcosystems'

const language = (id: string) => LANGUAGES.find(item => item.id === id)!

// The names internal/ecosystem/catalog.go gives the ecosystems; discover and
// the public stats report served ecosystems by these names.
const SERVER_ECOSYSTEMS = [
  'pypi', 'apt', 'npm', 'go', 'cargo', 'maven', 'rubygems', 'composer',
  'nuget', 'conda', 'cran', 'alpine', 'helm', 'huggingface', 'docker',
]

describe('served ecosystems in the Quick Start catalog', () => {
  it('maps each manager to the route its configuration uses', () => {
    const python = LANGUAGES.find(language => language.id === 'python')!
    const manager = (id: string) => python.managers.find(item => item.id === id)!
    expect(managerAdapter(python, manager('pip'))).toBe('pypi')
    expect(managerAdapter(python, manager('uv'))).toBe('pypi')
    expect(managerAdapter(python, manager('conda'))).toBe('conda')
    expect(languageAdapters(python)).toEqual(['pypi', 'conda'])
  })

  it('names only ecosystems the server can report', () => {
    for (const language of LANGUAGES) {
      for (const adapter of languageAdapters(language)) {
        expect(SERVER_ECOSYSTEMS, `${language.id} uses ${adapter}`).toContain(adapter)
      }
    }
  })

  it('labels nothing until the stats name the served ecosystems', () => {
    expect(servedEcosystems(undefined)).toBeUndefined()
    expect(servedEcosystems({} as { ecosystems: string[] })).toBeUndefined()
    const served = servedEcosystems({ ecosystems: ['pypi', 'npm'] })
    expect(served?.has('npm')).toBe(true)
    expect(served?.has('docker')).toBe(false)
  })

  it('says how a missing ecosystem is enabled, and nothing while the stats do not say', () => {
    const served = new Set(['pypi', 'npm'])
    expect(notServedReason('npm', served, false)).toBeNull()
    expect(notServedReason('docker', undefined, false)).toBeNull()
    expect(notServedReason('docker', served, false)).toBe('docker')
    expect(notServedReason('huggingface', served, false)).toBe('huggingface')
    expect(notServedReason('helm', served, false)).toBe('helm')
    expect(notServedReason('cargo', served, false)).toBe('other')
    // An isolated instance serves PyPI alone, whatever the ecosystem.
    expect(notServedReason('docker', new Set(['pypi']), true)).toBe('isolated')
  })

  // AI setup hands every manager of a language to the agent, so a language
  // counts as served while any of its managers is.
  it('judges a language by all of its managers', () => {
    expect(servesLanguage(language('python'), new Set(['conda']))).toBe(true)
    expect(languageNotServedReason(language('python'), new Set(['conda']), false)).toBeNull()
    expect(servesLanguage(language('kubernetes'), new Set(['pypi']))).toBe(false)
    expect(languageNotServedReason(language('kubernetes'), new Set(['pypi']), false)).toBe('helm')
    expect(languageNotServedReason(language('container'), new Set(['pypi']), false)).toBe('docker')
    expect(languageNotServedReason(language('huggingface'), new Set(['pypi']), false)).toBe('huggingface')
    expect(languageNotServedReason(language('rust'), new Set(['pypi']), false)).toBe('other')
    expect(languageNotServedReason(language('node'), new Set(['pypi']), true)).toBe('isolated')
    expect(servesLanguage(language('kubernetes'), undefined)).toBe(true)
    expect(languageNotServedReason(language('kubernetes'), undefined, false)).toBeNull()
  })
})
