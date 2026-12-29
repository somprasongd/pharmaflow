import { Dialog as SheetPrimitive } from '@base-ui/react/dialog'
import { DialogOverlay, ToldOver } from './dialog'

export const Sheet = SheetPrimitive.Root

/** A panel along the left side, above the page. */
export function SheetContent({ className = '', ...rest }: Omit<SheetPrimitive.Popup.Props, 'className'> & { className?: string }) {
  return (
    <SheetPrimitive.Portal>
      <DialogOverlay />
      <SheetPrimitive.Popup data-slot="sheet-content" {...rest} className={`fixed inset-y-0 left-0 z-50 overflow-y-auto shadow-overlay ${className}`} />
      <ToldOver />
    </SheetPrimitive.Portal>
  )
}
