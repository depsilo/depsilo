import { useLayoutEffect } from 'react'

/** The product surfaces that restyle the document: the Portal through index.css, the Admin through admin/admin-theme.css. */
export type DocumentSurface = 'portal' | 'admin'

/**
 * Marks `root` as `surface` and returns the release function. Releasing only
 * clears the attribute while it still names this surface, so when one surface
 * hands over to another in the same commit, the outgoing cleanup cannot erase
 * the incoming mark, whichever order React runs them in.
 */
export function claimDocumentSurface(root: Element, surface: DocumentSurface): () => void {
  root.setAttribute('data-surface', surface)
  return () => {
    if (root.getAttribute('data-surface') === surface) root.removeAttribute('data-surface')
  }
}

/**
 * Sets `data-surface` on <html> while the calling surface is mounted. The
 * attribute lives on the document, not on a wrapper, because Base UI dialogs,
 * selects and tooltips portal into <body> and must read the same tokens. A
 * layout effect runs before the first paint, so the Admin never flashes the
 * default palette. (The Portal claims its mark in a passive effect instead,
 * which keeps its paint sequence exactly as it was; see PortalApp.)
 */
export function useDocumentSurface(surface: DocumentSurface) {
  useLayoutEffect(() => claimDocumentSurface(document.documentElement, surface), [surface])
}
