import { FileText, LayoutGrid, Pause, X } from 'lucide-react'
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { shownOf } from '@/local/added-products'
import { contentOf } from '@/local/approve'
import { areOfAnother, areOfThisOne, askAgain, isAsked, isPrescribedToAnother, setCustomer, setPrescription, type CartLine } from '@/local/cart'
import type { CheckedCart } from '@/local/cart-check'
import { newKey } from '@/local/new-key'
import { isRefused } from '@/local/products'
import { openBills, type Paid } from '@/local/open-bill'
import { isSameCash, type OtherPaid } from '@/local/paid'
import type { Pictures } from '@/local/pictures'
import type { SaleSet } from '@/local/sale-data'
import { saleKeys, watchSaleKeys, type SaleAction } from '@/local/sale-keys'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { tellOver, useScanGuard } from '@/ui/dialog'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BillDiscountRow } from './bill-discount'
import { FirstSteps, type FirstStepsProps } from './first-steps'
import { CartCosts, type AskCosts } from './cart-costs'
import { CartLabels, drugKeysOf } from './cart-labels'
import { CustomerDialog, CustomerRow, type Chosen, type Customers } from './customer-dialog'
import { CoverageLine } from './gate-coverage'
import { countsOf, coverageIn, itemsOf, withoutCoverage, type Item, type Names } from './gate-items'
import { GatePanel } from './gate-panel'
import { HistoryDialog, HistoryRow } from './history-dialog'
import { KeysDialog } from './keys-dialog'
import { NewProductDialog, type Central, type ToCreate } from './new-product-dialog'
import { ParkedDialog } from './parked-dialog'
import { takenWords } from './pay-words'
import { PictureDialog, pictureSlot } from './picture-dialog'
import { PrescriptionDialog, PrescriptionRow, what as prescribed } from './prescription-dialog'
import { QuickButtons, quickOf, quickSlot, useFolded } from './quick-buttons'
import { SaleCart } from './sale-cart'
import { SaleSearch } from './sale-search'
import { amountOf, formOf, nameInSale, notPaying, soldAs, whyNot } from './sale-words'
import { doubtWords, notMovedWords, notParked } from './till-words'
import { useKeys } from './use-keys'
import { toldSince, useSale, type Payment, type SaleInput, type ToPay, type Trouble } from './use-sale'
import { put, useScans } from './use-scans'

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
  /** Somebody pressed the key to go on or off duty. */
  onDutyKey?: (() => void) | undefined
  /** Whose PIN did not put them on duty, and why. The page around this says it too, but the panel covers that. */
  noDuty?: { title: string; text: string } | null
  /** Beside the search, as long as nothing is in the bill. */
  besideEmpty?: ReactNode
  /** All of the set, for the labels of what is in the cart. Missing: there are none here. */
  labelSet?: SaleSet
  /** Missing: the shop shows none here, and then nothing keeps room for them. */
  pictures?: Pictures | undefined
  /** Missing: what the shop still has to do is not known yet, or not told here. */
  firstSteps?: FirstStepsProps | undefined
  /** The server is there, so the central data can be searched. pull: get the data to sell with again, now. Missing: it is not there. */
  central?: Central | undefined
  /** What one of the base unit of each of these lots costs, from the server. Missing: whoever is here may not see that. */
  askCosts?: AskCosts | undefined
  /** To choose whose bill it is. Missing: whoever is here may not see the customers. */
  customers?: Customers | undefined
  /** Something was scanned that is not in the bill, as something is open over this page. What is open says so too: this page is behind it. */
  onRefusedScan?: () => void
}

/** Scan or search, and the cart (docs/design/03-screens-permissions.md section 2). As high as what it is in. */
export function SalePage({ onGone, onLines, onPay, onUnsure, isPayOpen, whyNoPay, onDutyKey, noDuty, besideEmpty, firstSteps, onRefusedScan, labelSet, pictures, central, askCosts, customers, ...props }: SalePageProps) {
  const [own] = useState(openBills)
  const { bills = own, set } = props
  const sale = useSale({ ...props, bills })
  const { cart, names, said, troubles, result, around, payment } = sale
  /** How the last payment of this bill ended, when the page to pay on was gone by then. */
  const word = useSyncExternalStore(bills.watch, () => bills.wordOf(cart.id))
  const isCustomerLost = useSyncExternalStore(bills.watch, () => bills.lostCustomer() === cart.id)
  const soldBefore = useSyncExternalStore(bills.watch, () => bills.soldBefore(cart.id))
  const taken = useSyncExternalStore(bills.watch, () => bills.takenOf(cart.id))
  const doubts = useSyncExternalStore(bills.watch, bills.doubts)
  const takenNote = taken && takenWords(taken.all, taken.by === around.person.id)
  const keys = useSyncExternalStore(watchSaleKeys, saleKeys)
  const search = useRef<HTMLInputElement>(null)
  const keepFocus = useFocusKept(search)
  const goBack = () => search.current?.focus()

  /** moved: it was opened by a press to pay, and the bill was not as the page had shown it. rounding: only what is to be paid in cash was not. coverage: to see how much could be checked. */
  const [checking, setChecking] = useState<'asked' | 'coverage' | 'moved' | 'rounding' | null>(null)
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
  /** Whoever compares a picture with the box goes on to scan the next one. */
  const isScanCovered = () => !!checking || !!payment || !!document.querySelector(`[role=dialog]:not([data-slot=${pictureSlot}])`)
  function refuseScan(before?: string) { sale.refuseScan(before); onRefusedScan?.() }
  useScans(search, isScanCovered, (code, before) => {
    if (isScanCovered()) return refuseScan(before)
    if (asking?.picture) setAsking(undefined)
    // The next key is for what was just scanned (doKey).
    if (lineInHand() !== undefined || document.activeElement?.closest(`[data-slot=${quickSlot}]`)) goBack()
    sale.takeScan(code, before)
  })
  /** The bill as the page knows it when somebody asks, which may be long after the press that began the payment. */
  const checkNow = useRef(sale.checkNow)
  useEffect(() => { checkNow.current = sale.checkNow })
  const seeWhy = useEffectEvent((now: string | undefined) => sale.closeOf(notPaying.stopped, now))
  useEffect(() => seeWhy(whyNoPay), [whyNoPay])
  /** Whatever comes of a new press to pay, what the last one said is over. */
  const pressedAgain = () => { for (const its of [notPaying.typing, notPaying.failed]) sale.closeOf(its) }
  /** shown: what is on the screen. When it is not so any more, somebody has to see that before anybody pays. Otherwise the panel comes only for
   *  what stops the bill, and for a warning that whoever sells took no note of yet (docs/adr/0040-block-warn-or-review-later.md). */
  async function pay(shown: CheckedCart, isInPanel = false) {
    // At once, for two presses that come before the page is drawn again.
    if (bills.stateOf(cart.id)) return
    pressedAgain()
    const bill = sale.checkNow()
    if (contentOf(bill.checked) !== contentOf(shown)) return setChecking('moved')
    if (!onPay || !bill.checked.mayPay || (!isInPanel && sale.newOf(bill.checked).length)) return setChecking('asked')
    await go(bill, isInPanel)
  }
  /** isInPanel: whoever pays saw all that the bill was checked with. */
  async function go(bill: ToPay, isInPanel: boolean) {
    if (isInPanel) sale.note(bill.checked)
    setChecking(null)
    pressedAgain()
    sale.closeOf(notPaying.stopped)
    if (whyNoPay) return sale.warn({ kind: 'block', title: notPaying.stopped, text: whyNoPay })
    function again(others: readonly OtherPaid[]) {
      const now = checkNow.current()
      const isSame = contentOf(now.checked) === contentOf(bill.checked)
      if (isSame && isSameCash(bill, now, others)) return now
      setChecking(isSame ? 'rounding' : 'moved')
      return null
    }
    try {
      await bills.pay(cart.id, async (round) => (onPay ? onPay({ ...bill, round, again, renew: () => { const next = newKey(); bills.renumber(cart.id, next); sale.renew(next) } }) : 'back'), { at: bill.around.at, total: bill.checked.checked.priced?.totalSatang ?? null })
    } catch {
      sale.warn({ kind: 'block', title: notPaying.failed, text: 'บิลยังอยู่ครบ กดไปรับเงินอีกครั้ง' })
    }
  }
  function confirmInDate(shown: CheckedCart, pays: boolean) {
    const bill = sale.confirmInDate(shown)
    if (bill?.checked.mayPay && pays) void go(bill, true)
    return !!bill
  }
  /** since: what is told from there on is of what was typed: that it does not count, or that a discount went with it. Somebody has to see that
   *  before the money is taken, and the next press goes on. */
  function payTyped(since: number) {
    pressedAgain()
    if (!troubles.some(({ id }) => id >= since)) void pay(result)
  }
  const typedNow = useRef(payTyped)
  useEffect(() => { typedNow.current = payTyped })
  /** What somebody typed or went to in a field of the cart counts when the field is left (sale-cart.tsx). The next one sees the bill after it. */
  function takeTyped() {
    const at = document.activeElement
    if ((at instanceof HTMLInputElement || at instanceof HTMLSelectElement) && at !== search.current) flushSync(goBack)
  }
  /** Of the button and of its key. */
  function pressPay() {
    if (!cart.lines.length) return
    if (isCovered()) {
      // Of a price or a discount: it counts only once somebody takes it, and the dialog with it shows this (since).
      const isTyping = !checking && !payment && !!document.querySelector('[role=dialog] input')
      if (!isTyping) return
      // Anew each time: one of before would be behind this dialog.
      sale.closeOf(notPaying.typing)
      sale.warn({ kind: 'warn', title: notPaying.typing, text: 'ใช้ค่านั้นหรือปิดกล่องก่อน แล้วไปรับเงินอีกครั้ง' })
      return
    }
    takeTyped()
    typedNow.current(sale.nextId)
  }
  /** Only where the bills are kept on this device. */
  const canPark = useSyncExternalStore(bills.watch, () => bills.isBrought(set))
  const waiting = useSyncExternalStore(bills.watch, bills.waiting)
  /** Since which trouble the bills that wait are open: what is scanned over them is said there too. */
  const [listing, setListing] = useState<number>()
  async function changeBill(id: string | null) {
    // A scan that comes while it is written is told, and that stays.
    const since = sale.nextId
    const why = await bills.move({ cart, names }, id, around.person.id, props.clock.now().at, set.products, props.billId)
    if (!why) { sale.closeBefore(since); if (!document.querySelector('[role=dialog]')) goBack() }
    return why
  }
  /** Puts the bill aside at once, and with nothing in it shows those that wait. since: as for payTyped. */
  async function park(since: number) {
    if (!canPark) return
    if (!cart.lines.length) return setListing(sale.nextId)
    sale.closeOf(notParked)
    if (troubles.some(({ id }) => id >= since)) return sale.warn({ kind: 'block', title: notParked, text: 'ดูข้อความเรื่องค่าที่พิมพ์ค้างไว้ก่อน แล้วกดพักอีกครั้ง' })
    const why = await changeBill(null)
    if (why) sale.warn({ kind: 'block', title: notParked, text: notMovedWords(why) })
  }
  const parkNow = useRef(park)
  useEffect(() => { parkNow.current = park })
  function pressPark() {
    if (isCovered()) return
    takeTyped()
    void parkNow.current(sale.nextId)
  }
  /** The bill that somebody is asked for. since: as for listing. With another bill on the screen, or once it is paid, the dialog is over. */
  const [asking, setAsking] = useState<{ bill: string; since: number; isOfTaker?: boolean; labels?: number | 'all'; /** By whom: nobody else sees who was found. */ customer?: number; prescription?: true; create?: ToCreate & { trouble?: number }; picture?: { line: number; blob: Blob; of: string | undefined } }>()
  /** Which picture a line has now. */
  const pictureOf = (line?: CartLine) => line && pictures?.(line.productId)?.queryKey.join(' ')
  const compared = asking?.picture && cart.lines.find(({ key }) => key === asking.picture!.line)
  if (asking && (asking.bill !== cart.id || payment || (asking.picture && pictureOf(compared) !== asking.picture.of) || (asking.customer !== undefined && (!customers || asking.customer !== around.person.id)))) setAsking(undefined)
  const askHistory = (isOfTaker = false) => setAsking({ bill: cart.id, since: sale.nextId, isOfTaker })
  const askCustomer = () => { if (customers) setAsking({ bill: cart.id, since: sale.nextId, customer: around.person.id }) }
  /** Without a server that takes one there is no button either. */
  const mayPrescribe = result.takesPrescriptions && result.isSeller && cart.lines.length > 0
  const askPrescription = () => { if (mayPrescribe && !payment) setAsking({ bill: cart.id, since: sale.nextId, prescription: true }) }
  const openPrescription = () => { if (!isCovered()) askPrescription() }
  function chooseCustomer(its: Chosen | null, isBuyer: boolean) {
    const who = isBuyer ? 'ผู้ซื้อ' : 'ลูกค้า'
    // No name: it is beside the cart, and there only for whoever may see it.
    sale.run(who, (now, at) => setCustomer(now, at, its, isBuyer), ({ cart: now }, was) => ({ text: [
      its ? `เลือก${who}แล้ว` : `เอา${who}ออกแล้ว`, isAsked(was) && !isAsked(now) && 'คำตอบเดิมถูกล้าง ให้ซักประวัติใหม่',
      its?.isNotCompared && 'ยังไม่ได้เทียบเบอร์กับลูกค้าคนอื่น เพราะเครื่องนี้ไม่มีรายชื่อ',
    ].filter(Boolean).join(' · '), line: null }))
    setAsking(undefined)
  }
  /** What has a label: of the line with that key, or all of them. */
  const drugs = useMemo(() => (labelSet ? drugKeysOf(cart, labelSet) : undefined), [cart, labelSet])
  const openLabels = (labels: number | 'all', since = sale.nextId) => { if (!isCovered()) setAsking({ bill: cart.id, since, labels }) }
  /** Whoever cannot change the bill adds no product to it either. */
  const mayCreate = !!props.onNewProduct && !payment && result.isSeller
  const openNew = (create: ToCreate & { trouble?: number }) => { if (mayCreate && !isCovered()) setAsking({ bill: cart.id, since: sale.nextId, create }) }
  const over = asking?.since ?? listing
  const scanned = over !== undefined && toldSince(troubles, over).map((its) => <Notice key={its.id} kind={its.kind} title={its.title}>{its.text}</Notice>)
  const scannedNotice = scanned && scanned.length > 0 && scanned
  /** Those that were added here, and have the barcode of a drug of the shop. */
  const likeDrugs = cart.lines.flatMap(({ key, productId, quantity }) => {
    const added = around.products.get(productId)?.added
    const places = added?.drugs.flatMap(({ product: id, unit: unitId }) => {
      const product = around.products.get(id)
      const unit = product?.units.find((each) => each.id === unitId)
      return product && unit ? [{ product, unit, because: product.cannotSellBecause.filter(isRefused) }] : []
    })
    return places?.length ? [{ key, quantity, places, name: added!.name, isStated: !!added!.drug }] : []
  })
  /** Those that are sold as the drug that somebody stated, while the shop has them as something else. */
  const statedDrugs = [...new Set(cart.lines.map(({ productId }) => productId))].flatMap((id) => { const added = around.products.get(id)?.added; const inShop = added?.plain.flatMap((each) => around.products.get(each)?.tradeName ?? []); return inShop?.length ? [{ id, name: added!.name, inShop }] : [] })
  const [isShowingKeys, setShowingKeys] = useState(false)
  /** The line that the keys are for, and what to say of the last key. Only as long as nothing else is said of the bill, or somebody would take out another one than they think, and as the keys are those that it names.
   *  of: what was found in the bill, when the words are of that. They go with it. */
  const [picked, setPicked] = useState<{ line: number | null; text: string; said: typeof said; bill: string; keys: typeof keys; of?: typeof result | undefined }>()
  const isPicked = picked?.said === said && picked.bill === cart.id && picked.keys === keys
  const chosen = (isPicked && cart.lines.find(({ key }) => key === picked.line)?.key) || null
  function pick(line: number | null, text = '', of?: typeof result) {
    const at = cart.lines.findIndex(({ key }) => key === line)
    setPicked({ line, said, bill: cart.id, keys, of, text: at < 0 ? text : `เลือกบรรทัดที่ ${at + 1} ${sale.nameOf(cart.lines[at]!.productId)}${text && ` · ${text}`}` })
  }
  function move(by: 1 | -1) {
    const { length } = cart.lines
    if (!length) return
    const at = cart.lines.findIndex(({ key }) => key === chosen)
    pick(cart.lines[at < 0 ? (by > 0 ? 0 : length - 1) : Math.max(0, Math.min(length - 1, at + by))]!.key)
  }
  /** When a key took a line out. The second of two presses that somebody meant as one comes too soon after it. */
  const removedAt = useRef(-Infinity)
  /** before: what was said when the key was pressed. inHand: the line that had the focus then. lines: how many there were. */
  function doKey(does: SaleAction, at: number, { before, inHand, lines, since }: { before: typeof said; inHand: number | undefined; lines: number; since: number }) {
    // What was typed just now counted with this key, and nobody saw yet what came of it, such as that two lines are one.
    const news = said !== before && said?.text
    const choose = (line: number | null, text = '', of?: typeof result) => pick(line, [news, text].filter(Boolean).join(' · '), of)
    if (does === 'search') return goBack()
    if (does === 'help') return setShowingKeys(true)
    if (does === 'park') return void park(since)
    if (does === 'history') return askHistory()
    if (does === 'customer') return askCustomer()
    if (!cart.lines.length) return choose(null, 'ยังไม่มีของในบิล')
    // As with the mouse, so that a key can do no more than the button does.
    const click = (where: ParentNode | null, what: string = does) => { const its = where?.querySelector<HTMLElement>(`[data-does=${what}]`); its?.click(); return !!its }
    if (does === 'billDiscount' || does === 'checks') return void (click(document) || (does === 'checks' && click(document, 'coverage')) || choose(null, 'ไม่พบคำเตือนจากข้อมูลที่มี', result))
    if (does === 'labels') return drugs?.size ? openLabels('all', since) : choose(null, 'ไม่มียาในบิลนี้')
    const keyOf = (which: number | null | undefined) => cart.lines.find(({ key }) => key === which)?.key
    const line = keyOf(inHand) ?? chosen ?? keyOf(said?.line) ?? cart.lines.at(-1)!.key
    if (does === 'remove') {
      if (at - removedAt.current < 300) return
      removedAt.current = at
      // The unit that was typed made two lines one, and nobody meant to take out both.
      if (cart.lines.length < lines) return choose(line, `กด ${keys.remove} อีกครั้งเพื่อเอาออก`)
    }
    const row = document.querySelector(`[data-line="${line}"]`)
    const field = does === 'quantity' ? row?.querySelector('input') : does === 'unit' ? row?.querySelector('select') : null
    if (does !== 'remove') choose(line, does === 'unit' && !field ? 'มีหน่วยเดียว' : '')
    if (field) field.focus()
    else click(row)
  }
  /** Also while a bill is put aside. Whoever pressed it types a PIN next, so it never just does nothing. */
  function pressDuty() {
    if (!document.querySelector('[role=dialog]')) { takeTyped(); return onDutyKey?.() }
    // Nobody can go on duty here, it is open already, or this is the new key for something.
    if (!onDutyKey || document.querySelector('[data-slot=duty]') || document.activeElement?.matches('[data-takes-key]')) return
    tellOver('ยังเปิดหน้าต่างลงเวรไม่ได้', 'ปิดหน้าต่างที่เปิดอยู่ก่อน แล้วกดอีกครั้ง')
  }
  const keyNow = useRef(doKey)
  useEffect(() => { keyNow.current = doKey })
  useKeys((does, at) => {
    if (does === 'pay' && cart.lines.length) { if (onPay && !whyNoPay) pressPay(); return }
    if (does === 'duty') return pressDuty()
    if (isCovered()) return
    const then = { before: said, inHand: lineInHand(), lines: cart.lines.length, since: sale.nextId }
    takeTyped()
    keyNow.current(does, at, then)
  })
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
  const coverage = useMemo(() => coverageIn(result), [result])
  const total = cart.lines.length ? priced?.totalSatang : 0
  // Over the search: beside the total they would take a line of the bill on a narrow page (POS-02/S145), and the button to pay stays where it is.
  const parking = <>
    {mayPrescribe && <Button size="sm" variant="outline" busy={!!payment} onMouseDown={(event) => event.preventDefault()} onClick={() => { takeTyped(); openPrescription() }}><FileText className="size-4" />{cart.prescription ? 'มีใบสั่ง' : 'ใบสั่งยา'}</Button>}
    {canPark && <>
    {cart.lines.length > 0 && <Button size="sm" variant="outline" shortcut={keys.park} onMouseDown={(event) => event.preventDefault()} onClick={pressPark}><Pause className="size-4" />พักบิล</Button>}
    {(!cart.lines.length || waiting?.length !== 0) && <Button size="sm" variant="outline" shortcut={cart.lines.length ? undefined : keys.park} onClick={() => { if (!isCovered()) setListing(sale.nextId) }}>ที่พัก{waiting && ` ${waiting.length}`}</Button>}
    </>}
  </>
  const quick = useMemo(() => { const shown = new Set(shownOf(around.products).map(({ id }) => id)); return quickOf(set.products).filter((id) => !around.products.has(id) || shown.has(id)) }, [set.products, around.products])
  const [isFolded, fold] = useFolded()
  const folding = quick.length > 0 && <Button size="sm" variant="outline" aria-label="ปุ่มขายบ่อย" aria-expanded={!isFolded} onMouseDown={(event) => event.preventDefault()} onClick={() => fold(!isFolded)}><LayoutGrid className="size-4" /><span className="max-sm:hidden">ขายบ่อย</span></Button>
  function pressQuick(id: number) {
    const before = search.current?.value ?? ''
    if (search.current) put(search.current, '')
    goBack()
    sale.press(id, before)
  }
  const serverTime = formatDateTime(new Date(props.set.serverTime).toISOString())
  return (
    <div {...useScanGuard()} className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] min-[60rem]:grid-cols-[minmax(0,1fr)_22rem] min-[60rem]:grid-rows-1">
      <section aria-label="ใส่สินค้า" className="flex min-h-0 min-w-0 flex-col gap-3 p-3 max-sm:gap-2 max-sm:p-2 md:p-4">
        <SaleSearch
          {...sale} input={search} shortcut={keys.search} beside={<>{!cart.lines.length && besideEmpty}{!!drugs?.size && <Button size="sm" variant="outline" shortcut={keys.labels} onClick={() => openLabels('all')}>ฉลากยา</Button>}{parking}{folding}</>} pictures={pictures} onMove={move} onCode={(entry) => (isCovered() ? refuseScan() : sale.take(entry))}
          onNew={mayCreate ? (name, quantity) => openNew({ name, code: '', quantity }) : undefined}
          onPick={({ product }, quantity) => {
            goBack()
            sale.add(product, sale.unitOf(product, quantity), quantity)
          }}
          renderQuick={isFolded ? undefined : (count) => <QuickButtons sale={sale} ids={quick} count={count} pictures={pictures} onPress={pressQuick} />}
        />
        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card"><SaleCart sale={sale} keys={keys} chosen={chosen} onDone={goBack} onRemove={keepFocus} search={() => search.current} staffName={nameOfStaff} {...(drugs && { drugs })} onLabel={openLabels} pictures={pictures} onPicture={(line, blob) => { if (!isCovered()) setAsking({ bill: cart.id, since: sale.nextId, picture: { line: line.key, blob, of: pictureOf(line) } }) }} overEmpty={firstSteps && <FirstSteps sale={sale} {...firstSteps} />} /></div>
        {coverage && <CoverageLine coverage={coverage} isPaying={!!payment} onOpen={() => setChecking('coverage')} />}
        {/* Under the bill, so that no button of a line moves when something is told or is over (POS-02/S140). */}
        <p role="status" className="min-h-6 shrink-0 font-semibold wrap-anywhere">{(isPicked && (!picked.of || picked.of === result) && picked.text) || said?.text}</p>
        {troubles.length + doubts.length + likeDrugs.length + statedDrugs.length > 0 && <div className="flex max-h-[40%] min-h-16 shrink-4 flex-col gap-2 overflow-y-auto">
          {likeDrugs.map(({ key, quantity, places, name, isStated }) => <TroubleNotice key={`drug ${key}`} instead trouble={{ kind: 'block', title: `${name} ${isStated ? 'ยังขายไม่ได้' : 'ขายเป็นของทั่วไปต่อไม่ได้'}`, text: `Barcode เดียวกับ ${places.map(({ product }) => nameInSale(product)).join(' · ')} ซึ่งเป็นยาหรือยังไม่รู้ประเภท ${sale.mayBeSold ? soldAs(name, bills.isUnsure(cart.id)) : 'เทียบกับกล่องในมือ'}`, ...(!sale.mayBeSold && { choices: { code: '', places, quantity } }) }} onPick={(_, place, count) => { keepFocus(); sale.swap(key, place, count) }} />)}
          {troubles.map((trouble) => <TroubleNotice key={trouble.id} trouble={trouble} onClose={() => { keepFocus(); sale.close(trouble.id) }} onPick={(code, place, quantity) => { keepFocus(); sale.close(trouble.id); sale.choose(code, place, quantity) }} onNew={mayCreate ? (its) => openNew({ name: '', ...its, trouble: trouble.id }) : undefined} />)}
          {statedDrugs.map(({ id, name, inShop }) => <Notice key={`stated ${id}`} kind="warn" title={`ร้านมี ${inShop.join(' · ')} เป็นของทั่วไป`}>Barcode เดียวกับ {name} ที่ระบุว่าเป็นยา บิลนี้ขายเป็นยา ให้เภสัชกรดูที่ สินค้า &gt; รายการสินค้า</Notice>)}
          {doubts.map((doubt) => <TroubleNotice key={doubt.id} trouble={doubtWords(doubt)} onClose={() => { keepFocus(); bills.seeDoubt(doubt.id) }} />)}</div>}
      </section>
      <section aria-label="ยอดของบิล" className="flex min-h-0 flex-col gap-2 border-t border-border p-3 max-sm:px-2 max-sm:pt-2 max-[60rem]:max-h-[45dvh] max-[60rem]:overflow-y-auto md:p-4 min-[60rem]:justify-end min-[60rem]:border-t-0 min-[60rem]:border-l">
        {payment === 'paying' && !isPayOpen && <Notice kind="block" title="บิลนี้อยู่ที่หน้ารับเงิน" actions={<Button variant="outline" className="h-auto! min-h-control py-1.5 whitespace-normal!" onClick={() => { keepFocus(); bills.comeBack() }}>ยังไม่ได้รับเงิน กลับมาขายต่อ</Button>}>แก้หรือส่งไปรับเงินซ้ำไม่ได้ ถ้าหน้ารับเงินหายไปแล้ว ดูก่อนว่ารับเงินจากลูกค้าหรือยัง</Notice>}
        {!payment && [soldBefore, word].map((its) => its && <Notice key={its.title} kind={its.kind} title={its.title}>{its.text}</Notice>)}
        {takenNote && <Notice kind="warn" title={takenNote.title} actions={<Button variant="outline" onClick={() => { keepFocus(); bills.seeTaken() }}>รับทราบ</Button>}>{takenNote.text}</Notice>}
        {payment === 'sold' && <Notice kind="block" title="บิลนี้ขายแล้ว">ยังไม่ได้เลขของบิลใหม่ จึงยังขายต่อไม่ได้</Notice>}
        {!payment && !result.isSeller && <Notice kind="block" title={`บิลนี้เป็นของ ${props.staffName(cart.sellerId) ?? `คนที่${UNKNOWN}ชื่อ`}`} actions={<Button variant="outline" onClick={() => { keepFocus(); sale.takeOver() }}>รับช่วงบิลนี้มาขายต่อ</Button>}>คนที่ใช้เครื่องอยู่ตอนนี้แก้หรือรับเงินไม่ได้จนกว่าจะรับช่วงบิล หรือให้คนเดิมกลับมาขายต่อ</Notice>}
        {!payment && customers && isCustomerLost && !cart.customer && !cart.buyerCustomer && result.isSeller && <Notice kind="warn" title="ให้เลือกลูกค้าใหม่" actions={<Button size="sm" variant="outline" onClick={() => { keepFocus(); bills.seeLostCustomer() }}>รับทราบ</Button>}>ลูกค้าที่เลือกไว้กับบิลนี้ไม่ได้เก็บในเครื่อง</Notice>}
        {!payment && cart.isPrescriptionGone && result.isSeller && <Notice kind="warn" title="ใบสั่งยาที่กรอกไว้หายแล้ว" actions={<>{mayPrescribe && <Button size="sm" variant="outline" onClick={openPrescription}>กรอกใหม่</Button>}<Button size="sm" variant="outline" onClick={() => { keepFocus(); sale.run(prescribed, (its, now) => setPrescription(its, now, null)) }}>รับทราบ</Button></>}>ถ้าบิลนี้ขายตามใบสั่งยา ให้กรอกใหม่</Notice>}
        {!payment && cart.prescription && result.isSeller && !result.takesPrescriptions && <Notice kind="warn" title="ใบสั่งยาที่กรอกไว้จะไม่ไปกับบิลนี้">เซิร์ฟเวอร์ไม่รับใบสั่งยาแล้ว แจ้งผู้ดูแลร้าน และเก็บใบสั่งตัวจริงไว้</Notice>}
        {!payment && isPrescribedToAnother(cart) && mayPrescribe && <Notice kind="warn" title="ชื่อผู้ป่วยในใบสั่งไม่ตรงกับผู้รับยาของบิล" actions={<Button size="sm" variant="outline" onClick={openPrescription}>ดูใบสั่ง</Button>}>ดูว่าเป็นใบสั่งของคนที่รับยาครั้งนี้</Notice>}
        {result.changes.length > 0 && <StatusBadge kind="warn">{`ข้อมูลเปลี่ยนระหว่างขาย ${result.changes.length} ข้อ ต้องรับทราบก่อนรับเงิน`}</StatusBadge>}
        {!payment && areOfAnother(cart) && result.isSeller && <Notice kind="warn" title="คำตอบซักประวัติถามไว้ตอนใส่ชื่ออื่น" actions={<>{cart.receiver && <Button size="sm" variant="outline" onClick={() => { keepFocus(); sale.run('คำตอบซักประวัติ', areOfThisOne) }}>เป็นคำตอบของคนนี้แล้ว</Button>}<Button size="sm" variant="outline" onClick={() => { keepFocus(); bills.dropDraft(); sale.run('คำตอบซักประวัติ', askAgain) }}>เริ่มถามใหม่</Button></>} />}
        {/* On a narrow page the line over it says the same time, and the bill needs the room (POS-02/S145). */}
        <div className={`flex items-center justify-between gap-2 ${around.products.size ? 'max-md:hidden' : ''}`}>
          <p className="text-sm text-muted-foreground">ราคาและยอดคงเหลือ ณ {serverTime}{!around.products.size && ' · ยังไม่มีสินค้าในเครื่องนี้'}</p>
          <Button size="sm" variant="ghost" className="max-md:hidden pointer-coarse:hidden" shortcut={keys.help} onClick={() => setShowingKeys(true)}>คีย์ลัด</Button>
        </div>
        <div className={beside}>
          <CustomerRow cart={cart} shortcut={keys.customer} isPaying={!!payment} onOpen={customers && (() => { if (!isCovered()) askCustomer() })} />
          <HistoryRow sale={sale} shortcut={keys.history} isPaying={!!payment} onOpen={() => { if (!isCovered()) askHistory() }} keepFocus={keepFocus} />
          {cart.prescription && mayPrescribe && <PrescriptionRow sale={sale} isPaying={!!payment} onOpen={openPrescription} />}
          {cart.lines.length > 0 && <BillDiscountRow sale={sale} shortcut={keys.billDiscount} staffName={nameOfStaff} search={() => search.current} />}
          {cart.lines.length > 0 && askCosts && around.person.seesCost && result.isSeller && <CartCosts key={around.person.id} sale={sale} ask={askCosts} isPaying={!!payment} focusAfter={() => search.current} />}
          {cart.lines.length > 0 && <FoundLine result={result} hasDrugs={!!coverage} productName={sale.nameOf} staffName={nameOfStaff} isPaying={!!payment} shortcut={keys.checks} onOpen={() => setChecking('asked')} />}
        </div>
        <div className={beside}>
          <div className="flex flex-wrap items-end justify-between gap-x-3 max-[60rem]:flex-col max-[60rem]:items-start" role="status" aria-label="ต้องชำระ">
            <span className="font-display font-semibold">ต้องชำระ <span className="text-sm font-normal text-muted-foreground">{cart.lines.length} รายการ</span></span>
            <span className="font-display text-amount min-[60rem]:ml-auto font-semibold text-link tabular-nums">{amountOf(total)}</span>
          </div>
          {/* The field that somebody types in keeps the focus until the click, so that pressPay hears what comes of it. */}
          {cart.lines.length > 0 && <div className="flex min-w-40 flex-1 flex-col gap-2"><Button variant="action" busy={!!payment} shortcut={onPay && keys.pay} disabledReason={onPay && whyNoPay} onMouseDown={(event) => event.preventDefault()} onClick={pressPay}>{onPay ? 'ไปรับเงิน' : 'ตรวจก่อนรับเงิน'}</Button></div>}
        </div>
      </section>
      {listing !== undefined && (
        <ParkedDialog bills={bills} rows={waiting} products={set.products} totalOf={sale.totalOf} staffName={nameOfStaff} seesCustomers={!!customers} isOpen={cart.lines.length > 0} onBack={changeBill} focusAfter={() => search.current} onClose={() => setListing(undefined)}>
          {scannedNotice}
        </ParkedDialog>
      )}
      {asking?.labels && labelSet && <CartLabels sale={sale} by={around.person.id} set={labelSet} bills={bills} only={asking.labels === 'all' ? undefined : asking.labels} now={() => props.clock.now().at} focusAfter={() => search.current} onClose={() => setAsking(undefined)}>{scannedNotice}</CartLabels>}
      {asking?.create && props.onNewProduct && <NewProductDialog sale={sale} start={asking.create} drugs={set.drugs} central={central} now={() => props.clock.now().at} save={props.onNewProduct} checkPin={props.checkPin} staters={props.pins?.classify} focusAfter={() => search.current} onClose={(isAdded) => { if (isAdded && asking.create?.trouble !== undefined) sale.close(asking.create.trouble); setAsking(undefined) }}>{scannedNotice}</NewProductDialog>}
      {asking?.picture && compared && <PictureDialog sale={sale} line={compared} picture={asking.picture.blob} focusAfter={() => search.current} onClose={() => setAsking(undefined)}>{scannedNotice}</PictureDialog>}
      {asking?.customer !== undefined && customers && <CustomerDialog sale={sale} customers={customers} onChoose={chooseCustomer} focusAfter={() => search.current} onClose={() => setAsking(undefined)}>{scannedNotice}</CustomerDialog>}
      {asking?.prescription && <PrescriptionDialog sale={sale} focusAfter={() => search.current} onClose={() => setAsking(undefined)}>{scannedNotice}</PrescriptionDialog>}
      {asking && !asking.labels && !asking.create && !asking.picture && !asking.prescription && asking.customer === undefined && <HistoryDialog sale={sale} isOfTaker={asking.isOfTaker} drugs={set.drugs?.data ?? null} onAnew={bills.dropDraft} focusAfter={() => search.current} onClose={() => setAsking(undefined)}>{scannedNotice}</HistoryDialog>}
      {isShowingKeys && <KeysDialog keys={keys} seesCustomers={!!customers} focusAfter={() => search.current} onClose={() => setShowingKeys(false)} />}
      {checking && (
        <GatePanel
          person={around.person.id} result={result} approvers={sale.approvers()} lost={sale.lost} fresh={sale.newOf(result)} moved={checking === 'moved' || checking === 'rounding' ? checking : undefined} isForCoverage={checking === 'coverage'} isUnsure={isUnsure} noDuty={noDuty} taken={takenNote} checkPin={sale.checkPin} whyNobody={props.pins?.whyNobody} productName={sale.nameOf} staffName={nameOfStaff}
          onAsk={() => { setChecking(null); askHistory(true) }} onPrescription={() => { setChecking(null); askPrescription() }} onCover={(more) => sale.run(prescribed, (its, now) => setPrescription(its, now, its.prescription, [...its.prescription?.keys ?? [], ...more]))} onAccept={sale.accept} onTakeOver={sale.takeOver} onInDate={confirmInDate} onApprove={sale.approve} onPay={onPay && ((shown) => void pay(shown, true))} onClose={() => setChecking(null)} focusAfter={() => search.current}
        />
      )}
    </div>
  )
}

/** The line of the bill that has the focus, in any field or button of it. */
function lineInHand() {
  const key = document.activeElement?.closest<HTMLElement>('[data-line]')?.dataset.line
  return key === undefined ? undefined : Number(key)
}

/** One beside the other as long as both fit, on a page that is narrow. */
const beside = 'flex flex-col gap-2 max-[60rem]:flex-row max-[60rem]:flex-wrap max-[60rem]:items-end'

const isReview = ({ finding }: Item) => finding?.because === 'warfarin_review'
/** What the panel would say, in short. This device does not have the ceiling of a seller who is not here, so then nothing is said of that. As high when that is nothing, so that nothing beside it moves. On a narrow page the end of it is
 *  cut off: the warnings are first, and what nobody could check is last. isPaying: nothing of the bill may change, nor be confirmed. hasDrugs: the line under the cart says whether a warning was found. */
function FoundLine({ result, hasDrugs, isPaying, shortcut, onOpen, ...names }: Names & { result: CheckedCart; hasDrugs: boolean; isPaying: boolean; shortcut: string; onOpen: () => void }) {
  const all = itemsOf(withoutCoverage(result), names)
  const items = all.filter((i) => !isReview(i))
  const count = (isIn: (group: Item['group']) => boolean) => countsOf(items.filter(({ group }) => isIn(group)))
  // For a pharmacist to look at, so whoever sells has to read it here: nothing opens the panel for it.
  const review = all.some(isReview) && 'ให้เภสัชกรดูยาในบิล'
  const words = [review, count((g) => g === 'warning'), count((g) => g !== 'warning' && g !== 'unknown'), result.isSeller && result.listed.length ? 'ส่วนลดจะลงรายการให้เจ้าของดู' : '', count((g) => g === 'unknown')].filter(Boolean).join(' · ')
  return (
    <div role="group" aria-label="ผลตรวจของบิล" className="flex h-control-sm min-w-0 shrink-0 grow items-center justify-between gap-2 text-sm max-[60rem]:shrink">
      <span className="min-w-0 truncate">{words || (hasDrugs ? '' : 'ไม่พบคำเตือนจากข้อมูลที่มี')}</span>
      {words && <Button size="sm" variant="outline" data-does="checks" shortcut={shortcut} aria-label="ดูผลตรวจของบิล" busy={isPaying} onClick={onOpen}>ดู</Button>}
    </div>
  )
}

type Place = NonNullable<Trouble['choices']>['places'][number]
function TroubleNotice({ trouble: { kind, title, text, choices, missing }, instead = false, onClose, onPick, onNew }: { trouble: Omit<Trouble, 'id'>; /** What is chosen comes in place of a line. */ instead?: boolean; onClose?: () => void; onNew?: ((its: NonNullable<Trouble['missing']>) => void) | undefined; onPick?: (code: string, place: Place, quantity: number) => void }) {
  return (
    <div className="flex shrink-0 items-start gap-1">
      <div className="min-w-0 flex-1"><Notice kind={kind} title={title} actions={missing && onNew ? <Button variant="outline" onClick={() => onNew(missing)}>เพิ่มเป็นสินค้าใหม่</Button> : choices && (
        <ul className="flex flex-col items-start gap-2">
          {choices.places.map((place) => {
            const words = `${nameInSale(place.product)} · ${place.unit.name} · ${formOf(place.product)}`
            return <li key={place.unit.id} className="wrap-anywhere">{place.because.length ? <>{words}: เลือกไม่ได้ {whyNot(place.product, place.because)}</>
              : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => onPick?.(choices.code, place, choices.quantity)}>{instead ? 'ใช้แทน' : 'ใส่'} {choices.quantity.toLocaleString('en-US')} {words}</Button>}</li>
          })}
        </ul>
      )}>{text && <p className="wrap-anywhere">{text}</p>}</Notice></div>
      {onClose && <IconButton label={`ปิดข้อความ ${title}`} onClick={onClose}><X className="size-5" /></IconButton>}
    </div>
  )
}
