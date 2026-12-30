import { Toolbar } from '@base-ui/react/toolbar'
import { TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Pictures } from '@/local/pictures'
import { isRefused, stockOf } from '@/local/products'
import type { ProductInShop } from '@/local/sale-data'
import { SmallPicture } from '@/ui/small-picture'
import { UNKNOWN } from '@/ui/unknown'
import { priceWords, whyNot } from './sale-words'
import type { Sale } from './use-sale'

// The products that this branch sells most, to press (test/scenarios/POS-01.md, from S49 on).

export const quickSlot = 'quick-buttons'
/** By their numbers: those stay, whatever becomes of the name, the stock and how often each one is sold. null: a row that this device cannot read. */
export const quickOf = (products: readonly (ProductInShop | null)[]) => products.flatMap((each) => (each?.isQuick ? [each.id] : [])).toSorted((a, b) => a - b)

const place = 'pharmaflow-quick-folded'
/** Each device keeps its own: their screens are not the same. */
export function useFolded() {
  const [isFolded, setFolded] = useState(() => {
    let kept = null
    try { kept = localStorage.getItem(place) } catch { /* As on a new device. */ }
    // On a phone two lines of the bill have to fit (POS-02/S145).
    return kept === null ? matchMedia('(width < 40rem)').matches : kept === 'yes'
  })
  function fold(is: boolean) {
    setFolded(is)
    try { localStorage.setItem(place, is ? 'yes' : 'no') } catch { /* Until the page is loaded again. */ }
  }
  return [isFolded, fold] as const
}

/** In milliseconds. The click of a finger comes after the finger has left. */
const afterLeaving = 500

export function QuickButtons({ sale, ids, count, pictures, onPress }: { sale: Sale; ids: readonly number[]; count: number; pictures: Pictures | undefined; onPress: (id: number) => void }) {
  // As they were when somebody came with the mouse or a finger. Another one under it would be another product in the bill.
  const [shown, setShown] = useState(ids)
  const [isHeld, setHeld] = useState(false)
  if (!isHeld && shown !== ids) setShown(ids)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hold = () => { clearTimeout(leaving.current); setHeld(true) }
  const leave = () => { clearTimeout(leaving.current); leaving.current = setTimeout(() => setHeld(false), afterLeaving) }
  useEffect(() => () => clearTimeout(leaving.current), [])
  if (!shown.length) return null
  return (
    <Toolbar.Root
      aria-label="ปุ่มขายบ่อย" data-slot={quickSlot} onPointerEnter={hold} onPointerDown={hold} onPointerLeave={leave}
      className="mt-1.5 grid max-h-35 max-sm:max-h-33 grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2 overflow-y-auto overscroll-contain [@media(height>=56rem)]:max-h-66"
    >
      {shown.map((id) => (
        <Toolbar.Button
          key={id} onClick={() => onPress(id)}
          // Base UI presses with Space whatever was stopped before, such as the one in a code (use-scans.ts).
          onKeyDown={(event) => { if (event.defaultPrevented) event.preventBaseUIHandler() }}
          className="flex min-h-31 max-sm:min-h-30 min-w-0 flex-col items-stretch gap-0.5 rounded-md border border-input bg-card p-1.5 text-left -outline-offset-2 hover:bg-secondary"
        >
          <Quick sale={sale} id={id} count={count} pictures={pictures} />
        </Toolbar.Button>
      ))}
    </Toolbar.Root>
  )
}

/** The strength has a line of its own, and only the name and the reason are cut when they are long. Whatever changes while the page is open has the same room, so that no other button moves. */
function Quick({ sale, id, count, pictures }: { sale: Sale; id: number; count: number; pictures: Pictures | undefined }) {
  const product = sale.around.products.get(id)
  const name = product?.tradeName ?? sale.nameOf(id)
  const offer = product && sale.quickOffer(product, count)
  const stock = product && stockOf(product)
  /** It goes into the bill, so the price counts, and whether there is any. */
  const isTaken = !!product && !product.cannotSellBecause.some(isRefused)
  const why = !product ? 'เครื่องนี้อ่านข้อมูลของสินค้านี้ไม่ได้' : product.cannotSellBecause.length ? `${isTaken ? 'ยังรับเงินไม่ได้' : 'ขายไม่ได้'}: ${whyNot(product)}` : ''
  return (
    <>
      <span className="flex items-start gap-1.5">
        {pictures && <SmallPicture source={pictures(id)} />}
        <span title={name} className={`${why ? 'line-clamp-2' : 'line-clamp-3'} min-w-0 flex-1 text-sm leading-tight font-semibold wrap-anywhere`}>{name}</span>
      </span>
      <strong className="text-sm leading-tight font-semibold wrap-anywhere">{product && sale.nameOf(id).slice(name.length).trim()}</strong>
      <span className="mt-auto flex min-h-8 max-h-12 flex-col overflow-hidden text-xs leading-4 text-muted-foreground tabular-nums">
        {isTaken && <span className="flex flex-wrap gap-x-1.5">
          <span>{offer ? priceWords(offer.priced, offer.unit.name) : 'ไม่มีหน่วยที่ขายได้'}</span>
          {stock === 'out' ? <strong className="flex items-center gap-1 font-semibold text-foreground"><TriangleAlert className="size-3.5" />หมด</strong> : stock === 'unknown' && <span>ขายได้ {UNKNOWN}</span>}
        </span>}
        {why && <span title={why} className="line-clamp-2 wrap-anywhere">{why}</span>}
      </span>
    </>
  )
}
