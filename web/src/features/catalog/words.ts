import type { CannotSell, Problem, ProductIngredient, ProductStatus, ProductToSell } from '@/api/api.gen.schemas'
import { UNKNOWN } from '@/ui/unknown'

type Options<Value extends string = string> = [value: Value, text: string][]

/** docs/design/13-central-catalogue.md section 7. */
export const kinds: Options = [
  ['drug', 'ยา'], ['herbal', 'สมุนไพร'], ['medical_supply', 'เวชภัณฑ์และเครื่องมือแพทย์'], ['supplement', 'อาหารเสริม'],
  ['food', 'อาหารและเครื่องดื่ม'], ['cosmetic', 'เครื่องสำอาง'], ['household', 'ของใช้ในบ้าน'], ['other', 'อื่น ๆ'],
]
/** The names in drugref.legal_class. A test compares them. */
export const legalClasses: Options = [
  ['general', 'ไม่เข้าข่ายยาอันตรายหรือยาควบคุมพิเศษ'], ['unknown', 'ต้องดูทะเบียนยา'], ['dangerous', 'ยาอันตราย'], ['special', 'ยาควบคุมพิเศษ'],
  ['psychotropic4', 'วัตถุออกฤทธิ์ประเภท 4'], ['psychotropic3', 'วัตถุออกฤทธิ์ประเภท 3'], ['narcotic3', 'ยาเสพติดให้โทษประเภท 3'],
  ['narcotic5', 'ยาเสพติดให้โทษประเภท 5'], ['psychotropic2', 'วัตถุออกฤทธิ์ประเภท 2'], ['narcotic2', 'ยาเสพติดให้โทษประเภท 2'],
]
export const statuses: Options<ProductStatus | ''> = [
  ['', 'ทั้งหมดที่สาขานี้มี'], ['can_sell', 'ขายได้'], ['cannot_sell', 'ยังขายไม่ได้'], ['suspended', 'ระงับขาย'], ['not_in_shop', 'สาขานี้ยังไม่ได้เปิดขาย'],
]

/** A code without words here stays as it is: it is known, only not to this page. */
const textIn = (options: Options, code: string | null) => (code ? options.find(([each]) => each === code)?.[1] ?? code : UNKNOWN)

export const kindOf = ({ kind }: Pick<ProductToSell, 'kind'>) => textIn(kinds, kind)
/** Only a drug has one, so for another kind it is not unknown. */
export const legalClassOf = ({ kind, legalClass }: Pick<ProductToSell, 'kind' | 'legalClass'>) => (kind && kind !== 'drug' ? 'ไม่ใช่ยา' : textIn(legalClasses, legalClass))

export type Reason = { text: string; /** Something about the product is not known. */ isUnknown?: true }
const reasons: Record<CannotSell, Reason> = {
  kind_unknown: { text: 'ยังไม่ระบุว่าเป็นยาหรือสินค้าชนิดใด', isUnknown: true },
  legal_class_unknown: { text: 'ยังไม่ระบุประเภทยาตามกฎหมาย', isUnknown: true },
  not_confirmed: { text: 'รอเภสัชกรยืนยัน' },
  named_like_drug: { text: 'ชื่อตรงกับยา ต้องให้เภสัชกรยืนยัน' },
  suspended: { text: 'ระงับขายในสาขานี้' },
  not_in_shop: { text: 'สาขานี้ยังไม่ได้เปิดขาย' },
}
const strange: Reason = { text: 'มีเหตุผลที่หน้านี้ไม่รู้จัก', isUnknown: true }

/** Empty only when it can be sold: a newer server may have a reason without words here. */
export function whyNot({ canSell, cannotSellBecause }: Pick<ProductToSell, 'canSell' | 'cannotSellBecause'>): Reason[] {
  const why = cannotSellBecause.map((code): Reason => reasons[code] ?? strange)
  return canSell || why.length > 0 ? why : [{ text: 'ไม่ทราบเหตุผล', isUnknown: true }]
}

/** 125 mg ต่อ 5 mL, or per one of the base unit. */
export function strengthOf({ strength, strengthUnit, perAmount, perUnit }: ProductIngredient, baseUnit: string) {
  return strength ? `${strength} ${strengthUnit ?? ''} ต่อ ${perAmount ? `${perAmount} ${perUnit ?? ''}` : `1 ${baseUnit}`}` : `ความแรง${UNKNOWN}`
}

/** Null: left empty, so nobody knows. Undefined: not a number that can be kept. */
export function countOf(typed: string): number | null | undefined {
  const text = typed.trim().replace(/[๐-๙]/g, (digit) => `${digit.charCodeAt(0) - 0x0e50}`)
  return text ? (/^\d{1,9}$/.test(text) ? Number(text) : undefined) : null
}

/** After it nobody knows whether the server did it. */
export const inTime = () => AbortSignal.timeout(10_000)

/** A refusal is an error here, with what the server said as the cause, so what was loaded before outlives it. */
export async function loaded<Answer extends { status: number; data: unknown }>(asked: Promise<Answer>): Promise<Extract<Answer, { status: 200 }>['data']> {
  // What the browser says when nothing answers is in English.
  const answer = await asked.catch(() => undefined)
  if (answer?.status !== 200) {
    const problem = (answer?.data ?? {}) as Partial<Problem>
    throw new Error(problem.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้', { cause: problem })
  }
  return answer.data
}
export const problemOf = (error: Error | null) => (error?.cause ?? {}) as Partial<Problem>
