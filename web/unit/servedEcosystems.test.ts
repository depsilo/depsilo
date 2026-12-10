import { describe, expect, it } from 'vitest'
import { LANGUAGES, languageAdapters, managerAdapter } from '../src/lib/ecosystemData'
import { servedEcosystems } from '../src/lib/servedEcosystems'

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
})
