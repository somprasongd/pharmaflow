import type { NoDiscount, ProductToSell, ShopPrice } from '@pharmaflow/rules'
import type { Cart, Cleared, LineDiscount, Refusal } from '@/local/cart'
import type { Change, Lots } from '@/local/cart-check'
import type { Hit, Near, Place, SaleProduct } from '@/local/products'
import { isLikeBarcode, withDigits } from '@/ui/answers'
import { formatExpiry } from '@/ui/dates'
import { bahtOf, satangOf } from '@/ui/money'
import { dosageForms, kinds } from '@/ui/product-words'
import { productName, UNKNOWN } from '@/ui/unknown'

// What the page to sell on says (test/scenarios/POS-01.md, from S20 on).

/** Why the page to pay on is not open. Each goes by itself once it is not so any more (closeOf in use-sale.ts). */
export const notPaying = { typing: 'ยังไม่ได้เปิดหน้ารับเงิน เพราะยังไม่ได้ใช้ค่าในกล่องนี้', stopped: 'ยังรับเงินไม่ได้', failed: 'เปิดหน้ารับเงินไม่สำเร็จ' }

const reasons: Record<Place['because'][number] | SaleProduct['cannotSellBecause'][number], string> = {
  suspended: 'ระงับขายในสาขานี้',
  not_in_shop: 'สาขานี้ยังไม่ได้เปิดขาย',
  needs_update: 'มีข้อมูลที่โปรแกรมรุ่นนี้ไม่รู้จัก ต้องอัปเดตโปรแกรมก่อน',
  barcode_not_confirmed: 'Barcode นี้ยังไม่มีคนยืนยันว่าเป็นของกล่องนี้',
  kind_unknown: 'ยังไม่ระบุว่าเป็นยาหรือสินค้าชนิดใด',
  legal_class_unknown: 'ยังไม่ระบุประเภทยาตามกฎหมาย',
  not_confirmed: 'รอเภสัชกรยืนยัน',
  named_like_drug: 'ชื่อ เลขทะเบียน หรือ Barcode ตรงกับยา ต้องให้เภสัชกรยืนยัน',
}
/** because: of a scan. It lacks what does not stop the scan and is for the gates, which is said all the same. */
export const whyNot = ({ cannotSellBecause }: SaleProduct, because: Place['because'] = []) => [...new Set([...cannotSellBecause, ...because])].map((each) => reasons[each]).join(' · ')

/** Only of what is surely no drug a class is not unknown (features/catalog/words.ts). */
export const isNoDrug = ({ kind, needsPharmacist, namedLikeDrug }: Partial<ProductToSell>) => kind !== 'drug' && kinds.some(([code]) => code === kind) && needsPharmacist === false && namedLikeDrug === false
/** As mayHaveIngredient of the rules (packages/rules/src/gates/kind.ts). */
const mayHaveIngredient = (its: NonNullable<SaleProduct['product']>) => !isNoDrug(its) || its.kind === 'herbal' || (its.kind === 'supplement' ? its.hasIngredient !== false : its.hasIngredient === true)
/** A strength that nobody knows is said of whatever has an ingredient that the rules look at, or may have one. Of anything else it would only be in the way. */
export const nameInSale = (its: Pick<SaleProduct, 'tradeName' | 'strengthText' | 'product'> & { isStandIn?: true }) =>
  // What stands in for another one has the name that was seen, with the strength.
  its.isStandIn || (its.strengthText === null && its.product && !mayHaveIngredient(its.product)) ? its.tradeName : productName(its)

const near: Record<Near, string> = { name: 'ชื่อต่างไปหนึ่งตัวอักษร', strength_differs: 'ความแรงไม่เท่ากัน', strength_unclear: 'ไม่ทราบว่าความแรงเท่ากันหรือไม่', other_layout: 'แปลงจากแป้นอีกภาษา' }
export const nearWords = ({ nearBecause }: Pick<Hit, 'nearBecause'>) => `ไม่ใช่ผลตรง: ${nearBecause.map((each) => near[each]).join(' · ')}`

export const refusals: Record<Refusal, string> = {
  not_the_seller: 'บิลนี้เป็นของคนอื่น',
  no_right: 'แก้สูงกว่าราคาปกติไม่ได้ เพราะคุณไม่มีสิทธิ์แก้ราคา',
  right_unknown: 'แก้สูงกว่าราคาปกติไม่ได้ เพราะไม่ทราบว่าคุณมีสิทธิ์แก้ราคาหรือไม่',
  not_here: 'เครื่องนี้ไม่มีสินค้าหรือหน่วยนี้แล้ว',
  no_such_line: 'บรรทัดนี้ไม่อยู่ในบิลแล้ว',
  quantity_wrong: 'จำนวนต้องเป็นเลขเต็ม 1 ถึง 9,999',
  discount_wrong: 'ราคาหรือส่วนลดนี้ใช้ไม่ได้',
  lots_wrong: 'Lot ที่เลือกไม่ตรงกับจำนวน',
  day_wrong: 'วันบนกล่องใช้ไม่ได้',
  answer_wrong: 'ชื่อหรือคำตอบนี้ใช้ไม่ได้',
  prescription_wrong: 'ใบสั่งยานี้ใช้กับบิลนี้ไม่ได้',
  prescription_not_taken: 'ใส่ใบสั่งยาไม่ได้ เพราะเซิร์ฟเวอร์ยังรับใบสั่งยาไม่ได้ แจ้งผู้ดูแลร้าน',
  changed_again: 'ข้อมูลเปลี่ยนอีกครั้ง',
}

/** What came from a scanner may be as long as a page. */
/** Of what may have been sold under another number. isUnsure: nobody knows that yet. */
export const soldAs = (name: string, isUnsure: boolean) => `${name} ในบิลนี้อาจขายไปแล้ว ${isUnsure ? 'กดรับเงินบิลนี้อีกครั้งเพื่อดูผลก่อน' : 'ดูบิลเดิม แล้วเอาออกก่อน'}`
export const cut = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text)

const cleared: Record<Cleared['what'], string> = { given: 'ราคาหรือส่วนลดของบรรทัด', picked: 'Lot ที่เลือกไว้', newLotExpiresOn: 'วันหมดอายุบนกล่อง', discount: 'ส่วนลดท้ายบิล' }
export const clearedWords = (all: readonly Cleared[]) => `ถูกล้างเพราะตะกร้าเปลี่ยน: ${all.map(({ what }) => cleared[what]).join(' · ')}`

/** What somebody gave, as they gave it. unit: that of the line. came: what it took off the line, which is less when it cannot be shared (POS-02/S43). */
export const howWords = (how: LineDiscount | NonNullable<Cart['discount']>['how'], unit = 'หน่วยเดิม', came: number | null = null) =>
  ('off' in how && came !== null && came !== how.off ? `ลดจริง ${bahtOf(came)} ทั้งบรรทัด ไม่ครบ ${bahtOf(how.off)} เพราะหารไม่ลงตัว` : 'share' in how ? `ลด ${how.share / 100}%` : 'price' in how ? `ราคา ${bahtOf(how.price)} ต่อ 1 ${unit}` : 'off' in how ? `ลด ${bahtOf(how.off)} ทั้งบรรทัด` : `ลด ${bahtOf(how.satang)}`)
/** What came off a line. null: nobody knows. */
export const offOf = (line: { totalSatang: number | null; normal: { totalSatang: number | null } } | undefined) => (typeof line?.totalSatang === 'number' && line.normal.totalSatang !== null ? line.normal.totalSatang - line.totalSatang : null)
/** What a price or a discount was before it went, for whoever gives it again. */
export const wasWords = (all: readonly Cleared[]) => all.flatMap((each) => ((each.what === 'given' || each.what === 'discount') && each.was ? [`เดิม${howWords((each.was as NonNullable<Cart['discount']>).how)}${each.what === 'discount' ? ' ท้ายบิล' : ''}`] : [])).join(' · ')

/** Of a line, or of the whole bill. */
export type Amount = 'price' | 'off' | 'share'
/** What somebody typed there, as the rules take it: satang, or hundredths of a percent. Nothing is guessed. wrong null: nothing was typed. ofBill: all of it can go. */
export function readAmount(typed: string, as: Amount, ofBill = false): { n: number } | { wrong: string | null } {
  if (isLikeBarcode(withDigits(typed))) return { wrong: 'เหมือนเลข Barcode จึงไม่ใช้เป็นตัวเงิน และยังไม่ได้ใส่สินค้านี้ในบิล' }
  const n = satangOf(typed)
  if (n === null) return { wrong: null }
  if (n === undefined) return { wrong: 'ใส่เป็นตัวเลข ทศนิยมไม่เกินสองตำแหน่ง' }
  return n < 1 ? { wrong: 'ต้องมากกว่า 0' } : as === 'share' && n > (ofBill ? 10_000 : 9_999) ? { wrong: ofBill ? 'ร้อยละต้องไม่เกิน 100' : 'ร้อยละต้องน้อยกว่า 100' } : { n }
}

/** How much whoever sells gives alone. */
export function ceilingWords(ceiling: number | 'unlimited' | null | undefined, blocks = false) {
  const then = blocks ? 'ต้องมีคนยืนยันก่อนรับเงิน' : 'จะลงรายการให้เจ้าของดู ถ้าไม่มีคนยืนยัน'
  return ceiling === 'unlimited' ? 'คุณลดได้ไม่จำกัด' : typeof ceiling === 'number' ? `คุณลดเองได้ไม่เกิน ${ceiling / 100}% เกินนั้น${then}` : `${UNKNOWN}ว่าคุณลดเองได้เท่าไร ทุกส่วนลดจึง${then}`
}
/** Under a price or discount that is over that. */
export const askWords = (isStopped: boolean) => (isStopped ? 'ต้องให้เจ้าของหรือเภสัชกรยืนยันก่อนรับเงิน' : 'ขายต่อได้ จะลงรายการให้เจ้าของดู')
/** Why it is for somebody else to approve. */
export const overWords = (ceiling: number | 'unlimited' | null | undefined) => (ceiling === null || ceiling === undefined ? `${UNKNOWN}ว่าคุณลดเองได้เท่าไร` : 'เกินที่คุณลดเองได้')

const whoOpens = (topic: string) => `เจ้าของเปิด "${topic}" ได้ที่ ตั้งค่า > ร้าน เครื่อง และระบบ > เรื่องที่ยังไม่มีคนยืนยัน`
/** Why nobody can lower the price of a line, and who can change that where. isOpen: what the device knows of the shop. */
export function noDiscountWords(because: NoDiscount, { kind }: Partial<ProductToSell>, isOpen: boolean | undefined): [title: string, text: string] {
  if (because === 'infant_formula') return ['นมผงทารกลดราคาไม่ได้', 'ไม่มีใครเปิดให้ลดได้']
  if (because === 'infant_formula_unknown') return ['ลดราคาไม่ได้ เพราะไม่ทราบว่าเป็นนมผงทารกหรือไม่', 'โปรแกรมรุ่นนี้ยังไม่มีที่ให้ระบุ จึงลดไม่ได้ไปก่อน']
  return [
    isOpen === false ? 'ลดราคาไม่ได้ เพราะร้านปิดการลดราคายาไว้' : 'ลดราคาไม่ได้ เพราะไม่ทราบว่าร้านเปิดให้ลดราคายาหรือไม่',
    `${kind === 'drug' ? '' : 'สินค้านี้คิดราคาแบบยา เพราะยังไม่แน่ว่าไม่ใช่ยา · '}${whoOpens('ลดราคายาทีละรายการ')}`,
  ]
}

/** The same of the discount at the end of the bill. */
export const noShareWords = (because: NoDiscount, isOpen: boolean | undefined) => ({
  infant_formula: 'นมผงทารกลดราคาไม่ได้',
  infant_formula_unknown: 'ไม่ทราบว่าเป็นนมผงทารกหรือไม่',
  drug: `ยา หรือสินค้าที่ยังไม่แน่ว่าไม่ใช่ยา ${isOpen === false ? 'ร้านปิดส่วนลดท้ายบิลไว้' : 'ไม่ทราบว่าร้านเปิดส่วนลดท้ายบิลหรือไม่'} · ${whoOpens('ส่วนลดท้ายบิลรวมค่ายา')}`,
})[because]

/** What PricedLine and the line of a bill have in common. */
type Priced = { totalSatang: number; priceSatang: number; per: ShopPrice['minQty']; from: string } | { totalSatang: null }
export const amountOf = (satang: number | null | undefined) => (typeof satang === 'number' ? bahtOf(satang) : UNKNOWN)
export function priceWords(priced: Priced, unit: string) {
  if (priced.totalSatang === null) return `ราคาต่อ${unit}${UNKNOWN}`
  const { priceSatang, per, from } = priced
  return `${bahtOf(priceSatang)} ต่อ${per > 1 ? ` ${per.toLocaleString('en-US')} ` : ''}${unit}${from === 'quantity' ? ' (ราคาตามจำนวน)' : ''}`
}

/** A code that this page does not know says nothing to whoever sells. */
const formName = ({ dosageForm }: Pick<SaleProduct, 'dosageForm'>) => dosageForms.find(([code]) => code === dosageForm)?.[1]
export const formOf = (its: Pick<SaleProduct, 'dosageForm'>) => `รูปแบบยา ${formName(its) ?? UNKNOWN}`
/** Where it is next to the name. */
export const formInShort = (its: Pick<SaleProduct, 'dosageForm'>) => formName(its) ?? `รูปแบบยา${UNKNOWN}`

export type NamedInSale = Pick<SaleProduct, 'id' | 'tradeName' | 'strengthText' | 'dosageForm' | 'product'>
/** Those of which another one has the same name and strength, and another form. */
export function twinsOf(products: readonly NamedInSale[]): ReadonlySet<number> {
  const word = (its: NamedInSale) => nameInSale(its).toLowerCase().replace(/\s+/g, ' ')
  const forms = new Map<string, Set<string | null>>()
  for (const its of products) forms.set(word(its), (forms.get(word(its)) ?? new Set()).add(its.dosageForm))
  return new Set(products.flatMap((its) => (forms.get(word(its))!.size > 1 ? [its.id] : [])))
}

/** What is taken for a line, as it is on the boxes. numbers: lotNos of the cart. base: what it is counted in. */
export function lotWords(lots: Lots, numbers: ReadonlyMap<number, string> | undefined, base: string) {
  const all = lots.map(({ lotId, quantity, expiresOn }) => `Lot ${numbers?.get(lotId) ?? UNKNOWN} หมดอายุ ${formatExpiry(expiresOn)}${lots.length > 1 ? ` (${quantity.toLocaleString('en-US')} ${base})` : ''}`)
  return [...all.slice(0, 2), ...(all.length > 2 ? [`อีก ${all.length - 2} Lot`] : [])].join(' · ')
}

/** In short, at the line. All of it is in the panel before payment. */
export function changeWords(change: Change): string {
  switch (change.what) {
    case 'gone': return 'ไม่มีในเครื่องแล้ว ต้องเอาออกจากบิล'
    case 'price': return change.isUnsure ? `ราคาปกติของบรรทัดเปลี่ยน ตอนนี้ ${amountOf(change.to.totalSatang)}` : `ราคาปกติของบรรทัดเปลี่ยนจาก ${amountOf(change.from.totalSatang)} เป็น ${amountOf(change.to.totalSatang)}`
    case 'unit': return `${change.field === 'name' ? 'ชื่อหน่วย' : 'จำนวนต่อหน่วย'}เปลี่ยนจาก ${change.from} เป็น ${change.to}`
    case 'lots': return change.to.lines ? `Lot ที่จะตัด${UNKNOWN}วันหมดอายุ` : change.to.why === 'short' ? 'ของที่ขายได้น้อยลงกว่าตอนที่ใส่' : 'อ่านข้อมูล Lot ไม่ได้'
    case 'given': return 'มีราคาหรือส่วนลดที่คนอื่นให้ไว้'
    default: return 'ข้อมูลหรือกติกาของสินค้านี้เปลี่ยน'
  }
}
