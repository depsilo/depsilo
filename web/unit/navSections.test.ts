import { describe, expect, it } from 'vitest'

import { navSectionsFor } from '../src/admin/components/adminNavSections'
import { resolveAppRoute } from '../src/admin/routes'

const label = (group: { id: string }) => group.id
const ids = (sections: { id: string }[]) => sections.map(section => section.id)
const workspaces = ['overview', 'upstreams', 'cache', 'logs', 'security', 'projects']

describe('top bar sections by audience', () => {
  it('shows a visitor only the two public pages', () => {
    for (const session of ['anonymous', 'checking', 'unverified'] as const) {
      const sections = navSectionsFor(resolveAppRoute('/'), { session, isAdmin: false }, label)
      expect(ids(sections.public)).toEqual(['quickStart', 'status'])
      expect(sections.management).toEqual([])
      expect(sections.instance).toBeUndefined()
    }
  })

  it('never shows management from a role without a resolved principal', () => {
    const sections = navSectionsFor(resolveAppRoute('/'), { session: 'checking', isAdmin: true }, label)
    expect(sections.management).toEqual([])
    expect(sections.instance).toBeUndefined()
  })

  it('adds the six workspaces after the public pages for a read-only operator, without the gear', () => {
    const sections = navSectionsFor(resolveAppRoute('/admin/cache'), { session: 'signed-in', isAdmin: false }, label)
    expect(ids(sections.public)).toEqual(['quickStart', 'status'])
    expect(ids(sections.management)).toEqual(workspaces)
    expect(sections.instance).toBeUndefined()
  })

  it('adds instance management for an administrator', () => {
    const sections = navSectionsFor(resolveAppRoute('/admin/settings'), { session: 'signed-in', isAdmin: true }, label)
    expect(ids(sections.management)).toEqual(workspaces)
    expect(sections.instance).toMatchObject({ id: 'instance', href: '/admin/users', ariaCurrent: 'location', active: true })
  })

  it('marks the current page on its landing route and the group on its other routes', () => {
    const atRoot = navSectionsFor(resolveAppRoute('/'), { session: 'signed-in', isAdmin: true }, label)
    expect(atRoot.public.find(section => section.id === 'quickStart')?.ariaCurrent).toBe('page')
    expect(atRoot.management.every(section => section.ariaCurrent === undefined)).toBe(true)

    const atStatus = navSectionsFor(resolveAppRoute('/monitor'), { session: 'anonymous', isAdmin: false }, label)
    expect(atStatus.public.map(section => section.ariaCurrent)).toEqual([undefined, 'page'])

    const atIndexes = navSectionsFor(resolveAppRoute('/admin/indexes'), { session: 'signed-in', isAdmin: false }, label)
    expect(atIndexes.management.find(section => section.id === 'cache')?.ariaCurrent).toBe('location')

    const atAccount = navSectionsFor(resolveAppRoute('/admin/account'), { session: 'signed-in', isAdmin: false }, label)
    expect([...atAccount.public, ...atAccount.management].some(section => section.active)).toBe(false)
  })
})
