import { useLayoutEffect, useRef, useState } from 'react'

import { FINE_TOKENS, widthClass, type SizeTokens, type WidthClass } from './balance'

export interface OverviewWidth {
  /** The Overview's own content width (the `overview` container), 0 before the first measure. */
  width: number
  cls: WidthClass
  tokens: SizeTokens
}

function readTokens(element: Element): SizeTokens {
  const style = getComputedStyle(element)
  const read = (name: string, fallback: number) => {
    const value = Number.parseFloat(style.getPropertyValue(name))
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  return {
    head: read('--ui-panel-head', FINE_TOKENS.head),
    slot: read('--ui-target', FINE_TOKENS.slot),
    row: read('--ui-row', FINE_TOKENS.row),
    tableHead: read('--ui-head', FINE_TOKENS.tableHead),
  }
}

/**
 * Measures the Overview container for the facts CSS cannot give a model: the
 * B2 column count (its overflow line names what the grid hides) and the
 * band-balancing row counts. Layout itself stays in container queries.
 */
export function useOverviewWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [state, setState] = useState<OverviewWidth>({ width: 0, cls: 'L', tokens: FINE_TOKENS })

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const width = Math.round(element.getBoundingClientRect().width)
      const tokens = readTokens(element)
      setState(previous => (
        previous.width === width && previous.tokens.head === tokens.head && previous.tokens.slot === tokens.slot
          && previous.tokens.row === tokens.row && previous.tokens.tableHead === tokens.tableHead
          ? previous : { width, cls: widthClass(width), tokens }
      ))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return { ref, ...state }
}
