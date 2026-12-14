import { Dialog as SheetPrimitive } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// shadcn/ui Sheet — the responsive edge panel. Admin only, Control room
// anatomy (spec §6): the panel surface with E3 and the edge ring over the
// scrim (no blur, no border line), radius 12 on the inner corners, a 56px
// header and footer ruled off by --divider, 16px padding, 13/20 text. Right
// sheets default to 480px (full width on phones); callers may set a width.
// Forced colours drop rings and shadows, so the panel and its header and
// footer rules then draw CanvasText lines instead.
function Sheet(props: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger(props: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose(props: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal(props: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-[var(--scrim)] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0',
        className,
      )}
      {...props}
    />
  )
}

// Edge panels keep an explicit rail width rather than upstream's `w-3/4`:
// the Admin navigation stays legible down to 320px, where 75% of the viewport
// no longer fits the brand block plus the reserved close-button space.
const sideClasses = {
  left: 'inset-y-0 left-0 h-full w-[min(320px,calc(100vw-40px))] rounded-r-xl data-starting-style:-translate-x-[2.5rem] data-ending-style:-translate-x-[2.5rem]',
  right:
    'inset-y-0 right-0 h-full w-[min(480px,100vw)] rounded-l-xl max-sm:rounded-none data-starting-style:translate-x-[2.5rem] data-ending-style:translate-x-[2.5rem]',
  top: 'inset-x-0 top-0 h-auto rounded-b-xl data-starting-style:-translate-y-[2.5rem] data-ending-style:-translate-y-[2.5rem]',
  bottom:
    'inset-x-0 bottom-0 h-auto rounded-t-xl data-starting-style:translate-y-[2.5rem] data-ending-style:translate-y-[2.5rem]',
} as const

function SheetContent({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: keyof typeof sideClasses
  showCloseButton?: boolean
}) {
  const { t } = useTranslation()
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Viewport className="fixed inset-0 z-50">
        <SheetPrimitive.Popup
          data-slot="sheet-content"
          data-side={side}
          className={cn(
            // The panel slides in but never fades: an opacity ramp makes the
            // panel translucent for a frame, which both reads as a flash and
            // makes a contrast audit sample blended text colours.
            'fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-[13px] leading-5 text-popover-foreground shadow-[var(--panel-edge),var(--shadow-dialog)] forced-colors:outline forced-colors:outline-1 forced-colors:outline-[CanvasText] transition-transform duration-200 ease-in-out',
            sideClasses[side],
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <Tooltip>
              <TooltipTrigger render={
                <SheetPrimitive.Close
                  data-slot="sheet-close"
                  data-icon-button
                  aria-label={t('common.close')}
                  className="absolute top-[calc((56px_-_var(--ui-btn-icon))/2)] right-3 text-foreground-2"
                  render={<Button variant="ghost" size="icon" />}
                />
              }>
                <X aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>{t('common.close')}</TooltipContent>
            </Tooltip>
          )}
        </SheetPrimitive.Popup>
      </SheetPrimitive.Viewport>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn('flex min-h-14 flex-col justify-center gap-0.5 px-4 py-3 pr-14 shadow-[inset_0_-1px_0_var(--divider)] forced-colors:border-b forced-colors:border-[CanvasText]', className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn('mt-auto flex min-h-14 flex-col gap-2 px-4 py-3 shadow-[inset_0_1px_0_var(--divider)] forced-colors:border-t forced-colors:border-[CanvasText] sm:flex-row sm:items-center sm:justify-end', className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-[16px] leading-6 font-semibold text-foreground', className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-[13px] leading-5 text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
}
