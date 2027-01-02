import { X } from 'lucide-react'
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { drugsIn } from './label-choice'
import { LabelDialog } from './label-dialog'
import type { JustSold } from '@/local/open-bill'
import { longestReference, mostPayments, type OtherPaid } from '@/local/paid'
import type { PayChannel, SaleSet } from '@/local/sale-data'
import { nameOfKey } from '@/local/sale-keys'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { bahtOf, satangOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { PromptPayQr, useTyping } from './pay-qr'
import { isLikeCard, likelyAmounts, moneyOf, readPaid, waysOf, type NoBill, type TypedPaid } from './pay-words'
import { ReceiptDialog } from './receipt-dialog'
import { personKeys } from './use-keys'
import type { ToPay } from './use-sale'
import { useStray } from '@/ui/scan'

/** In milliseconds. Two presses that somebody meant as one are closer. Whoever presses Enter twice on purpose is slower, or nearly. */
const rest = 300
/** isRested: false for a moment after it came, and after wait, when a press may still be meant for what was there before. By the clock and not by a timer: those are late on a
 *  busy machine, and then a press that was meant would do nothing. */
function useRested() {
  const since = useRef(Infinity)
  const chosen = useRef<PayChannel>(undefined)
  const wait = (channel?: PayChannel) => { since.current = performance.now(); chosen.current = channel }
  useEffect(() => { since.current = performance.now() }, [])
  /** justChosen: the way to pay that the last wait was for. */
  return { isRested: () => performance.now() - since.current >= rest, justChosen: () => chosen.current, wait }
}

export const NotInBill = ({ during = 'รับเงิน' }: { during?: string }) => <Notice kind="warn" title="ยังไม่ได้ใส่สินค้าที่ยิง">ของที่ยิงขณะ{during}ไม่อยู่ในบิล กลับไปที่หน้าขายแล้วยิงใหม่</Notice>

interface PayDialogProps {
  bill: ToPay
  /** Why the last press did not sell it. */
  noBill: NoBill | undefined
  busy: 'busy' | 'long' | undefined
  /** Something was scanned while this is open. */
  isRefused: boolean
  /** As this device knows them now. Those in bill are of when this was opened, and so the buttons stay where they are. */
  channelsNow: readonly PayChannel[]
  /** Nobody knows how the last payment of this bill ended. */
  isUnsure: boolean
  /** Whoever is here may set the number of PromptPay. */
  mayManageShop: boolean
  /** What came in other ways as far as somebody typed it, each time that it is something else. */
  onTyped: (others: readonly OtherPaid[]) => void
  pay: (tendered: number, others: readonly OtherPaid[]) => Promise<void>
  back: () => void
}
/** What is rounded off is below 0. */
const Rounded = ({ satang }: { satang: number | null }) => <><dt>ปัดเศษ</dt><dd>{satang === null ? UNKNOWN : `-${bahtOf(-satang)}`}</dd></>
const rows = 'grid grid-cols-[auto_1fr] items-end gap-x-3 gap-y-1 tabular-nums *:even:text-right'

/** The money for one bill. All of it in cash stands there already, so Enter takes just that. What comes in other ways is put before it, and cash is what is left. */
export function PayDialog({ bill, noBill, busy, isRefused, isUnsure, channelsNow, mayManageShop, onTyped, pay, back }: PayDialogProps) {
  const [typed, setTyped] = useState<readonly TypedPaid[]>([])
  /** In the field for cash. null: just what is left, whatever that is. */
  const [given, setGiven] = useState<string | null>(null)
  const { total, others, left, cash, tendered, wrongOther, wrong } = readPaid(bill, typed, given)
  const { payChannels, cashRounding } = bill.around
  /** Whose QR somebody asked for last, by choosing the way or with its button. */
  const [asked, setAsked] = useState<number>()
  const ofPromptPay = typed.filter(({ channel }) => channel.method === 'promptpay')
  const qrOf = (ofPromptPay.find(({ key }) => key === asked) ?? ofPromptPay.at(-1))?.key
  const { typing, begin, done } = useTyping()
  /** Whoever sells said so of the buyer, since this was opened. */
  const [isUnpaid, setUnpaid] = useState(false)
  const inCash = cash ? given ?? bahtOf(cash.cashSatang) : ''
  /** The name of the way that a person chose too soon, so that it was not taken. Nothing is paid until that person chooses a way or says how much came in cash: it would be paid as nobody meant to. */
  const [missed, setMissed] = useState<string>()
  /** In a run of a scanner, what was missed before it. A scanner says nothing of cash, although it types in that field, and puts back what stood there. */
  const scanned = useRef<{ missed: string | undefined; isOn: boolean }>({ missed: undefined, isOn: false })
  const notYet = missed ? `กดเร็วไป ยังไม่ได้เลือก ${missed} เลือกช่องทางอีกครั้ง${cash ? ' หรือกด “พอดี” ถ้ารับเป็นเงินสด' : ''}` : wrong
  const whyNoCode = missed ? 'เลือกช่องทางอีกครั้ง จึงมี QR' : left < 0 ? 'ยอดรวมเกินยอดบิล แก้ให้พอดีก่อน จึงมี QR' : undefined
  const { isRested, justChosen, wait } = useRested()
  const [isOfPerson] = useState(personKeys)
  const form = useRef<HTMLFormElement>(null)
  const mayPay = !noBill || noBill.canRetry
  const toCash = () => form.current?.querySelector<HTMLInputElement>('[data-cash]')
  const inputOf = (key: number | undefined) => form.current?.querySelector<HTMLInputElement>(`[data-paid="${key}"] input`)
  function miss(name?: string) {
    scanned.current.missed = name
    setMissed(name)
  }
  function give(amount: number) {
    miss()
    setGiven(bahtOf(amount))
    toCash()?.focus()
  }
  function type(next: readonly TypedPaid[]) {
    setTyped(next)
    onTyped(readPaid(bill, next, null).others.filter(({ amount }) => amount))
  }
  /** Takes what is still missing, also after cash that is not enough, which stays. With nothing missing the last way was meant to be this one, and with an amount that cannot be, it was meant to get the right one. */
  function payBy(channel: PayChannel, isSecond = false) {
    if (busy || !total) return
    const last = typed.at(-1)
    if (!isRested()) {
      // Meant once, and it was taken: the same way again, or the second press of two on one spot, where another way has come to stand.
      if (justChosen() !== channel && !(justChosen() && isSecond)) miss(channel.name)
      return
    }
    miss()
    const part = satangOf(given ?? '') ?? 0
    const isWrong = !!last && (left < 0 || !satangOf(last.amount))
    const isInstead = isWrong || (!!last && (!cash || part >= cash.cashSatang))
    if (!isInstead && typed.length === mostPayments) return
    const stay = isInstead ? typed.slice(0, -1) : typed
    const before = readPaid(bill, stay, null)
    const isAllCash = part > 0 && part >= (before.cash?.cashSatang ?? 0)
    const missing = before.left - (isAllCash ? 0 : part)
    const amount = isInstead && !isWrong ? last!.amount : (last && isAllCash) || missing <= 0 ? '' : bahtOf(missing)
    const key = isInstead ? last!.key : (last?.key ?? 0) + 1
    // The second of two presses that somebody meant as one may land on the button to pay.
    wait(channel)
    flushSync(() => {
      if (channel.method === 'promptpay') setAsked(key)
      done()
      if (!last && isAllCash) setGiven(null)
      type([...stay, { key, channel, amount, reference: isInstead && last!.channel === channel ? last!.reference : '' }])
    })
    inputOf(key)?.focus()
  }
  const change = (key: number, its: Partial<TypedPaid>) => type(typed.map((each) => (each.key === key ? { ...each, ...its } : each)))
  function remove(key: number) {
    if (!isRested()) return
    wait()
    const stay = typed.filter((each) => each.key !== key)
    flushSync(() => type(stay))
    const next = toCash() ?? inputOf(stay.at(-1)?.key)
    next?.focus()
  }
  function onKeyDown({ nativeEvent }: KeyboardEvent) {
    const isPerson = isOfPerson(nativeEvent)
    if (isPerson) scanned.current = { missed, isOn: false }
    else if (!nativeEvent.repeat) scanned.current.isOn = true
    const at = /^Alt\+([1-9])$/.exec(nameOfKey(nativeEvent))?.[1]
    if (!at) return
    // Also when it chooses nothing: on a Mac it would type a letter over the amount.
    nativeEvent.preventDefault()
    const channel = payChannels[Number(at) - 1]
    if (isPerson && channel) payBy(channel)
  }
  function typeCash(value: string) {
    setMissed(scanned.current.isOn ? scanned.current.missed : undefined)
    setGiven(value)
  }
  /** Enter where another way is typed goes on to the cash that nobody took yet. From a reference it never pays: that may be the Enter of a slow scanner. */
  function onEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
    const next = toCash() ?? (event.target.matches('[data-reference]') && form.current?.querySelector<HTMLElement>('[type=submit]'))
    if (!next || wrongOther) return
    event.preventDefault()
    wait()
    next.focus()
  }
  function submit(event: SubmitEvent) {
    event.preventDefault()
    if (isRested() && mayPay && !notYet) void pay(tendered, others)
  }
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press') back() }}>
      <DialogContent onKeyDown={onKeyDown}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{typed.length ? 'รับเงิน' : 'รับเงินสด'}</DialogTitle>
          <IconButton label="ปิด" busy={!!busy} onClick={back}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onSubmit={submit}>
          <div className="flex min-h-0 scroll-py-20 flex-col gap-4 overflow-y-auto px-5 py-4">
            {isRefused && <NotInBill />}
            {noBill && <Notice kind={noBill.kind} title={noBill.title}>{noBill.text}</Notice>}
            {isUnsure && !noBill && <Notice kind="warn" title="ลูกค้าอาจจ่ายบิลนี้แล้ว">ดูเงินเข้าและถามลูกค้าก่อน ถ้าจ่ายแล้วอย่ารับซ้ำ ใส่รายการเดิมแล้วกดรับเงิน ถ้าขายไปแล้วจะได้บิลเดิม</Notice>}
            {busy === 'long' && <Notice kind="unknown" title="ยังไม่รู้ผล กำลังรอที่เก็บข้อมูลในเครื่อง">อย่าเพิ่งรับหรือคืนเงิน ถ้ายังไม่เสร็จ ให้ปิดแท็บอื่นของโปรแกรมนี้</Notice>}
            {cash && (typed.length > 0 || cash.roundingSatang !== 0) && <dl className={rows}><dt>ยอดบิล</dt><dd>{bahtOf(total)}</dd>{cash.roundingSatang !== 0 && <Rounded satang={cash.roundingSatang} />}</dl>}
            <DialogDescription className="sticky -top-4 z-10 flex items-end justify-between gap-3 bg-popover pt-1">
              <span>{!cash || (!typed.length && !cash.roundingSatang) ? 'ต้องชำระ' : typed.length ? 'เหลือรับเป็นเงินสด' : 'รับเป็นเงินสด'}</span>
              <span className="font-display text-amount font-semibold text-link tabular-nums">{bahtOf(cash ? cash.cashSatang : total)}</span>
            </DialogDescription>
            {cash && cashRounding === null && cash.cashSatang % 100 > 0 && <p className="text-sm text-muted-foreground">{UNKNOWN}ว่าร้านปัดเศษเงินสดหรือไม่ จึงไม่ปัด</p>}
            {typed.map(({ key, channel, channel: { name, needsReference }, amount, reference }, i) => (
              <div key={key} data-paid={key} role="group" aria-label={name} onKeyDown={onEnter} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                {/* The button is beside the amount and comes after the reference, which somebody types next. */}
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                  <div className="min-w-0 wrap-anywhere"><TextField label={`${name} (บาท)`} inputMode="decimal" autoComplete="off" readOnly={!!busy} value={amount} onChange={(its) => { begin(key); change(key, { amount: its }) }} onBlur={done} onFocus={(event) => event.target.select()} /></div>
                  {needsReference && <div className="col-span-2 row-start-2"><TextField data-reference label="เลขอ้างอิง" hint="ห้ามใส่เลขบัตรหรือเลขบัญชี" autoComplete="off" maxLength={longestReference} readOnly={!!busy} value={reference} onChange={(its) => change(key, { reference: its })} /></div>}
                  <IconButton label={`เอา ${name} ออก`} className="col-start-2 row-start-1" busy={!!busy} onClick={() => remove(key)}><X className="size-5" /></IconButton>
                </div>
                {isLikeCard(reference) && <Notice kind="warn" title="เลขนี้เหมือนเลขบัตร จึงไม่เก็บ">อย่าใส่เลขบัตร ถ้าเป็นเลขอ้างอิง ใส่แค่ท้ายเลขแทนได้ เช่น 6 ตัวท้าย · รับเงินได้</Notice>}
                {needsReference && !reference.trim() && <StatusBadge kind="warn">ยังไม่ได้ใส่เลขอ้างอิง รับเงินได้</StatusBadge>}
                {channel.method === 'promptpay' && <PromptPayQr key={name} channel={channel} now={channelsNow} satang={others[i]!.amount || null} whyNone={whyNoCode} isTyping={key === typing} isShown={key === qrOf} isPressed={!!busy || !!noBill} isUnsold={noBill?.kind === 'block'} onUnpaid={isUnsure && !isUnpaid ? () => setUnpaid(true) : undefined} mayManageShop={mayManageShop} onShow={() => { setAsked(key); inputOf(key)?.focus() }} />}
              </div>
            ))}
            {cash && <>
              <TextField data-cash label="เงินที่รับ (บาท)" inputMode="decimal" autoComplete="off" readOnly={!!busy} value={inCash} onChange={typeCash} onFocus={(event) => event.target.select()} />
              <div role="group" aria-label="จำนวนที่ใช้บ่อย" className="grid grid-cols-3 gap-2">
                {[null, ...likelyAmounts(cash.cashSatang)].map((amount) => <Button key={amount} variant="outline" busy={!!busy} onClick={() => give(amount ?? cash.cashSatang)}>{amount === null ? 'พอดี' : (amount / 100).toLocaleString('en-US')}</Button>)}
              </div>
            </>}
            {total > 0 && payChannels.length > 0 && (
              <div role="group" aria-label="จ่ายวิธีอื่น" className="flex flex-wrap gap-2">
                {payChannels.map((channel, i) => <Button key={channel.name} variant="outline" className="h-auto! min-h-control max-w-full grow py-1.5 whitespace-normal!" shortcut={i < 9 ? `Alt+${i + 1}` : undefined} busy={!!busy} onClick={({ detail }) => payBy(channel, detail > 1)}><span className="min-w-0 wrap-anywhere">{channel.name}</span></Button>)}
              </div>
            )}
            <p role="status" className="sticky -bottom-4 z-10 flex min-h-13 items-end justify-between gap-3 bg-popover pb-1">
              {notYet ? <span className="text-lg font-semibold">{notYet}</span> : cash ? <><span>เงินทอน</span><span className="font-display text-amount font-semibold tabular-nums">{bahtOf(tendered - cash.cashSatang)}</span></> : <span>ครบยอดแล้ว ไม่มีเงินสด</span>}
            </p>
          </div>
          <DialogFooter>
            {typed.length > 0 && <p className="basis-full text-sm">ดูว่าเงินเข้าจริงแล้วก่อนกดรับเงิน บิลจะบันทึกว่าคุณเป็นคนยืนยัน</p>}
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังบันทึก…'}</p>
            <Button variant="outline" busy={!!busy} onClick={back}>กลับไปที่บิล</Button>
            {mayPay && <Button type="submit" variant="action" busy={!!busy}>{noBill ? 'ลองอีกครั้ง' : 'รับเงิน'}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const titles: Record<JustSold['how'], string> = { sold: 'ขายแล้ว', again: 'บิลนี้ขายไปแล้วก่อนหน้านี้', otherwise: 'ของในตะกร้ายังไม่ได้ขาย', left: 'บิลก่อนปิดหน้าขายแล้ว' }

const knownBaht = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))

/** What was kept, all of it as the bill has it. Enter goes on, wherever the focus is in it but at the receipt and the labels. set: what is sold now. Null: this device has none, so nobody knows what is a drug. */
export function SoldDialog({ sold: { bill, how, isMore, isLess, isOfOther, isOtherPrescription, taker, labels }, set, now, by, isRefused, staffName, onSeen, focusAfter }: { sold: JustSold; set: SaleSet | null; now: () => number; by: number; isRefused: boolean; staffName: (id: number) => string | null; onSeen: () => void; focusAfter: () => HTMLElement | null }) {
  const [shown, setShown] = useState<'receipt' | 'labels'>()
  /** What somebody was doing when they scanned. Without it: paying. */
  const [during, setDuring] = useState<string>()
  const next = useRef<HTMLButtonElement>(null)
  const { isRested } = useRested()
  const described = useId()
  const { no, content: { total, lines, prescribed } } = bill
  const { tendered, change } = moneyOf(bill)
  const { others, hasCash, rounding } = waysOf(bill)
  const isStray = useStray()
  function onKeyDown(event: KeyboardEvent) {
    const isMeant = !isStray(event)
    if (event.key !== 'Enter' || event.defaultPrevented) return
    // It presses the button that somebody went to.
    if (isMeant && event.target instanceof Element && event.target.closest('[data-opens]')) return
    event.preventDefault()
    if (isMeant) go()
  }
  const go = () => { if (isRested()) onSeen() }
  function show(what: 'receipt' | 'labels', doing: string) {
    if (!isRested()) return
    if (!isRefused) setDuring(doing)
    setShown(what)
  }
  const back = { focusAfter: () => next.current, onClose: () => { if (!isRefused) setDuring(undefined); setShown(undefined) }, children: isRefused && <NotInBill during={during} /> }
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press') go() }}>
      <DialogContent aria-describedby={described} finalFocus={focusAfter} onKeyDown={onKeyDown}>
        <DialogHeader><DialogTitle className="text-lg font-semibold">{titles[how]}</DialogTitle></DialogHeader>
        <div id={described} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {isRefused && <NotInBill during={during} />}
          {how === 'again' && <Notice kind="warn" title="ไม่ได้ขายซ้ำ">บิลที่เก็บจริงจ่ายตามข้างล่าง ซึ่งเป็นของครั้งก่อน ไม่ใช่ที่เพิ่งกด อย่าเพิ่งทอนหรือรับเงินเพิ่ม ดูก่อนว่าลูกค้าจ่ายอย่างไร และจ่ายซ้ำหรือไม่</Notice>}
          {how === 'left' && <Notice kind="warn" title="หน้าขายปิดไปก่อนบอกผล">ไม่ต้องขายของข้างล่างซ้ำ ดูว่ารับเงินและทอนเงินแล้วหรือยัง</Notice>}
          {how === 'otherwise' && <Notice kind="block" title="อย่าเพิ่งรับเงินของในตะกร้า">ข้างล่างเป็นบิลเดิมที่ขายไปแล้ว กลับไปเอาของที่อยู่ในบิลเดิมออกจากตะกร้า แล้วรับเงินส่วนที่เหลือเป็นบิลใหม่</Notice>}
          {isOfOther && <Notice kind="warn" title="การเปลี่ยนลูกค้าไม่มีผลกับบิลนี้">{bill.content.customer ? `บิลที่เก็บไว้เป็นของลูกค้าที่เลือกตอนรับเงินครั้งก่อน ${taker?.name ? 'ฉลากใช้ชื่อนั้น' : 'ชื่อบนฉลากต้องใส่เอง'}` : 'บิลที่เก็บไว้ไม่มีลูกค้าที่เป็นคนใช้ยา'}</Notice>}
          {isOtherPrescription && <Notice kind="warn" title={prescribed ? 'บิลนี้เก็บใบสั่งยาที่ใส่ตอนรับเงินครั้งก่อน' : 'บิลนี้ไม่มีใบสั่งยา'}>{prescribed ? `ครอบ ${prescribed.lines.map((n) => lines[n - 1]?.name).join(' · ')} · ${isOtherPrescription === 'unsure' ? 'ที่แก้หรือกรอกใหม่หลังจากนั้น (ถ้ามี) ไม่ได้เก็บ' : 'ที่แก้ทีหลังไม่ได้เก็บ'}` : isOtherPrescription === 'unsure' ? 'ใบสั่งยาที่อยู่ในตะกร้าไม่ได้ไปกับบิลนี้' : 'ใบสั่งยาที่ใส่หลังรับเงินครั้งก่อนไม่ได้เก็บ'} ถ้าไม่ตรงกับใบสั่งตัวจริง ให้แจ้งเภสัชกร</Notice>}
          {isMore && <Notice kind="warn" title="ของที่ใส่เพิ่มหลังกดรับเงินไม่อยู่ในบิลนี้">เทียบกับรายการข้างล่าง แล้วใส่ของที่ขาดในบิลถัดไป</Notice>}
          {isLess && <Notice kind="warn" title="ของที่ลดหรือเอาออกหลังกดรับเงินขายไปในบิลนี้แล้ว">เทียบกับรายการข้างล่าง ยอดและเงินทอนเป็นของทั้งบิลนี้</Notice>}
          <dl className={rows}>
            <dt>เลขบิล</dt><dd className="font-semibold">{no}</dd>
            <dt>ยอด</dt><dd>{bahtOf(total)}</dd>
            {rounding !== 0 && <Rounded satang={rounding} />}
            {others.map(({ channel, amount, reference }, i) => <Fragment key={i}><dt className="wrap-anywhere">{channel}</dt><dd className="wrap-anywhere">{knownBaht(amount)}{reference && <span className="block text-sm text-muted-foreground">อ้างอิง {reference}</span>}</dd></Fragment>)}
            {hasCash && <>
              <dt>รับเงินสด</dt><dd>{knownBaht(tendered)}</dd>
              <dt className="font-semibold">เงินทอน</dt><dd className="font-display text-amount font-semibold text-link">{knownBaht(change)}</dd>
            </>}
          </dl>
          {(how === 'otherwise' || how === 'left' || isMore || isLess) && <ul aria-label="ของในบิลนี้" className="list-disc pl-5 wrap-anywhere">{lines.map((l, i) => <li key={i}>{l.name} {l.qty.toLocaleString('en-US')} {l.unitName}</li>)}</ul>}
        </div>
        <DialogFooter>
          {set && drugsIn(bill, set).length > 0 && <Button data-opens variant="outline" size="lg" onClick={() => show('labels', 'ดูฉลากยา')}>ฉลากยา</Button>}
          <Button data-opens variant="outline" size="lg" onClick={() => show('receipt', 'ดูใบเสร็จ')}>ใบเสร็จ</Button>
          <Button ref={next} variant="action" onClick={go}>{how === 'otherwise' ? 'กลับไปที่ตะกร้า' : 'เริ่มบิลใหม่'}</Button>
        </DialogFooter>
      </DialogContent>
      {/* Not in the one above, or its Enter would begin the next bill. */}
      {shown === 'receipt' && <ReceiptDialog of={bill.id} staffName={staffName} {...back} />}
      {shown === 'labels' && set && <LabelDialog bill={bill} set={set} now={now} by={by} taker={taker} {...(labels && { labels })} {...back} />}
    </Dialog>
  )
}
