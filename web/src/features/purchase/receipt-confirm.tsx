import { useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { bahtOf } from '@/ui/money'
import { List } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'
import type { OpenDraft, View } from './open-draft'
import { Warnings } from './receipt-checks'
import { headNames, missingIn, sumOf, taxModes } from './receipt-draft'
import { PricesToConfirm } from './receipt-prices'

/** Everything to look at once more. What it shows is what the server has, not what is in the fields. */
export function ConfirmReceipt({ work, view, supplier, maySetPrices, nameOf, onDone, onClose }: { work: OpenDraft; view: View; supplier: ReactNode; maySetPrices: boolean; nameOf: (product: number) => string; onDone: () => void; onClose: () => void }) {
  const [isUnsure, setIsUnsure] = useState(false)
  /** A bill that somebody else took in just now: read it, and confirm again. */
  const [isSameBill, setIsSameBill] = useState(false)
  const { details, warnings } = view.seen
  const prices = details.newPrices ?? []
  const missing = missingIn(details, view.seen.costs)
  const { all } = sumOf(details)
  async function confirm() {
    // Without them the server sets no price, also for who may since a moment ago. So nothing changes that this did not say.
    const seen = maySetPrices && prices.length > 0 ? prices : undefined
    const came = await work.confirm(warnings.sameBills.map(({ id }) => id), seen)
    if (came === 'done') return onDone()
    setIsUnsure(came === 'unsure')
    if (came === 'unsure') return
    // Only as long as it is still about what this dialog showed.
    const isSame = came.code === 'same_bill' && work.isSaved && !work.view.seen.stalePrices?.length
    setIsSameBill(isSame)
    if (!isSame) onClose()
  }
  function cancel() {
    if (isUnsure) void work.look()
    onClose()
  }
  return (
    <ConfirmDialog startAtTop title="ยืนยันรับเข้า" description={`ของ ${details.lines.length} บรรทัดจะเข้าสต็อก หลังจากนั้นแก้ได้เฉพาะเลข Lot และวัน อย่างอื่นต้องให้คนที่มีสิทธิ์ปรับสต็อกยกเลิกหรือแก้ทั้งใบ`} confirm={isUnsure ? 'ส่งยืนยันอีกครั้ง' : `รับเข้า ${details.lines.length} บรรทัด`} cancel="กลับไปตรวจต่อ" onConfirm={confirm} onCancel={cancel}>
      {isUnsure && <Notice kind="unknown" title="ไม่ทราบว่ารับเข้าแล้วหรือยัง">ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ ถ้ารับไปแล้วจะได้ใบเดิม ของไม่เข้าซ้ำ</Notice>}
      {isSameBill && <Notice kind="block" title="ยังไม่ได้รับเข้า มีใบรับของบิลเดียวกันเพิ่มมา">ดูรายการข้างล่าง ถ้าเป็นคนละบิล กดรับเข้าอีกครั้ง</Notice>}
      <p className="wrap-anywhere"><span className="font-display text-sm font-semibold">ผู้ขาย: </span>{supplier}</p>
      <List rows={[[headNames.billNo, details.billNo ?? UNKNOWN], [headNames.receivedOn, formatDate(details.receivedOn)], [headNames.taxMode, taxModes.find(([mode]) => mode === details.taxMode)?.[1] ?? UNKNOWN], [`ยอดหลังส่วนลด${details.taxMode === 'added' ? ' ก่อน VAT' : ''}`, all === null || all < 0 ? UNKNOWN : bahtOf(all)], [headNames.dueOn, formatDate(details.dueOn)]]} />
      <Warnings of={warnings} />
      <PricesToConfirm prices={prices} seen={view.seen} maySet={maySetPrices} nameOf={nameOf} />
      {missing.length > 0 && <Notice kind="unknown" title="ช่องที่ยังไม่รู้ และผลของมัน"><ul className="list-disc pl-5">{missing.map((each) => <li key={each}>{each}</li>)}</ul></Notice>}
    </ConfirmDialog>
  )
}
