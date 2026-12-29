import type { CentralItem, CopyResult, Product, ProductDetails, ProductToSell } from '@/api/api.gen.schemas'
import { known, limitWarning, mayBeLimited } from './product-draft'
import { kindOf, legalClassOf } from './words'
import { UNKNOWN } from '@/ui/unknown'

/** The server takes no more in one request. */
export const mostAtOnce = 50

export const nameOf = ({ tradeName, strengthText }: Pick<CentralItem, 'tradeName' | 'strengthText'>) => [tradeName, strengthText].filter(Boolean).join(' ')
/** What the warnings cannot do with it. Whoever copies it has to know that before. */
const cannotCheck: Partial<Record<CentralItem['ingredientsKnown'], string>> = { partial: 'จะตรวจคำเตือนได้ไม่ครบ', unknown: 'จะตรวจคำเตือนไม่ได้' }
/** What to look at before it is copied. What the central data does not know is written out. */
export const factsOf = (item: CentralItem, form: string) => [
  item.nameTh, item.genericName, `รูปแบบ: ${form}`, `ผู้ผลิต: ${item.manufacturer || UNKNOWN}`,
  item.kind === 'drug' ? `ประเภทยา: ${legalClassOf(item, [])}${item.classSources === 'only_label' ? ' (รู้จากฉลากร่างอย่างเดียว ต้องรอเภสัชกรยืนยัน)' : ''}` : `ชนิด: ${kindOf(item)}`,
  `รู้ตัวยาแค่ไหน: ${[known[item.ingredientsKnown], cannotCheck[item.ingredientsKnown]].filter(Boolean).join(' ')}`, `เลขทะเบียน: ${item.registrationNo || UNKNOWN}`,
].filter(Boolean).join(' · ')

/** Why it cannot be sold before a pharmacist confirms it: this screen never copies as confirmed. The server decides by the same rule (docs/adr/0038). */
export function waitsFor(item: CentralItem, mayClassify: boolean) {
  const { kind, legalClass, classSources, conditionText, baseUnit, ingredientsKnown } = item
  if (kind === 'drug' && !legalClass) return 'ฐานกลางไม่บอกประเภทยา ต้องใส่ประเภทก่อน'
  if (classSources === 'only_label') return 'รู้ประเภทยาจากฉลากร่างอย่างเดียว'
  if (conditionText) return 'ทะเบียนมีเงื่อนไขว่าขายหรือใช้ที่ใด'
  return !mayClassify && !baseUnit && mayBeLimited(item) && ingredientsKnown !== 'complete' ? 'ใส่หน่วยฐานเองขณะที่ยังรู้ตัวยาไม่ครบ' : undefined
}

/** Somebody types what the law may count it in. Unless that is a pharmacist it may wait, which only the server knows. */
export const isCountedInTyped = (item: CentralItem, mayClassify: boolean) => !item.baseUnit && mayBeLimited(item) && !waitsFor(item, mayClassify)

/** Forms that are counted one by one, as they are called in drugref.dosage_form. */
const counted = /^(tablet|capsule|vaginal_tablet|suppository|lozenge|sublingual|gum|patch|plaster)/
const pieces = /เม็ด|แคปซูล|tablet|capsule/i
/** Holds more than one, whatever the form is. */
const packages = /กล่อง|ลัง|แพ็ก|แพ็ค|แพค|โหล|แผง|ห่อ|box|pack|strip|blister|carton|dozen/i
/** May be the smallest that is sold of a liquid, a cream or a kit, but not of a tablet. */
const containers = /ขวด|หลอด|ซอง|กระปุก|กระป๋อง|ตลับ|ถุง|ชุด|แอมพูล|ไวอัล|bottle|tube|jar|sachet|bag|ampoule|vial|\b(set|kit)\b/i

/** Why this may not be the smallest unit. The strength is counted in it, so a box would make it many times wrong. It only warns, and suggests no other. */
export function doubtOf(unit: string, { dosageForm }: CentralItem, form: string) {
  const isCounted = counted.test(dosageForm ?? '')
  if (packages.test(unit) || (isCounted && containers.test(unit))) return `“${unit.trim()}” ดูเป็นภาชนะหรือหลายชิ้นรวมกัน`
  // Some powders to inhale come in capsules.
  if (dosageForm === 'inhaler' && /แคปซูล|capsule/i.test(unit)) return undefined
  return dosageForm && !isCounted && pieces.test(unit) ? `“${unit.trim()}” ดูไม่เข้ากับรูปแบบ ${form}` : undefined
}

/** What copying them does, before it is done. */
export function outlookOf(items: CentralItem[], sellHere: boolean, mayClassify: boolean) {
  const reasons = items.map((item) => waitsFor(item, mayClassify))
  const ready = items.filter((_, at) => !reasons[at])
  const typed = ready.filter((item) => isCountedInTyped(item, mayClassify)).length
  const others = ready.filter(({ kind }) => kind !== 'drug').length
  return [
    ready.length > 0 && `${ready.length} ตัว${sellHere ? 'ขายได้ทันที' : 'ขายได้เมื่อเปิดขายในสาขา'} พร้อมป้าย “ยังไม่ตรวจ”`,
    ...[...new Set(reasons)].map((why) => why && `${reasons.filter((each) => each === why).length} ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: ${why}`),
    ...Object.entries(cannotCheck).map(([level, words]) => {
      const count = items.filter(({ ingredientsKnown }) => ingredientsKnown === level).length
      return count > 0 && `${count} ตัว${words} เพราะ${level === 'partial' ? 'รู้ตัวยาไม่ครบ' : 'ไม่ทราบตัวยา'}`
    }),
    typed > 0 && `${typed} ตัวใส่หน่วยฐานเอง ${mayClassify ? 'คัดลอกแล้วถือว่าคุณยืนยันหน่วยฐานนั้น' : limitWarning.title}`,
    others > 0 && `${others} ตัวไม่ใช่ยา ถ้าชื่อหรือเลขทะเบียนตรงกับยา ต้องรอเภสัชกรยืนยันด้วย`,
  ].filter((line): line is string => !!line)
}

const refusals: Partial<Record<CopyResult, string>> = {
  not_found: 'ไม่พบรายการนี้ในฐานกลางแล้ว', discontinued: 'ฐานกลางเลิกใช้รายการนี้แล้ว', base_unit_unknown: 'ยังไม่มีหน่วยฐาน เลือกใหม่แล้วใส่หน่วย', cannot_copy: 'ข้อมูลในฐานกลางใช้เป็นสินค้าไม่ได้ ต้องพิมพ์เอง',
}
export const resultOfCopy = (result: CopyResult) =>
  result === 'added' ? 'เพิ่มแล้ว' : result === 'already_there' ? 'มีอยู่แล้ว ไม่ได้เปลี่ยนข้อมูลเดิม เปิดดูสถานะก่อนว่าสาขานี้ขายได้หรือไม่' : `ไม่ได้เพิ่ม: ${refusals[result] ?? 'มีเหตุผลที่หน้านี้ไม่รู้จัก'}`

/** The main name of a product is in English. */
export const startWith = (typed: string): Partial<ProductDetails> => (/[ก-๙]/.test(typed) ? { nameTh: typed } : { tradeName: typed })

/** What the list says of a product. */
export const rowOf = ({ id, version, details, shop, canSell, cannotSellBecause, checkedAt, pictureId, pictureToCheck }: Product): ProductToSell =>
  ({ ...details, id, version, storagePlace: shop?.storagePlace ?? null, canSell, cannotSellBecause, isChecked: !!checkedAt, pictureId, pictureToCheck })

/** One that was just typed, until the server says more. It is not in the list of this shop yet, and whether it has the name of a drug is not known here. */
export const justTyped = (id: number, details: ProductDetails): ProductToSell => ({ ...details, id, storagePlace: null, canSell: false, cannotSellBecause: ['not_in_shop', 'not_confirmed'], isChecked: false, pictureId: null, pictureToCheck: false, version: 1 })
export const typedWords = 'เพิ่มแล้ว สาขานี้ยังไม่ได้เปิดขาย'

/** What another page hears of a product that was added from there. Undefined: not known. */
export type AddedProduct = { id: number; name: string; isSoldHere?: boolean; isChecked?: boolean }
/** Of a number that was scanned before. It is still true, and still seen, after somebody bound it. */
export const notBound = (code: string) => `โปรแกรมไม่ผูกเลข ${code} ที่ยิงมาให้เอง เปิดดูสินค้าที่ตรงกับกล่อง กด “ยิงบาร์โค้ด” ที่หน่วยที่ตรงกับกล่อง แล้วยิงกล่องอีกครั้ง ถ้าไม่ผูก ครั้งหน้ายิงก็ยังไม่เจอ`
