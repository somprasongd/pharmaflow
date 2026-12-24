import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent } from 'react'

export const Dialog = DialogPrimitive.Root
export const DialogTitle = DialogPrimitive.Title
export const DialogDescription = DialogPrimitive.Description

export function DialogOverlay() {
  return <DialogPrimitive.Backdrop data-slot="dialog-overlay" className="fixed inset-0 z-50 bg-plum-950/50" />
}

const field = ':is(input, select, textarea):not([aria-hidden], [type=hidden], :disabled), [role=checkbox]:not([aria-disabled=true]), [role=radio][tabindex="0"]'

type DialogContentProps = Omit<DialogPrimitive.Popup.Props, 'className' | 'initialFocus' | 'onKeyDown'> & { className?: string }

/** Starts at the first field. Without a field it starts at the dialog itself, never at a button. */
export function DialogContent({ className = '', ...rest }: DialogContentProps) {
  const popup = useRef<HTMLDivElement>(null)
  return (
    <DialogPrimitive.Portal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={popup}
        data-slot="dialog-content"
        {...rest}
        initialFocus={() => popup.current?.querySelector<HTMLElement>(field) ?? popup.current}
        onKeyDown={useScanGuard()}
        className={`fixed inset-0 z-50 m-auto flex h-fit max-h-[94dvh] w-full max-w-[26rem] flex-col rounded-xl bg-popover text-popover-foreground shadow-overlay max-sm:mb-0 max-sm:max-w-none max-sm:rounded-b-none ${className}`}
      />
    </DialogPrimitive.Portal>
  )
}

export function DialogHeader({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div data-slot="dialog-header" {...rest} className={`flex items-center gap-2 border-b border-border py-3 pr-3 pl-5 ${className}`} />
}

export function DialogFooter({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div data-slot="dialog-footer" {...rest} className={`flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3 max-sm:[&>button]:flex-1 ${className}`} />
}

/** In milliseconds. A scanner that works as a keyboard is faster between two keys, a person is slower. */
const quickestPerson = 50

/**
 * Ignores the Enter that a barcode scanner types after a code, and the Enter that opened the dialog
 * and is still held down. Only a key that a person presses may choose a button.
 */
function useScanGuard() {
  const last = useRef(-Infinity)
  useLayoutEffect(() => {
    // The code may have started before the dialog was there.
    last.current = performance.now()
  }, [])
  return (event: KeyboardEvent) => {
    const scanned = !event.repeat && event.timeStamp - last.current < quickestPerson
    last.current = event.timeStamp
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
    // A code may also have a space in it, which presses a button too.
    if ((event.key === 'Enter' && (event.repeat || scanned)) || (event.key === ' ' && scanned && !typing)) event.preventDefault()
  }
}
