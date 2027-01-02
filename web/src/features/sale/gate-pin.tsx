import { isToSee, type Finding } from '@pharmaflow/rules'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Proof } from '@/local/approval'
import { gatesOfDrugs, gatesWithReason, isIn, isReason, openOf, waiting, type Approver, type Changed, type Losses, type PinAnswer } from '@/local/approve'
import type { CheckedCart } from '@/local/cart-check'
import { inTime, type Attempt, type Refusal } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { TextField } from '@/ui/form-fields'
import { PinPad } from '@/ui/pin-pad'
import { professions } from '@/ui/prescription-words'
import { UNKNOWN } from '@/ui/unknown'
import { lacksWords } from './gate-coverage'
import { coverageIn, discountsOf, hasNoPlace, isOfTaker, isPatientGap, itemsOf, unitNameIn, type Item, type Names } from './gate-items'

// Who confirms a bill, what they confirm, and their PIN (test/scenarios/POS-02.md, from S69 on).

export const changedWords: Record<Changed, string> = { lots: 'Lot ที่จะตัดเปลี่ยนไป เช่น เครื่องอื่นขายไปก่อน', around: 'ข้อมูลของร้านหรือของยา เวลา หรือเภสัชกรที่ลงเวรเปลี่ยนไป' }
/** Never what somebody answered, nor a name. */
export const lostWords: Record<Exclude<Losses['drugs'], 'unsure' | null>, string> = {
  price: 'ราคา ส่วนลด หรือรายการในบิลเปลี่ยน', ceiling: 'มีส่วนลดเกินเพดานที่ตอนยืนยันยังไม่ต้องยืนยัน', drug: 'มียาหรือสินค้าที่อาจมีตัวยาเพิ่มเข้ามา หรือข้อมูลของสินค้าเปลี่ยน', more: 'จำนวนยามากกว่าที่ยืนยันไว้', warning: 'มีด่านหรือคำเตือนเรื่องยาที่ตอนยืนยันยังไม่มี',
  answers: 'คำตอบซักประวัติเปลี่ยน', who: 'ชื่อผู้รับยา ชื่อผู้ซื้อ หรือการซื้อแทนเปลี่ยน', prescription: 'ใบสั่งยาหรือยาที่ใบสั่งครอบเปลี่ยน', other: 'ข้อมูลอื่นของบิลเปลี่ยน',
  time: 'ยืนยันไว้เกิน 24 ชั่วโมงแล้ว หรือเวลาของเครื่องถูกแก้หลังยืนยัน',
}

type ChooseProps = Pick<Names, 'staffName'> & { result: CheckedCart; approvers: readonly Approver[]; canCheck: boolean; whyNobody?: string | undefined; busy: boolean; status: string; onChoose: (approver: Approver) => void }

export const nobodyWords = (why: string) => `ยังให้ใครใส่ PIN ยืนยันส่วนลดที่เครื่องนี้ไม่ได้ · ${why}`
const ofGate: Record<number, string> = { 4: 'ยาที่ต้องมีเภสัชกร', 6: 'แพ้ยา', 7: 'ข้อมูลห้ามใช้', 8: 'ที่ต้องส่งต่อแพทย์หรือโรงพยาบาล' }
/** Only those whose PIN helps, and otherwise why there is nobody. */
export function Choose({ result: { stops, isSeller }, approvers, staffName, canCheck, whyNobody, busy, status, onChoose }: ChooseProps) {
  if (!isSeller) return null
  if (!canCheck) return <p>เครื่องนี้ยังตรวจ PIN ที่หน้าขายไม่ได้ จึงยังยืนยันบิลนี้ไม่ได้</p>
  const isForNobody = (gate: number) => waiting(stops, gate).length > 0 && !approvers.some((a) => waiting(a.confirms, gate).length)
  const noOne = gatesOfDrugs.filter(isForNobody)
  const isSomeLeft = approvers.some((a) => waiting(a.confirms, ...gatesOfDrugs).length > 0)
  return (
    <>
      {noOne.length > 0 && <p>ไม่พบเภสัชกรที่มีหน้าที่ปฏิบัติการของสาขานี้ในวันนี้{!noOne.includes(4) && !noOne.includes(8) && ' และมีสิทธิ์ข้ามด่านความปลอดภัย'} จากข้อมูลในเครื่องนี้ {isSomeLeft ? `จึงยังไม่มีคนยืนยันเรื่อง${noOne.map((gate) => ofGate[gate]).join('และ')}ได้ PIN ของคนข้างล่างยืนยันได้เฉพาะเรื่องอื่น` : 'จึงยังไม่มีคนยืนยันเรื่องยาได้'}</p>}
      {isForNobody(15) && <p>{whyNobody ? nobodyWords(whyNobody) : 'ไม่พบคนที่มีสิทธิ์ให้ส่วนลดเกินเพดาน จากข้อมูลในเครื่องนี้ จึงยังไม่มีคนยืนยันส่วนลดได้'}</p>}
      <div className="flex flex-wrap gap-2">
        {approvers.map((a) => <Button key={a.staffId} className="h-auto! min-h-control py-1.5 whitespace-normal! wrap-anywhere" busy={busy} aria-describedby={status} onClick={() => onChoose(a)}>{`ใส่ PIN ของ ${staffName(a.staffId)}`}</Button>)}
      </div>
    </>
  )
}

const cannot: Refusal = { code: '', message: 'ตรวจ PIN ไม่ได้ จึงยังไม่ได้ยืนยัน ลองอีกครั้ง' }
type Right = Extract<PinAnswer, { proof: unknown }>
/** Whatever is not known here is not right. */
function refusalOf(answer: Exclude<PinAnswer, Right> | undefined): Refusal {
  if (answer === 'wrong') return { code: 'wrong_pin', message: 'PIN ไม่ถูกต้อง' }
  if (typeof answer !== 'object') return cannot
  if ('cannot' in answer) return { code: '', message: `ยังไม่ได้ยืนยัน · ${answer.cannot}` }
  return answer.pausedSeconds > 0 ? { code: 'pin_paused', message: 'ใส่ PIN ผิดหลายครั้ง จึงพักไว้ก่อน', retryAfterSeconds: answer.pausedSeconds } : cannot
}
/** shown: what the PIN is for. */
export type CheckShown = (staffId: number, pin: string, shown: CheckedCart, signal: AbortSignal) => Promise<PinAnswer>

/** Whoever stands for the drugs decides, so these are there in words. This PIN does not confirm them, and what stops the bill still does. */
const isToKnow = (f: Finding) => isToSee(f) || !!f.ask || isPatientGap(f) || f.because === 'history_incomplete' || hasNoPlace(f) || isOfTaker(f) || (gatesWithReason.includes(f.gate ?? 0) && f.outcome === 'blocked')
/** Also which drugs the person takes and what was answered: nobody can judge without that. And what has to be said to whoever takes warfarin. */
const Told = ({ items }: { items: readonly Item[] }) => items.map(({ title, lines, behind = [], next, finding }, i) => <li key={i}>{title}{[...lines, ...behind, ...(next && finding && isOfTaker(finding) ? [`ทางไปต่อ: ${next}`] : [])].map((line, n) => <p key={n} className="text-muted-foreground">{line}</p>)}</li>)

type EnterPinProps = Names & { result: CheckedCart; approver: Approver; checkPin: CheckShown; attempt: Attempt; isResting: boolean; reasons: readonly string[]; onRight: (reason: string, proof: Proof | null) => void }

/** As long as a PIN, which nobody may read here, or a part of a barcode. */
const digitsInRow = /\p{Nd}{6,}/gu
/** Of what they go past. */
const reasonFor = (confirms: readonly Finding[], stops = waiting(confirms, 7)) => `เหตุผลที่ให้ขายได้แม้${[...(waiting(confirms, 6).length ? ['บอกว่าแพ้'] : []), ...(stops.some((f) => f.interaction) ? ['เป็นคู่ยาห้ามใช้ร่วมกัน'] : []), ...(stops.some((f) => f.patient) ? ['ข้อมูลห้ามใช้ตามคำตอบของคนใช้ยา'] : [])].join('และ')}`
/** For whoever goes past an allergy, or two drugs that must not be taken together: one press on what is ready, or their own words. */
function Reason({ label, value, reasons, isResting, isBusy, onChange, onDone }: { label: string; value: string; reasons: readonly string[]; isResting: boolean; isBusy: boolean; onChange: (reason: string) => void; onDone: () => void }) {
  const [hadDigits, setHadDigits] = useState(false)
  function put(words: string) {
    const its = words.replace(digitsInRow, '')
    setHadDigits(its !== words)
    onChange(its)
  }
  return (
    <div className="flex flex-col gap-2">
      {reasons.length > 0 && <div role="group" aria-label="เหตุผลสำเร็จรูป" className="flex flex-wrap gap-2">
        {reasons.map((words) => <Button key={words} size="sm" variant="outline" className="h-auto! min-h-control py-1.5 whitespace-normal! wrap-anywhere" busy={isResting || isBusy} aria-pressed={words === value} onClick={() => put(words)}>{words}</Button>)}
      </div>}
      <TextField
        label={label} hint="ห้ามใส่ชื่อลูกค้า เพราะบันทึกแล้วลบไม่ได้ · พิมพ์เสร็จกด Enter แล้วใส่ PIN" error={hadDigits ? 'ช่องนี้ไม่รับเลขติดกัน 6 ตัวขึ้นไป ใส่ PIN ที่แป้นตัวเลข' : undefined}
        autoComplete="off" maxLength={200} readOnly={isBusy} value={value} onChange={put} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && isReason(value)) onDone() }}
      />
    </div>
  )
}

/** Sends a PIN to be looked at. Nothing of it stays when whoever uses this goes, and an answer that comes after that is not heard. */
export function usePinCheck(attempt: Attempt, check: (pin: string, signal: AbortSignal) => Promise<PinAnswer>, onRight: (proof: Proof | null) => void) {
  const leaving = useRef<AbortController>(undefined)
  useEffect(() => () => leaving.current?.abort(), [])
  // The page may have been drawn again while the answer was on its way.
  const latest = useRef(onRight)
  useEffect(() => { latest.current = onRight })
  return async function send(pin: string) {
    leaving.current = new AbortController()
    const [left, late] = [leaving.current.signal, inTime().signal]
    let right: Right | undefined
    await attempt.send(async () => {
      const over = AbortSignal.any([left, late])
      const gone = new Promise<undefined>((done) => { over.addEventListener('abort', () => done(undefined)) })
      const answer = await Promise.race([check(pin, over).catch(() => 'cannot' as const), gone])
      if (left.aborted) return { status: 204, data: undefined }
      if (late.aborted) return { status: 403, data: cannot }
      if (typeof answer !== 'object' || !('proof' in answer)) return { status: 403, data: refusalOf(answer) }
      right = answer
      return { status: 204, data: undefined }
    })
    if (right && !left.aborted) latest.current(right.proof)
  }
}

export function EnterPin({ result, approver: { staffId, goesOnDuty, confirms, isTwice, isNotAll }, checkPin, attempt, isResting, reasons, onRight, ...names }: EnterPinProps) {
  const pad = useRef<HTMLDivElement>(null)
  const [reason, setReason] = useState('')
  const needsReason = waiting(confirms, ...gatesWithReason).length > 0
  useEffect(() => { if (attempt.refusal) pad.current?.scrollIntoView({ block: 'nearest' }) }, [attempt.refusal])
  const name = names.staffName(staffId)
  const send = usePinCheck(attempt, async (pin, signal) => {
    const answer = await checkPin(staffId, pin, result, signal)
    return goesOnDuty && typeof answer === 'object' && 'cannot' in answer ? { cannot: `${name} ยังไม่ได้ลงเวร · ${answer.cannot}` } : answer
  }, (proof) => onRight(reason, proof))

  const items = itemsOf({ ...result, checked: { ...result.checked, findings: confirms.filter((f) => f.gate !== 3) }, stops: [...confirms], listed: [], changes: [], raised: [], wrongLots: [] }, names)
  // A discount that is confirmed is among the items above.
  const others = result.checked.findings.filter((f) => !openOf(result).some((s) => JSON.stringify(s) === JSON.stringify(f)))
  const warnings = itemsOf({ ...result, checked: { ...result.checked, findings: others } }, names).reduce((n, { group, count }) => (group === 'warning' ? n + count : n), 0)
  const toKnow = waiting(confirms, ...gatesOfDrugs).length ? itemsOf({ ...result, checked: { ...result.checked, findings: result.checked.findings.filter((f) => isToKnow(f) && !isIn(confirms, f)) }, changes: [], raised: [], wrongLots: [] }, names) : []
  const covered = useMemo(() => coverageIn(result), [result])
  const coverage = waiting(confirms, ...gatesOfDrugs).length ? covered : null
  const prescribed = waiting(confirms, ...gatesOfDrugs).length && result.bill.prescription ? result.cart.lines.filter((_, i) => result.bill.lines[i]?.isPrescribed) : []
  const paper = result.cart.prescription
  const until = [
    ...(prescribed.length ? ['แก้ใบสั่งหรือเพิ่มยาที่ใบสั่งครอบหลังจากนี้ ต้องยืนยันเรื่องยาใหม่'] : []),
    ...(needsReason || waiting(confirms, 8).length || (waiting(confirms, 4).length && staffId !== result.cart.sellerId) ? ['เพิ่มยา เพิ่มจำนวนยา หรือเปลี่ยนชื่อหรือคำตอบหลังจากนี้ ต้องยืนยันเรื่องยาใหม่'] : []),
    ...(waiting(confirms, 15).length ? ['เปลี่ยนราคา ส่วนลด หรือรายการหลังจากนี้ ต้องยืนยันส่วนลดใหม่'] : []),
  ]
  // Beside each other where there is room, so that all digits are seen without scrolling.
  return (
    <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_18rem]">
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">{isTwice ? `${name} ใส่ PIN เพื่อลงเวร แล้วดูผลใหม่ก่อนยืนยันอีกครั้ง` : `${name} กำลังยืนยันบิลนี้ตามที่เห็น`}</h3>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-md wrap-anywhere">
          {goesOnDuty && <li>ลงเวรเภสัชกรที่เครื่องนี้</li>}
          {!isTwice && <Told items={items} />}
        </ul>
        {!isTwice && waiting(confirms, 15).length > 0 && <>
          <h4 className="font-semibold">เป็นเงิน</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-md wrap-anywhere tabular-nums">{discountsOf(result, names.productName).map((line, i) => <li key={i}>{line}</li>)}</ul>
        </>}
        {(toKnow.length > 0 || coverage || prescribed.length > 0) && <>
          <h4 className="font-semibold">ดูก่อนยืนยัน</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-md wrap-anywhere">{prescribed.length > 0 && <li>บิลนี้มีใบสั่งยา ดูใบสั่งตัวจริงก่อนยืนยันว่ามี และตรงกับที่กรอกไว้<p>{professions.find(([code]) => code === paper?.prescriberProfession)?.[1] ?? `${UNKNOWN}วิชาชีพ`}ผู้สั่ง {paper?.prescriberName} · {paper?.prescriptionNo ? `เลขใบสั่ง ${paper.prescriptionNo}` : 'ไม่มีเลขใบสั่ง'} · ผู้ป่วย {paper?.patientName ?? `${UNKNOWN}ชื่อ`}</p>{prescribed.map(({ key, productId, unitId, quantity }) => <p key={key} className="text-muted-foreground">{names.productName(productId)} {quantity.toLocaleString('en-US')} {unitNameIn(result.cart, productId, unitId)}</p>)}</li>}{coverage && <li>{lacksWords(coverage).map((line) => <p key={line}>{line}</p>)}</li>}<Told items={toKnow} /></ul>
        </>}
        <p className="text-sm">{[...(isTwice ? ['ผลตรวจจะเปลี่ยนเมื่อลงเวร'] : until), ...(isNotAll ? ['ยังมีเรื่องอื่นที่ทำให้รับเงินไม่ได้ ใส่ PIN แล้วยังรับเงินไม่ได้'] : []), ...(warnings > 0 ? [`มีคำเตือนที่ไม่กั้น ${warnings} ข้อ`] : [])].join(' · ')}</p>
      </section>
      <div className="flex flex-col gap-4">
        {needsReason && <Reason label={reasonFor(confirms)} value={reason} reasons={reasons} isResting={isResting} isBusy={attempt.busy} onChange={setReason} onDone={() => pad.current?.focus()} />}
        <div ref={pad} tabIndex={-1} className="rounded-md"><PinPad label={`PIN 6 หลักของ ${name}`} attempt={attempt} isResting={isResting} waitsFor={needsReason && !isReason(reason) ? 'ใส่เหตุผลก่อน จึงใส่ PIN ได้' : undefined} onFull={send} /></div>
      </div>
    </div>
  )
}
