import type { BegunLabel, OwnWarned } from '@/api/api.gen.schemas'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'

/** What somebody is about to do with the words. Who writes them and who accepts them read the same. */
type Next = 'บันทึก' | 'รับ'

/** What to look at in a label of the central data that words begin with. */
export const labelWords = ({ isStrengthUnsure, hasUnsourced, note }: Pick<BegunLabel, 'isStrengthUnsure' | 'hasUnsourced' | 'note'>, next: Next) => [
  isStrengthUnsure ? `ยังยืนยันความแรงไม่ได้ อ่านเทียบกับกล่องยาก่อน${next}` : '',
  hasUnsourced ? `มีข้อความที่ไม่มีเอกสารอ้างอิง ตรวจก่อน${next}` : '', note ? `หมายเหตุของผู้ร่าง: ${note}` : '',
].filter(Boolean)

/** Where the words of a label began, as far as there is something to warn of. null: of a revision that does not say it. */
export const Warned = ({ of, next }: { of: OwnWarned | null; next: Next }) => <>
  {(!of || of.isUnknown) && <Notice quiet kind="unknown" title="ไม่ทราบว่าตอนเขียนมีคำเตือนอะไร">ตรวจความแรงก่อน{next}</Notice>}
  {of?.isOfOldDrug && <Notice quiet kind="warn" title="ข้อความนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน">ตรวจตัวยา ความแรง และขนาดยาใหม่ทั้งหมดก่อน{next}</Notice>}
  {of?.refused && <Notice quiet kind="warn" title={`เริ่มจากฉบับที่ ${of.refused.number} ที่เภสัชกรไม่รับ`}>เหตุผล: {of.refused.reason ?? UNKNOWN}</Notice>}
  {of?.label && <Notice quiet kind="warn" title={`เริ่มจากฉลากกลาง ${of.label.name}`}>{labelWords(of.label, next).map((line) => <p key={line}>{line}</p>)}</Notice>}
</>
