import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { setNames, type Cart } from '@/local/cart'
import type { AddedCustomer, CustomersHere, FoundCustomer } from '@/local/customer-store'
import type { WrongCustomer } from '@/local/new-customer'
import { isEnough, isPhone, isTooLong, isUnfinished, phoneOf } from '@/local/phone'
import { useAnswerFocus, useGone, useTooSoon } from '@/ui/after-press'
import { plainText, withDigits } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { codeOf, english, hasCode, isLetterCode } from '@/ui/scan'
import { usePaused } from '@/ui/use-paused'
import type { Sale } from './use-sale'

// Who takes the drugs of this bill, and who buys them for somebody else, by their files (test/scenarios/POS-04.md). Names and phones are never in a log, a trouble or what is kept of a cart.

/** Each for whoever is at the device now, with what they may do now. ask: the server. */
export interface Customers {
  find: (typed: string) => Promise<CustomersHere>
  ask: (typed: string, signal: AbortSignal) => Promise<{ customers: FoundCustomer[]; isMore: boolean }>
  add: (its: { name: string; phone: string; isSure: boolean }) => Promise<AddedCustomer>
}

const none = 'ยังไม่ได้เลือก'
const notChecked = 'ยังไม่ได้ตรวจกับประวัติแพ้ยาในแฟ้ม'
const notScanned = 'เหมือนเลข Barcode จึงไม่ใช้ และยังไม่ได้ใส่สินค้าในบิล ปิดกล่องนี้แล้วยิงใหม่'
const ofAbroad = ' · เบอร์ต่างประเทศให้ขึ้นต้นด้วย +'
const how = 'ชื่ออย่างน้อย 2 ตัวอักษร เบอร์ให้ครบ หรือ 4 ตัวท้ายของเบอร์'

/** Letters in an order that Thai has. The same keys may be a code with letters, and nothing says which: only a right last digit does (codeOf). */
const isThaiName = (typed: string) => codeOf(typed) === typed.trim() && /^(?:[เ-ไ]?[ก-ฮ][ัิ-ฺ]?[็-๎]{0,2}[ะาำ]{0,2}|[\s.])+$/.test(typed.normalize('NFC'))

/** What a scanner left here that is slow, sends no Enter or writes Thai letters. A phone in Thailand is no barcode, nor is the beginning of one. One of another country has to begin with +, as nothing else tells it from a barcode. */
export function isOfScanner(typed: string) {
  const text = withDigits(codeOf(typed))
  if (isThaiName(typed)) return false
  if (!isPhone(text)) return hasCode(text) || /^(?=.*[A-Z])(?=.*\d{3})[A-Z\d./_-]+$/i.test(text) || isLetterCode(english(text))
  const digits = text.replace(/[\s\-–().]/g, '')
  return /^(?!0|66)\d{8}$/.test(digits) || (/^\d{9,}$/.test(digits) && !/^0([689]\d{8}|[2-57]\d{7})$/.test(digits) && phoneOf(digits) === digits && !isUnfinished(digits))
}

let count = 0
/** What is known of q, and nothing of what was typed before it. nth: which answers came before others. The same asked again keeps its place, or what is shown would move. failed: nobody answered, or refused: the server did, and did not look. again: asks once more. */
function useAnswer<Its>(q: string, ask: (q: string, signal: AbortSignal) => Promise<Its>) {
  const [last, setLast] = useState<{ q: string; round: number; its: Its | 'failed' | 'refused'; nth: number }>()
  const [round, setRound] = useState(0)
  const asks = useEffectEvent(ask)
  useEffect(() => {
    if (!q) return
    const over = new AbortController()
    const tell = (its: Its | 'failed' | 'refused') => { const nth = ++count; if (!over.signal.aborted) setLast((was) => ({ q, round, its, nth: was?.q === q && typeof was.its === 'object' ? was.nth : nth })) }
    void asks(q, over.signal).then(tell, (error: unknown) => tell(error instanceof Error && (error.cause as { code?: unknown } | undefined)?.code ? 'refused' : 'failed'))
    return () => over.abort()
  }, [q, round])
  const [its, nth] = last?.q === q && last.round === round ? [last.its, last.nth] : [undefined, 0]
  return { its, nth, again: () => setRound((n) => n + 1) }
}

/** theirs: of the server, which may know that two of those here are one by now. That one stands where the first of them did. */
function eachOnce(rows: FoundCustomer[], theirs: FoundCustomer[]) {
  const all = rows.map((each) => theirs.find(({ key, mergedKeys }) => key === each.key || mergedKeys?.includes(each.key)) ?? each)
  // Of a file that the server does not say the same of it is not sure: somebody may have split them since.
  const sure = ({ key }: FoundCustomer) => {
    const its = theirs.find((each) => each.key === key)
    return rows.find((each) => each.key === key && each.filesHere)?.filesHere?.filter((file) => (!its || its.mergedKeys?.includes(file)) && !theirs.some((each) => each.key === file)) ?? []
  }
  return all.filter(({ key }, i) => all.findIndex((each) => each.key === key) === i).map((each) => ({ ...each, filesHere: sure(each) }))
}

function useFound(customers: Customers, typed: string) {
  const text = typed.trim()
  const canAsk = isEnough(text) && !isTooLong(text) && !isOfScanner(text)
  // What is here costs nothing. The server is asked once somebody stops typing.
  const [soon, later] = [usePaused(typed, 100), usePaused(typed)]
  const { its: here, nth: hereNth } = useAnswer(canAsk && soon === text ? text : '', customers.find)
  const { its: server, nth: serverNth, again } = useAnswer(canAsk && later === text ? text : '', customers.ask)
  const isHere = typeof here === 'object' && here.is === 'searched'
  const mine = typeof here !== 'object' ? [] : here.is === 'searched' ? here.customers : here.is === 'no_list' ? (here.added ?? []) : []
  const [theirs, why] = [typeof server === 'object' ? server.customers : [], server === 'failed' ? 'ติดต่อเซิร์ฟเวอร์ไม่ได้' : server === 'refused' ? 'เซิร์ฟเวอร์ยังค้นให้ไม่ได้' : '']
  // Those that are shown stay where they are, or somebody presses another one.
  const [first, then] = serverNth && serverNth < hereNth ? [theirs, mine] : [mine, theirs]
  const rows = canAsk ? eachOnce([...first, ...then], theirs) : []
  const isMore = (typeof here === 'object' && 'isMore' in here && !!here.isMore) || (typeof server === 'object' && server.isMore)
  function words() {
    if (!text || isOfScanner(text)) return ''
    if (isTooLong(text)) return 'ยาวเกินไป ใช้ชื่อไม่เกิน 100 ตัวอักษร หรือเบอร์ไม่เกิน 15 หลัก'
    if (rows.length) return [isMore ? `แสดง ${rows.length} รายแรก ยังมีอีก พิมพ์ให้ละเอียดขึ้น` : `พบ ${rows.length} ราย`, why ? `เฉพาะที่เครื่องนี้รู้จัก เพราะ${why}` : !server && 'กำลังถามเซิร์ฟเวอร์…'].filter(Boolean).join(' · ')
    if (isUnfinished(text)) return 'เบอร์ยังไม่ครบ พิมพ์ให้ครบ หรือใช้แค่ 4 ตัวท้าย'
    if (!canAsk) return `พิมพ์เพิ่ม ${how}`
    if (!here || !server) return isHere ? 'ไม่พบในเครื่องนี้ กำลังถามเซิร์ฟเวอร์…' : 'กำลังค้นหา…'
    if (!why) return 'ไม่พบในแฟ้มลูกค้าของร้าน'
    return isHere ? `ไม่พบในเครื่องนี้ อาจมีแฟ้มที่สาขาอื่น · ${why}` : `ยังไม่ได้ค้น เพราะเครื่องนี้ไม่มีรายชื่อลูกค้าให้ค้น และ${why} ลูกค้าอาจมีแฟ้มอยู่แล้ว`
  }
  return { rows, words: words(), again: why ? again : undefined }
}

const Customer = ({ customer: { name, phoneEnd, foundAs }, isBusy, onHold, onPick }: { customer: FoundCustomer; isBusy?: boolean; onHold?: () => void; onPick: () => void }) => (
  <Button variant="outline" busy={isBusy} className="h-auto! min-h-control w-full shrink! justify-between! py-1.5 text-left whitespace-normal!" onPointerDown={onHold} onClick={onPick}>
    <span className="min-w-0 wrap-anywhere">{name}{foundAs && <span className="block text-sm font-normal">พบจากแฟ้ม “{foundAs}” ที่รวมอยู่กับแฟ้มนี้</span>}</span>{phoneEnd && <span className="shrink-0 text-sm font-normal">เบอร์ลงท้าย {phoneEnd}</span>}
  </Button>
)

/** key null: a name without a file. isNotCompared: as of AddedCustomer. */
export interface Chosen { key: string | null; name: string; isNotCompared?: boolean; /** As of FoundCustomer. */ filesHere?: string[] }
interface CustomerDialogProps { sale: Sale; customers: Customers; children?: ReactNode; onChoose: (customer: Chosen | null, isBuyer: boolean) => void; focusAfter: () => HTMLElement | null; onClose: () => void }

/** Finds the customer of this bill, or adds one. children: what was scanned over this. */
export function CustomerDialog({ sale: { cart, run, result: { isSeller } }, customers, children, onChoose: choose, focusAfter, onClose }: CustomerDialogProps) {
  const isForAnother = !!cart.isForAnother
  const [isBuyer, setBuyer] = useState(isForAnother && !!cart.receiver && !cart.buyer)
  const onChoose = (its: Chosen | null) => choose(its, isBuyer)
  /** Who is in the place that somebody chooses for. A name without a file is in the dialog of the history too, and only of somebody else it matters here. */
  const [file, name] = isBuyer ? [cart.buyerCustomer, cart.buyer] : [cart.customer, cart.receiver]
  function chooseWho(to: boolean) {
    setBuyer(false)
    run('ใครใช้ยา', (now, around) => setNames(now, around, { ...now, isForAnother: to }))
  }
  const [typed, setTyped] = useState('')
  const [adding, setAdding] = useState<{ name: string; phone: string }>()
  /** Somebody comes back from adding one. */
  const [isBack, setBack] = useState(false)
  const found = useFound(customers, adding ? '' : typed)
  /** What is shown while somebody presses on it, so that no row moves, goes or grows under the hand when the server answers. */
  const [held, setHeld] = useState<typeof found>()
  const { rows, words, again } = held ?? found
  function hold() {
    const [mine, over] = [{ ...found, rows, words }, new AbortController()]
    setHeld(mine)
    // The click comes after it, on a touch screen a little later. Another press may hold them anew by then.
    const release = () => { over.abort(); setTimeout(() => setHeld((now) => (now === mine ? undefined : now)), 300) }
    for (const type of ['pointerup', 'pointercancel']) addEventListener(type, release, { signal: over.signal })
  }
  function onKeyDown(event: KeyboardEvent) {
    // That of a scanner was stopped before it came here (useScanGuard).
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.isDefaultPrevented()) return
    event.preventDefault()
    if (rows.length === 1) onChoose(rows[0]!)
  }
  const text = typed.trim()
  const isName = !!text && !isPhone(text) && !isOfScanner(text) && !isTooLong(text)
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[32rem]" startAt="input[autocomplete=off]" finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{adding ? 'เพิ่มลูกค้าใหม่' : 'ลูกค้าของบิลนี้'}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        {adding ? <AddCustomer first={adding} add={customers.add} onChoose={onChoose} onBack={() => { setBack(true); setAdding(undefined) }}>{children}</AddCustomer> : <>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
            {children}
            {!isSeller ? <Notice kind="block" title="บิลนี้เป็นของคนอื่น จึงเลือกลูกค้าไม่ได้" quiet>รับช่วงบิลก่อน</Notice> : <>
              <DialogDescription className="text-sm text-muted-foreground">{isBuyer ? 'เลือกคนที่มาซื้อแทน ชื่อไม่ขึ้นบนฉลาก' : `เลือกคนที่ใช้ยา ชื่อจะขึ้นบนฉลาก · ${notChecked}`}</DialogDescription>
              <RadioField label="ใครใช้ยา" options={[['self', 'คนที่มาซื้อ'], ['another', 'ซื้อให้คนอื่น']]} value={isForAnother ? 'another' : 'self'} onChange={(to) => chooseWho(to === 'another')} />
              {isForAnother && <RadioField label="กำลังเลือก" options={[['taker', `คนใช้ยา: ${cart.receiver ?? none}`], ['buyer', `ผู้ซื้อ: ${cart.buyer ?? none}`]]} value={isBuyer ? 'buyer' : 'taker'} onChange={(to) => setBuyer(to === 'buyer')} />}
              {(file || (isForAnother && name)) && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2">
                  <p className="min-w-0 flex-[1_1_12rem] wrap-anywhere"><span className="font-semibold">{name}</span><span className="block text-sm text-muted-foreground">{isBuyer ? 'เปลี่ยนหรือเอาออกได้ คำตอบซักประวัติไม่เปลี่ยน' : !file ? 'เปลี่ยนแล้วหน้าขายจะเตือนเรื่องคำตอบซักประวัติ · เอาออกแล้วต้องซักใหม่' : 'เปลี่ยนหรือเอาออก แล้วต้องซักประวัติใหม่'}</span></p>
                  <Button variant="outline" onClick={() => onChoose(null)}>{isBuyer ? 'เอาผู้ซื้อออก' : 'เอาลูกค้าออก'}</Button>
                </div>
              )}
              <TextField autoFocus={isBack} label="ค้นด้วยชื่อหรือเบอร์" hint={how} error={isOfScanner(text) ? `${notScanned}${isPhone(text) ? ofAbroad : ''}` : undefined} autoComplete="off" spellCheck={false} maxLength={200} value={typed} onChange={setTyped} onKeyDown={onKeyDown} />
              {/* As high with and without them, so that none moves under a hand when the server answers. */}
              <div className="flex h-56 shrink-0 flex-col gap-2 overflow-y-auto *:shrink-0">
                <p role="status" className="text-sm text-muted-foreground">{words}</p>
                <ul aria-label="ลูกค้าที่พบ" className="flex flex-col gap-2 empty:hidden">{rows.map((each) => <li key={each.key}><Customer customer={each} onHold={hold} onPick={() => onChoose(each)} /></li>)}</ul>
                {/* Below them, so that none moves. It goes with the press, and the focus with it. */}
                {again && <Button size="sm" variant="outline" className="self-start" onClick={({ currentTarget }) => { currentTarget.closest('[role=dialog]')!.querySelector<HTMLElement>('input[autocomplete=off]')!.focus(); again() }}>ถามเซิร์ฟเวอร์อีกครั้ง</Button>}
              </div>
            </>}
          </div>
          <DialogFooter>
            {isSeller && <Button variant="outline" className="sm:mr-auto" onClick={() => setAdding(isOfScanner(text) ? { name: '', phone: '' } : isPhone(text) ? { name: '', phone: text } : { name: text, phone: '' })}>เพิ่มลูกค้าใหม่</Button>}
            {isSeller && isForAnother && isName && <Button variant="outline" onClick={() => onChoose({ key: null, name: plainText(text) })}>ใช้ชื่อนี้ ไม่ใช้แฟ้ม</Button>}
            <Button onClick={onClose}>กลับไปขายต่อ</Button>
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  )
}

/** Kept on this device first, the same with and without the server (test/scenarios/CUS-02.md, S45). */
function AddCustomer({ first, add, children, onChoose, onBack }: { first: { name: string; phone: string }; add: Customers['add']; children: ReactNode; onChoose: (customer: Chosen) => void; onBack: () => void }) {
  const [{ name, phone }, setIts] = useState(first)
  const [wrong, setWrong] = useState<WrongCustomer>({})
  /** Those that have this phone. The next press adds another one with it. */
  const [same, setSame] = useState<{ customers: FoundCustomer[]; isMore: boolean }>()
  const [failed, setFailed] = useState<string>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const [form, notice] = [useRef<HTMLFormElement>(null), useRef<HTMLDivElement>(null)]
  const [isTooSoon, isGone] = [useTooSoon(same), useGone()]
  const { onKeyDownCapture, pressed, answered } = useAnswerFocus(form, notice)
  const scanned = { name: (hasCode(name) && !isPhone(name) && !isThaiName(name)) || isOfScanner(name) ? notScanned : undefined, phone: isOfScanner(phone) ? `${notScanned}${ofAbroad}` : undefined }
  async function save() {
    setFailed(undefined)
    setWrong({})
    if (scanned.name || scanned.phone) return
    const its = await add({ name, phone, isSure: !!same }).catch(() => ({ is: 'failed', because: 'storage' }) as const)
    // Somebody else may be here by now, with another bill. Who was added is found on this device.
    if (isGone.current) return
    if (its.is === 'saved') return onChoose({ key: its.key, name: plainText(name), isNotCompared: !!its.isNotCompared })
    if (its.is === 'same_phone') return setSame(its)
    if (its.is === 'wrong') return setWrong(its.wrong)
    setFailed(its.is === 'failed' && its.because === 'no_room' ? 'ที่เก็บของเครื่องนี้เต็ม ขายต่อได้โดยไม่เลือกลูกค้า' : 'เครื่องนี้เก็บไม่ได้ ลองอีกครั้ง หรือขายต่อได้โดยไม่เลือกลูกค้า')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (running.current || isTooSoon()) return
    running.current = true
    pressed()
    setBusy(true)
    await save()
    running.current = false
    setBusy(false)
    answered()
  }
  return (
    <form ref={form} className="flex min-h-0 flex-col" onKeyDownCapture={onKeyDownCapture} onSubmit={(event) => void submit(event)}>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        {children}
        <Saving value={busy}>
          <TextField autoFocus label="ชื่อ" hint="ใส่แค่ชื่อ อย่าใส่เรื่องแพ้ยาหรือโรค" autoComplete="off" value={name} onChange={(text) => setIts({ name: text, phone })} error={scanned.name ?? wrong.name} />
          <TextField label="เบอร์" hint="เว้นว่างได้ถ้าไม่ทราบ" inputMode="tel" autoComplete="off" value={phone} onChange={(text) => { setIts({ name, phone: text }); setSame(undefined) }} error={scanned.phone ?? wrong.phone} />
        </Saving>
        <div ref={notice} tabIndex={-1} className="flex flex-col gap-3 rounded-md empty:hidden">
          {same && <Notice kind="warn" title={`มีคนใช้เบอร์นี้แล้ว ${same.isMore ? 'มากกว่า ' : ''}${same.customers.length} ราย`} actions={same.customers.map((each) => <Customer key={each.key} customer={each} isBusy={busy} onPick={() => { if (!isTooSoon()) onChoose(each) }} />)}>ถ้าเป็นคนเดียวกันให้เลือกคนเดิม ถ้าเป็นคนละคน เช่น คนในบ้านใช้เบอร์เดียวกัน กด “บันทึกเป็นคนใหม่” ได้</Notice>}
          {failed && <Notice kind="block" title="ยังไม่ได้เพิ่มลูกค้า">{failed}</Notice>}
        </div>
      </div>
      <DialogFooter>
        <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังบันทึก…'}</p>
        <Button variant="outline" busy={busy} onClick={onBack}>กลับไปค้น</Button>
        <Button type="submit" busy={busy}>{same ? 'บันทึกเป็นคนใหม่' : 'เพิ่มและเลือกคนนี้'}</Button>
      </DialogFooter>
    </form>
  )
}

/** On the page to sell on, which others see too: who it is, and that nothing in their file was looked at. onOpen missing: whoever is here may not see the customers, and reads only that there is one. */
export function CustomerRow({ cart: { customer, buyerCustomer, receiver, buyer, isForAnother }, shortcut, isPaying, onOpen }: { cart: Cart; shortcut: string; isPaying: boolean; onOpen: (() => void) | undefined }) {
  // Whoever may not see the customers reads of no name either.
  const isSaid = !!(customer ?? buyerCustomer ?? (onOpen && (receiver || buyer || isForAnother)))
  if (!onOpen && !isSaid) return null
  return (
    <div role="group" aria-label="ลูกค้าของบิล" className={`flex min-h-control-sm min-w-0 items-center justify-end gap-2 text-sm ${isSaid ? 'max-[60rem]:basis-full' : ''}`}>
      {isSaid && <p className="min-w-0 flex-1">
        <span className="line-clamp-2 font-semibold wrap-anywhere">{onOpen ? (receiver ?? buyer ?? 'ซื้อให้คนอื่น') : customer ? 'มีลูกค้า' : 'มีผู้ซื้อจากแฟ้ม'}</span>
        {customer && <span className="block text-muted-foreground">{notChecked}</span>}
        {isForAnother && (onOpen || !receiver) && <span className="line-clamp-2 text-muted-foreground wrap-anywhere">{receiver ? `ผู้ซื้อ: ${buyer ?? none}` : `${buyer ? 'เป็นผู้ซื้อ ' : ''}ยังไม่ได้เลือกคนใช้ยา`}</span>}
      </p>}
      {onOpen && <Button size="sm" variant="outline" shortcut={shortcut} busy={isPaying} onClick={onOpen}>{isSaid ? 'เปลี่ยนลูกค้า' : 'ลูกค้า'}</Button>}
    </div>
  )
}
