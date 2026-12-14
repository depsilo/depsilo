import { useLayoutEffect, useRef, useState } from 'react'

export interface BoxSize {
  width: number
  height: number
}

/**
 * The content size of one element, kept current by a ResizeObserver. The
 * first value is read before paint, so a chart draws at its real size on the
 * first frame. Sizes are rounded to whole pixels to avoid sub-pixel churn.
 */
export function useBoxSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState<BoxSize>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = (width: number, height: number) => {
      const next = { width: Math.round(width), height: Math.round(height) }
      setSize(previous => (previous.width === next.width && previous.height === next.height ? previous : next))
    }
    update(element.clientWidth, element.clientHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const box = entries[0]?.contentRect
      if (box) update(box.width, box.height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}
