import type { Product, ProductChoices, ProductDetails, ProductIngredient, ProductUnit } from '@/api/api.gen.schemas'
import { same, staysTyped } from '@/ui/answers'
import { UNKNOWN } from '@/ui/unknown'
import { nameIn, type ProductSeen } from './queries'
import { bothClasses, kindOf, legalClassOf, strengthOf, unitWords } from './words'

export const emptyDetails: ProductDetails = {
  kind: null, legalClass: null, tradeName: '', nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false,
  ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: '',
}
export const known: Record<ProductDetails['ingredientsKnown'], string> = { complete: 'ครบแล้ว', partial: 'รู้ไม่ครบ', unknown: 'ไม่ทราบ', none: 'ไม่มีตัวยา' }

type Bottle = Pick<ProductDetails, 'kind' | 'dosageForm' | 'bottleMl'>
/** 0: what was typed is no whole number. The server refuses it, and says so at the field. */
export const bottleOf = ({ bottleMl }: Bottle) => (bottleMl === 0 ? 'ยังไม่ใช่จำนวนเต็ม' : bottleMl ? `${bottleMl} มล.` : UNKNOWN)
/** What is taken by mouth out of a bottle, or already has the number. For anything else nobody has to know it. */
export const isBottled = ({ kind, dosageForm, bottleMl }: Bottle) => bottleMl != null || (kind === 'drug' && (dosageForm === 'oral_liquid' || dosageForm === 'oral_drops'))
const textOf = (typed: string | null) => typed?.trim() || null
const cleanIngredient = ({ code, name, strength, strengthUnit, perAmount, perUnit }: ProductIngredient): ProductIngredient =>
  ({ code, name, strength: textOf(strength), strengthUnit: strengthUnit || null, perAmount: textOf(perAmount), perUnit: perUnit || null })

/** As it is sent: an empty field is not known, and only a drug has a legal class. */
export const clean = (d: ProductDetails): ProductDetails => ({
  kind: d.kind || null, legalClass: (d.kind === 'drug' && d.legalClass) || null, tradeName: d.tradeName.trim(), nameTh: textOf(d.nameTh), genericName: textOf(d.genericName),
  strengthText: textOf(d.strengthText), dosageForm: d.dosageForm || null, bottleMl: d.bottleMl ?? null, route: d.route || null, isKit: d.isKit, ingredientsKnown: d.ingredientsKnown,
  ingredients: d.ingredients.map(cleanIngredient), manufacturer: textOf(d.manufacturer), registrationNo: textOf(d.registrationNo), baseUnit: d.baseUnit.trim(),
})
export const isChanged = (d: ProductDetails, from: ProductDetails) => !same(clean(d), clean(from))

/** Each is taken or kept as a whole: a list of ingredients means nothing without how much of it is known. */
type Part = { label: string; of: (d: ProductDetails) => Partial<ProductDetails>; inWords: (d: ProductDetails, choices?: ProductChoices) => string }
const text = (key: 'tradeName' | 'nameTh' | 'genericName' | 'strengthText' | 'manufacturer' | 'registrationNo' | 'baseUnit', label: string): Part =>
  ({ label, of: (d) => ({ [key]: d[key] }), inWords: (d) => d[key] || UNKNOWN })
const kindPart: Part = { label: 'ชนิดและประเภทตามกฎหมาย', of: ({ kind, legalClass }) => ({ kind, legalClass }), inWords: (d) => (d.kind === 'drug' ? `ยา · ${legalClassOf(d, [])}` : kindOf(d)) }
const ingredientsPart: Part = { label: 'ตัวยา', of: ({ ingredientsKnown, ingredients }) => ({ ingredientsKnown, ingredients }), inWords: (d) => [known[d.ingredientsKnown], ...d.ingredients.map((each) => `${each.name} ${strengthOf(each, d.baseUnit)}`)].join(', ') }
const parts: Part[] = [
  text('tradeName', 'ชื่ออังกฤษ'), text('nameTh', 'ชื่อไทย'), kindPart,
  text('baseUnit', 'หน่วยฐาน'),
  ingredientsPart,
  text('genericName', 'ชื่อสามัญ'), text('strengthText', 'ความแรงตามกล่อง'),
  { label: 'รูปแบบยา', of: ({ dosageForm }) => ({ dosageForm }), inWords: (d, choices) => nameIn(choices?.dosageForms, d.dosageForm) },
  { label: 'มิลลิลิตรต่อขวด', of: ({ bottleMl }) => ({ bottleMl }), inWords: bottleOf },
  { label: 'ทางให้ยา', of: ({ route }) => ({ route }), inWords: (d, choices) => nameIn(choices?.routes, d.route) },
  { label: 'ยาชุด', of: ({ isKit }) => ({ isKit }), inWords: (d) => (d.isKit ? 'ใช่' : 'ไม่ใช่') },
  text('manufacturer', 'ผู้ผลิต'), text('registrationNo', 'เลขทะเบียน'),
]

const allUnits = (units: ProductUnit[] | undefined, baseUnit: string) => units?.map((each) => unitWords(each.isBase ? { ...each, name: baseUnit } : each, baseUnit)).join(', ') ?? UNKNOWN
const held = (units: ProductUnit[] | undefined) => units?.map(({ name, factor, isBase }) => (isBase ? '' : `${factor} ${name}`))
/** They are not in the form, but a pharmacist who saves it confirms them. Another name of the base unit is said with the form. */
export function unitsChanged(before: ProductSeen, now: ProductSeen): string[] {
  return same(held(before.units), held(now.units)) ? [] : [`หน่วย เดิม: ${allUnits(before.units, before.details.baseUnit)} · ตอนนี้: ${allUnits(now.units, now.details.baseUnit)}`]
}

/** Every factor counts the base unit, so with another name of it the server takes back who saw which barcode on a pack. */
export function barcodesToScan(typed: ProductDetails, seen?: ProductSeen): string | undefined {
  if (!seen || clean(typed).baseUnit === clean(seen.details).baseUnit) return undefined
  const count = seen.units?.flatMap(({ barcodes }) => barcodes).length
  return count === 0 ? undefined : `บาร์โค้ด${count ? `ทั้ง ${count} เลข` : 'ทุกเลข'}ของสินค้านี้ต้องยิงยืนยันใหม่`
}

/** What somebody typed stays, and everything else is as it is now. sent: without an answer. lines: what changed meanwhile, and where the form differs from it. */
export function merge(typed: ProductDetails, sent: ProductDetails[], before: ProductDetails, now: ProductDetails, choices?: ProductChoices) {
  const [mine, old, current] = [clean(typed), clean(before), clean(now)]
  let merged = current
  const lines: string[] = []
  for (const { label, of, inWords } of parts) {
    const isMine = staysTyped(of(mine), of(current), [old, ...sent].map(of))
    if (isMine) merged = { ...merged, ...of(mine) }
    if (isMine || !same(of(old), of(current))) lines.push(`${label} ตอนนี้: ${inWords(current, choices)}${isMine ? ` · ที่คุณพิมพ์: ${inWords(mine, choices)}` : ''}`)
  }
  return { merged, lines }
}

/** Of a drug only a confirmation ends the wait after one of these was changed, not the old value (docs/adr/0038). */
const gated = ({ kind, legalClass, ingredientsKnown, ingredients, strengthText, baseUnit }: ProductDetails) => ({ kind, legalClass, ingredientsKnown, ingredients, strengthText, baseUnit })

/** What a device counts a drug with of which the law limits the quantity. Which drugs those are is for the server to say. */
const counted = ({ dosageForm, bottleMl }: ProductDetails) => ({ dosageForm, bottleMl })
/** What the server compares with the drugs of the central data. */
const called = ({ kind, tradeName, nameTh, genericName, registrationNo }: ProductDetails) => ({ kind, tradeName, nameTh, genericName, registrationNo })

/** Of these the law may limit the quantity. The server knows the ingredients and says of which. */
export const mayBeLimited = ({ kind, legalClass }: Pick<ProductDetails, 'kind' | 'legalClass'>) => kind === 'drug' && (!legalClass || legalClass === 'dangerous')
/** What somebody else than a pharmacist hears before saving what such a drug is counted with. */
export const limitWarning = { title: 'ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้ จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน', text: 'เช่น ยาแก้ไอที่มีเดกซ์โตรเมธอร์แฟน ยาแก้แพ้บางตัว หรือยาที่ยังรู้ตัวยาไม่ครบ โปรแกรมดูให้ตอนบันทึก แก้กลับทีหลังไม่พอ ยาอื่นขายต่อได้' }

/** What saving without confirming does to the sale. Said before it is saved. The server decides again. */
export function warningOf(typed: ProductDetails, seen?: Product): { title: string; text: string } | undefined {
  const d = clean(typed)
  const old = seen && clean(seen.details)
  const isDrug = d.kind === 'drug' || old?.kind === 'drug'
  const stops = !!old && !seen.needsPharmacist && isDrug && !same(gated(d), gated(old))
  // Whether something else has the name of a drug is found out again with every save. That alone is no wait for a pharmacist.
  const isNamedAnew = !!d.kind && !isDrug && !seen?.cannotSellBecause.includes('not_confirmed') && !(old && same(called(d), called(old)))
  const waits = stops || (!isNamedAnew && (seen ? seen.needsPharmacist : isDrug))
  const until = !d.kind ? `จะระบุชนิด${waits ? 'และเภสัชกรยืนยัน' : ''}` : !waits ? undefined : d.kind === 'drug' && !d.legalClass ? 'จะระบุประเภทยาและเภสัชกรยืนยัน' : 'เภสัชกรจะยืนยัน'
  if (stops) return { title: `บันทึกแล้วต้องให้เภสัชกรยืนยัน${seen.checkedAt ? 'ใหม่' : ''}`, text: `ระหว่างนั้นทุกสาขาขายไม่ได้จนกว่า${until} แก้กลับทีหลังไม่พอ` }
  if (until) return { title: `${d.kind === 'drug' ? 'ยาตัวนี้' : 'สินค้านี้'}ขายไม่ได้จนกว่า${until}`, text: 'บันทึกไว้ก่อนได้' }
  if (old && mayBeLimited(d) && !same(counted(d), counted(old))) return { ...limitWarning, text: `${limitWarning.text}${seen.checkedAt ? ' แต่จะกลับไปขึ้นว่า “ยังไม่ตรวจ”' : ''}` }
  if (isNamedAnew && !seen?.checkedAt) return { title: 'ถ้าชื่อหรือเลขทะเบียนตรงกับยา จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน', text: 'โปรแกรมเทียบให้ตอนบันทึก' }
  // Everything but the manufacturer is what a pharmacist confirmed.
  if (!old || !seen.checkedAt || same({ ...d, manufacturer: null }, { ...old, manufacturer: null })) return undefined
  return { title: 'บันทึกแล้วจะกลับไปขึ้นว่า “ยังไม่ตรวจ”', text: `การแก้นี้ไม่ทำให้หยุดขาย${isDrug ? '' : ' เว้นแต่ชื่อหรือเลขทะเบียนตรงกับยา'}` }
}

/** What has to be filled in before a pharmacist can say that it is right. */
export const missingFrom = ({ kind, legalClass }: Pick<ProductDetails, 'kind' | 'legalClass'>) => (!kind ? 'ชนิด' : kind === 'drug' && !legalClass ? 'ประเภทยา' : undefined)
/** What a pharmacist confirms by saving, as it will be saved. What to be careful with is first: a long list of ingredients may have to be scrolled. */
export function confirmedBySaving(typed: ProductDetails, seen?: ProductSeen) {
  const d = clean(typed)
  const lines = [`ชนิด: ${kindOf(d)} · ประเภทยา: ${legalClassOf(d, [])}`, `ตัวยา: ${ingredientsPart.inWords(d)}`, 'รวมช่องอื่นทุกช่อง และช่องที่พับอยู่ด้วย']
  if (isBottled(d)) lines.splice(2, 0, `มิลลิลิตรต่อขวด: ${bottleOf(d)}`)
  if (seen?.units) lines.splice(1, 0, `หน่วย: ${allUnits(seen.units, d.baseUnit)}`)
  if (seen?.classConflict) lines.unshift(`ประเภทยาไม่ตรงกัน ${bothClasses(seen.classConflict.registration, seen.classConflict.label)}`)
  if (seen?.conditionText) lines.unshift(`เงื่อนไขของทะเบียน: ${seen.conditionText}`)
  if (d.kind === 'drug') return lines
  const isSame = !!seen && same(called(d), called(clean(seen.details)))
  if (seen?.details.kind === 'drug' || seen?.cannotSellBecause.includes('not_confirmed')) lines.unshift('เคยเป็นยา แล้วเปลี่ยนเป็นชนิดอื่น')
  // Of another name only the server knows, and then this save does not count as a confirmation.
  if (isSame && seen.cannotSellBecause.includes('named_like_drug')) lines.unshift('ชื่อหรือเลขทะเบียนตรงกับยาในฐานกลาง ดูให้แน่ว่าไม่ใช่ยา')
  else if (!isSame || !seen.checkedAt) lines.unshift('ถ้าชื่อหรือเลขทะเบียนตรงกับยา จะยังไม่ถือว่ายืนยัน ต้องดูแล้วกดยืนยันอีกครั้ง')
  return lines
}
