import { isToSee, type Finding, type Lost } from '@pharmaflow/rules'
import { useEffect, useRef } from 'react'
import { openOf, waiting, type Approver, type Changed, type CheckPin, type PinAnswer } from '@/local/approve'
import type { CheckedCart } from '@/local/cart-check'
import { inTime, type Attempt, type Refusal } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { PinPad } from '@/ui/pin-pad'
import { discountsOf, itemsOf, type Item, type Names } from './gate-items'

// Who confirms a bill, what they confirm, and their PIN (test/scenarios/POS-02.md, from S69 on).

export const changedWords: Record<Changed, string> = { lots: 'Lot ที่จะตัดเปลี่ยนไป เช่น เครื่องอื่นขายไปก่อน', around: 'ข้อมูลของร้านหรือของยา เวลา หรือเภสัชกรที่ลงเวรเปลี่ยนไป' }
/** Never what somebody answered, nor a name. */
export const lostWords: Record<Lost, string> = {
  price: 'ราคา ส่วนลด หรือรายการในบิลเปลี่ยน', ceiling: 'มีส่วนลดเกินเพดานที่ตอนยืนยันยังไม่ต้องยืนยัน', drug: 'มียาหรือสินค้าที่อาจมีตัวยาเพิ่มเข้ามา หรือข้อมูลของสินค้าเปลี่ยน', more: 'จำนวนยามากกว่าที่ยืนยันไว้', warning: 'มีด่านหรือคำเตือนเรื่องยาที่ตอนยืนยันยังไม่มี',
  answers: 'คำตอบซักประวัติเปลี่ยน', who: 'ชื่อผู้รับยา ชื่อผู้ซื้อ หรือการซื้อแทนเปลี่ยน', other: 'ข้อมูลอื่นของบิลเปลี่ยน',
}

type ChooseProps = Pick<Names, 'staffName'> & { result: CheckedCart; approvers: readonly Approver[]; canCheck: boolean; busy: boolean; status: string; onChoose: (approver: Approver) => void }

/** Only those whose PIN helps, and otherwise why there is nobody. */
export function Choose({ result: { stops, isSeller }, approvers, staffName, canCheck, busy, status, onChoose }: ChooseProps) {
  if (!isSeller) return null
  if (!canCheck) return <p>เครื่องนี้ยังตรวจ PIN ที่หน้าขายไม่ได้ จึงยังยืนยันบิลนี้ไม่ได้</p>
  const isForNobody = (gate: number) => waiting(stops, gate).length > 0 && !approvers.some((a) => waiting(a.confirms, gate).length)
  return (
    <>
      {isForNobody(4) && <p>ไม่พบเภสัชกรที่มีหน้าที่ปฏิบัติการของสาขานี้ในวันนี้ จากข้อมูลในเครื่องนี้ จึงยังไม่มีคนยืนยันเรื่องยาได้</p>}
      {isForNobody(15) && <p>ไม่พบคนที่มีสิทธิ์ให้ส่วนลดเกินเพดาน จากข้อมูลในเครื่องนี้ จึงยังไม่มีคนยืนยันส่วนลดได้</p>}
      <div className="flex flex-wrap gap-2">
        {approvers.map((a) => <Button key={a.staffId} className="h-auto! min-h-control py-1.5 whitespace-normal! wrap-anywhere" busy={busy} aria-describedby={status} onClick={() => onChoose(a)}>{`ใส่ PIN ของ ${staffName(a.staffId)}`}</Button>)}
      </div>
    </>
  )
}

const cannot: Refusal = { code: '', message: 'ตรวจ PIN ไม่ได้ จึงยังไม่ได้ยืนยัน ลองอีกครั้ง' }
/** undefined: it is right. Whatever is not known here is not. */
function refusalOf(answer: PinAnswer): Refusal | undefined {
  if (answer === 'right') return undefined
  if (answer === 'wrong') return { code: 'wrong_pin', message: 'PIN ไม่ถูกต้อง' }
  const seconds = typeof answer === 'object' && answer ? answer.pausedSeconds : 0
  return seconds > 0 ? { code: 'pin_paused', message: 'ใส่ PIN ผิดหลายครั้ง จึงพักไว้ก่อน', retryAfterSeconds: seconds } : cannot
}

/** Whoever stands for the drugs decides, so these are there in words. Nobody confirms them here, and what stops the bill still does. */
const isToKnow = (f: Finding) => isToSee(f) || f.because === 'history_incomplete' || (f.gate === 6 && f.outcome === 'blocked')
const Told = ({ items }: { items: readonly Item[] }) => items.map(({ title, lines }, i) => <li key={i}>{title}{lines.map((line, n) => <p key={n} className="text-muted-foreground">{line}</p>)}</li>)

type EnterPinProps = Names & { result: CheckedCart; approver: Approver; checkPin: CheckPin; attempt: Attempt; isResting: boolean; onRight: () => void }

/** Nothing of the PIN stays when this goes, and an answer that comes after that is not heard. */
export function EnterPin({ result, approver: { staffId, goesOnDuty, confirms, isTwice, isNotAll }, checkPin, attempt, isResting, onRight, ...names }: EnterPinProps) {
  const leaving = useRef<AbortController>(undefined)
  useEffect(() => () => leaving.current?.abort(), [])
  // The page may have been drawn again while the answer was on its way.
  const latest = useRef(onRight)
  useEffect(() => { latest.current = onRight })
  const pad = useRef<HTMLDivElement>(null)
  useEffect(() => { if (attempt.refusal) pad.current?.scrollIntoView({ block: 'nearest' }) }, [attempt.refusal])

  async function send(pin: string) {
    leaving.current = new AbortController()
    const [left, late] = [leaving.current.signal, inTime().signal]
    let isRight = false
    await attempt.send(async () => {
      const gone = new Promise<undefined>((done) => { left.addEventListener('abort', () => done(undefined)) })
      const answer = await Promise.race([checkPin(staffId, pin, AbortSignal.any([left, late])).catch(() => 'cannot' as const), gone])
      if (left.aborted) return { status: 204, data: undefined }
      const refusal = late.aborted || !answer ? cannot : refusalOf(answer)
      isRight = !refusal
      return { status: refusal ? 403 : 204, data: refusal }
    })
    if (isRight && !left.aborted) latest.current()
  }

  const items = itemsOf({ ...result, checked: { ...result.checked, findings: confirms.filter((f) => f.gate !== 3) }, stops: [...confirms], listed: [], changes: [], raised: [], wrongLots: [] }, names)
  // A discount that is confirmed is among the items above.
  const others = result.checked.findings.filter((f) => !openOf(result).some((s) => JSON.stringify(s) === JSON.stringify(f)))
  const warnings = itemsOf({ ...result, checked: { ...result.checked, findings: others } }, names).reduce((n, { group, count }) => (group === 'warning' ? n + count : n), 0)
  const toKnow = waiting(confirms, 4).length ? itemsOf({ ...result, checked: { ...result.checked, findings: result.checked.findings.filter(isToKnow) }, changes: [], raised: [], wrongLots: [] }, names) : []
  const name = names.staffName(staffId)
  const until = [
    ...(waiting(confirms, 4).length && staffId !== result.cart.sellerId ? ['เพิ่มยา เพิ่มจำนวนยา หรือเปลี่ยนชื่อหรือคำตอบหลังจากนี้ ต้องยืนยันเรื่องยาใหม่'] : []),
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
        {toKnow.length > 0 && <>
          <h4 className="font-semibold">ดูก่อนยืนยัน</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-md wrap-anywhere"><Told items={toKnow} /></ul>
        </>}
        <p className="text-sm">{[...(isTwice ? ['ผลตรวจจะเปลี่ยนเมื่อลงเวร'] : until), ...(isNotAll ? ['ยังมีเรื่องอื่นที่ทำให้รับเงินไม่ได้ ใส่ PIN แล้วยังรับเงินไม่ได้'] : []), ...(warnings > 0 ? [`มีคำเตือนที่ไม่กั้น ${warnings} ข้อ`] : [])].join(' · ')}</p>
      </section>
      <div ref={pad}><PinPad label={`PIN 6 หลักของ ${name}`} attempt={attempt} isResting={isResting} onFull={send} /></div>
    </div>
  )
}
