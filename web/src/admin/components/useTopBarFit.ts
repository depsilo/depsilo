import { type RefObject, useLayoutEffect } from 'react'

/**
 * How much of the top bar is shown, from everything to the least. Each level
 * hides one more thing than the one before; nothing it hides is lost, because
 * the navigation Sheet carries the public pages, the workspaces, instance
 * management, sign-in and the language and theme controls, and every control
 * in the bar keeps its name.
 */
const topBarFitLevels = ['full', 'no-icons', 'no-label', 'menu', 'compact', 'tight', 'minimal'] as const
type TopBarFitLevel = (typeof topBarFitLevels)[number]

/**
 * Under the 1024px breakpoint the signed-in bar's tabs always move into the
 * Sheet. The signed-out bar (two public tabs) has no such floor: it keeps its
 * tabs as long as they fit.
 */
const DESKTOP_QUERY = '(min-width: 1024px)'

/** The first level to try at this viewport width. */
function firstTopBarFitLevel(desktop: boolean, workspaces: boolean): TopBarFitLevel {
  return desktop || !workspaces ? 'full' : 'menu'
}

/**
 * Picks the fullest level whose row fits, writing it to `data-fit` on the bar.
 * The attribute is not React's (the bar never renders it), so a re-render
 * cannot undo it. Each step forces a synchronous layout, which is cheap at seven
 * levels and runs only when the width, the locale or the bar's content changes.
 */
function fitTopBar(bar: HTMLElement, row: HTMLElement, workspaces: boolean) {
  if (row.clientWidth === 0) return
  const desktop = window.matchMedia(DESKTOP_QUERY).matches
  const start = topBarFitLevels.indexOf(firstTopBarFitLevel(desktop, workspaces))
  for (let index = start; index < topBarFitLevels.length; index += 1) {
    bar.dataset.fit = topBarFitLevels[index]
    if (row.scrollWidth <= row.clientWidth) return
  }
}

/**
 * Keeps the bar at the fullest level that fits. `contentKey` changes whenever
 * the bar's content can change width: the locale, the version label, the
 * username, the session and the role-dependent controls. `workspaces` says
 * whether the bar holds the management tabs.
 */
export function useTopBarFit(
  barRef: RefObject<HTMLElement | null>,
  rowRef: RefObject<HTMLElement | null>,
  contentKey: string,
  workspaces: boolean,
) {
  useLayoutEffect(() => {
    const bar = barRef.current
    const row = rowRef.current
    if (!bar || !row) return undefined
    const refit = () => fitTopBar(bar, row, workspaces)
    refit()
    const observer = new ResizeObserver(refit)
    // The bar follows the viewport; its items change width with their content
    // (the version label arrives late), so they are observed too.
    observer.observe(bar)
    for (const item of Array.from(row.children)) observer.observe(item)
    // Web fonts can widen the labels after the first measurement.
    let active = true
    void document.fonts?.ready.then(() => { if (active) refit() })
    return () => {
      active = false
      observer.disconnect()
    }
  }, [barRef, rowRef, contentKey, workspaces])
}
