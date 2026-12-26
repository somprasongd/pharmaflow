import type { CentralItem, CopyResult, ProductDetails } from '@/api/api.gen.schemas'
import { known } from './product-draft'
import { kindOf, legalClassOf } from './words'
import { UNKNOWN } from '@/ui/unknown'

/** The server takes no more in one request. */
export const mostAtOnce = 50

export const nameOf = ({ tradeName, strengthText }: CentralItem) => [tradeName, strengthText].filter(Boolean).join(' ')
/** What to look at before it is copied. What the central data does not know is written out. */
export const factsOf = (item: CentralItem, form: string) => [
  item.nameTh, item.genericName, `รูปแบบ: ${form}`, `ผู้ผลิต: ${item.manufacturer || UNKNOWN}`,
  item.kind === 'drug' ? `ประเภทยา: ${legalClassOf(item, [])}${item.classSources === 'only_label' ? ' (รู้จากฉลากร่างอย่างเดียว ต้องรอเภสัชกรยืนยัน)' : ''}` : `ชนิด: ${kindOf(item)}`,
  `รู้ตัวยาแค่ไหน: ${known[item.ingredientsKnown]}`, `เลขทะเบียน: ${item.registrationNo || UNKNOWN}`,
].filter(Boolean).join(' · ')

/** Why it cannot be sold before a pharmacist confirms it. The server decides by the same rule (docs/adr/0038). */
export function waitsFor({ kind, legalClass, classSources, conditionText }: CentralItem, confirm: boolean) {
  if (kind === 'drug' && !legalClass) return 'ฐานกลางไม่บอกประเภทยา ต้องใส่ประเภทก่อน'
  if (confirm) return undefined
  return classSources === 'only_label' ? 'รู้ประเภทยาจากฉลากร่างอย่างเดียว' : conditionText ? 'ทะเบียนมีเงื่อนไขว่าขายหรือใช้ที่ใด' : undefined
}

/** What copying them does, before it is done. */
export function outlookOf(items: CentralItem[], confirm: boolean, sellHere: boolean) {
  const reasons = items.map((item) => waitsFor(item, confirm))
  const ready = items.filter((_, at) => !reasons[at])
  const others = ready.filter(({ kind }) => kind !== 'drug').length
  return [
    ready.length > 0 && `${ready.length} ตัว${sellHere ? 'ขายได้ทันที' : 'ขายได้เมื่อเปิดขายในสาขา'} ${confirm ? 'และลงชื่อคุณว่ายืนยันแล้ว' : 'พร้อมป้าย “ยังไม่ตรวจ”'}`,
    ...[...new Set(reasons)].map((why) => why && `${reasons.filter((each) => each === why).length} ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: ${why}`),
    others > 0 && `${others} ตัวไม่ใช่ยา ถ้าชื่อหรือเลขทะเบียนตรงกับยา ต้องรอเภสัชกรยืนยันด้วย`,
  ].filter((line): line is string => !!line)
}

const refusals: Partial<Record<CopyResult, string>> = {
  not_found: 'ไม่พบรายการนี้ในฐานกลางแล้ว', discontinued: 'ฐานกลางเลิกใช้รายการนี้แล้ว', base_unit_unknown: 'ยังไม่มีหน่วยฐาน เลือกใหม่แล้วใส่หน่วย', cannot_copy: 'ข้อมูลในฐานกลางใช้เป็นสินค้าไม่ได้ ต้องพิมพ์เอง',
}
export const resultOfCopy = (result: CopyResult, sellHere: boolean) =>
  result === 'added' ? 'เพิ่มแล้ว' : result === 'already_there' ? `มีอยู่แล้ว ไม่ได้เปลี่ยนข้อมูลเดิม${sellHere ? ' สาขานี้เปิดขายแล้ว' : ''}` : `ไม่ได้เพิ่ม: ${refusals[result] ?? 'มีเหตุผลที่หน้านี้ไม่รู้จัก'}`

/** The main name of a product is in English. */
export const startWith = (typed: string): Partial<ProductDetails> => (/[ก-๙]/.test(typed) ? { nameTh: typed } : { tradeName: typed })
