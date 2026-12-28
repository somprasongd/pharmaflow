import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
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

// The shift of this device: opens it, counts the cash, and puts some in or takes it out (test/scenarios/PAY-03.md, from S61 on). It does all of that without the
// server. How much there should be is only for whoever may see it, and nothing that is said to anybody else depends on it.

type Kind = Exclude<What['kind'], 'close'>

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
}
const changed = { kind: 'warn' as const, title: 'รอบขายเปลี่ยนไปแล้ว ยังไม่ได้บันทึก', text: 'อาจขายหรือทำจากอีกแท็บ ดูรอบข้างล่าง แล้วใส่ใหม่ถ้ายังต้องทำ' }
function whyNotKept(is: Exclude<Added, { is: 'added' }>) {
  if (is.is === 'refused' && (is.because === 'is_open' || is.because === 'not_open')) return changed
  const text = is.is === 'failed' ? `${failures[is.because].title} ${failures[is.because].text}`
    : { number_unknown: 'เครื่องนี้ยังไม่มีชุดเลข ต่อเซิร์ฟเวอร์สักครู่แล้วลองใหม่', other_till: 'เครื่องนี้เปลี่ยนเป็นอีกเครื่องหรืออีกสาขา หรือต้องเข้าใช้ร้านใหม่', wrong: 'ดูจำนวนเงิน และทำให้เหตุผลสั้นลง' }[is.because as 'number_unknown' | 'other_till' | 'wrong']
  return { kind: 'block' as const, title: 'ยังไม่ได้บันทึก', text }
}
/** Two presses that somebody meant as one are closer, in milliseconds. */
const rest = 300

/** at: which shift it is for, or that there is none or that it cannot be read. id: of what is kept, so that it is there once. */
const anew = (at: string, kind: Kind = at === 'none' || at === 'unread' ? 'open' : 'count') => ({ at, kind, id: newKey(), total: '', pieces: null as Typed['pieces'], reason: '', isPressed: false })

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
  now: () => number
  staffName: (id: number) => string | null
  /** Something was scanned while this is open. */
  isRefused: boolean
  focusAfter: () => HTMLElement | null
  onClose: () => void
}
export function ShiftDialog({ first, shifts, till, staffId, mayMoveCash, seesExpected, now, staffName, isRefused, focusAfter, onClose }: ShiftDialogProps) {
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
  const [form, setForm] = useState(() => anew(at))
  const [note, setNote] = useState<ReturnType<typeof whyNotKept>>()
  const [done, setDone] = useState<{ kind: Kind; satang: number | null; expected: number | null }>()
  const [isSaving, setSaving] = useState(false)
  // What was typed is for the shift that somebody saw, and for what they may do.
  if (!isSaving && !done && form.at !== at) { setForm(anew(at)); if (form.at) setNote(changed) }
  else if (!mayMoveCash && form.kind.startsWith('cash')) setForm(anew(at))
  const box = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(box)
  const since = useRef({ id: '', at: Infinity })
  useEffect(() => { if (since.current.id !== form.id) since.current = { id: form.id, at: performance.now() } }, [form.id])

  const { kind, total, pieces, reason, isPressed } = form
  const isMove = kind === 'cash_in' || kind === 'cash_out'
  const type = (its: Partial<typeof form>) => setForm({ ...form, ...its })
  const read = readCash(form)
  const wrong = 'wrong' in read ? read.wrong : !isPressed || kind === 'open' ? undefined
    : read.satang === null ? (isMove ? 'ใส่จำนวนเงิน' : 'ใส่จำนวนที่นับได้ ไม่มีเงินเลยให้ใส่ 0') : isMove && !read.satang ? 'ต้องมากกว่า 0' : undefined
  const noReason = isMove && !reason.trim()

  function whatOf(): What | null {
    if ('wrong' in read) return null
    if (kind === 'open') return { kind, amountSatang: read.satang }
    if (read.satang === null) return null
    if (kind === 'count') return { kind, amountSatang: read.satang, pieces: read.pieces }
    return read.satang && !noReason ? { kind, amountSatang: read.satang, reason: reason.trim() } : null
  }
  async function save() {
    if (performance.now() - since.current.at < rest) return
    const what = whatOf()
    if (!what) return type({ isPressed: true })
    keepFocus()
    setSaving(true)
    const is = await shifts.add({ till, id: form.id, shiftId: kind === 'open' ? null : form.at, staffId, at: now(), what, seesExpected })
    setSaving(false)
    setNote(is.is === 'added' ? undefined : whyNotKept(is))
    if (is.is === 'added') setDone({ kind, satang: what.amountSatang, expected: is.expectedSatang ?? null })
  }
  const who = (id: number) => staffName(id) ?? `คนเลข ${id} ชื่อ${UNKNOWN}`
  return (
    <ConfirmDialog title="รอบขาย" confirm={done || !seen ? undefined : seen.is === 'unread' ? 'เริ่มรอบใหม่' : words[kind].save} cancel="กลับไปขายต่อ" onConfirm={save} onCancel={onClose} focusAfter={focusAfter}>
      <div ref={box} tabIndex={-1} className="flex flex-col gap-4">
        {isRefused && <NotInBill during="เปิดหน้าต่างนี้" />}
        {failed && <Notice kind="warn" title="อ่านรอบขายไม่ได้ตอนนี้" actions={failed.because !== 'newer_page' && <Button variant="outline" onClick={() => { keepFocus(); look() }}>ลองใหม่</Button>}>{view && 'ที่เห็นข้างล่างอาจไม่ล่าสุด ที่พิมพ์ไว้ยังอยู่ · '}{failures[failed.because].title} {failures[failed.because].text}</Notice>}
        {note && !done && <Notice kind={note.kind} title={note.title}>{note.text}</Notice>}
        {done && (
          <div role="status" className="flex flex-col items-start gap-2">
            <StatusBadge kind="done">{words[done.kind].done}</StatusBadge>
            <p>{done.satang === null ? `เงินเริ่มต้น${UNKNOWN} นับเงินเมื่อว่าง` : `จำนวน ${bahtOf(done.satang)} บาท`}</p>
            {done.kind === 'count' && seesExpected && <p className="text-lg font-semibold">{offWords(done)}</p>}
            <Button variant="outline" onClick={() => { keepFocus(); setForm(anew(at)); setDone(undefined) }}>ทำรายการอื่น</Button>
          </div>
        )}
        {seen?.is === 'unread' && <Notice kind="warn" title="อ่านรอบขายในเครื่องนี้ไม่ได้ ขายต่อได้">เริ่มรอบใหม่ได้ ของเดิมที่อ่านไม่ได้ยังเก็บไว้ โปรแกรมจะบันทึกว่า {who(staffId)} เป็นคนเริ่ม</Notice>}
        {seen?.is === 'none' && <p>ยังไม่เปิดรอบขาย ถ้าไม่เปิดเอง โปรแกรมเปิดให้ตอนรับเงินบิลแรก</p>}
        {seen?.is === 'left_out' && <p>โปรแกรมเปิดรอบให้ตอนขายบิลล่าสุดไม่ได้ เปิดเองได้ที่นี่ หรือขายต่อได้</p>}
        {view && seen?.is === 'open' && <Summary view={view} shift={seen.shift} seesExpected={seesExpected} who={who} />}
        {seen && !done && <>
          {seen.is === 'open' && mayMoveCash && <RadioField label="จะทำอะไร" options={[['count', 'นับเงิน'], ['cash_in', 'เงินเข้า'], ['cash_out', 'เงินออก']]} value={kind} onChange={(to) => { setForm(anew(at, to as Kind)); setNote(undefined) }} />}
          {pieces ? (
            <div role="group" aria-label="จำนวนธนบัตรและเหรียญ" onKeyDown={onEnter} className="grid grid-cols-3 gap-x-3 gap-y-2">
              {values.map((value) => <TextField key={value} label={nameOf(value)} inputMode="numeric" autoComplete="off" value={pieces[value] ?? ''} onChange={(text) => type({ pieces: { ...pieces, [value]: text } })} onFocus={(event) => event.target.select()} />)}
              <p role="status" className="col-span-3 font-semibold">{wrong ?? (('wrong' in read) || read.satang === null ? 'ใส่จำนวนใบหรือเหรียญที่นับได้' : `รวม ${bahtOf(read.satang)} บาท ไม่รวมช่องที่ว่าง`)}</p>
            </div>
          ) : <TextField label={words[kind].label} hint={kind === 'open' ? `ไม่ใส่ก็เปิดได้ เงินเริ่มต้นจะ${UNKNOWN}จนกว่าจะนับ` : undefined} error={wrong} inputMode="decimal" autoComplete="off" value={total} onChange={(text) => type({ total: text })} onFocus={(event) => event.target.select()} />}
          {!isMove && <Button size="sm" variant="outline" className="self-start" onClick={() => type({ total: '', pieces: pieces ? null : {}, isPressed: false })}>{pieces ? 'ใส่ยอดรวมแทน' : 'นับธนบัตรและเหรียญ'}</Button>}
          {isMove && <>
            <div onKeyDown={onEnter}><TextField label="เหตุผล" hint="ห้ามใส่ชื่อลูกค้าหรือข้อมูลสุขภาพ" error={isPressed && noReason ? 'เลือกหรือพิมพ์เหตุผล' : undefined} autoComplete="off" maxLength={200} value={reason} onChange={(text) => type({ reason: text })} /></div>
            <div role="group" aria-label="เหตุผลที่ใช้บ่อย" className="flex flex-wrap gap-2">{words[kind].reasons.map((each) => <Button key={each} size="sm" variant="outline" onClick={() => type({ reason: each })}>{each}</Button>)}</div>
          </>}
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

function Summary({ view: { moved, isShort, isCounted, expectedSatang = null, because }, shift, seesExpected, who }: { view: ShiftView; shift: Extract<ShiftView['seen'], { is: 'open' }>['shift']; seesExpected: boolean; who: (id: number) => string }) {
  const float = shift.floatSatang
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums *:even:text-right *:even:wrap-anywhere">
        <dt>เปิดเมื่อ</dt><dd>{timeOf(shift.openedAt)}</dd>
        <dt>เปิดโดย</dt><dd>{shift.isByProgram ? `โปรแกรมเปิดให้ ตอน ${who(shift.staffId)} รับเงิน` : who(shift.staffId)}</dd>
        <dt>เงินเริ่มต้น</dt><dd>{isCounted && !seesExpected ? 'ไม่แสดง' : float === null ? UNKNOWN : `${signed(float)}${isCounted ? ' (คิดจากการนับ)' : ''}`}</dd>
        <dt>เงินที่ควรมี</dt><dd className="font-semibold">{!seesExpected ? 'ไม่แสดง' : expectedSatang !== null ? signed(expectedSatang) : `${UNKNOWN} ${because === 'gap' ? 'ข้อมูลของรอบในเครื่องนี้ไม่ครบ' : 'ยังไม่รู้เงินเริ่มต้น'}`}</dd>
      </dl>
      {moved.length > 0 && <ul aria-label="เงินเข้า–ออกของรอบนี้" className="flex flex-col gap-1 text-sm">
        {moved.map(({ id, kind, amountSatang, reason, staffId, at }) => <li key={id} className="wrap-anywhere"><span className="font-semibold tabular-nums">{kind === 'cash_in' ? 'เข้า' : 'ออก'} {bahtOf(amountSatang)}</span> · {reason ?? `เหตุผล${UNKNOWN}`} · {who(staffId)} · {timeOf(at)}</li>)}
      </ul>}
      {isShort && <p className="text-sm">มีเงินเข้า–ออกที่อ่านไม่ได้ จึงไม่อยู่ในรายการ</p>}
    </>
  )
}
