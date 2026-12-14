import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

interface CopyIconButtonProps {
  /** Accessible name and tooltip: say what is copied ("复制代理地址"). */
  label: string
  /** True for a moment after a successful copy: a check in the ok tone. */
  copied: boolean
  onCopy: () => void
  disabled?: boolean
}

/**
 * The copy icon next to a machine value (URL, token, instance id): xs ghost,
 * neutral, a check in the ok tone right after copying. The caller owns the
 * clipboard call and any toast.
 */
export default function CopyIconButton({ label, copied, onCopy, disabled }: CopyIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-icon-button
          aria-label={label}
          disabled={disabled}
          className={cn('flex-none', copied && 'text-ok-text')}
          onClick={onCopy}
        />
      }>
        <Icon name={copied ? 'check' : 'content_copy'} size="sm" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
