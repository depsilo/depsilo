import type { MouseEvent } from 'react'

import Icon, { type IconName } from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/**
 * Row actions that remove something (delete, purge, revoke, remove) stay
 * neutral and take the danger colour only on hover and keyboard focus; the
 * confirmation dialog carries the warning. Add to a ghost or outline Button.
 */
export const dangerOnHover = 'hover:text-danger-text focus-visible:text-danger-text'

interface RowIconActionProps {
  /** Accessible name and tooltip; name the row's item ("删除 lodash"). */
  label: string
  icon: IconName
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  /** Shows a spinning glyph and aria-busy while the row's request runs. */
  busy?: boolean
  disabled?: boolean
  /** A removing action: danger colour on hover and focus only. */
  danger?: boolean
}

/**
 * A row's ghost icon action (24px on fine pointers, 40 on touch) with a
 * tooltip. The click does not reach the row, so a row that opens a sheet
 * stays closed.
 */
export default function RowIconAction({ label, icon, onClick, busy, disabled, danger }: RowIconActionProps) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-icon-button
          aria-label={label}
          aria-busy={busy || undefined}
          disabled={disabled}
          className={cn(danger && dangerOnHover)}
          onClick={(event) => { event.stopPropagation(); onClick(event) }}
        />
      }>
        <Icon name={busy ? 'progress_activity' : icon} size="sm" className={busy ? 'animate-spin motion-reduce:animate-none' : undefined} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
