import { useState } from 'react'
import type { FieldProblem, Product, ProductUnit } from '@/api/api.gen.schemas'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { bottleOf, missingFrom } from './product-draft'
import { Condition, Ingredients, List, Part, ProductConflict } from './product-facts'
import { nameIn, useChoices } from './queries'
import { kindOf, legalClassOf, unitWords, whyNot } from './words'

/** The words on the button that stands there instead. */
export function missingOf({ details }: Product) {
  const missing = missingFrom(details)
  return missing && `ใส่${missing}ก่อนยืนยัน`
}

/** The server does not say whether it was ever confirmed before. */
function whyOf({ details: { kind }, cannotSellBecause }: Product): string[] {
  const before = 'ยังไม่เคยมีเภสัชกรยืนยัน หรือถูกแก้หลังยืนยันครั้งก่อน'
  if (kind === 'drug') return [before]
  const special = [
    ...(cannotSellBecause.includes('named_like_drug') ? ['ชื่อหรือเลขทะเบียนตรงกับยาในฐานกลาง'] : []),
    ...(cannotSellBecause.includes('not_confirmed') ? ['เคยเป็นยา แล้วเปลี่ยนเป็นชนิดอื่น'] : []),
  ]
  return special.length > 0 ? special : ['ระบุไว้ว่าไม่ใช่ยา', before]
}

/** Sent as confirmed, but now nobody has. The server does not count it when the name or the registration number turns out to be that of a drug. */
export const whyNotConfirmed = ({ cannotSellBecause }: Product) =>
  cannotSellBecause.includes('named_like_drug') ? 'ยังไม่ได้ยืนยัน เพราะชื่อหรือเลขทะเบียนตรงกับยา' : 'ยังไม่ได้ยืนยัน เพราะมีคนแก้หลังจากนั้น ต้องยืนยันใหม่'
/** Who confirmed it, as the server has it. */
export function confirmedWords(now: Product) {
  const others = whyNot(now).map(({ text }) => text)
  return [`ยืนยันแล้ว โดย ${now.checkedBy ?? UNKNOWN} เมื่อ ${formatDateTime(now.checkedAt)}`, others.length > 0 && `ยังขายไม่ได้: ${others.join(', ')}`].filter(Boolean).join(' · ')
}

type ConfirmProductProps = {
  /** As it was when it opened. Just this is sent, whatever is loaded behind it. */
  seen: Product
  /** Of the same version. Who does not know them cannot open this. */
  units: ProductUnit[]
  onSend: () => Promise<FieldProblem[] | undefined>
  onCancel: () => void
}

/** Shows everything that the server keeps as confirmed: all but the manufacturer. It suggests nothing, and says of nothing that it is right. */
export function ConfirmProduct({ seen, units, onSend, onCancel }: ConfirmProductProps) {
  const choices = useChoices().data
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  const { details } = seen
  return (
    <ConfirmDialog
      title={`ยืนยันชนิดและประเภทยา: ${details.tradeName}`} description="เทียบทุกค่ากับกล่องหรือทะเบียนยาก่อน โปรแกรมไม่ได้ตรวจให้ กดแล้วจะเก็บชื่อคุณและเวลาไว้"
      confirm="ยืนยันตามที่เห็น" cancel="ยังไม่ยืนยัน" onConfirm={async () => setWrong((await onSend()) ?? [])} onCancel={onCancel}
    >
      {wrong.length > 0 && <Notice kind="block" title="ยังไม่ได้ยืนยัน">{wrong.map(({ field, message }) => <p key={field}>{message}</p>)}<p>แก้ที่ฟอร์มแก้ข้อมูลสินค้าก่อน</p></Notice>}
      <Notice kind="warn" title={seen.needsPharmacist ? 'รอยืนยันเพราะ' : 'ยังไม่ตรวจเพราะ'} quiet>{whyOf(seen).map((why) => <p key={why}>{why}</p>)}</Notice>
      <Condition text={seen.conditionText} />
      <ProductConflict of={seen.classConflict} />
      {/* What matters most is first: on a small screen the rest is only seen after scrolling. */}
      <List rows={[
        ['ชนิด', kindOf(details)],
        ['ประเภทตามกฎหมาย', legalClassOf(details, seen.cannotSellBecause)],
      ]} />
      <Part title="หน่วยและตัวคูณ"><ul className="flex list-disc flex-col gap-1 pl-5">{units.map((each) => <li key={each.id} className="wrap-anywhere">{unitWords(each, details.baseUnit)}</li>)}</ul></Part>
      <Part title="ตัวยา"><Ingredients of={details} /></Part>
      <List rows={[
        ['ชื่ออังกฤษ', details.tradeName],
        ['ชื่อไทย', details.nameTh || UNKNOWN],
        ['ชื่อสามัญ', details.genericName || UNKNOWN],
        ['ความแรงตามกล่อง', details.strengthText || UNKNOWN],
        ['รูปแบบยา', nameIn(choices?.dosageForms, details.dosageForm)],
        ['มิลลิลิตรต่อขวด', bottleOf(details)],
        ['ทางให้ยา', nameIn(choices?.routes, details.route)],
        ['ยาชุด', details.isKit ? 'ใช่ มียาหลายตัวแยกกันในแพ็กเดียว' : 'ไม่ใช่'],
        ['หน่วยฐาน', details.baseUnit],
        ['เลขทะเบียน', details.registrationNo || UNKNOWN],
      ]} />
    </ConfirmDialog>
  )
}
