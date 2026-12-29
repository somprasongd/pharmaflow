import type { Approval, Finding, LotInShop, ShopPrice } from '@pharmaflow/rules'
import { useState } from 'react'
import { GatePanel } from '@/features/sale/gate-panel'
import type { Proven } from '@/local/approval'
import { approveAs, approversOf, toApprove, type Approved } from '@/local/approve'
import { addProduct, newCart, sayInDate, sellAs, setAnswer, setBillDiscount, setPrice, type Around, type Cart, type ProductForSale } from '@/local/cart'
import { acceptChanges, checkCart, type CheckedCart } from '@/local/cart-check'
import { Button } from '@/ui/button'
import { CheckboxField } from '@/ui/form-fields'
import { demoPin, madeUp } from './sale'

// The gates before payment, with a shop that is made up. The page to sell on is not there yet (issue 314).

export const price = (satang: number): ShopPrice => ({ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 })
export const lot = (id: number, productId: number, more: Partial<LotInShop> = {}): LotInShop => ({ id, productId, expiresOn: '2027-01-31', sellable: 100, quarantined: 0, toDestroy: 0, ...more })
export const thing = (id: number, more: Partial<ProductForSale['product']> = {}, satang = 10_000): ProductForSale => ({
  id, cost: { satang: 7_000, baseUnits: 1 },
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false, isForSale: true, ...more },
  units: [{ id: 1, name: 'ชิ้น', factor: 1, retiredAt: null, prices: [price(satang)] }, { id: 2, name: 'กล่อง', factor: 10, retiredAt: null, prices: [price(satang * 9)] }],
})

const names = new Map([[1, 'Demo Gauze (สมมติ)'], [2, 'Demo Drug A (สมมติ)'], [3, 'Demo New Item (สมมติ)'], [4, 'Demo Sunscreen (สมมติ)'], [8, 'Demo Balm (สมมติ)'], [9, 'Demo Patch (สมมติ)']])
export const productName = (id: number) => names.get(id) ?? `สินค้าสมมติ ${id}`
export const staffName = (id: number) => ['', 'ผู้ช่วยสมมติ', 'เจ้าของสมมติ', 'เภสัชกรสมมติ'][id] ?? `คนที่ ${id}`

/** Those that the rules look for, as the central data have them. Every other one here is made up. */
const regulated: Record<number, string> = {
  752: 'Tramadol', 788: 'Warfarin', 221: 'Dextromethorphan', 95: 'Brompheniramine', 155: 'Chlorpheniramine', 203: 'Cyproheptadine', 238: 'Dimenhydrinate', 242: 'Diphenhydramine', 252: 'Doxylamine', 355: 'Hydroxyzine', 605: 'Promethazine', 764: 'Triprolidine',
}
const itsOwn = (id: number) => ({ id, nameEn: regulated[id] ?? `Sample ${id}`, isGroup: false })
/** The data are there, and say nothing. */
const nothingSaid = { ofTopic: () => ({ warnings: [], gaps: [] }), patientTopics: [], ofPatientTopic: () => ({ warnings: [], gaps: [] }) }
/** A product that has an ingredient has one that nothing else has, and there is nothing to say about any of them. */
const drugsOf = (products: Around['products']): NonNullable<Around['drugs']> => ({
  ingredient: itsOwn, ...nothingSaid,
  inProduct: (id) => {
    const has = products.get(id)?.product.hasIngredient
    return { known: has ? 'complete' : has === false ? 'none' : 'unknown', ingredients: has ? [itsOwn(id + 1_000)] : [], isConfirmed: true }
  },
})
/** People: 1 helps, 2 owns the shop and sees costs, 3 is a pharmacist. */
export function shopWith({ goods = [], person = 2, ...more }: Partial<Omit<Around, 'person' | 'products'>> & { goods?: ProductForSale[]; person?: number } = {}): Around {
  const products = new Map([thing(1), thing(2, { kind: 'drug', legalClass: 'dangerous' }), thing(3, { kind: null }), thing(4), ...goods].map((p) => [p.id, p]))
  return {
    products,
    lots: [lot(11, 1), lot(21, 2, { expiresOn: '2026-01-31' }), lot(31, 3), lot(41, 4, { sellable: 2 })], today: '2026-06-15', at: 1_000, needsShift: true, isShiftOpen: true, isOnCredit: false, onDuty: [], posts: [],
    staff: [1, 2, 3].map((id) => ({ id, mayDispense: id === 3, mayExceedDiscount: id > 1 })), drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false, drugs: drugsOf(products),
    person: { id: person, seesCost: person === 2, ceiling: person === 1 ? 0 : 'unlimited', sellerPinAt: null }, ...more,
  }
}
export const cartOf = (around: Around, lines: [product: number, quantity: number][]) => lines.reduce((cart, [id, n]) => addProduct(cart, around, id, 1, n).cart, newCart('demo-bill', around))

/** 5 has all of it, 6 has an ingredient of 5 too, and nobody knows what is in 7. Of the topic, only what is said of 3 was checked. */
const inThem: Record<number, number[]> = { 5: [1, 2, 3], 6: [2] }
const ingredient = (id: number) => ({ id, nameEn: regulated[id] ?? `Demo Ingredient ${id} (สมมติ)`, isGroup: false })
const allergic: Parameters<typeof shopWith>[0] = {
  onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
  goods: [5, 6, 7].map((id) => thing(id, { kind: 'drug', legalClass: 'general', hasIngredient: inThem[id] ? true : null })), lots: [5, 6, 7].map((id) => lot(id, id)),
  codes: { ingredients: new Set([1, 2, 3]), groups: new Set(['demo_topic']), conditions: new Set() },
  drugs: {
    ...nothingSaid, ingredient, inProduct: (id) => ({ known: inThem[id] ? 'complete' : 'unknown', ingredients: (inThem[id] ?? []).map(ingredient), isConfirmed: true }),
    ofTopic: () => ({ warnings: [2, 3].map((id) => ({ warning: { isChecked: id === 3 }, ingredientId: id })), gaps: [] }),
  },
}
/** 5 needs a prescription, 6 has tramadol, and nobody knows all that is in 7. */
export const byLaw: Parameters<typeof shopWith>[0] = {
  goods: [thing(5, { kind: 'drug', legalClass: 'special' }), ...[6, 7].map((id) => thing(id, { kind: 'drug', legalClass: 'dangerous', hasIngredient: true }))], lots: [5, 6, 7].map((id) => lot(id, id)),
  drugs: { ingredient, ...nothingSaid, inProduct: (id) => ({ known: ['none', 'complete', 'partial'][id - 5]!, ingredients: [[], [ingredient(752)], [ingredient(1)]][id - 5]!, isConfirmed: false }) },
}
const drugOf = (dosageForm: string | null, baseUnit: string | null) => ({ kind: 'drug', legalClass: 'dangerous', hasIngredient: true, dosageForm, baseUnit }) as const
/** Gate 26: tablets, a liquid, and one of which nobody knows the form. None is a real product. */
export const limitedGoods: Parameters<typeof shopWith>[0] = {
  goods: [thing(5, drugOf('tablet', 'เม็ด')), thing(6, drugOf('oral_liquid', 'ขวด')), thing(7, drugOf(null, null))], lots: [5, 6, 7].map((id) => lot(id, id)),
  drugs: { ingredient, ...nothingSaid, inProduct: (id) => ({ known: 'complete', ingredients: [ingredient(id === 6 ? 155 : 221)], isConfirmed: true }) },
}
const answer = (cart: Cart, around: Around) => setAnswer(cart, around, 'allergies', { is: 'yes', these: [{ ingredientId: 1 }, { group: 'demo_topic' }, { text: 'ยาสมมติที่จำชื่อไม่ได้' }] }).cart

/** Nobody knows whether these have an ingredient, so they have to be looked at. */
const inHand = { goods: [8, 9].map((id) => thing(id, { hasIngredient: null })), lots: [81, 91].map((id) => lot(id, Math.floor(id / 10), { expiresOn: '2026-01-31' })) }
const inHandHeld = { ...inHand, lots: [...inHand.lots, lot(92, 9, { sellable: 0, quarantined: 4 })] }
const dearer = [thing(1, {}, 12_000), thing(4, { isForSale: false })]
const cases: [title: string, lines: [number, number][], before: Partial<Around>, now: Parameters<typeof shopWith>[0], act?: (cart: Cart, before: Around) => Cart][] = [
  ['ด่าน: ติดหลายข้อ', [[1, 1], [2, 3], [3, 1], [4, 5]], {}, { isShiftOpen: false }],
  ['ด่าน: ของในมือยังไม่หมดอายุ', [[8, 2], [9, 3]], shopWith(inHand), inHand],
  ['ด่าน: ของในมือ และมี Lot ที่กัก', [[8, 2], [9, 3]], shopWith(inHandHeld), inHandHeld],
  ['ด่าน: ไม่พบคำเตือน', [[1, 1]], {}, {}],
  ['ด่าน: แพ้ยาและยาซ้ำ', [[5, 1], [6, 1], [7, 1]], shopWith(allergic), allergic, answer],
  ['ด่าน: คำเตือนที่ต้องรับทราบ', [[5, 1], [6, 1], [7, 1]], shopWith(allergic), allergic],
  ['ด่าน: ใบสั่งยาและทรามาดอล', [[5, 1], [6, 1], [7, 1]], shopWith(byLaw), byLaw],
  ['ด่าน: ยาที่จำกัดจำนวน', [[5, 21], [6, 1], [7, 1]], shopWith(limitedGoods), limitedGoods],
  ['ด่าน: ข้อมูลเปลี่ยนระหว่างขาย', [[1, 2], [4, 1]], {}, { goods: dearer }],
  ['ด่าน: ขายต่อจากคนก่อนที่ให้ส่วนลด', [[1, 2], [4, 1]], {}, {}, (cart, before) => setBillDiscount(setPrice(cart, before, 1, { price: 9_000 }).cart, before, { share: 500 }).cart],
  ['ด่าน: คิดยอดไม่ได้ และหน่วยหาย', [[1, 1], [2, 1]], {}, { goods: [{ ...thing(1, { kind: 'food' }), units: [thing(1).units[1]!] }, thing(2, { kind: 'drug' })] }, (cart, before) => setPrice(cart, before, 2, { price: 5_000 }).cart],
]

/** As after a PIN that nobody gave. Whatever is approved then has a proof. */
export const approveMadeUp = (cart: Cart, around: Around, staffId: number, shown: CheckedCart, approvals: readonly Approval[] = [], reason = '', proof = madeUp(toApprove(cart, around, staffId, shown, approvals))) =>
  approveAs(cart, around, staffId, shown, proof, approvals, reason) as Approved & { approval: Proven | null }

const isBuilt = (f: Finding) => f.because !== 'not_built'
/** The day that every gate has its rules (not-built.ts): until then no bill with a drug can be paid, and nobody sees the button for a warning. */
function asBuilt(its: CheckedCart): CheckedCart {
  const stops = its.stops.filter(isBuilt)
  return { ...its, checked: { ...its.checked, findings: its.checked.findings.filter(isBuilt) }, stops, mayPay: its.isSeller && !stops.length && !its.changes.length && !its.raised.length }
}

export function SaleGates() {
  const [open, setOpen] = useState<{ cart: Cart; around: Around; approvals?: Proven[] }>()
  const [isHelper, setIsHelper] = useState(false)
  const [isBusyShop, setIsBusyShop] = useState(false)
  const [isAsBuilt, setIsAsBuilt] = useState(false)
  const [hasReasons, setHasReasons] = useState(false)
  const result = open && checkCart(open.cart, open.around, open.approvals)
  function show([, lines, before, now, act]: (typeof cases)[number]) {
    const person = isHelper ? 1 : 2
    const around = shopWith({ ...now, person })
    const was = { ...shopWith({ person: act ? 3 : person }), ...before }
    const cart = cartOf(was, lines)
    setOpen({ cart: act ? sellAs(act(cart, was), around) : cart, around })
    // Another till sells everything there is, while somebody reads.
    if (isBusyShop) setTimeout(() => setOpen((its) => its && { ...its, around: { ...its.around, lots: [] } }), 3000)
  }
  return (
    <section>
      {cases.map((each) => <Button key={each[0]} variant="outline" onClick={() => show(each)}>{each[0]}</Button>)}
      <CheckboxField label="ด่าน: เป็นผู้ช่วยที่ไม่เห็นทุน" checked={isHelper} onChange={setIsHelper} />
      <CheckboxField label="ด่าน: เครื่องอื่นขายของหมดหลังเปิด 3 วินาที" checked={isBusyShop} onChange={setIsBusyShop} />
      <CheckboxField label="ด่าน: สมมติว่าทุกด่านมีกติกาแล้ว" checked={isAsBuilt} onChange={setIsAsBuilt} />
      <CheckboxField label="ด่าน: มีเหตุผลสำเร็จรูป (สมมติ)" checked={hasReasons} onChange={setHasReasons} />
      {open && result && (
        <GatePanel
          person={open.around.person.id} result={isAsBuilt ? asBuilt(result) : result} approvers={isAsBuilt ? [] : approversOf(open.cart, open.around, result, open.approvals)} checkPin={(id, pin, shown, signal) => demoPin(id, pin, toApprove(open.cart, open.around, id, shown, open.approvals), signal)} {...(hasReasons && { reasons: ['เหตุผลสมมติ ก', 'เหตุผลสมมติ ข'] })} productName={productName} staffName={staffName}
          onAccept={(shown) => {
            const { cart, refused } = acceptChanges(open.cart, open.around, shown)
            setOpen({ ...open, cart })
            return refused
          }}
          onApprove={(staffId, shown, reason, proof) => {
            const did = approveAs(open.cart, open.around, staffId, shown, proof, open.approvals, reason)
            setOpen({ ...open, around: did.goesOnDuty ? { ...open.around, onDuty: [staffId] } : open.around, approvals: [...(open.approvals ?? []), ...(did.approval?.proof ? [did.approval] : [])] })
            return did
          }}
          onInDate={(shown, pays) => {
            setOpen(pays ? undefined : { ...open, cart: sayInDate(open.cart, open.around, shown.inHand).cart })
            return true
          }}
          onPay={() => setOpen(undefined)} onClose={() => setOpen(undefined)}
        />
      )}
    </section>
  )
}
