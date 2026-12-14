import type { ComponentProps } from 'react'

import StatusMark, { type StatusMarkKind } from '@/components/StatusMark'
import { cn } from '@/lib/utils'

import './admin-parts.css'

interface MarkWordProps extends ComponentProps<'span'> {
  kind: StatusMarkKind
}

/**
 * A status mark and its word (命中, 拦截, 允许 …) in a table cell, a phone row
 * or a readout: the word carries the meaning, the mark repeats it (spec §6:
 * never colour alone, never an uppercase badge). One alignment for every list:
 * the box is one text line tall and sits on the cell's line, so the word
 * shares the baseline of the row's other cells.
 */
export function MarkWord({ kind, className, children, ...rest }: MarkWordProps) {
  return (
    <span className={cn('admin-markword', className)} data-outcome-mark={kind} {...rest}>
      <StatusMark kind={kind} />
      {children}
    </span>
  )
}
