import { describe, expect, it } from 'vitest'
import { claimDocumentSurface } from '../src/hooks/useDocumentSurface'

function fakeRoot() {
  const attributes = new Map<string, string>()
  return {
    setAttribute: (name: string, value: string) => { attributes.set(name, value) },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    removeAttribute: (name: string) => { attributes.delete(name) },
  } as unknown as Element
}

describe('claimDocumentSurface', () => {
  it('marks the document and clears the mark on release', () => {
    const root = fakeRoot()
    const release = claimDocumentSurface(root, 'admin')
    expect(root.getAttribute('data-surface')).toBe('admin')
    release()
    expect(root.getAttribute('data-surface')).toBeNull()
  })

  it('keeps the incoming surface when the outgoing one releases after it', () => {
    const root = fakeRoot()
    const releasePortal = claimDocumentSurface(root, 'portal')
    const releaseAdmin = claimDocumentSurface(root, 'admin')
    releasePortal()
    expect(root.getAttribute('data-surface')).toBe('admin')
    releaseAdmin()
    expect(root.getAttribute('data-surface')).toBeNull()
  })

  it('hands over in the usual order too', () => {
    const root = fakeRoot()
    const releaseAdmin = claimDocumentSurface(root, 'admin')
    releaseAdmin()
    claimDocumentSurface(root, 'portal')
    expect(root.getAttribute('data-surface')).toBe('portal')
  })
})
