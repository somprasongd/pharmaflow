import { X } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { codeOf, readNumber, type KeptBill } from '@/local/bill'
import { watchQueue } from '@/local/bill-send'
import { billStore, type Queue, type Sale } from '@/local/bill-store'
import { saleClock, thaiDay } from '@/local/clock'
import { newKey } from '@/local/new-key'
import { openBills, type OpenBills } from '@/local/open-bill'
import type { Viewer } from '@/local/return-here'
import { isSameHere, type Here } from '@/local/origin'
import { pictureStore } from '@/local/picture-store'
import { picturesOf } from '@/local/pictures'
import { channelsOf, isSame } from '@/local/sale-data'
import { keepSaleData, type Held } from '@/local/sale-pull'
import { saleStore } from '@/local/sale-store'
import { keepSeries, type Numbers } from '@/local/series-pull'
import { seriesStore } from '@/local/series-store'
import { shiftStore, watchShift, type ShiftSeen, type ToAdd } from '@/local/shift-store'
import { printStore, withPrints } from '@/local/label-print'
import { openStore } from '@/local/store'
import type { GoesOnDuty } from '@/local/unlock-store'
import { LastLabels } from './label-dialog'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { BillsHere } from './bills-here'
import type { Customers } from './customer-dialog'
import { DutyBar, DutyDialog, type Duty } from './duty-bar'
import type { FirstStepsProps } from './first-steps'
import { NotInBill, PayDialog, SoldDialog } from './pay-dialog'
import { LastReceipt } from './receipt-dialog'
import type { NewProductDialogProps } from './new-product-dialog'
import { SalePage, type SalePageProps } from './sale-page'
import { ShiftDialog, type ShiftDialogProps } from './shift-dialog'
import { TillStatus, useServer } from './till-status'
import { broughtBack, cartNote, cutoffWords, labelNotes, leftOutWords, lostCustomersNote, lostNote, notesOf, queueNotes, timeOf, whyNoPay, whyNothing, type Told } from './till-words'
import { useLostCustomers, useLostLabels } from './unsent-bills'
import { usePayment } from './use-payment'
import type { SaleInput } from './use-sale'

type Staff = SaleInput['shop']['staff']
const nobody: Staff = []
const noRights: readonly string[] = []
const noServer: Customers['ask'] = () => Promise.reject(new Error('no server'))
const nothing: Held = { set: null, store: null, pull: null, isLasting: null }

/** Long enough for the server of the shop to send all of it. Whoever is asked for the day every time says yes without looking. */
const wait = 5_000
/** How often it looks whether a server that was away is back. */
const minute = 60_000

/** What is known of the time. Made above the lock, or whoever unlocks the screen without the server would have to say each time which day it is (OFF-01/S247). */
export function ourDay() {
  let isSure = false
  return { clock: saleClock(), isSure: () => isSure, tell: (is: boolean) => { isSure = is } }
}
export type Day = ReturnType<typeof ourDay>

/** The data to sell with, the numbers for bills, and what keeps a bill in the same store, as long as this is shown. isHeard: the server said the time since. isLate: it had the time to. */
function useSaleData(shopId: number, deviceCode: string, day: Day, onNumbers?: (numbers: Numbers) => void) {
  const { clock } = day
  const [held, setHeld] = useState(nothing)
  const [queue, setQueue] = useState<Queue>()
  const [isQueueUnread, setQueueUnread] = useState(false)
  const [shift, setShift] = useState<ShiftSeen>()
  const [returns, setReturns] = useState(0)
  const [numbers, setNumbers] = useState<Numbers>({ series: null, ask: null })
  const seller = useRef<ReturnType<typeof billStore>>(undefined)
  const shifts = useRef<ReturnType<typeof shiftStore>>(undefined)
  const ofCustomers = useRef<Pick<ReturnType<typeof saleStore>['customers'], 'find' | 'add'>>(undefined)
  /** The pictures that this device has. */
  const [kept, setKept] = useState<ReturnType<typeof pictureStore>>()
  const asker = useRef<Pick<ReturnType<typeof keepSaleData>, 'again' | 'now'> & { add: NewProductDialogProps['save'] }>(undefined)
  const [isHeard, setHeard] = useState(day.isSure)
  const [isLate, setLate] = useState(false)
  // How long it has been, and the clock, change while nothing else does.
  const [, look] = useReducer((n: number) => n + 1, 0)
  const tellNumbers = useEffectEvent((its: Numbers) => { setNumbers(its); onNumbers?.(its) })
  useEffect(() => {
    const opened = openStore()
    const hear = (time: number) => { if (clock.hear(time)) { day.tell(true); setHeard(true) } }
    const pictures = pictureStore(opened)
    const sales = saleStore(opened)
    const stop = keepSaleData({ store: sales, shopId, tell: (its) => { setHeld(its); setKept(pictures) }, hear })
    const stopSeries = keepSeries({ store: seriesStore(opened), who: { shopId, code: deviceCode }, tell: (its) => tellNumbers(its) })
    const [stopQueue, stopShift] = [watchQueue(opened, (its) => { setQueue(its); setQueueUnread(false) }, () => setQueueUnread(true)), watchShift(opened, (its, waiting) => { setShift(its); if (waiting !== undefined) setReturns(waiting) })]
    let last: Promise<unknown> | undefined
    asker.current = { again: stop.again, now: stop.now, add: (its, isDrug) => { const added = isDrug.then<Awaited<ReturnType<NewProductDialogProps['save']>>>((yes) => (yes ? { is: 'drug' } : stop.add(its))); last = added; return added } }
    const store = billStore(opened)
    seller.current = { ...store, sell: (sale) => { const sold = store.sell(sale); last = sold; return sold } }
    const { find: findHere, add: addHere } = sales.customers
    ofCustomers.current = { find: findHere, add: (...its) => { const added = addHere(...its); last = added; return added } }
    const ofShifts = shiftStore(opened)
    shifts.current = { ...ofShifts, add: (its: ToAdd) => { const added = ofShifts.add(its); last = added; return added }, cut: (now: number) => { const cut = ofShifts.cut(now); last = cut; return cut } }
    const [timer, late] = [setInterval(look, 15_000), setTimeout(() => setLate(true), wait)]
    return () => {
      stop(); stopSeries(); stopQueue(); stopShift(); pictures.close(); clearInterval(timer); clearTimeout(late)
      // What is being kept is finished first, also when the screen is locked now.
      if (last) void last.catch(() => {}).finally(() => opened.db.close())
      else opened.db.close()
    }
  }, [clock, day, shopId, deviceCode])
  const sell = (sale: Omit<Sale, 'code'>) => seller.current!.sell({ ...sale, code: deviceCode })
  const find = (who: { shopId: number; deviceId: number }, id: string) => seller.current!.find(who, id)
  const again = useCallback(() => asker.current?.again(), [])
  const addProduct: NewProductDialogProps['save'] = (its, isDrug) => asker.current!.add(its, isDrug)
  const pullNow = () => asker.current?.now()
  const { set } = held
  const pictures = useMemo(() => (set && kept ? picturesOf(set, kept.read) : undefined), [set, kept])
  return { held, queue, isQueueUnread, returns, shift, shifts, numbers, sell, find, clock, isHeard, isLate, look, again, pullNow, addProduct, pictures, ofCustomers }
}

/** With something in the cart that is not kept on this device, whoever presses is asked first, and the browser asks before it loads or closes the page for another reason. */
function useReload(lines: number, bills: OpenBills) {
  /** stuck: what is in the cart could not be thrown away. */
  const [isAsking, setAsking] = useState<boolean | 'stuck'>(false)
  // Or it would open by itself with the next bill.
  if (isAsking && !lines) setAsking(false)
  const isSure = useRef(false)
  useEffect(() => {
    if (!lines) return
    const stop = (event: Event) => { if (!isSure.current && bills.wouldGo()) event.preventDefault() }
    addEventListener('beforeunload', stop)
    return () => removeEventListener('beforeunload', stop)
  }, [lines, bills])
  const dialog = isAsking && <ConfirmDialog title={isAsking === 'stuck' ? 'ทิ้งของในตะกร้าไม่ได้ จึงยังไม่โหลดหน้าใหม่' : 'โหลดหน้าใหม่แล้วของในตะกร้าจะหาย'} description={isAsking === 'stuck' ? 'ลองอีกครั้ง ถ้ายังไม่ได้ ปิดหน้านี้แล้วเปิดใหม่ ของที่เก็บไว้อาจกลับมา เทียบกับของในมือก่อนใส่เพิ่ม' : bills.isOpenUnsure() ? `ไม่รู้ว่าของ ${lines.toLocaleString('en-US')} รายการในตะกร้าขายแล้วหรือยัง ดูผลของการรับเงินก่อน` : `มีของ ${lines.toLocaleString('en-US')} รายการที่ยังไม่ได้ขาย จดไว้ก่อน แล้วใส่ใหม่หลังโหลดเสร็จ`} confirm="ทิ้งของในตะกร้าแล้วโหลดใหม่" cancel="กลับไปที่ตะกร้า" onConfirm={async () => { if (!(await bills.throwAway())) return setAsking('stuck'); isSure.current = true; location.reload() }} onCancel={() => setAsking(false)} />
  return { reload: () => { if (lines && bills.wouldGo()) setAsking(true); else location.reload() }, dialog }
}

const lostBill = 'บิลที่ขายค้างอยู่เริ่มใหม่'
type TillPageProps = Pick<SalePageProps, 'person' | 'staffName' | 'bills' | 'checkPin' | 'pins' | 'askCosts'> & {
  /** Of whoever is signed in, as GET /api/me says both. */
  shopId: number; deviceCode: string
  day?: Day
  /** Of whom this device knows what they may do, by today. Nothing is known of anybody else. */
  staff?: Staff
  /** Who is on duty here, and who may go. Missing: nothing is known of that, and the gates stop the bill. */
  duty?: Duty
  /** Whoever is here may change the settings of the shop. */
  mayManageShop?: boolean
  /** What whoever is here may do with the shift besides counting: put cash in and take it out, and see how much there should be. */
  mayMoveCash?: boolean; seesExpected?: boolean
  /** What whoever is here may do, as the server says it. Missing: they see no customers. */
  rights?: readonly string[]
  /** Looks for customers at the server. Missing: only those that this device has are found. */
  askCustomers?: Customers['ask']
  /** Whoever is here may give money back. */
  mayRefund?: boolean
  /** Whose bills this person sees. Missing: nobody knows. */
  salesScope?: Viewer['salesScope']
  /** To the page of bills, at one that the server has when its number there is known. */
  onBills?: (id?: number) => void
  /** Whoever is here may add a product of the central data, and set its price. */
  mayAddDrug?: boolean
  /** For a new shop: what whoever is here may do, and how to go there. */
  firstSteps?: Omit<FirstStepsProps, 'isOld'>
  /** Whether bills can get a number yet, and why not (series-pull.ts), each time that it is not the same. Without one the cart still works. */
  onNumbers?: (numbers: Numbers) => void
}

/** The page to sell on, with the data that this device keeps. As high as what it is in. */
export function TillPage(props: TillPageProps) {
  // To ask at once is to begin anew, which is offered only while there is no set, and so no bill.
  const [round, ask] = useReducer((n: number) => n + 1, 0)
  const [here, setGone] = useState<{ lines: number; isUnsure: boolean }>()
  // Told as gone, so it may not come back. When the screen is locked this page goes too, and the bill stays.
  const [own] = useState(openBills)
  const [ownDay] = useState(ourDay)
  const { bills = own, day = ownDay } = props
  const leftOut = useSyncExternalStore(bills.watch, bills.leftOut)
  const left = leftOut && leftOutWords(leftOut)
  useEffect(() => { if (here) bills.clear() }, [here, bills])
  // Also after a lock or another page, when it went as this browser is another device now.
  const before = useSyncExternalStore(bills.watch, bills.gone)
  const gone = here ?? before
  return (
    <div className="flex h-full min-h-0 flex-col">
      {gone && (
        <Closable title={lostBill} onClose={() => { setGone(undefined); bills.seeGone() }}>{gone.isUnsure ? `ไม่รู้ว่าของ ${gone.lines} รายการในบิลเดิมขายแล้วหรือยัง ดูผลของการรับเงินก่อน บิลเริ่มใหม่` : `ของ ${gone.lines} รายการในบิลเดิมยังไม่ได้ขาย`} เพราะเครื่องนี้เปลี่ยนเป็นอีกเครื่องหรืออีกสาขา หรือถูกเพิกถอน ข้อมูลเดิมจึงใช้ขายต่อไม่ได้</Closable>
      )}
      {left && <Closable title={left.title} onClose={bills.seeLeftOut}>{left.text}</Closable>}
      <div className="min-h-0 flex-1"><Till key={`${props.shopId} ${props.deviceCode} ${round}`} {...props} bills={bills} day={day} onAsk={ask} onGone={(lines, isUnsure) => setGone({ lines, isUnsure })} /></div>
    </div>
  )
}

const Closable = ({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) => (
  <div className="flex shrink-0 items-start gap-1 p-2">
    <div className="min-w-0 flex-1"><Notice kind="warn" title={title}>{children}</Notice></div>
    <IconButton label={`ปิดข้อความ ${title}`} onClick={onClose}><X className="size-5" /></IconButton>
  </div>
)

/** The number of a bill says which device it is of, also before there is a set to sell with. */
const isOf = (bill: KeptBill, shopId: number, deviceCode: string) => bill.shopId === shopId && codeOf(readNumber(bill.no)?.series) === deviceCode

function Till({ shopId, deviceCode, day, staff = nobody, duty, mayManageShop = false, mayMoveCash = false, seesExpected = false, rights = noRights, askCustomers = noServer, mayRefund = false, salesScope, onBills, mayAddDrug = false, firstSteps, onNumbers, onAsk, onGone, bills, ...sale }: TillPageProps & { bills: OpenBills; day: Day; onAsk: () => void; onGone: (lines: number, isUnsure: boolean) => void }) {
  const { held, queue, isQueueUnread, returns, shift, shifts, numbers, sell, find, clock, isHeard, isLate, look, again, pullNow, addProduct, pictures, ofCustomers } = useSaleData(shopId, deviceCode, day, onNumbers)
  const [isSure, setSure] = useState(false)
  const { set } = held
  // Only once a bill is kept, or what waits in the cart would lose its number.
  const [billId, setBillId] = useState(newKey)
  // Another installation may give this device the same numbers, and then nothing of the page before goes on (OFF-01/S190).
  const [era, setEra] = useState<{ n: number; set: Here | null }>({ n: 0, set: null })
  if (set && (!era.set || !isSame(era.set, set) || era.set.installation !== set.installation || era.set.deviceAddedAt !== set.deviceAddedAt)) {
    const isOther = !!era.set && !isSameHere(era.set, set)
    setEra({ n: isOther ? era.n + 1 : era.n, set })
    if (isOther) setBillId(newKey())
  }
  const isBrought = useSyncExternalStore(bills.watch, () => !!set && bills.isBrought(set))
  useEffect(() => { if (set && !isBrought) void bills.bringBack(set, broughtBack) }, [set, isBrought, bills])
  const trouble = useSyncExternalStore(bills.watch, bills.whyNotKept)
  const [lines, setLines] = useState(0)
  const { reload, dialog } = useReload(lines, bills)
  const { on = null, posts = null } = duty ?? {}
  // Nothing here says yet whether a shift is open.
  const shop = useMemo((): SaleInput['shop'] => ({ isShiftOpen: null, staff, onDuty: on && on.map(({ staffId }) => staffId), posts }), [staff, on, posts])
  const customers: Customers | undefined = set && rights.includes('view-customers') ? {
    find: (typed) => ofCustomers.current!.find(set, rights, typed, true),
    ask: askCustomers,
    add: (its) => ofCustomers.current!.add(set, rights, { ...its, by: sale.person.id, at: clock.now().at }),
  } : undefined
  const [isDutyOpen, setDutyOpen] = useState(false)
  /** Why somebody whose PIN confirmed a bill is not on duty after all. */
  const [noDuty, setNoDuty] = useState<{ id: number; title: string; text: string } | null>(null)
  if (noDuty && on?.some(({ staffId }) => staffId === noDuty.id)) setNoDuty(null)
  const goOnDuty = (staffId: number, at: number, isNew: GoesOnDuty) => void duty?.goOn(staffId, at, isNew).then((why) => { if (isNew) setNoDuty(why === null ? null : { id: staffId, title: `${sale.staffName(staffId) ?? `คนเลข ${staffId}`} ยังไม่ได้ลงเวร`, text: why }) })
  const { onPay, ...payment } = usePayment({ sell, bills, era: era.n, isOver: !set || held.pull?.is === 'revoked' || numbers.ask?.is === 'revoked', onKept: () => setBillId(newKey()) })
  async function lookFor(id: string, isHere: () => boolean) {
    const bill = await find(set!, id)
    if (!bill || !isHere()) return
    bills.tellFound(bill)
    setBillId(newKey())
  }
  const last = useSyncExternalStore(bills.watch, bills.justSold)
  const sold = last && isOf(last.bill, shopId, deviceCode) ? last : null
  const isOther = !!last && !sold
  useEffect(() => { if (isOther) bills.see() }, [isOther, bills])
  // Also at the beginning: a bill may have been sold while the screen was locked.
  useEffect(() => { bills.forgetTaker(); return () => bills.forgetTaker() }, [bills])
  /** Something was scanned over what is open now. */
  const [isRefused, setRefused] = useState(false)
  const place = useRef<HTMLDivElement>(null)
  const toSearch = () => place.current?.querySelector<HTMLElement>('[role=combobox]') ?? null
  const parked = useSyncExternalStore(bills.watch, bills.waiting)
  /** What there was of the shift when somebody opened it. Read before the dialog comes, so that it begins at its first field. */
  const [viewed, setViewed] = useState<ShiftDialogProps['first']>()
  const looks = useRef(0)
  function seeShift() {
    const its = ++looks.current
    // Somebody may have gone on to something else meanwhile, such as to take the money. It never comes over that.
    void shifts.current?.view(seesExpected).then((view) => { if (its === looks.current && !document.querySelector('[role=dialog]')) { setRefused(false); setViewed(view) } })
  }
  const mayOpen = isHeard || isSure
  /** Also: it is known whose shift it is (Queue). */
  const canSeeShift = !!set && isBrought && mayOpen && !queue?.isOut
  const ofShift = queue?.isOut ? undefined : shift
  const [due, cutoff] = [ofShift?.is === 'open' ? ofShift.shift.due : undefined, cutoffWords(ofShift, clock.peek())]
  // What is sold cuts by itself. This is for when nothing is. The page looks at the clock all the time, and sees soon that it is time.
  const cutNow = canSeeShift && due?.mode === 'cut' && due.at <= clock.peek() ? due.at : null
  useEffect(() => { if (cutNow !== null) void shifts.current?.cut(clock.now().at) }, [cutNow, shifts, clock])
  if (viewed && (!canSeeShift || payment.paying)) setViewed(undefined)
  const canSeeDuty = !!duty && !!set && isBrought && mayOpen
  if (isDutyOpen && (!canSeeDuty || payment.paying)) setDutyOpen(false)
  const openDuty = canSeeDuty ? () => { looks.current++; setRefused(false); setDutyOpen(true) } : undefined
  const seenDuty = duty && { duty, staff, at: clock.peek(), staffName: sale.staffName }
  const stopped = set && whyNoPay(numbers, queue?.isOut === true)
  // The numbers are here in a moment, so nothing is said of them until then.
  const isTold = stopped && (numbers.ask || isLate || queue?.isOut)
  const refusedLabels = useRefusedLabels()
  const [lost, seeLost] = useLostLabels()
  const [lostPeople, seeLostPeople] = useLostCustomers()
  const { isAway, isWaiting, areReturnsWaiting } = useServer(held.pull, queue, returns)
  // Without a bill to send nothing would tell that the server is back until the next round.
  useEffect(() => {
    if (!isAway) return
    const timer = setInterval(again, minute)
    return () => clearInterval(timer)
  }, [isAway, again])
  const ofData = set ? notesOf(held, clock, !mayOpen || !!isTold, isAway) : []
  // The first one is in the line over the page.
  const away = isAway ? ofData.shift() : undefined
  const notes = [...(isTold ? [stopped] : []), ...ofData, ...(lines ? cartNote(trouble, !!isTold) : []), ...queueNotes(queue, !!isTold), ...labelNotes(refusedLabels), ...(lost ? [lostNote(lost)] : []), ...(lostPeople ? [lostCustomersNote(lostPeople)] : [])]
  return (
    <div ref={place} className="flex h-full min-h-0 flex-col">
      {/* How long it has been changes all the time, so only the titles are read out. */}
      <p role="status" className="sr-only">{[cutoff, ...[...(away ? [away] : []), ...notes].map(({ title }) => title)].filter(Boolean).join(' · ')}</p>
      {set && <TillStatus away={away} isAsked={!!held.pull} waiting={isWaiting ? queue!.waiting : 0} returns={areReturnsWaiting ? returns : 0} shift={ofShift} cutoff={cutoff} at={set.serverTime} onShift={canSeeShift ? seeShift : undefined} />}
      {set && seenDuty && <DutyBar {...seenDuty} onOpen={openDuty} />}
      {noDuty && <Closable title={noDuty.title} onClose={() => setNoDuty(null)}>{noDuty.text}</Closable>}
      {notes.length > 0 && <div className="flex max-h-[30%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border p-2">{notes.map((told) => <ToldNotice key={told.title} told={told} quiet onAsk={onAsk} onLoad={reload} onLost={seeLost} onLostCustomers={seeLostPeople} />)}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!set ? <div className="mx-auto max-w-[36rem] p-4"><ToldNotice told={whyNothing(held)} onAsk={onAsk} onLoad={reload} /></div>
          : !isBrought ? null : mayOpen ? <SalePage key={era.n} {...sale} customers={customers} labelSet={set} pictures={pictures} bills={bills} billId={billId} onPay={(bill) => { looks.current++; setRefused(false); return onPay(bill) }} onNewProduct={addProduct} central={isAway ? undefined : { mayAdd: mayAddDrug, pull: pullNow }} onUnsure={lookFor} onDutyPin={duty && goOnDuty} onDutyKey={openDuty} noDuty={noDuty} isPayOpen={!!payment.paying} whyNoPay={stopped?.title} onRefusedScan={() => setRefused(true)} besideEmpty={<div className="flex flex-wrap justify-end gap-2"><LastReceipt till={set} staffName={sale.staffName} onOpen={() => setRefused(false)}>{isRefused && <NotInBill during="ดูใบเสร็จ" />}</LastReceipt><LastLabels set={set} now={clock.peek} by={sale.person.id} onOpen={() => setRefused(false)}>{isRefused && <NotInBill during="ดูฉลากยา" />}</LastLabels><BillsHere till={set} by={{ staffId: sale.person.id, salesScope }} staffName={sale.staffName} mayRefund={mayRefund} mayDispense={staff.some((s) => s.id === sale.person.id && s.mayDispense)} now={() => clock.now().at} onBills={onBills} onOpen={() => setRefused(false)}>{isRefused && <NotInBill during="ดูบิล" />}</BillsHere></div>} firstSteps={firstSteps && held.pull && !((held.savedAt ?? 0) > set.serverTime) ? { ...firstSteps, isOld: isAway || held.pull.is !== 'saved' } : undefined} onGone={(gone, isUnsure) => onGone(gone, !!isUnsure || payment.isKeeping())} onLines={setLines} set={set} shop={shop} clock={clock} />
            : (held.pull || isLate) && <SureOfDay at={clock.peek()} least={set.serverTime} onSure={(its) => { if (isDay(clock.peek(), its, set.serverTime)) { day.tell(true); setSure(true) } else look() }} />}
      </div>
      {dialog}
      {payment.paying && <PayDialog {...payment} bill={payment.paying} isRefused={isRefused} isUnsure={bills.isUnsure(payment.paying.checked.bill.id)} channelsNow={set ? channelsOf(set.settings) : []} mayManageShop={mayManageShop} onTyped={(others) => bills.take(payment.paying!.checked.bill.id, sale.person.id, others)} />}
      {sold && <SoldDialog key={sold.bill.id} sold={sold} set={set} now={clock.peek} by={sale.person.id} isRefused={isRefused} staffName={sale.staffName} onSeen={() => { setRefused(false); bills.see() }} focusAfter={toSearch} />}
      {isDutyOpen && seenDuty && <DutyDialog {...seenDuty} shop={set?.shop.name ?? null} isCovered={!!sold} now={() => clock.now().at} checkPin={sale.checkPin} isRefused={isRefused} focusAfter={toSearch} onClose={() => setDutyOpen(false)} />}
      {viewed && canSeeShift && <ShiftDialog first={viewed} shifts={shifts.current!} till={set} staffId={sale.person.id} mayMoveCash={mayMoveCash} seesExpected={seesExpected} queue={isQueueUnread ? undefined : queue} lines={lines} parked={parked && parked.length} now={() => clock.now().at} staffName={sale.staffName} isRefused={isRefused} focusAfter={toSearch} onClose={() => setViewed(undefined)} />}
    </div>
  )
}

/** The numbers of the bills with a label that the server does not take. */
function useRefusedLabels() {
  const [its, setIts] = useState<readonly string[]>([])
  useEffect(() => {
    const opened = openStore()
    const prints = printStore(opened)
    const stop = prints.watchRefused(() => void prints.refused().then((all) => { if (!('is' in all)) setIts(all) }))
    return () => { stop(); opened.db.close() }
  }, [])
  return its
}

/** The page hears it from what is kept, as do the other tabs. */
function seen(what: 'see' | 'seeLeft' | 'seeSent') {
  const opened = openStore()
  void billStore(opened)[what]().finally(() => opened.db.close())
}

function ToldNotice({ told: { kind, title, text, can }, quiet, onAsk, onLoad, onLost, onLostCustomers }: { told: Told; quiet?: boolean; onAsk: () => void; onLoad: () => void; onLost?: () => void; onLostCustomers?: () => void }) {
  return (
    <Notice kind={kind} title={title} quiet={quiet} actions={can && <Button variant="outline" onClick={{ load: onLoad, ask: onAsk, seen: () => seen('see'), left: () => seen('seeLeft'), sent: () => seen('seeSent'), labels: () => void withPrints((prints) => prints.see()), lost: onLost, lostCustomers: onLostCustomers }[can]}>{{ load: 'โหลดหน้าใหม่', ask: 'ลองใหม่', seen: 'รับทราบ', left: 'รับทราบ', sent: 'รับทราบ', labels: 'รับทราบ', lost: 'รับทราบ', lostCustomers: 'รับทราบ' }[can]}</Button>}>
      <p className="wrap-anywhere">{text}</p>
    </Notice>
  )
}

/** The clock may have been set since the page showed the day. And the server has been past the time of the data already. */
const isDay = (at: number, day: string, least: number) => at >= least && thaiDay(at) === day

/** Without the server nobody but the people here can tell whether the day is right. What expired and what it costs depend on it. */
function SureOfDay({ at, least, onSure }: { at: number; least: number; onSure: (day: string) => void }) {
  const guard = useScanGuard()
  if (at < least) return (
    <div className="mx-auto max-w-[36rem] p-4">
      <Notice kind="block" title="นาฬิกาของเครื่องนี้อยู่ก่อนเวลาของข้อมูลขาย">เครื่องนี้บอก {timeOf(at)} แต่ข้อมูลขายได้จากเซิร์ฟเวอร์เมื่อ {timeOf(least)} เทียบกับนาฬิกาจริงก่อน ถ้าเครื่องนี้ผิด ให้ตั้งเครื่องนี้ให้ตรงแล้วรอสักครู่ ถ้าเครื่องนี้ถูก ต้องต่อกับเซิร์ฟเวอร์ก่อนจึงขายได้</Notice>
    </div>
  )
  return (
    <div {...guard} className="mx-auto flex max-w-[36rem] flex-col items-start gap-3 p-4">
      <h1 className="text-2xl font-semibold">วันนี้วันที่ {formatDate(thaiDay(at))} ใช่ไหม</h1>
      <p>ยังไม่ได้เวลาจากเซิร์ฟเวอร์ โปรแกรมจะใช้เวลา {timeOf(at)} ดูว่าของใดหมดอายุและใช้ราคาใด</p>
      <p>ถ้าไม่ใช่ อย่าเพิ่งขาย ให้ตั้งวันและเวลาของเครื่องนี้ให้ถูก แล้วรอให้วันที่ในหน้านี้เปลี่ยน ถ้าไม่เปลี่ยน ต้องต่อกับเซิร์ฟเวอร์ก่อน</p>
      <Button variant="action" onClick={() => onSure(thaiDay(at))}>ใช่ เปิดหน้าขาย</Button>
    </div>
  )
}
