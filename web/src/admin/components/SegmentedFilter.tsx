import type { ReactNode } from 'react'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

import './admin-parts.css'

export interface SegmentedOption<V extends string> {
  value: V
  /** The item's word; also the width the selected (600) item reserves. */
  label: string
  /** Optional richer content (a mark, a count); the label is used when absent. */
  content?: ReactNode
  /** The item cannot be chosen now (a filter with nothing to show). */
  disabled?: boolean
}

interface SegmentedFilterProps<V extends string> {
  /** The group's accessible name (情报视图, 结果, 按健康状态筛选上游源 …). */
  label: string
  value: V
  options: readonly SegmentedOption<V>[]
  onChange: (value: V) => void
  /** Toolbars use sm (28 track); header bands md. Both are 44 on touch. */
  size?: 'sm' | 'md'
  /** The `data-*` attribute each item carries with its value, for tests and styles. */
  itemHook?: `data-${string}`
  className?: string
  /** Rest attributes for the group (data hooks). */
  [hook: `data-${string}`]: unknown
}

/**
 * The Admin's single-choice segmented filter (spec §6 segmented control):
 * the view switch of a workspace (Security, Quarantine), a list's result
 * filter (access logs, audit) and the Upstreams health filter. One item is
 * always pressed: pressing the current one keeps it. The items are a group
 * of toggle buttons (arrow keys move between them), not a tablist, because
 * the header band already carries the workspace's tabs. A narrow container
 * lets the track scroll rather than push the page sideways.
 */
export default function SegmentedFilter<V extends string>({
  label,
  value,
  options,
  onChange,
  size = 'sm',
  itemHook,
  className,
  ...rest
}: SegmentedFilterProps<V>) {
  return (
    <ToggleGroup
      variant="segmented"
      size={size === 'sm' ? 'sm' : 'default'}
      value={[value]}
      onValueChange={values => {
        const next = options.find(option => option.value === values[0])
        if (next && next.value !== value) onChange(next.value)
      }}
      aria-label={label}
      className={cn('admin-segmented', className)}
      {...rest}
    >
      {options.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          label={option.label}
          disabled={option.disabled}
          {...(itemHook ? { [itemHook]: option.value } : {})}
        >
          {option.content ?? option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
