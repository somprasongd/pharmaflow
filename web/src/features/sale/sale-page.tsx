import { X } from 'lucide-react'
import { useRef } from 'react'
import { addProduct } from '@/local/cart'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { SaleCart } from './sale-cart'
import { SaleSearch } from './sale-search'
import { amountOf, whyNot } from './sale-words'
import { useSale, type SaleInput, type Trouble } from './use-sale'
import { useScans } from './use-scans'

/** Scan or search, and the cart (docs/design/03-screens-permissions.md section 2). As high as what it is in. */
export function SalePage(props: SaleInput) {
  const sale = useSale(props)
  const { cart, said, troubles, result, around } = sale
  const search = useRef<HTMLInputElement>(null)
  const keepFocus = useFocusKept(search)
  const goBack = () => search.current?.focus()

  useScans(search, sale.takeScan, sale.miss)

  const { priced } = result.checked
  const total = cart.lines.length ? priced?.totalSatang : 0
  const serverTime = formatDateTime(new Date(props.set.serverTime).toISOString())
  return (
    <div {...useScanGuard()} className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] min-[60rem]:grid-cols-[minmax(0,1fr)_22rem] min-[60rem]:grid-rows-1">
      <section aria-label="ใส่สินค้า" className="flex min-h-0 min-w-0 flex-col gap-3 p-3 md:p-4">
        <SaleSearch
          {...sale} input={search} onCode={sale.take}
          onPick={({ product }, quantity) => {
            const offer = sale.offerOf(product, quantity)
            goBack()
            // Without a unit the cart refuses it, and says so.
            sale.add(product, offer?.unit ?? { id: 0, name: `หน่วย${UNKNOWN}` }, quantity)
          }}
        />
        {troubles.length > 0 && <div className="flex max-h-[40%] min-h-16 shrink-4 flex-col gap-2 overflow-y-auto">{troubles.map((trouble) => <TroubleNotice key={trouble.id} trouble={trouble} onClose={() => { keepFocus(); sale.close(trouble.id) }} onPick={(place, quantity) => { keepFocus(); sale.close(trouble.id); sale.add(place.product, place.unit, quantity) }} />)}</div>}
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 empty:hidden">
          {said && <><span className="min-w-0 font-semibold wrap-anywhere">{said.text}</span>{said.undo && <Button variant="outline" size="sm" onClick={() => {
            const { productId, unitId, quantity } = said.undo!
            keepFocus()
            sale.run(sale.nameOf(productId), (its, now) => addProduct(its, now, productId, unitId, quantity), (did) => ({ text: `เอา ${sale.nameOf(productId)} กลับมาแล้ว`, line: did.into ?? did.cart.lines.find((l) => l.productId === productId && l.unitId === unitId)?.key ?? null }), productId)
          }}>เอากลับ</Button>}</>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card"><SaleCart sale={sale} onDone={goBack} onRemove={keepFocus} /></div>
      </section>
      <section aria-label="ยอดของบิล" className="flex min-h-0 flex-col gap-2 border-t border-border p-3 max-[60rem]:max-h-[45dvh] max-[60rem]:overflow-y-auto md:p-4 min-[60rem]:justify-end min-[60rem]:border-t-0 min-[60rem]:border-l">
        {!result.isSeller && <Notice kind="block" title={`บิลนี้เป็นของ ${props.staffName(cart.sellerId) ?? `คนที่${UNKNOWN}ชื่อ`}`}>คนที่ใช้เครื่องอยู่ตอนนี้แก้ไม่ได้ ให้คนเดิมกลับมาขายต่อ</Notice>}
        <p className="text-sm text-muted-foreground">ราคาและยอดคงเหลือ ณ {serverTime}{!around.products.size && ' · ยังไม่มีสินค้าในเครื่องนี้'}</p>
        <div className="flex flex-wrap items-end justify-between gap-x-3" role="status" aria-label="ต้องชำระ">
          <span className="font-display font-semibold">ต้องชำระ <span className="text-sm font-normal text-muted-foreground">{cart.lines.length} รายการ</span></span>
          <span className="ml-auto font-display text-amount font-semibold text-link tabular-nums">{amountOf(total)}</span>
        </div>
      </section>
    </div>
  )
}

type Place = NonNullable<Trouble['choices']>['places'][number]
function TroubleNotice({ trouble: { kind, title, text, choices }, onClose, onPick }: { trouble: Trouble; onClose: () => void; onPick: (place: Place, quantity: number) => void }) {
  return (
    <div className="flex shrink-0 items-start gap-1">
      <div className="min-w-0 flex-1"><Notice kind={kind} title={title} actions={choices && (
        <ul className="flex flex-col items-start gap-2">
          {choices.places.map((place) => {
            const words = `${productName(place.product)} · ${place.unit.name} · รูปแบบยา ${place.product.dosageForm ?? UNKNOWN}`
            return <li key={place.unit.id} className="wrap-anywhere">{place.because.length ? <>{words}: เลือกไม่ได้ {whyNot(place.product, place.because)}</>
              : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => onPick(place, choices.quantity)}>ใส่ {choices.quantity.toLocaleString('en-US')} {words}</Button>}</li>
          })}
        </ul>
      )}>{text && <p className="wrap-anywhere">{text}</p>}</Notice></div>
      <IconButton label={`ปิดข้อความ ${title}`} onClick={onClose}><X className="size-5" /></IconButton>
    </div>
  )
}
