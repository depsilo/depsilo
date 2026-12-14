import { type RefObject, useLayoutEffect, useState } from 'react'

import { fitTile, type TileFit } from './fit'

const width = (element: Element | null) => (element ? element.getBoundingClientRect().width : 0)

export interface TileRefs {
  row1: RefObject<HTMLDivElement | null>
  row2: RefObject<HTMLDivElement | null>
  label: RefObject<HTMLButtonElement | null>
  delta: RefObject<HTMLSpanElement | null>
  value: RefObject<HTMLSpanElement | null>
}

/**
 * Applies the fit rule (fit.ts) to one tile: measured on every size change of
 * its rows and once more after web fonts load, never from the tile's height.
 * `contentKey` changes when the label, value or delta text changes. The
 * ResizeObserver's first callback runs before paint, so no overflow flashes.
 */
export function useTileFit({ row1, row2, label, delta, value }: TileRefs, hasMark: boolean, contentKey: string): TileFit {
  const [fit, setFit] = useState<TileFit>({ markYields: false, deltaYields: false })

  useLayoutEffect(() => {
    const first = row1.current
    const second = row2.current
    if (!first || !second || typeof ResizeObserver === 'undefined') return
    let active = true
    const measure = () => {
      if (!active) return
      const next = fitTile({
        row1: width(first),
        label: width(label.current),
        delta: width(delta.current),
        row2: width(second),
        value: width(value.current),
        hasMark,
      })
      setFit(previous => (previous.markYields === next.markYields && previous.deltaYields === next.deltaYields ? previous : next))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(first)
    observer.observe(second)
    void document.fonts?.ready.then(measure)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [row1, row2, label, delta, value, hasMark, contentKey])

  return fit
}
