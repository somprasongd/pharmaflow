import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PriceProposal } from '@/api/api.gen.schemas'
import { decidePriceProposal, listPriceProposals } from '@/api/purchase'
import { inTime, loaded, resultOf } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { CheckboxField, TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { List } from '@/ui/part'
import { productName, UNKNOWN } from '@/ui/unknown'
import { priceUnit, unitKey, unitText } from './receipt-draft'
import { asked, nextOf } from './receipt-prices'

export const nameOf = (p: PriceProposal) => `${productName(p)} · ${priceUnit(p.unit)}`
/** Another receipt may propose a price for the same unit. */
export const wholeName = (p: PriceProposal) => `${bahtOf(p.priceSatang)} ${nameOf(p)} จาก ${p.receiptNo}`
/** Otherwise the price was for something else, and can only be declined. */
export const isUsable = ({ unit, unitNow }: PriceProposal) => !!unitNow && unitKey(unitNow) === unitKey(unit)
export const unitNowOf = ({ unitNow }: PriceProposal) => (unitNow ? `ตอนนี้เป็น ${unitText(unitNow)}` : 'เลิกใช้แล้ว')
/** Only then the server says what the shop asks for it. It may have another name. */
const isInUse = ({ unit, unitNow }: PriceProposal) => unitNow?.unitId === unit.unitId
export const nowOf = (p: PriceProposal) => (isInUse(p) ? asked(p.nowSatang) : 'ไม่ใช้หน่วยนี้แล้ว')
/** Never which way, and never why: the server does not say. */
export const unusualOf = ({ isUnusual }: PriceProposal): ['warn' | 'unknown' | 'none', string] => (isUnusual === null ? ['unknown', 'ตรวจราคาไม่ได้'] : isUnusual ? ['warn', 'ราคาผิดปกติ'] : ['none', 'ไม่พบคำเตือน'])

/** What the decision rests on, as the dialog writes it. */
const factsOf = (p: PriceProposal): [string, string][] => [
  ['สินค้า', productName(p)],
  ['หน่วย', isUsable(p) ? unitText(p.unit) : `${unitText(p.unit)} ${unitNowOf(p)}`],
  ['ราคาตอนนี้', nowOf(p)],
  ['ราคาที่เสนอ', bahtOf(p.priceSatang)],
  ['ราคาที่ตั้งล่วงหน้า', nextOf(p) ?? (isInUse(p) ? 'ไม่มี' : UNKNOWN)],
  ['ผลตรวจราคา', unusualOf(p)[1]],
]
function changesOf(was: PriceProposal, now: PriceProposal) {
  const after = factsOf(now)
  return factsOf(was).flatMap(([name, before], i) => (after[i]?.[1] === before ? [] : [`${name}: เดิม ${before} ${name === 'หน่วย' && !isUsable(now) ? unitNowOf(now) : `ตอนนี้ ${after[i]?.[1]}`}`]))
}

/** As it is now. The order never changes, so it stands on the page that it was on or on a later one. Undefined: it does not wait any more. */
async function readNow(id: number, from: number): Promise<PriceProposal | undefined> {
  const { proposals, next } = await loaded(listPriceProposals(from ? { before: from } : {}, { signal: inTime() }))
  return proposals.find((each) => each.id === id) ?? (next === undefined ? undefined : readNow(id, next))
}

/** What the page says after it, with the name of what it is about. */
export type Came = { kind: 'done' | 'warn' | 'unknown'; title: string; text?: string; /** It does not wait any more. */ isDecided: boolean; /** Its receipt was voided, so nothing of it waits. */ voided?: Pick<PriceProposal, 'receiptId' | 'receiptNo'> }
type DecideProposalProps = {
  proposal: PriceProposal
  isTaken: boolean
  from: number
  /** What the server has may be another than the page shows. */
  onLook: () => void
  onDecline: (proposal: PriceProposal) => void
  onClose: (came?: Came) => void
  focusAfter: () => HTMLElement | null
}

/** In milliseconds. A press sooner is the second one of a double click or of two Enters, meant for what was there before. */
export const quickestReader = 600

/** Only what stands here when somebody presses is sent. What changed since is shown first, and never sent by itself. */
export function DecideProposal({ proposal, isTaken, from, onLook, onDecline, onClose, focusAfter }: DecideProposalProps) {
  const [shown, setShown] = useState(proposal)
  const [changes, setChanges] = useState<string[]>([])
  const [isSeen, setIsSeen] = useState(false)
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<{ seen?: string; reason?: string }>({})
  const [refused, setRefused] = useState<string>()
  const [isUnsure, setIsUnsure] = useState(false)
  const notes = useRef<HTMLDivElement>(null)
  // On a small screen somebody may have scrolled down to the button.
  useEffect(() => { if (refused || isUnsure || changes.length > 0) notes.current?.scrollIntoView({ block: 'start' }) }, [refused, isUnsure, changes])
  /** The page is closed or the screen is locked: another person may use the device by now, so nothing more is sent. */
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  const openedAt = useRef(Infinity)
  useLayoutEffect(() => { openedAt.current = performance.now() }, [])

  const mayTake = isUsable(shown)
  const price = bahtOf(shown.priceSatang)
  const verb = isTaken ? 'รับ' : 'ไม่รับ'
  const notYet = isTaken ? 'ยังไม่ได้รับ' : 'ยังไม่ได้บันทึกว่าไม่รับ'
  // With a change as well: the second press of a double click must not take what nobody read.
  const toSee = [changes.length > 0 && 'ดูของที่เปลี่ยนแล้ว', shown.isUnusual && 'รับทราบว่าราคาที่เสนอผิดปกติ'].filter(Boolean).join(' และ')

  /** Shows what is now. False: it is the same, or nobody can tell, or it does not wait any more. */
  async function hasChanged() {
    const now = await readNow(shown.id, from)
    if (!now) return false
    setIsUnsure(false) // it still waits, so what was sent before did nothing
    const changed = changesOf(shown, now)
    if (changed.length === 0) return false
    setShown(now)
    setChanges(changed)
    setIsSeen(false)
    onLook()
    return true
  }
  async function confirm() {
    if (performance.now() - openedAt.current < quickestReader) return
    if (isTaken && !mayTake) return onDecline(shown)
    if (isTaken && toSee && !isSeen) {
      setWrong({ seen: 'กดช่องนี้ก่อน จึงจะรับราคาได้' })
      return notes.current?.querySelector<HTMLElement>('[role=checkbox]')?.focus()
    }
    setRefused(undefined)
    setWrong({})
    if (isTaken) {
      // The server does not compare the price for later, and only one look before says that it is another.
      try { if (await hasChanged()) return } catch (error) { return setRefused((error as Error).message) }
      if (isGone.current) return
    }
    const { nowSatang, priceSatang, isUnusual } = shown
    const answer = await decidePriceProposal(shown.id, isTaken ? { isTaken, seen: { nowSatang, priceSatang, isUnusual } } : { isTaken, ...(reason.trim() && { reason: reason.trim() }) }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    onLook()
    if (isDone) return onClose({ kind: 'done', title: `${verb}แล้ว: ${wholeName(shown)}`, isDecided: true })
    if (isLost) return setIsUnsure(true)
    if (problem.code === 'price_decided' || problem.code === 'price_proposal_not_found') return onClose({ kind: 'warn', title: wholeName(shown), text: problem.message, isDecided: true })
    if (problem.code === 'receipt_voided') return onClose({ kind: 'warn', title: wholeName(shown), text: problem.message, isDecided: true, voided: shown })
    const isOld = problem.code === 'price_changed' || problem.code === 'unit_changed'
    if (isOld && await hasChanged().catch(() => false)) return
    setRefused(problem.message)
    setWrong({ reason: problem.fields?.find(({ field }) => field === 'reason')?.message })
  }
  function cancel() {
    if (!isUnsure) return onClose()
    onLook()
    onClose({ kind: 'unknown', title: `ไม่ทราบว่า${verb}แล้วหรือยัง: ${wholeName(shown)}`, text: 'ถ้ายังอยู่ในรายการที่โหลดใหม่ แปลว่ายังไม่ได้ตัดสิน', isDecided: false })
  }

  return (
    <ConfirmDialog startAtTop title={isTaken ? 'รับราคาที่เสนอ' : 'ไม่รับราคาที่เสนอ'} focusAfter={focusAfter} onConfirm={confirm} onCancel={cancel}
      description={!isTaken ? 'ราคาขายไม่เปลี่ยน และข้อเสนอนี้จะหายจากรายการ' : !mayTake ? 'หน่วยไม่ใช่หน่วยที่เสนอราคาไว้แล้ว' : shown.nowSatang === shown.priceSatang ? `ราคาขาย ${nameOf(shown)} เป็น ${price} อยู่แล้ว รับแล้วราคาไม่เปลี่ยน` : `ราคาขาย ${nameOf(shown)} จะเปลี่ยนจาก ${nowOf(shown)} เป็น ${price} ทันที`}
      confirm={!isTaken ? 'ไม่รับ ราคาขายไม่เปลี่ยน' : mayTake ? `รับ ตั้งราคา ${price}` : 'ไปที่ไม่รับ'}>
      <div ref={notes} className="flex flex-col gap-4 empty:hidden">
        {isUnsure && <Notice kind="unknown" title={`ไม่ทราบว่า${verb}แล้วหรือยัง`}>ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดอีกครั้งได้ ผลไม่ซ้ำ</Notice>}
        {refused && <Notice kind="block" title={isUnsure ? refused : `${notYet} ${refused}`} />}
        {changes.length > 0 && <Notice kind="block" title={`${isUnsure ? '' : `${notYet} `}มีของเปลี่ยนไปหลังเปิดดู`}><ul className="list-disc pl-5">{changes.map((each) => <li key={each} className="wrap-anywhere">{each}</li>)}</ul></Notice>}
        {isTaken && !mayTake && <Notice kind="block" title="รับไม่ได้ เพราะหน่วยเปลี่ยนไปหลังเสนอ">หน่วย {unitText(shown.unit)} {unitNowOf(shown)} ให้กดไม่รับ แล้วตั้งราคาที่หน้าสินค้าถ้ายังต้องการ</Notice>}
        {isTaken && mayTake && shown.isUnusual === null && <Notice kind="unknown" title="ตรวจราคาที่เสนอไม่ได้ เพราะไม่มีข้อมูลพอ">ดูตัวเลขเองก่อนรับ</Notice>}
        {isTaken && mayTake && shown.next && <Notice kind="warn" title="ราคาที่ตั้งล่วงหน้ายังเริ่มตามเวลา">{nextOf(shown)}</Notice>}
        {isTaken && mayTake && toSee && <Notice kind="warn" quiet title={shown.isUnusual ? 'ราคาที่เสนอผิดปกติ ตรวจตัวเลขก่อนรับ' : 'ตรวจของที่เปลี่ยนก่อนรับ'}><CheckboxField label={toSee} error={wrong.seen} checked={isSeen} onChange={(next) => { setIsSeen(next); setWrong({}) }} /></Notice>}
      </div>
      <List rows={[...factsOf(shown), ['ราคาตอนที่คีย์', asked(shown.thenSatang)], ['คีย์ครั้งแรกโดย', shown.keyedBy ?? UNKNOWN], ['บันทึกล่าสุดโดย', shown.savedBy ?? UNKNOWN], ['ใบรับ', `${shown.receiptNo} · ${formatDate(shown.proposedAt)}`]]} />
      {!isTaken && <TextField label="เหตุผลที่ไม่รับ (ไม่บังคับ)" hint="ไม่เกิน 200 ตัวอักษร · อย่าใส่ชื่อหรือข้อมูลของลูกค้า" autoComplete="off" maxLength={200} error={wrong.reason} value={reason} onChange={setReason} readOnly={isUnsure} />}
    </ConfirmDialog>
  )
}
