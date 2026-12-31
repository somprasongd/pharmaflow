import type { CannotSell, ProductStatus, ProductToSell, ProductUnit } from '@/api/api.gen.schemas'
import { kinds, legalClasses, strengthOf, type Options } from '@/ui/product-words'
import { UNKNOWN } from '@/ui/unknown'

export { countOf, inTime, loaded, problemOf, resultOf } from '@/ui/answers'
export { kinds, legalClasses, strengthOf }

export const statuses: Options<ProductStatus | ''> = [
  ['', 'ทั้งหมดที่สาขานี้มี'], ['can_sell', 'ขายได้'], ['cannot_sell', 'ยังขายไม่ได้'], ['suspended', 'ระงับขาย'], ['not_in_shop', 'สาขานี้ยังไม่ได้เปิดขาย'],
]

/** A code without words here stays as it is: it is known, only not to this page. */
export const textIn = (options: Options, code: string | null) => (code ? options.find(([each]) => each === code)?.[1] ?? code : UNKNOWN)

export const kindOf = ({ kind }: Pick<ProductToSell, 'kind'>) => textIn(kinds, kind)
/** Only a drug has one, so for another kind it is not unknown. But "not a drug" is said only of a kind that this page knows, and not while a pharmacist has to look at it. */
export function legalClassOf({ kind, legalClass }: Pick<ProductToSell, 'kind' | 'legalClass'>, cannotSellBecause: CannotSell[]) {
  if (legalClass || kind === 'drug' || !kinds.some(([each]) => each === kind)) return textIn(legalClasses, legalClass)
  return cannotSellBecause.some((code) => code === 'named_like_drug' || code === 'not_confirmed') ? 'ยังไม่ได้ยืนยันว่าไม่ใช่ยา' : 'ไม่ใช่ยา'
}

/** What each of the two sources says about the legal class. Which one is right is for a pharmacist to say. */
export const bothClasses = (registration: string | null, label: string | null) => `ทะเบียนยา: ${textIn(legalClasses, registration)} · ฉลากร่าง: ${textIn(legalClasses, label)}`

export type Reason = { text: string; /** Something about the product is not known. */ isUnknown?: true }
const reasons: Record<CannotSell, Reason> = {
  kind_unknown: { text: 'ยังไม่ระบุว่าเป็นยาหรือสินค้าชนิดใด', isUnknown: true },
  legal_class_unknown: { text: 'ยังไม่ระบุประเภทยาตามกฎหมาย', isUnknown: true },
  not_confirmed: { text: 'รอเภสัชกรยืนยัน' },
  named_like_drug: { text: 'ชื่อหรือเลขทะเบียนตรงกับยา ต้องให้เภสัชกรยืนยัน' },
  suspended: { text: 'ระงับขายในสาขานี้' },
  not_in_shop: { text: 'สาขานี้ยังไม่ได้เปิดขาย' },
}
const strange: Reason = { text: 'มีเหตุผลที่หน้านี้ไม่รู้จัก', isUnknown: true }

/** Empty only when it can be sold: a newer server may have a reason without words here. */
export function whyNot({ canSell, cannotSellBecause }: Pick<ProductToSell, 'canSell' | 'cannotSellBecause'>): Reason[] {
  const why = cannotSellBecause.map((code): Reason => reasons[code] ?? strange)
  return canSell || why.length > 0 ? why : [{ text: 'ไม่ทราบเหตุผล', isUnknown: true }]
}

/** กล่อง = 1,000 เม็ด. */
export const unitWords = ({ name, factor, isBase }: Pick<ProductUnit, 'name' | 'factor' | 'isBase'>, baseUnit: string) => (isBase ? `${name} (หน่วยฐาน)` : `${name} = ${factor.toLocaleString('en-US')} ${baseUnit}`)

/** The server takes 10 words and 100 characters. Fewer words find more. */
export function searchFor(name: string) {
  const all = name.trim().split(/\s+/).slice(0, 10)
  while (all.length > 1 && all.join(' ').length > 100) all.pop()
  return all.join(' ').slice(0, 100)
}
