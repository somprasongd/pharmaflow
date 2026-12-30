import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { CartLine } from '@/local/cart'
import { IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Picture } from '@/ui/stored-file'
import { UNKNOWN } from '@/ui/unknown'
import { formOf } from './sale-words'
import type { Sale } from './use-sale'

/** Of the only dialog that a scan goes through: it goes into the bill, and this closes (sale-page.tsx). */
export const pictureSlot = 'product-picture'

/** The picture of a line of the bill, to hold beside the box. What the line is of is said by the name, the strength and the unit. */
export function PictureDialog({ sale, line: { productId, unitId }, picture, focusAfter, onClose, children }: { sale: Pick<Sale, 'around' | 'nameOf'>; line: CartLine; picture: Blob; focusAfter: () => HTMLElement | null; onClose: () => void; children?: ReactNode }) {
  const name = sale.nameOf(productId)
  const product = sale.around.products.get(productId)
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent data-slot={pictureSlot} finalFocus={focusAfter}>
        <DialogHeader><DialogTitle className="flex-1 text-xl font-semibold wrap-anywhere">{name}</DialogTitle><IconButton label="ปิดรูป" onClick={onClose}><X className="size-5" /></IconButton></DialogHeader>
        <p className="px-5 pt-3 text-lg wrap-anywhere">หน่วยในบิล <strong className="font-semibold">{product?.units.find(({ id }) => id === unitId)?.name ?? UNKNOWN}</strong>{product && <span className="block text-sm text-muted-foreground">{formOf(product)}</span>}</p>
        {children && <div className="px-5 pt-3">{children}</div>}
        <Picture blob={picture} words={`รูปของ ${name}`} height={800} className="m-3 max-h-[60dvh] max-w-[calc(100%-1.5rem)] min-h-0 self-center object-contain" />
      </DialogContent>
    </Dialog>
  )
}
