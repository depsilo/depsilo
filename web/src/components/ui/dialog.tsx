import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// shadcn/ui Dialog. Upstream centres the popup with fixed positioning; this
// build keeps a scroll viewport and caps the popup height instead, so the tall
// Admin forms stay reachable on short screens.
//
// Admin only, Control room anatomy (spec §6): the panel surface with radius
// 12 and E3 (plus the edge ring that dark relies on) over the scrim, no blur;
// a 56px header (title 16/24 600, the close icon button centred in it) and a
// 56px footer with right-aligned actions, each ruled off by a --divider line;
// 16px padding and 13/20 body text. DialogHeader, DialogFooter and a
// DialogTitle placed directly in the popup bleed to the popup edge, so they
// belong first and last in the popup (or the form that fills it).
function Dialog(props: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal(props: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 isolate z-50 bg-[var(--scrim)] duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
        className,
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeDisabled = false,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  closeDisabled?: boolean
}) {
  const { t } = useTranslation()
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:items-center">
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          className={cn(
            'relative grid min-w-0 grid-cols-1 max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] gap-4 overflow-y-auto rounded-xl bg-popover p-4 text-[13px] leading-5 text-popover-foreground shadow-[var(--panel-edge),var(--shadow-dialog)] duration-100 outline-none sm:max-w-lg data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <Tooltip>
              <TooltipTrigger render={
                <DialogPrimitive.Close
                  data-slot="dialog-close"
                  data-icon-button
                  disabled={closeDisabled}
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
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('-mx-4 -mt-4 flex min-h-14 flex-col justify-center gap-0.5 px-4 py-3 pr-14 shadow-[inset_0_-1px_0_var(--divider)]', className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('-mx-4 -mb-4 flex min-h-14 flex-wrap items-center justify-end gap-2 px-4 py-3 shadow-[inset_0_1px_0_var(--divider)]', className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        'text-[16px] leading-6 font-semibold',
        // Every Admin dialog opens with its title as the popup's first child:
        // that title becomes the 56px header band (a title inside
        // DialogHeader leaves the band to the header).
        '[[data-slot=dialog-content]>&:not(.sr-only)]:-mx-4 [[data-slot=dialog-content]>&:not(.sr-only)]:-mt-4 [[data-slot=dialog-content]>&:not(.sr-only)]:min-h-14 [[data-slot=dialog-content]>&:not(.sr-only)]:px-4 [[data-slot=dialog-content]>&:not(.sr-only)]:py-4 [[data-slot=dialog-content]>&:not(.sr-only)]:pr-14 [[data-slot=dialog-content]>&:not(.sr-only)]:shadow-[inset_0_-1px_0_var(--divider)]',
        className,
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-[13px] leading-5 text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
