import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { contentOf } from '@/local/approve'
import type { CheckedCart } from '@/local/cart-check'
import { newKey } from '@/local/new-key'
import { openBills, type Paid } from '@/local/open-bill'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BillDiscountRow } from './bill-discount'
import { countsOf, itemsOf, type Item, type Names } from './gate-items'
import { GatePanel } from './gate-panel'
import { SaleCart } from './sale-cart'
import { SaleSearch } from './sale-search'
import { amountOf, formOf, nameInSale, whyNot } from './sale-words'
import { useSale, type Payment, type SaleInput, type ToPay, type Trouble } from './use-sale'
import { useScans } from './use-scans'

export interface SalePageProps extends SaleInput {
  /** A bill of this many lines is not here any more: the page went away, or it waited in bills and was of another shop or device.
   *  isUnsure: a payment of it was begun, and nobody knows how that ended. */
  onGone?: (lines: number, isUnsure?: boolean) => void
  /** How many lines are in the cart, each time that it is another number, and 0 when this page goes. */
  onLines?: (lines: number) => void
  /** Opens the page to pay on, over this one and under the lock: it goes with the lock, or the next person would pay as the one before.
   *  End it with sold as soon as the bill is kept, also when both pages are gone by then, and give another billId. End it with back, or let it
   *  fail, when nothing was sold, so also when the page to pay on goes away. The bill waits for that end: it is not changed and not paid
   *  again. Missing: there is no such page yet, and the bill is only checked.
   *  Its buttons wait a moment (usePaused): a second press meant for this page may land on them. */
  onPay?: ((bill: Payment) => Promise<Paid>) | undefined
  /** Looks whether a bill was sold that nobody knows of, and shows it then (tellFound in open-bill.ts). isHere: whether this page still wants to hear it. */
  onUnsure?: (id: string, isHere: () => boolean) => Promise<void>
  /** The page to pay on is over this one, and says itself what becomes of the bill. */
  isPayOpen?: boolean
  /** Why nothing can be paid here now, whatever is in the bill. */
  whyNoPay?: string | undefined
  /** Something was scanned that is not in the bill, as something is open over this page. What is open says so too: this page is behind it. */
  onRefusedScan?: () => void
}

const waits = 'ยังไม่ได้เปิดหน้ารับเงิน เพราะยังไม่ได้ใช้ค่าในกล่องนี้'

/** Scan or search, and the cart (docs/design/03-screens-permissions.md section 2). As high as what it is in. */
export function SalePage({ onGone, onLines, onPay, onUnsure, isPayOpen, whyNoPay, onRefusedScan, ...props }: SalePageProps) {
  const [own] = useState(openBills)
  const { bills = own, set } = props
  const sale = useSale({ ...props, bills })
  const { cart, names, said, troubles, result, around, payment } = sale
  /** How the last payment of this bill ended, when the page to pay on was gone by then. */
  const word = useSyncExternalStore(bills.watch, () => bills.wordOf(cart.id))
  const soldBefore = useSyncExternalStore(bills.watch, () => bills.soldBefore(cart.id))
  const search = useRef<HTMLInputElement>(null)
  const keepFocus = useFocusKept(search)
  const goBack = () => search.current?.focus()

  /** moved: it was opened by a press to pay, and the bill was not as the page had shown it. */
  const [checking, setChecking] = useState<'asked' | 'moved' | null>(null)
  const isUnsure = bills.isUnsure(cart.id)
  // What is on the panel may be a price of after the sale.
  const look = useEffectEvent((id: string, isHere: () => boolean) => { void onUnsure?.(id, isHere) })
  useEffect(() => {
    if (!checking || !isUnsure) return
    let isHere = true
    look(cart.id, () => isHere)
    return () => { isHere = false }
  }, [checking, isUnsure, cart.id])
  if (checking && payment === 'sold') setChecking(null)
  // A dialog says so itself, also one that is not of this page.
  const isCovered = () => !!checking || !!payment || !!document.querySelector('[role=dialog]')
  function refuseScan(before?: string) { sale.refuseScan(before); onRefusedScan?.() }
  useScans(search, isCovered, (keys, before) => (isCovered() ? refuseScan(before) : sale.takeScan(keys, before)))
  /** The bill as the page knows it when somebody asks, which may be long after the press that began the payment. */
  const checkNow = useRef(sale.checkNow)
  useEffect(() => { checkNow.current = sale.checkNow })
  /** shown: what is on the screen. When it is not so any more, somebody has to see that before anybody pays. Otherwise the panel comes only for
   *  what stops the bill, and for a warning that whoever sells took no note of yet (docs/adr/0040-block-warn-or-review-later.md). */
  async function pay(shown: CheckedCart, isInPanel = false) {
    // At once, for two presses that come before the page is drawn again.
    if (bills.stateOf(cart.id)) return
    const bill = sale.checkNow()
    if (contentOf(bill.checked) !== contentOf(shown)) return setChecking('moved')
    if (!onPay || !bill.checked.mayPay || (!isInPanel && sale.newOf(bill.checked).length)) return setChecking('asked')
    await go(bill, isInPanel)
  }
  /** isInPanel: whoever pays saw all that the bill was checked with. */
  async function go(bill: ToPay, isInPanel: boolean) {
    if (isInPanel) sale.note(bill.checked)
    setChecking(null)
    if (whyNoPay) return sale.warn({ kind: 'block', title: 'ยังรับเงินไม่ได้', text: whyNoPay })
    function again() {
      const now = checkNow.current()
      if (contentOf(now.checked) === contentOf(bill.checked)) return now
      setChecking('moved')
      return null
    }
    try {
      await bills.pay(cart.id, async () => (onPay ? onPay({ ...bill, again, renew: () => { const next = newKey(); bills.renumber(cart.id, next); sale.renew(next) } }) : 'back'))
    } catch {
      sale.warn({ kind: 'block', title: 'เปิดหน้ารับเงินไม่สำเร็จ', text: 'บิลยังอยู่ครบ กดไปรับเงินอีกครั้ง' })
    }
  }
  function confirmInDate(shown: CheckedCart, pays: boolean) {
    const bill = sale.confirmInDate(shown)
    if (bill?.checked.mayPay && pays) void go(bill, true)
    return !!bill
  }
  /** since: what is told from there on is of what was typed. A block says that it does not count, so the amount is not what somebody means. */
  function payTyped(since: number) {
    for (const { id, title } of troubles) if (title === waits) sale.close(id)
    if (!troubles.some(({ id, kind }) => id >= since && kind === 'block')) void pay(result)
  }
  const typedNow = useRef(payTyped)
  useEffect(() => { typedNow.current = payTyped })
  /** Of the button and of F4. */
  function pressPay() {
    if (!cart.lines.length) return
    if (isCovered()) {
      // Of a price or a discount: it counts only once somebody takes it, and the dialog with it shows this (since).
      const isTyping = !checking && !payment && !!document.querySelector('[role=dialog] input')
      if (isTyping && !troubles.some(({ title }) => title === waits)) sale.warn({ kind: 'warn', title: waits, text: 'ใช้ค่านั้นหรือปิดกล่องก่อน แล้วกด F4 อีกครั้ง' })
      return
    }
    // What somebody typed in a field of the cart counts when the field is left (sale-cart.tsx). The next one sees the bill after it.
    if (document.activeElement instanceof HTMLInputElement && document.activeElement !== search.current) flushSync(goBack)
    typedNow.current(sale.nextId)
  }
  // Not F1, F3, F5, F11 or F12, which are of the browser.
  const pressF4 = useEffectEvent(() => { if (onPay && !whyNoPay) pressPay() })
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'F4' || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      if (!event.repeat) pressF4()
    }
    addEventListener('keydown', press)
    return () => removeEventListener('keydown', press)
  }, [])
  const tellLost = useEffectEvent((lines: number, isDoubt: boolean) => (isDoubt ? onGone?.(lines, true) : onGone?.(lines)))
  const { shopId, deviceId, installation, deviceAddedAt } = set
  useEffect(() => {
    const gone = bills.keep({ shopId, deviceId, installation, deviceAddedAt }, { cart, names })
    if (gone.lines) tellLost(gone.lines, gone.isUnsure)
  }, [bills, shopId, deviceId, installation, deviceAddedAt, cart, names])
  const tellLines = useEffectEvent((lines: number) => onLines?.(lines))
  const { length } = cart.lines
  useEffect(() => { tellLines(length); return () => tellLines(0) }, [length])
  const tellGone = useEffectEvent(() => { if (cart.lines.length) tellLost(cart.lines.length, bills.isUnsure(cart.id) || bills.stateOf(cart.id) === 'paying') })
  const isHere = useRef(false)
  // Not at once: make dev takes each new page away and puts it back in the same moment.
  useEffect(() => { isHere.current = true; return () => { isHere.current = false; queueMicrotask(() => { if (!isHere.current) tellGone() }) } }, [])

  const nameOfStaff = (id: number) => props.staffName(id) ?? `คนเลข ${id} ชื่อ${UNKNOWN}`
  const { priced } = result.checked
  const total = cart.lines.length ? priced?.totalSatang : 0
  const hasDrug = result.stops.some(({ because }) => because === 'not_built')
  const serverTime = formatDateTime(new Date(props.set.serverTime).toISOString())
  return (
    <div {...useScanGuard()} className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] min-[60rem]:grid-cols-[minmax(0,1fr)_22rem] min-[60rem]:grid-rows-1">
      <section aria-label="ใส่สินค้า" className="flex min-h-0 min-w-0 flex-col gap-3 p-3 md:p-4">
        <SaleSearch
          {...sale} input={search} onCode={(entry) => (isCovered() ? refuseScan() : sale.take(entry))}
          onPick={({ product }, quantity) => {
            goBack()
            // Without a unit the cart refuses it, and says so.
            sale.add(product, sale.offerOf(product, quantity)?.unit ?? { id: 0, name: `หน่วย${UNKNOWN}` }, quantity)
          }}
        />
        {troubles.length > 0 && <div className="flex max-h-[40%] min-h-16 shrink-4 flex-col gap-2 overflow-y-auto">{troubles.map((trouble) => <TroubleNotice key={trouble.id} trouble={trouble} onClose={() => { keepFocus(); sale.close(trouble.id) }} onPick={(code, place, quantity) => { keepFocus(); sale.close(trouble.id); sale.choose(code, place, quantity) }} />)}</div>}
        <p role="status" className="shrink-0 font-semibold wrap-anywhere empty:hidden">{said?.text}</p>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card"><SaleCart sale={sale} onDone={goBack} onRemove={keepFocus} search={() => search.current} staffName={nameOfStaff} /></div>
      </section>
      <section aria-label="ยอดของบิล" className="flex min-h-0 flex-col gap-2 border-t border-border p-3 max-[60rem]:max-h-[45dvh] max-[60rem]:overflow-y-auto md:p-4 min-[60rem]:justify-end min-[60rem]:border-t-0 min-[60rem]:border-l">
        {payment === 'paying' && !isPayOpen && <Notice kind="block" title="บิลนี้อยู่ที่หน้ารับเงิน" actions={<Button variant="outline" className="h-auto! min-h-control py-1.5 whitespace-normal!" onClick={() => { keepFocus(); bills.comeBack() }}>ยังไม่ได้รับเงิน กลับมาขายต่อ</Button>}>แก้หรือส่งไปรับเงินซ้ำไม่ได้ ถ้าหน้ารับเงินหายไปแล้ว ดูก่อนว่ารับเงินจากลูกค้าหรือยัง</Notice>}
        {!payment && [soldBefore, word].map((its) => its && <Notice key={its.title} kind={its.kind} title={its.title}>{its.text}</Notice>)}
        {payment === 'sold' && <Notice kind="block" title="บิลนี้ขายแล้ว">ยังไม่ได้เลขของบิลใหม่ จึงยังขายต่อไม่ได้</Notice>}
        {!payment && !result.isSeller && <Notice kind="block" title={`บิลนี้เป็นของ ${props.staffName(cart.sellerId) ?? `คนที่${UNKNOWN}ชื่อ`}`} actions={<Button variant="outline" onClick={() => { keepFocus(); sale.takeOver() }}>รับช่วงบิลนี้มาขายต่อ</Button>}>คนที่ใช้เครื่องอยู่ตอนนี้แก้หรือรับเงินไม่ได้จนกว่าจะรับช่วงบิล หรือให้คนเดิมกลับมาขายต่อ</Notice>}
        {!payment && hasDrug && <Notice kind="block" title="บิลที่มียาหรือสมุนไพรยังขายไม่ได้">ยังตรวจยาได้ไม่ครบ เอาออกแล้วขายต่อได้</Notice>}
        {result.changes.length > 0 && <StatusBadge kind="warn">{`ข้อมูลเปลี่ยนระหว่างขาย ${result.changes.length} ข้อ ต้องรับทราบก่อนรับเงิน`}</StatusBadge>}
        <p className="text-sm text-muted-foreground">ราคาและยอดคงเหลือ ณ {serverTime}{!around.products.size && ' · ยังไม่มีสินค้าในเครื่องนี้'}</p>
        {cart.lines.length > 0 && <BillDiscountRow sale={sale} staffName={nameOfStaff} search={() => search.current} />}
        {cart.lines.length > 0 && <FoundLine result={result} productName={sale.nameOf} staffName={nameOfStaff} isPaying={!!payment} onOpen={() => setChecking('asked')} />}
        <div className="flex flex-wrap items-end justify-between gap-x-3" role="status" aria-label="ต้องชำระ">
          <span className="font-display font-semibold">ต้องชำระ <span className="text-sm font-normal text-muted-foreground">{cart.lines.length} รายการ</span></span>
          <span className="ml-auto font-display text-amount font-semibold text-link tabular-nums">{amountOf(total)}</span>
        </div>
        {/* The field that somebody types in keeps the focus until the click, so that pressPay hears what comes of it. */}
        {cart.lines.length > 0 && <Button variant="action" busy={!!payment} shortcut={onPay && 'F4'} disabledReason={onPay && whyNoPay} onMouseDown={(event) => event.preventDefault()} onClick={pressPay}>{onPay ? 'ไปรับเงิน' : 'ตรวจก่อนรับเงิน'}</Button>}
      </section>
      {checking && (
        <GatePanel
          person={around.person.id} result={result} approvers={sale.approvers()} lost={sale.lost} fresh={sale.newOf(result)} isMoved={checking === 'moved'} isUnsure={isUnsure} checkPin={props.checkPin} productName={sale.nameOf} staffName={nameOfStaff}
          onAccept={sale.accept} onInDate={confirmInDate} onApprove={sale.approve} onPay={onPay && ((shown) => void pay(shown, true))} onClose={() => setChecking(null)}
        />
      )}
    </div>
  )
}

/** What the panel would say, in short. This device does not have the ceiling of a seller who is not here, so then nothing is said of that. As high when that is nothing, so that nothing beside it moves. On a narrow page the end of it is
 *  cut off: the warnings are first, and what nobody could check is last. isPaying: nothing of the bill may change, nor be confirmed. */
function FoundLine({ result, isPaying, onOpen, ...names }: Names & { result: CheckedCart; isPaying: boolean; onOpen: () => void }) {
  const items = itemsOf(result, names)
  const count = (isIn: (group: Item['group']) => boolean) => countsOf(items.filter(({ group }) => isIn(group)))
  const words = [count((g) => g === 'warning'), count((g) => g !== 'warning' && g !== 'unknown'), result.isSeller && result.listed.length ? 'ส่วนลดจะลงรายการให้เจ้าของดู' : '', count((g) => g === 'unknown')].filter(Boolean).join(' · ')
  return (
    <div role="group" aria-label="ผลตรวจของบิล" className="flex h-control-sm shrink-0 items-center justify-between gap-2 text-sm">
      <span className="min-w-0 truncate">{words || 'ไม่พบคำเตือนจากข้อมูลที่มี'}</span>
      {words && <Button size="sm" variant="outline" aria-label="ดูผลตรวจของบิล" busy={isPaying} onClick={onOpen}>ดู</Button>}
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
            const words = `${nameInSale(place.product)} · ${place.unit.name} · ${formOf(place.product)}`
            return <li key={place.unit.id} className="wrap-anywhere">{place.because.length ? <>{words}: เลือกไม่ได้ {whyNot(place.product, place.because)}</>
              : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => onPick(choices.code, place, choices.quantity)}>ใส่ {choices.quantity.toLocaleString('en-US')} {words}</Button>}</li>
          })}
        </ul>
      )}>{text && <p className="wrap-anywhere">{text}</p>}</Notice></div>
      <IconButton label={`ปิดข้อความ ${title}`} onClick={onClose}><X className="size-5" /></IconButton>
    </div>
  )
}
