import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { isOnServer, type Queue } from '@/local/bill-store'
import { newKey } from '@/local/new-key'
import type { Till } from '@/local/sale-data'
import type { What } from '@/local/shift'
import type { Added, shiftStore, ShiftView } from '@/local/shift-store'
import type { Failed } from '@/local/store'
import { withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { bahtOf, satangOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { NotInBill } from './pay-dialog'
import { failures, timeOf } from './till-words'

// The shift of this device: opens it, counts the cash, puts some in or takes it out, and closes it (test/scenarios/PAY-03.md, from S61 on). It does all of that without the
// server. How much there should be is only for whoever may see it, and nothing that is said to anybody else depends on it.

type Kind = What['kind']
const isCount = (kind: Kind) => kind === 'count' || kind === 'close' || kind === 'settle'

const signed = (satang: number) => (satang < 0 ? `-${bahtOf(-satang)}` : bahtOf(satang))

/** In satang: the notes, and the coins that people pay with (test/scenarios/PAY-03.md says where that is from). */
const values = [100_000, 50_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50, 25]
const nameOf = (value: number) => (value < 100 ? `${value} สตางค์` : `${(value / 100).toLocaleString('en-US')} บาท`)
/** No drawer has as much. */
const [mostSatang, mostPieces] = [999_999_999, 99_999]
/** As long as the shortest barcode, also with a 0 before it. A scanner may be as slow as a person (PAY-03/S74). */
const isLikeCode = (typed: string) => /\d{8}/.test(withDigits(typed).replace(/[\s,]/g, ''))
const tooMuch = 'มากเกินไป ใส่จำนวนใหม่ ถ้าเป็นเลขที่ยิง ของนั้นยังไม่ได้ใส่ในบิล'

/** pieces: how many of each somebody typed. Null: all in one amount. */
interface Typed { total: string; pieces: Readonly<Record<number, string>> | null }
type Read = { satang: number | null; pieces: { valueSatang: number; qty: number }[] | null } | { wrong: string }
/** satang null: nothing was typed, which is never 0. A kind that was left empty is in neither. */
function readCash({ total, pieces }: Typed): Read {
  if ((pieces ? Object.values(pieces) : [total]).some(isLikeCode)) return { wrong: tooMuch }
  if (!pieces) {
    const satang = satangOf(total)
    return satang === undefined ? { wrong: 'อ่านจำนวนเงินไม่ได้ ใส่เป็นตัวเลข เช่น 1250.50' } : { satang, pieces: null }
  }
  const its = values.flatMap((value) => { const n = satangOf(pieces[value] ?? ''); return n === null ? [] : [{ valueSatang: value, qty: n === undefined ? NaN : n / 100 }] })
  const wrong = its.find(({ qty }) => !Number.isInteger(qty))
  if (wrong) return { wrong: `จำนวนของ ${nameOf(wrong.valueSatang)} ต้องเป็นเลขเต็ม` }
  const satang = its.reduce((sum, { valueSatang, qty }) => sum + valueSatang * qty, 0)
  if (satang > mostSatang || its.some(({ qty }) => qty > mostPieces)) return { wrong: tooMuch }
  return its.length ? { satang, pieces: its } : { satang: null, pieces: null }
}

const words: Record<Kind, { label: string; save: string; done: string; reasons: string[] }> = {
  open: { label: 'เงินทอนในลิ้นชัก (บาท)', save: 'เปิดรอบ', done: 'เปิดรอบแล้ว', reasons: [] },
  count: { label: 'เงินที่นับได้ (บาท)', save: 'บันทึกการนับ', done: 'บันทึกการนับแล้ว', reasons: [] },
  cash_in: { label: 'เงินเข้า (บาท)', save: 'บันทึกเงินเข้า', done: 'บันทึกเงินเข้าแล้ว', reasons: ['เติมเงินทอน', 'คืนเงินที่เบิกไป'] },
  cash_out: { label: 'เงินออก (บาท)', save: 'บันทึกเงินออก', done: 'บันทึกเงินออกแล้ว', reasons: ['นำฝากธนาคาร', 'เจ้าของรับเงินไป', 'ซื้อของใช้ในร้าน', 'จ่ายค่าส่งของ'] },
  // Before the button closes it, it only ends the count.
  close: { label: 'เงินที่นับได้ (บาท)', save: 'นับเสร็จแล้ว', done: 'ปิดรอบแล้ว', reasons: ['ทอนเงินผิด', 'ลืมบันทึกเงินเข้า–ออก', 'เลือกวิธีชำระผิด', 'หาสาเหตุไม่พบ'] },
  // As close, and then the shift goes on or not.
  settle: { label: 'เงินที่นับได้ทั้งลิ้นชัก (บาท)', save: 'นับเสร็จแล้ว', done: 'บันทึกการนับแล้ว', reasons: [] },
}
const changed = { kind: 'warn' as const, title: 'รอบขายเปลี่ยนไปแล้ว ยังไม่ได้บันทึก', text: 'อาจขายหรือทำจากอีกแท็บ ดูรอบข้างล่าง แล้วใส่ใหม่ถ้ายังต้องทำ' }
/** For the shift that they had before them. */
const wasCut = { kind: 'warn' as const, title: 'ถึงเวลาปิดยอดแล้ว โปรแกรมตัดยอดและเปิดรอบใหม่ให้', text: 'สิ่งที่พิมพ์ไว้ยังไม่ได้บันทึก รอบเดิมรอนับเงิน ใส่ใหม่ในรอบนี้ถ้ายังต้องทำ' }
/** Nobody counts the whole drawer again for either. */
const isKeptAtCut = { ...wasCut, text: 'รอบเดิมรอนับเงิน จึงต้องนับเงินทั้งลิ้นชักให้ทั้งสองรอบ ยังไม่ได้บันทึก ถ้าพิมพ์ที่นับได้ไว้แล้ว ยังอยู่ ดูรอบข้างล่าง แล้วตรวจว่ายังเท่ากับเงินในลิ้นชัก' }
const isKept = { kind: 'warn' as const, title: 'รอบขายเปลี่ยนไปแล้ว ยังไม่ได้บันทึก', text: 'อาจถึงเวลาปิดยอดอีกครั้ง หรืออีกแท็บนับหรือปิดรอบไปแล้ว ที่พิมพ์ไว้ยังอยู่ ดูรอบข้างล่าง แล้วตรวจว่ายังเท่ากับเงินในลิ้นชัก' }
/** The same for whoever may not see how much there should be, whatever came and whether that was cash. */
const isMore = { kind: 'warn' as const, title: 'มีรายการใหม่หลังนับเงิน ยังไม่ได้ปิดรอบ', text: 'อาจขาย คืนเงินลูกค้า หรือมีเงินเข้า–ออกจากอีกแท็บ หรือเพิ่งรู้ผลการคืนของ ถ้าเงินในลิ้นชักไม่เท่าที่นับไว้ ให้กลับไปนับใหม่ แล้วจึงปิดรอบ' }
const isMoreLater = { ...isMore, title: 'มีรายการใหม่หลังนับเงิน ยังไม่ได้บันทึกการนับ', text: isMore.text.replace('แล้วจึงปิดรอบ', 'แล้วจึงบันทึก') }
function whyNotKept(is: Exclude<Added, { is: 'added' }>, kind: Kind) {
  if (is.is === 'refused' && is.because === 'changed') return kind === 'settle' ? isMoreLater : isMore
  if (is.is === 'refused' && (is.because === 'is_open' || is.because === 'not_open')) return changed
  const text = is.is === 'failed' ? `${failures[is.because].title} ${failures[is.because].text}`
    : { number_unknown: 'เครื่องนี้ยังไม่มีชุดเลข ต่อเซิร์ฟเวอร์สักครู่แล้วลองใหม่', waits: 'มีรอบที่ตัดยอดแล้วรอนับเงิน ต้องนับทั้งลิ้นชักให้รอบนั้นด้วย', other_till: 'เครื่องนี้เปลี่ยนเป็นอีกเครื่องหรืออีกสาขา หรือต้องเข้าใช้ร้านใหม่', wrong: 'ดูจำนวนเงิน และทำให้เหตุผลสั้นลง' }[is.because as 'number_unknown' | 'waits' | 'other_till' | 'wrong']
  return { kind: 'block' as const, title: 'ยังไม่ได้บันทึก', text }
}
/** Two presses that somebody meant as one are closer, in milliseconds. */
const rest = 300

/** at: which shift it is for, or that there is none or that it cannot be read. id: of what is kept, so that it is there once. counted: only to close it, once the count is done: what was in the shift then (mark of
 *  ShiftView). from: only for the count that closes it or that is for shifts that were cut, the same when somebody began to count. removed: what somebody takes out of the drawer. isClosing: the shop is closed with that count. */
const anew = (at: string, kind: Kind = at === 'none' || at === 'unread' ? 'open' : 'count') => ({ at, kind, id: newKey(), total: '', pieces: null as Typed['pieces'], reason: '', removed: '', counted: undefined as string | undefined, from: undefined as string | undefined, isClosing: false, isPressed: false })

/** A half count is no count, so Enter goes on to the next kind. And from a reason it may be that of a slow scanner. */
function onEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
  event.preventDefault()
  // Held down it would go past all of them, and the next press would save.
  if (event.repeat) return
  const all = [...event.currentTarget.querySelectorAll('input')]
  const next = all[all.indexOf(event.target) + 1] ?? event.target.form?.querySelector<HTMLElement>('[type=submit]')
  next?.focus()
}

export interface ShiftDialogProps {
  first: ShiftView | Failed
  shifts: Pick<ReturnType<typeof shiftStore>, 'view' | 'add' | 'watch'>
  till: Till
  /** Whoever is here now, and what they may do besides counting. */
  staffId: number; mayMoveCash: boolean; seesExpected: boolean
  /** Bills that the server does not have yet, what is in the cart, and bills that were put aside. undefined and null: nobody can read these. */
  queue: Pick<Queue, 'waiting' | 'stuck' | 'unreadable'> | undefined; lines: number; parked: number | null
  now: () => number
  staffName: (id: number) => string | null
  /** Something was scanned while this is open. */
  isRefused: boolean
  focusAfter: () => HTMLElement | null
  onClose: () => void
}
export function ShiftDialog({ first, shifts, till, staffId, mayMoveCash, seesExpected, queue, lines, parked, now, staffName, isRefused, focusAfter, onClose }: ShiftDialogProps) {
  // While the store cannot be read, what it said last stays, with all that is typed. That is no damaged shift.
  const [view, setView] = useState('is' in first ? undefined : first)
  const [failed, setFailed] = useState('is' in first ? first : undefined)
  const last = useRef({ n: 0 })
  const look = useCallback(() => {
    const reads = last.current
    const its = ++reads.n
    void shifts.view(seesExpected).then((is) => { if (its !== reads.n) return; if ('is' in is) setFailed(is); else { setView(is); setFailed(undefined) } })
  }, [shifts, seesExpected])
  useEffect(() => {
    const [reads, stop] = [last.current, shifts.watch(look)]
    return () => { reads.n++; stop() }
  }, [shifts, look])
  const seen = view?.seen
  const at = !seen ? '' : seen.is === 'open' ? seen.shift.id : seen.is === 'unread' ? 'unread' : 'none'
  const isLater = seen?.is === 'open' && !!view?.uncounted.length
  /** For what is there now. While a shift that was cut waits, the whole drawer is counted for that one too, and nothing else. */
  const again = (to?: Kind) => (isLater && (!to || to === 'settle') ? { ...anew(at, 'settle'), from: view.mark } : { ...anew(at, to), from: to === 'close' ? view?.mark : undefined })
  const [form, setForm] = useState(() => again())
  const [note, setNote] = useState<ReturnType<typeof whyNotKept>>()
  const [done, setDone] = useState<{ kind: Kind; satang: number | null; expected: number | null; removed: number | null }>()
  const [isSaving, setSaving] = useState(false)
  // What was typed is for the shift that somebody saw, and for what they may do.
  if (!isSaving && !done && (form.at !== at || (form.kind === 'settle' && !isLater))) {
    const { total, pieces, reason, removed, from } = form
    const isCut = seen?.is === 'open' && seen.shift.cut?.shiftId === form.at
    // What was in the drawer for the shift before is all that is in it, and so it is for both.
    const isForBoth = isCut && isLater && (form.kind === 'count' || form.kind === 'close')
    const fresh = again()
    // What was counted is not what the next shift begins with.
    const isStill = isForBoth || (form.kind === 'settle' && fresh.kind !== 'open')
    setForm({ ...fresh, ...(isStill && { total, pieces, ...(isLater && { reason, removed, isClosing: form.isClosing || form.kind === 'close', from: (isForBoth ? undefined : from) ?? fresh.from }) }) })
    if (form.at) setNote(isForBoth ? isKeptAtCut : isStill ? isKept : isCut ? wasCut : changed)
  } else if (!mayMoveCash && form.kind.startsWith('cash')) setForm(again())
  const box = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(box)
  const since = useRef({ id: '', at: Infinity })
  const { kind, total, pieces, reason, removed, counted, isClosing, isPressed } = form
  const isSummed = counted !== undefined
  const shown = `${form.id} ${isSummed && view?.mark}`
  useEffect(() => { if (since.current.id !== shown) since.current = { id: shown, at: performance.now() } }, [shown])
  // The button that ended the count is the one that closes the shift, so the focus does not stay on it.
  const wasSummed = useRef(isSummed)
  useEffect(() => { if (wasSummed.current !== isSummed) box.current?.focus(); wasSummed.current = isSummed }, [isSummed])

  const isMove = kind === 'cash_in' || kind === 'cash_out'
  const type = (its: Partial<typeof form>) => setForm({ ...form, ...its })
  const read = readCash(form)
  const wrong = 'wrong' in read ? read.wrong : !isPressed || kind === 'open' ? undefined
    : read.satang === null ? (isMove ? 'ใส่จำนวนเงิน' : 'ใส่จำนวนที่นับได้ ไม่มีเงินเลยให้ใส่ 0') : isMove && !read.satang ? 'ต้องมากกว่า 0' : undefined
  const satang = 'wrong' in read ? null : read.satang
  const isLast = kind === 'close' || kind === 'settle'
  const { netSatang = null, expectedSatang: ofShift = null, cutSatang = null } = (seesExpected && view) || {}
  /** Of all that is in the drawer. */
  const expectedSatang = kind !== 'settle' ? ofShift : cutSatang === null || netSatang === null ? null : cutSatang + netSatang
  const isOff = isLast && expectedSatang !== null && satang !== expectedSatang
  /** Whoever may not see how much there should be may always say something, and is never asked. */
  const mayNote = isLast && (isOff || !seesExpected)
  const noReason = (isMove || isOff) && !reason.trim()
  const out = readCash({ total: removed, pieces: null })
  const wrongOut = 'wrong' in out ? out.wrong : (out.satang ?? 0) > (satang ?? 0) ? `มากกว่าที่นับได้ ${bahtOf(satang ?? 0)} บาท` : undefined
  const taken = 'wrong' in out || wrongOut ? null : out.satang

  function whatOf(): What | null {
    if ('wrong' in read) return null
    if (kind === 'open') return { kind, amountSatang: read.satang }
    if (read.satang === null) return null
    if (kind === 'count') return { kind, amountSatang: read.satang, pieces: read.pieces }
    if (kind === 'settle') return noReason || wrongOut ? null : { kind, amountSatang: read.satang, pieces: read.pieces, reason: (mayNote && reason.trim()) || null, removedSatang: taken, isClosing }
    if (kind === 'close') return noReason || wrongOut ? null : { kind, amountSatang: read.satang, pieces: read.pieces, reason: (mayNote && reason.trim()) || null, removedSatang: taken, shownExpectedSatang: expectedSatang, shownCashSatang: netSatang }
    return read.satang && !noReason ? { kind, amountSatang: read.satang, reason: reason.trim() } : null
  }
  async function save() {
    if (performance.now() - since.current.at < rest) return
    const what = whatOf()
    if (isLast && !isSummed && satang !== null) { setNote(undefined); return type({ counted: form.from ?? view!.mark, isPressed: false }) }
    if (!what) return type({ isPressed: true })
    keepFocus()
    setSaving(true)
    const is = await shifts.add({ till, id: form.id, shiftId: kind === 'open' ? null : form.at, staffId, at: now(), what, seesExpected, ...(isLast && { mark: view!.mark }) })
    setSaving(false)
    setNote(is.is === 'added' ? undefined : whyNotKept(is, kind))
    if (is.is === 'added') setDone({ kind: isClosing ? 'close' : kind, satang: what.amountSatang, expected: (isLast ? expectedSatang : is.expectedSatang) ?? null, removed: taken })
    else if (is.is === 'refused' && is.because === 'changed') look()
  }
  const told = note ?? (isSummed && counted !== view?.mark ? (kind === 'settle' ? isMoreLater : isMore) : undefined)
  const who = (id: number) => staffName(id) ?? `คนเลข ${id} ชื่อ${UNKNOWN}`
  const reasonField = (label: string, often: string[]) => <>
    <TextField label={label} hint="ห้ามใส่ชื่อลูกค้าหรือข้อมูลสุขภาพ" error={isPressed && noReason ? 'เลือกหรือพิมพ์เหตุผล' : undefined} autoComplete="off" maxLength={200} value={reason} onChange={(text) => type({ reason: text })} />
    {often.length > 0 && <div role="group" aria-label="เหตุผลที่ใช้บ่อย" className="flex flex-wrap gap-2">{often.map((each) => <Button key={each} size="sm" variant="outline" onClick={() => type({ reason: each })}>{each}</Button>)}</div>}
  </>
  return (
    <ConfirmDialog title="รอบขาย" confirm={done || !seen ? undefined : seen.is === 'unread' ? 'เริ่มรอบใหม่' : isSummed ? (kind === 'close' || isClosing ? 'ปิดรอบ' : 'บันทึกการนับ') : words[kind].save} cancel="กลับไปขายต่อ" onConfirm={save} onCancel={onClose} focusAfter={focusAfter}>
      <div ref={box} tabIndex={-1} className="flex scroll-mt-5 flex-col gap-4 rounded-md">
        {isRefused && <NotInBill during="เปิดหน้าต่างนี้" />}
        {failed && <Notice kind="warn" title="อ่านรอบขายไม่ได้ตอนนี้" actions={failed.because !== 'newer_page' && <Button variant="outline" onClick={() => { keepFocus(); look() }}>ลองใหม่</Button>}>{view && 'ที่เห็นข้างล่างอาจไม่ล่าสุด ที่พิมพ์ไว้ยังอยู่ · '}{failures[failed.because].title} {failures[failed.because].text}</Notice>}
        {told && !done && <Notice kind={told.kind} title={told.title}>{told.text}</Notice>}
        {done && (
          <div role="status" className="flex flex-col items-start gap-2">
            <StatusBadge kind="done">{words[done.kind].done}</StatusBadge>
            <p>{done.satang === null ? `เงินเริ่มต้น${UNKNOWN} นับเงินเมื่อว่าง` : `จำนวน ${bahtOf(done.satang)} บาท`}</p>
            {done.removed !== null && <p>{leftWords(done.satang ?? 0, done.removed)}</p>}
            {isCount(done.kind) && seesExpected && <p className="text-lg font-semibold">{offWords(done)}</p>}
            <Button variant="outline" onClick={() => { keepFocus(); setForm(again()); setDone(undefined) }}>ทำรายการอื่น</Button>
          </div>
        )}
        {seen?.is === 'unread' && <Notice kind="warn" title="อ่านรอบขายในเครื่องนี้ไม่ได้ ขายต่อได้">เริ่มรอบใหม่ได้ ของเดิมที่อ่านไม่ได้ยังเก็บไว้ โปรแกรมจะบันทึกว่า {who(staffId)} เป็นคนเริ่ม</Notice>}
        {seen?.is === 'none' && <p>ยังไม่เปิดรอบขาย ถ้าไม่เปิดเอง โปรแกรมเปิดให้ตอนรับเงินบิลแรก</p>}
        {seen?.is === 'left_out' && <p>โปรแกรมเปิดรอบให้ตอนขายบิลล่าสุดไม่ได้ เปิดเองได้ที่นี่ หรือขายต่อได้</p>}
        {view && seen?.is === 'open' && <Summary view={view} shift={seen.shift} seesExpected={seesExpected} counted={!isLast || done || (kind === 'settle' && !isSummed && ofShift === null) ? undefined : isSummed ? satang : null} {...(kind === 'settle' && { whole: { cutSatang, expectedSatang } })} who={who} />}
        {!done && !!view?.uncounted.length && (
          <section aria-label="รอบที่ตัดยอดแล้วรอนับ" className="flex flex-col gap-1 text-sm">
            <h3 className="font-semibold">รอนับเงิน {view.uncounted.length.toLocaleString('en-US')} รอบ · ขายต่อได้</h3>
            <ul>{view.uncounted.map(({ id, openedAt, cutAt }) => <li key={id}>ตัดยอด {timeOf(cutAt)} · เปิดเมื่อ {openedAt === null ? UNKNOWN : timeOf(openedAt)}</li>)}</ul>
            {isLater && !isSummed && <p>เงินของทุกรอบอยู่ในลิ้นชักเดียวกัน จึงนับหรือปิดรอบนี้แยกไม่ได้ นับทั้งลิ้นชักครั้งเดียว โปรแกรมแยกเงินของแต่ละรอบให้</p>}
          </section>
        )}
        {!done && !!view?.unknownReturns && <Notice kind="warn" title={`มีการคืนของ ${view.unknownReturns.toLocaleString('en-US')} ครั้งที่ยังไม่รู้ผล`}>ยังไม่อยู่ในยอดของรอบ อย่าเพิ่งจ่ายเงินคืนจนกว่าจะรู้ผล โปรแกรมถามเซิร์ฟเวอร์เองเมื่อต่อได้{seen?.is === 'open' && ' · ปิดรอบได้'}</Notice>}
        {seen && !done && isSummed && <>
          {seesExpected && <p className="text-lg font-semibold">{offWords({ satang, expected: expectedSatang })}</p>}
          {kind === 'settle' && <RadioField label="นับแล้วทำอะไรต่อ" options={[['on', 'ขายต่อ'], ['end', 'ปิดร้านแล้ว']]} value={isClosing ? 'end' : 'on'} onChange={(to) => type({ isClosing: to === 'end' })} />}
          <div onKeyDown={onEnter} className="flex flex-col gap-4">
            {mayNote && reasonField(isOff ? 'เหตุผลที่เงินไม่ตรง' : 'หมายเหตุ (ไม่บังคับ)', isOff ? words.close.reasons : [])}
            <TextField label="นำเงินออกจากลิ้นชัก (บาท ไม่บังคับ)" hint={taken === null ? `เช่น นำฝากธนาคารหรือเก็บเข้าตู้ ไม่ใส่ก็${kind === 'settle' ? '' : 'ปิด'}ได้` : leftWords(satang ?? 0, taken)} error={wrongOut} inputMode="decimal" autoComplete="off" value={removed} onChange={(text) => type({ removed: text })} onFocus={(event) => event.target.select()} />
          </div>
          {(kind === 'close' || isClosing) && <Unfinished queue={queue} unsent={view?.unsent ?? 0} lines={lines} parked={parked} />}
          <Button variant="outline" className="self-start" onClick={() => { setNote(undefined); type({ counted: undefined, from: form.from && view?.mark, isPressed: false }) }}>กลับไปนับใหม่</Button>
        </>}
        {seen && !done && !isSummed && <>
          {seen.is === 'open' && <RadioField label="จะทำอะไร" options={[isLater ? ['settle', 'นับเงินทั้งลิ้นชัก'] : ['count', 'นับเงิน'], ...(mayMoveCash ? [['cash_in', 'เงินเข้า'], ['cash_out', 'เงินออก']] as [string, string][] : []), ...(isLater ? [] : [['close', 'ปิดรอบ']] as [string, string][])]} value={kind} onChange={(to) => { setForm(again(to as Kind)); setNote(undefined) }} />}
          {pieces ? (
            <div role="group" aria-label="จำนวนธนบัตรและเหรียญ" onKeyDown={onEnter} className="grid grid-cols-3 gap-x-3 gap-y-2">
              {values.map((value) => <TextField key={value} label={nameOf(value)} inputMode="numeric" autoComplete="off" value={pieces[value] ?? ''} onChange={(text) => type({ pieces: { ...pieces, [value]: text } })} onFocus={(event) => event.target.select()} />)}
              <p role="status" className="col-span-3 font-semibold">{wrong ?? (('wrong' in read) || read.satang === null ? 'ใส่จำนวนใบหรือเหรียญที่นับได้' : `รวม ${bahtOf(read.satang)} บาท ไม่รวมช่องที่ว่าง`)}</p>
            </div>
          ) : <TextField label={words[kind].label} hint={kind === 'open' ? `ไม่ใส่ก็เปิดได้ เงินเริ่มต้นจะ${UNKNOWN}จนกว่าจะนับ` : undefined} error={wrong} inputMode="decimal" autoComplete="off" value={total} onChange={(text) => type({ total: text })} onFocus={(event) => event.target.select()} />}
          {!isMove && <Button size="sm" variant="outline" className="self-start" onClick={() => type({ total: '', pieces: pieces ? null : {}, isPressed: false })}>{pieces ? 'ใส่ยอดรวมแทน' : 'นับธนบัตรและเหรียญ'}</Button>}
          {isMove && <div onKeyDown={onEnter} className="flex flex-col gap-4">{reasonField('เหตุผล', words[kind].reasons)}</div>}
        </>}
      </div>
    </ConfirmDialog>
  )
}

/** Only for whoever may see how much there should be. */
function offWords({ satang, expected }: { satang: number | null; expected: number | null }) {
  if (satang === null || expected === null) return 'เทียบไม่ได้ เพราะก่อนนับไม่ทราบเงินที่ควรมี'
  return satang === expected ? 'ตรงกับเงินที่ควรมี' : `${satang < expected ? 'ขาด' : 'เกิน'} ${bahtOf(Math.abs(satang - expected))} บาท จากที่ควรมี ${signed(expected)}`
}

const leftWords = (counted: number, removed: number) => `นำออก ${bahtOf(removed)} บาท เหลือในลิ้นชัก ${bahtOf(counted - removed)} บาท`

/** What goes on after the shift is closed. None of it is in the way. */
function Unfinished({ queue, unsent, lines, parked }: { unsent: number } & Pick<ShiftDialogProps, 'queue' | 'lines' | 'parked'>) {
  const toSend = [!queue ? `${UNKNOWN}ว่ามีบิลกี่ใบ` : queue.waiting > 0 && `บิล ${queue.waiting.toLocaleString('en-US')} ใบ`, unsent > 0 && `รายการของรอบ ${unsent.toLocaleString('en-US')} รายการ`].filter(Boolean).join(' · ')
  const stuck = queue ? queue.stuck.filter((b) => !isOnServer(b)).length + queue.unreadable : 0
  const toPay = [lines > 0 && `ในตะกร้า ${lines.toLocaleString('en-US')} รายการ`, parked === null ? 'อ่านบิลที่พักไว้ไม่ได้' : parked > 0 && `บิลที่พักไว้ ${parked} ใบ`].filter(Boolean).join(' · ')
  return (
    <>
      {toSend && <p className="text-sm">รอส่งเซิร์ฟเวอร์: {toSend} · ปิดรอบได้ โปรแกรมส่งเองเมื่อต่อเซิร์ฟเวอร์ได้</p>}
      {stuck > 0 && <p className="text-sm">ส่งไม่สำเร็จ ต้องให้คนดู: บิล {stuck.toLocaleString('en-US')} ใบ · ปิดรอบได้ อย่าล้างข้อมูลของเบราว์เซอร์ และแจ้งเจ้าของร้าน</p>}
      {toPay && <p className="text-sm">ยังไม่ได้รับเงิน: {toPay} · ปิดรอบได้ รับเงินทีหลังจะอยู่ในรอบถัดไป</p>}
    </>
  )
}

/** whole: only while somebody counts for shifts that were cut: how much there should have been then, and should be now in all. counted: only while somebody does that, or closes the shift. Null: they still count, and may not see yet how much there should be. */
function Summary({ view: { moved, isShort, isCounted, netSatang = null, returnedSatang, expectedSatang = null, because }, shift, seesExpected, counted, whole, who }: { whole?: { cutSatang: number | null; expectedSatang: number | null }; view: ShiftView; shift: Extract<ShiftView['seen'], { is: 'open' }>['shift']; seesExpected: boolean; counted: number | null | undefined; who: (id: number) => string }) {
  const float = shift.floatSatang
  const [isWhole, expected] = [whole && typeof counted === 'number', whole && typeof counted === 'number' ? whole.expectedSatang : expectedSatang]
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums *:even:text-right *:even:wrap-anywhere">
        <dt>เปิดเมื่อ</dt><dd>{timeOf(shift.openedAt)}</dd>
        <dt>เปิดโดย</dt><dd>{shift.cut ? `เปิดต่อจากการตัดยอด ${timeOf(shift.cut.at)}` : shift.isByProgram ? `โปรแกรมเปิดให้ ตอน ${who(shift.staffId!)} รับเงิน` : who(shift.staffId!)}</dd>
        <dt>เงินเริ่มต้น</dt><dd>{isCounted && !seesExpected ? 'ไม่แสดง' : float === null ? UNKNOWN : `${signed(float)}${isCounted ? ' (คิดจากการนับ)' : ''}`}</dd>
        {typeof counted === 'number' && <>
          {seesExpected && whole && <><dt>เงินที่ควรมีตอนตัดยอด</dt><dd>{whole.cutSatang === null ? UNKNOWN : signed(whole.cutSatang)}</dd></>}
          {seesExpected && <><dt>{whole ? 'เงินสดสุทธิหลังตัดยอด' : 'เงินสดสุทธิของรอบ'}</dt><dd>{netSatang === null ? UNKNOWN : signed(netSatang)}</dd></>}
          {seesExpected && returnedSatang !== undefined && <><dt>คืนเงินสดให้ลูกค้า (หักแล้ว)</dt><dd>{returnedSatang === null ? UNKNOWN : bahtOf(returnedSatang)}</dd></>}
          <dt>เงินที่นับได้</dt><dd className="font-semibold">{bahtOf(counted)}</dd>
        </>}
        <dt>{isWhole ? 'เงินที่ควรมีทั้งลิ้นชัก' : 'เงินที่ควรมี'}</dt><dd className="font-semibold">{!seesExpected ? 'ไม่แสดง' : counted === null ? 'แสดงหลังนับเสร็จ' : expected !== null ? signed(expected) : `${UNKNOWN} ${because === 'gap' ? 'ข้อมูลของรอบในเครื่องนี้ไม่ครบ' : isWhole ? 'ไม่รู้เงินของรอบที่ตัดยอด' : 'ยังไม่รู้เงินเริ่มต้น'}`}</dd>
      </dl>
      {moved.length > 0 && <ul aria-label="เงินเข้า–ออกของรอบนี้" className="flex flex-col gap-1 text-sm">
        {moved.map(({ id, kind, amountSatang, reason, staffId, at }) => <li key={id} className="wrap-anywhere"><span className="font-semibold tabular-nums">{kind === 'cash_in' ? 'เข้า' : 'ออก'} {bahtOf(amountSatang)}</span> · {reason ?? `เหตุผล${UNKNOWN}`} · {who(staffId)} · {timeOf(at)}</li>)}
      </ul>}
      {isShort && <p className="text-sm">มีเงินเข้า–ออกที่อ่านไม่ได้ จึงไม่อยู่ในรายการ</p>}
    </>
  )
}
