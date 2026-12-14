import type { Key, ReactNode } from 'react'

import { cn } from '@/lib/utils'

import './admin-parts.css'

export interface KeyValueItem {
  /** Stable key; defaults to the label when it is a string. */
  id?: Key
  label: ReactNode
  value: ReactNode
  /** A machine identifier (host, IP, version, hash, cache key, URL, path): mono 12/18. */
  mono?: boolean
  /** Extra attributes for the row, such as a `data-*` hook a test reads. */
  rowProps?: Record<`data-${string}`, string | boolean | undefined>
}

interface KeyValueListProps {
  items: readonly KeyValueItem[]
  /**
   * `rows`: the Overview readout, 24px rows (28 touch), label muted left,
   * value right-aligned tabular, one line each (resources, settings summaries).
   * `pairs`: a label column (140px, `labelWidth` to change) and a value that
   * wraps, 32px minimum rows (detail sheets, confirmation dialogs); under a
   * 360px width the label sits above its value. Unruled pairs are the
   * compact facts of a phone row (12/18, no row padding).
   * `strip`: cells side by side, label above value, divided by rules (a
   * panel's readout strip: four across, two under 720px of width; unruled,
   * the two-column facts grid of a phone row).
   */
  layout?: 'rows' | 'pairs' | 'strip'
  /** Rule between rows (default true). */
  ruled?: boolean
  /** Label column of `pairs`: narrow 96, default 140, wide 200 (px). */
  labelWidth?: 'narrow' | 'default' | 'wide'
  className?: string
  'aria-label'?: string
}

/**
 * Aligned label/value readouts as a `<dl>` (spec §6 Runtime and Storage
 * readouts). One component for every key-value list, so labels and values
 * line up the same way on every page. Values are sans with tabular figures;
 * `mono` only for machine identifiers.
 */
export function KeyValueList({ items, layout = 'rows', ruled = true, labelWidth, className, ...rest }: KeyValueListProps) {
  return (
    <div className="admin-kv-frame">
      <dl
        className={cn('admin-kv', className)}
        data-layout={layout}
        data-ruled={ruled ? undefined : 'false'}
        data-label-width={labelWidth && labelWidth !== 'default' ? labelWidth : undefined}
        {...rest}
      >
        {items.map((item, index) => (
          <div
            key={item.id ?? (typeof item.label === 'string' ? item.label : index)}
            className={cn('admin-kv-row', !ruled && layout === 'rows' && 'shadow-none')}
            {...item.rowProps}
          >
            <dt>{item.label}</dt>
            <dd className={item.mono ? 'font-mono' : undefined}>{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
