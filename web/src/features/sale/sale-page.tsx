import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { contentOf } from '@/local/approve'
import type { CheckedCart } from '@/local/cart-check'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice, StatusBadge } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { GatePanel } from './gate-panel'
import { SaleCart } from './sale-cart'
import { SaleSearch } from './sale-search'
import { amountOf, formOf, whyNot } from './sale-words'
import { useSale, type SaleInput, type ToPay, type Trouble } from './use-sale'
import { useScans } from './use-scans'

export interface SalePageProps extends SaleInput {
  /** The page went away with a bill of this many lines, which nobody has any more, unless bills has it. */
  onGone?: (lines: number) => void
  /** Opens the page to pay on, over this one, so that nothing in the bill can change. It ends when whoever sells is back, or when the bill
   *  is sold and there is another billId. Not called again before that. Missing: there is no such page yet, and the bill is only checked. */
  onPay?: ((bill: ToPay) => Promise<void>) | undefined
}

/** Scan or search, and the cart (docs/design/03-screens-permissions.md section 2). As high as what it is in. */
export function SalePage({ onGone, onPay, ...props }: SalePageProps) {
  const sale = useSale(props)
  const { cart, said, troubles, result, around } = sale
  const search = useRef<HTMLInputElement>(null)
  const keepFocus = useFocusKept(search)
  const goBack = () => search.current?.focus()

  const [isChecking, setChecking] = useState(false)
  const [isPaying, setPaying] = useState(false)
  // A dialog says so itself, also one that is not of this page.
  const isCovered = () => isChecking || isPaying || !!document.querySelector('[role=dialog]')
  useScans(search, isCovered, (keys, before) => (isCovered() ? sale.refuseScan(before) : sale.takeScan(keys, before)))
  // At once, for two presses that come before the page is drawn again.
  const isAway = useRef(false)
  /** shown: what is on the screen. When it is not so any more, somebody has to see that before anybody pays. */
  async function pay(shown: CheckedCart) {
    if (isAway.current) return
    const bill = sale.checkNow()
    if (!onPay || !bill.checked.mayPay || contentOf(bill.checked) !== contentOf(shown)) return setChecking(true)
    isAway.current = true
    setPaying(true)
    setChecking(false)
    try {
      await onPay(bill)
    } catch {
      sale.warn({ kind: 'block', title: 'เปิดหน้ารับเงินไม่สำเร็จ', text: 'บิลยังอยู่ครบ กดไปรับเงินอีกครั้ง' })
    } finally {
      isAway.current = false
      setPaying(false)
    }
  }
  const tellGone = useEffectEvent(() => { if (cart.lines.length) onGone?.(cart.lines.length) })
  useEffect(() => () => tellGone(), [])

  const { priced } = result.checked
  const total = cart.lines.length ? priced?.totalSatang : 0
  const serverTime = formatDateTime(new Date(props.set.serverTime).toISOString())
  return (
    <div {...useScanGuard()} className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] min-[60rem]:grid-cols-[minmax(0,1fr)_22rem] min-[60rem]:grid-rows-1">
      <section aria-label="ใส่สินค้า" className="flex min-h-0 min-w-0 flex-col gap-3 p-3 md:p-4">
        <SaleSearch
          {...sale} input={search} onCode={(entry) => (isCovered() ? sale.refuseScan() : sale.take(entry))}
          onPick={({ product }, quantity) => {
            goBack()
            // Without a unit the cart refuses it, and says so.
            sale.add(product, sale.offerOf(product, quantity)?.unit ?? { id: 0, name: `หน่วย${UNKNOWN}` }, quantity)
          }}
        />
        {troubles.length > 0 && <div className="flex max-h-[40%] min-h-16 shrink-4 flex-col gap-2 overflow-y-auto">{troubles.map((trouble) => <TroubleNotice key={trouble.id} trouble={trouble} onClose={() => { keepFocus(); sale.close(trouble.id) }} onPick={(code, place, quantity) => { keepFocus(); sale.close(trouble.id); sale.choose(code, place, quantity) }} />)}</div>}
        <p role="status" className="shrink-0 font-semibold wrap-anywhere empty:hidden">{said?.text}</p>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card"><SaleCart sale={sale} onDone={goBack} onRemove={keepFocus} /></div>
      </section>
      <section aria-label="ยอดของบิล" className="flex min-h-0 flex-col gap-2 border-t border-border p-3 max-[60rem]:max-h-[45dvh] max-[60rem]:overflow-y-auto md:p-4 min-[60rem]:justify-end min-[60rem]:border-t-0 min-[60rem]:border-l">
        {!result.isSeller && <Notice kind="block" title={`บิลนี้เป็นของ ${props.staffName(cart.sellerId) ?? `คนที่${UNKNOWN}ชื่อ`}`} actions={<Button variant="outline" onClick={() => { keepFocus(); sale.takeOver() }}>รับช่วงบิลนี้มาขายต่อ</Button>}>คนที่ใช้เครื่องอยู่ตอนนี้แก้หรือรับเงินไม่ได้จนกว่าจะรับช่วงบิล หรือให้คนเดิมกลับมาขายต่อ</Notice>}
        {result.changes.length > 0 && <StatusBadge kind="warn">{`ข้อมูลเปลี่ยนระหว่างขาย ${result.changes.length} ข้อ ต้องรับทราบก่อนรับเงิน`}</StatusBadge>}
        <p className="text-sm text-muted-foreground">ราคาและยอดคงเหลือ ณ {serverTime}{!around.products.size && ' · ยังไม่มีสินค้าในเครื่องนี้'}</p>
        <div className="flex flex-wrap items-end justify-between gap-x-3" role="status" aria-label="ต้องชำระ">
          <span className="font-display font-semibold">ต้องชำระ <span className="text-sm font-normal text-muted-foreground">{cart.lines.length} รายการ</span></span>
          <span className="ml-auto font-display text-amount font-semibold text-link tabular-nums">{amountOf(total)}</span>
        </div>
        {cart.lines.length > 0 && <Button variant="action" onClick={() => void pay(result)}>{onPay ? 'ไปรับเงิน' : 'ตรวจก่อนรับเงิน'}</Button>}
      </section>
      {isChecking && (
        <GatePanel
          person={around.person.id} result={result} approvers={sale.approvers()} lost={sale.lost} checkPin={props.checkPin} productName={sale.nameOf} staffName={(id) => props.staffName(id) ?? `คนเลข ${id} ชื่อ${UNKNOWN}`}
          onAccept={sale.accept} onApprove={sale.approve} onPay={onPay && ((shown) => void pay(shown))} onClose={() => setChecking(false)}
        />
      )}
    </div>
  )
}

type Place = NonNullable<Trouble['choices']>['places'][number]
function TroubleNotice({ trouble: { kind, title, text, choices }, onClose, onPick }: { trouble: Trouble; onClose: () => void; onPick: (code: string, place: Place, quantity: number) => void }) {
  return (
    <div className="flex shrink-0 items-start gap-1">
      <div className="min-w-0 flex-1"><Notice kind={kind} title={title} actions={choices && (
        <ul className="flex flex-col items-start gap-2">
          {choices.places.map((place) => {
            const words = `${productName(place.product)} · ${place.unit.name} · ${formOf(place.product)}`
            return <li key={place.unit.id} className="wrap-anywhere">{place.because.length ? <>{words}: เลือกไม่ได้ {whyNot(place.product, place.because)}</>
              : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => onPick(choices.code, place, choices.quantity)}>ใส่ {choices.quantity.toLocaleString('en-US')} {words}</Button>}</li>
          })}
        </ul>
      )}>{text && <p className="wrap-anywhere">{text}</p>}</Notice></div>
      <IconButton label={`ปิดข้อความ ${title}`} onClick={onClose}><X className="size-5" /></IconButton>
    </div>
  )
}
