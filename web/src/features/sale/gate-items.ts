import { coverageOf, isOfCoverage, isToSee, takesWarfarin, warfarinIn, type BillLine, type Finding, type PricedLine, type ProductToSell, type SaleFacts, type TakenLots } from '@pharmaflow/rules'
import { isObject, isWhole, unitOf, type Cart, type Given, type LineDiscount, type topicNames } from '@/local/cart'
import type { Change, CheckedCart } from '@/local/cart-check'
import { isIn, openOf } from '@/local/approve'
import { formatDate, formatExpiry } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { dosageForms, kinds, legalClasses } from '@/ui/product-words'
import { UNKNOWN } from '@/ui/unknown'
import { gapWords, interactionWords, lacksWords, limitWords, nextOfHeld, nextOfOther, notCoveredTitle, patientGapsTitle, patientWords, reasons, topics, topicsAsked, takenWords, warfarinWords, wordsOf, type Cause, type Group } from './gate-words'
import { howWords, isNoDrug, offOf } from './sale-words'

/** One thing that the panel says. count: how many gates it stands for. finding: what it is about, when a gate found it. behind: what tells which drug
 *  somebody takes, so it is only shown when somebody asks for it. foldedAs: the one line of what is folded by itself. */
export interface Item { group: Group; title: string; lines: string[]; next: string; who: string; count: number; finding?: Finding; behind?: string[]; foldedAs?: string }
export interface Names { productName: (id: number) => string; staffName: (id: number) => string }

const missing = (of: TakenLots | null, line?: number) => (of && !of.lines && of.why === 'short' ? of.short.reduce((n, s) => n + (line === undefined || s.line === line ? s.missing : 0), 0) : 0)
const fromTo = (title: string, from: string, to: string): Item => ({ group: 'changed', title, lines: [`เดิม ${from} · ตอนนี้ ${to}`], next: '', who: '', count: 1 })
const isUnbuilt = (f: Finding) => f.because === 'not_built'
/** Of these a pharmacist has to say something, and there is no place for it yet. The others have no rules at all. */
export const hasNoPlace = (f: Finding) => isUnbuilt(f) && f.gate === 24
/** That the person takes warfarin, and what has to be asked then (gates/warfarin.ts in the rules). */
export const isOfTaker = (f: Finding) => f.because.startsWith('warfarin_')
const unknownTaken = 'เครื่องนี้ไม่รู้ว่ายาที่กินอยู่เป็นยาตัวใด ต่อเน็ตเพื่อรับข้อมูลยา หรือถามและใส่ใหม่'
/** Why not all about the person was checked. All of them are one thing to know, whatever the reasons. */
export const isPatientGap = (f: Finding) => f.outcome === 'unknown' && f.because.startsWith('patient_') && !f.ask
/** override 0: an amount off that takes all of the line (overrideOf in cart.ts). A lower price of what has no price at all: the normal price is no way on. */
const causeOf = (line: BillLine, override: number | null): Cause => (line.normal.totalSatang !== null && override === 0 ? 'off_too_large' : line.normal.totalSatang === null ? (line.normal.why === 'no_price' ? 'no_price' : 'line_unreadable') : line.totalSatang === null && line.why === 'no_discount' ? line.because : 'line_unreadable')
/** Never what somebody answered, as others see this screen too, but for an allergy in words: nobody else can tell what it is (saidIn). An ingredient is named only when the bill alone says it. */
export const gapsIn = ({ gaps = [] }: Pick<Finding, 'gaps'>) => (Object.keys(gapWords) as (keyof typeof gapWords)[]).flatMap((why) => {
  const its = gaps.filter((g) => g.why === why)
  return its.length ? [`${gapWords[why]}: ${its.map(({ topic }) => topicsAsked[topic]).join(' · ')}`] : []
})
/** Of an allergy that matches nothing (docs/adr/0040-block-warn-or-review-later.md). */
const saidIn = ({ said = [] }: Finding) => [...said.filter((words) => words !== null).map((words) => `ลูกค้าบอกว่า: ${words}`), ...(said.includes(null) ? ['มีคำตอบที่เครื่องนี้ไม่รู้จักหรืออ่านไม่ได้ ถามชื่อยาที่แพ้อีกครั้ง'] : [])]
const together = (f: Finding) => `${f.outcome} ${f.by} ${hasNoPlace(f)} ${f.lines.join()}`

/** How much of the drugs could be checked. null: there is none, or nobody can read the bill. */
export function coverageIn({ bill, facts, checked }: CheckedCart) {
  const its = checked.priced ? coverageOf(bill, facts) : null
  // Another gate may have found something of the bill, and nobody would know which of the two lines to believe.
  return its && { ...its, isNoneFound: its.isNoneFound && checked.findings.every((f) => f.outcome === 'unknown' && !isUnbuilt(f)) }
}
/** Without what the line about that says (gate-coverage.tsx), so that nothing is told twice (test/scenarios/SAF-04.md, S10). */
export const withoutCoverage = (result: CheckedCart): CheckedCart => ({ ...result, checked: { ...result.checked, findings: result.checked.findings.filter((f) => !isOfCoverage(f, result.bill)) } })

/** Nobody has to press anything for it, so it may be folded. What stops the bill never is. */
export const isLight = ({ stops }: CheckedCart, { group, finding }: Item) => (group === 'warning' || group === 'unknown') && !(finding && (isToSee(finding) || isIn(stops, finding)))

const groupNames: Record<Group, string> = { blocked: 'กั้น', changed: 'ข้อมูลเปลี่ยน', waits: 'รอคนอนุญาต', unknown: 'ตรวจไม่ได้', warning: 'เตือน' }
/** In the order in which they matter. */
export const byGroup = (items: readonly Item[]) => (Object.keys(groupNames) as Group[]).flatMap((group) => {
  const all = items.filter((item) => item.group === group)
  return all.length ? [{ group, title: groupNames[group], all, count: all.reduce((n, { count }) => n + count, 0) }] : []
})
export const countsOf = (items: readonly Item[]) => byGroup(items).map(({ title, count }) => `${title} ${count}`).join(' · ')

/** What the discounts of a bill come to, for who confirms them. Of prices alone: who sells may not know a cost, and sees this screen. */
export function discountsOf({ cart, checked: { priced } }: CheckedCart, productName: Names['productName']): string[] {
  if (!priced) return []
  const share = priced.lines.reduce((n, l) => n + (l.shareSatang ?? 0), 0)
  const ofLines = priced.lines.flatMap(({ normal, totalSatang }, i) => {
    const [from, line] = [normal.totalSatang, cart.lines[i]]
    if (!line || (from === null ? !line.given : totalSatang === null || totalSatang >= from)) return []
    return [`${productName(line.productId)} ${line.quantity.toLocaleString('en-US')} ${unitNameIn(cart, line.productId, line.unitId)}: ลด ${from === null || totalSatang === null ? UNKNOWN : `${bahtOf(from - totalSatang)} จาก ${bahtOf(from)}`}`]
  })
  return [...ofLines, ...(share ? [`ส่วนลดท้ายบิล ${bahtOf(share)}`] : []), `เหลือยอด ${priced.totalSatang === null ? UNKNOWN : bahtOf(priced.totalSatang)}`]
}

export const unitNameIn = (cart: Cart, productId: number, unitId: number) => cart.seen.find((s) => s.productId === productId && unitOf(s, { unitId }))?.units.find((u) => u.id === unitId)?.name ?? `หน่วย${UNKNOWN}`

/** What one press says of the goods in hand: each product, and all that the bill has of it. */
export const inHandOf = ({ cart, inHand }: CheckedCart, productName: Names['productName']) => inHand.map(({ productId }) =>
  `${productName(productId)} ${cart.lines.filter((l) => l.productId === productId).map((l) => `${l.quantity.toLocaleString('en-US')} ${unitNameIn(cart, productId, l.unitId)}`).join(' และ ')}`)

/** What may not be sold of those, to compare with the number on the box. isSome: only what is beyond those that may be, as both have the same number. */
export const heldLotsOf = ({ cart, heldLots }: CheckedCart, productName: Names['productName'], isSome: boolean) => heldLots.filter(({ sellable }) => sellable > 0 === isSome).map(({ productId, lotNo, expiresOn, sellable }) =>
  `${productName(productId)} · Lot ${lotNo} · หมดอายุ ${formatDate(expiresOn)}${isSome ? ` · ในระบบขายได้ ${sellable.toLocaleString('en-US')} ${smallestIn(cart, productId)}` : ''}`)
const smallestIn = (cart: Cart, productId: number) => cart.seen.find((s) => s.productId === productId)?.units.find((u) => u.factor === 1)?.name ?? 'หน่วยเล็กสุด'

/** What this device cannot know of any bill yet, so nobody who sells can do anything about it: whether a round is open, and costs while it has none
 *  (the server checks those). It is told again as soon as the device knows. Only these two: what nobody could check of a drug is always told. */
const isIdle = ({ because, outcome }: Finding, knowsCosts: boolean) => outcome === 'unknown' && (because === 'shift_unknown' || (because === 'cost_unknown' && !knowsCosts))

/** Everything that checkCart found and somebody can do something about, in one list. The rules decided it all: this only finds words. */
export function itemsOf({ cart, bill, facts, checked: { findings: everything, priced, taken }, stops, listed, changes, raised, wrongLots, isSeller, inHand, knowsCosts, takesPrescriptions }: CheckedCart, { productName, staffName }: Names): Item[] {
  const findings = everything.filter((f) => !isIdle(f, knowsCosts))
  const unitName = (productId: number, unitId: number) => unitNameIn(cart, productId, unitId)
  const smallest = (productId: number) => smallestIn(cart, productId)
  const nameOfKey = (key: number | null) => productName(cart.lines.find((l) => l.key === key)!.productId)

  function lineOf(i: number, isShort: boolean) {
    const line = cart.lines[i]
    if (!line) return `รายการที่ ${i + 1}`
    const lacks = isShort ? missing(taken, i) : 0
    return `${productName(line.productId)} ${line.quantity.toLocaleString('en-US')} ${unitName(line.productId, line.unitId)}${lacks ? ` · ขาด ${lacks.toLocaleString('en-US')} ${smallest(line.productId)}` : ''}`
  }
  const isOpen = (f: Finding) => openOf({ stops, listed }).some((s) => JSON.stringify(s) === JSON.stringify(f))
  // Gates without rules yet that are about the same lines are said together, or nobody would read the others.
  const unbuilt = findings.filter(isUnbuilt)
  const ofPatient = findings.filter(isPatientGap)
  const sorts = [...new Set(unbuilt.map(together))].map((sort) => unbuilt.filter((f) => together(f) === sort))
  /** The rules say why there is no amount, for each line. */
  function causesOf(f: Finding): { cause?: Cause; lines: number[]; more?: string; next?: string }[] {
    const { gate, because, lines } = f
    if (because === 'wrong_input') return [{ cause: gate !== null ? 'day_or_lots_unreadable' : cart.lines.length ? 'bill_unreadable' : 'empty', lines }]
    if (isUnbuilt(f) && gate === 13) return [{ cause: 'on_credit', lines }]
    if (because === 'no_prescription' && !takesPrescriptions) return [{ cause: 'old_server', lines }]
    if (because === 'no_prescription' && cart.prescription) return [{ cause: 'not_covered', lines }]
    if (hasNoPlace(f)) return [{ cause: 'no_place', lines }]
    if (gate === 12 && f.outcome === 'blocked' && because.startsWith('short_some_')) {
      if (!isSeller) return [{ lines, next: nextOfOther }]
      const [may, not] = [true, false].map((is) => lines.filter((i) => inHand.some((its) => its.productId === cart.lines[i]!.productId) === is))
      return [{ lines: may! }, { lines: not!, next: nextOfHeld }].filter((its) => its.lines.length)
    }
    if (because !== 'no_total' || !priced || priced.totalSatang !== null) return [{ lines }]
    if (priced.why === 'discount_too_large') return [priced.mostSatang ? { cause: 'too_large', lines, more: `ลดได้มากสุด ${bahtOf(priced.mostSatang)}` } : { cause: 'nothing_to_lower', lines }]
    if (priced.why === 'wrong_input') return [{ cause: priced.lines.length ? 'total_too_large' : 'ceiling_unreadable', lines }]
    const causes = lines.map((i) => causeOf(priced.lines[i]!, bill.lines[i]!.overrideSatang))
    return [...new Set(causes)].map((cause) => ({ cause, lines: lines.filter((_, n) => causes[n] === cause) }))
  }
  const patientGaps = ofPatient.slice(0, 1).map((f) => [{ ...f, lines: [...new Set(ofPatient.flatMap(({ lines }) => lines))].toSorted((a, b) => a - b) }])
  const found = [...findings.filter((f) => !isUnbuilt(f) && !isPatientGap(f)).map((f) => [f]), ...patientGaps, ...sorts].flatMap((all) => causesOf(all[0]!).map(({ cause, lines, more, next }): Item => {
    const f = all[0]!
    const about = isUnbuilt(f) ? [`เรื่องที่ตรวจไม่ได้: ${all.map(({ gate }) => topics[gate!] ?? `ด่าน ${gate}`).join(' · ')}`] : []
    const its = f.interaction ? interactionWords(f.interaction) : f.patient && patientWords(f.patient, f.because !== 'patient_fertile')
    const warfarin = isOfTaker(f) ? takesWarfarin(bill, facts) : null
    const behind = its?.behind ?? (warfarin ? warfarinWords(warfarinIn(bill.answers), warfarin === 'yes') : f.because === 'duplicate_with_medicine' && f.ingredient ? [takenWords([f.ingredient])] : [])
    const title = f.ask ? { title: `ควรถาม: ${f.ask.map((topic) => topicsAsked[topic]).join(' · ')} เพราะยาในบิลมีคำเตือนเรื่องนี้` } : isPatientGap(f) ? { title: patientGapsTitle } : {}
    return { ...wordsOf(f, isOpen(f), cause), ...title, ...(next && { next }), ...(behind.length && { behind }), ...(f.because === 'interaction_not_covered' && { foldedAs: notCoveredTitle(f.notCovered ?? []) }), lines: [...(lines.length ? lines.map((i) => lineOf(i, f.gate === 11 || f.gate === 12)) : ['ทั้งบิล']), ...(more ? [more] : []), ...(warfarin === 'unknown' ? [unknownTaken] : []), ...gapsIn(f), ...saidIn(f), ...(f.limit ? limitWords(f.limit) : []), ...(f.lacks ? [lacksWords(f.lacks)] : []), ...(its?.lines ?? []), ...(isPatientGap(f) ? ofPatient.map(({ because }) => reasons[because]?.[0] ?? because) : []), ...(f.notCovered ?? []).map((words) => `เอกสารบอกว่า: ${words}`), ...(f.because === 'duplicate_in_bill' && f.ingredient ? [`ตัวยา: ${f.ingredient.name}`] : []), ...(f.isChecked === false ? ['ข้อมูลที่ใช้ตรวจข้อนี้ยังไม่ตรวจ ให้ตรวจสอบก่อน'] : []), ...about], count: all.length, finding: f }
  }))

  const lotsText = (its: TakenLots, productId: number) => (its.lines ? (its.lines.flat().some((l) => l.expiresOn === null) ? 'พอ แต่ไม่ทราบวันหมดอายุ' : 'พอ') : its.why === 'short' ? `ขาด ${missing(its).toLocaleString('en-US')} ${smallest(productId)}` : 'อ่านข้อมูล Lot ไม่ได้')
  function givenOf({ how }: Given<LineDiscount | { satang: number }>, i: number) {
    const [its, line] = [priced?.lines[i], cart.lines[i]]
    const words = howWords(how, line && unitName(line.productId, line.unitId), offOf(its))
    if (line) return [`รายการที่ ${i + 1}: ${lineOf(i, false)}`, `${words}${its ? ` · ปกติ ${amountOf(its.normal)} · บิลนี้ ${its.totalSatang === null ? 'คิดยอดไม่ได้' : bahtOf(its.totalSatang)}` : ''}`]
    return [`${words}${priced && priced.totalSatang !== null ? ` · เป็นเงิน ${bahtOf(priced.lines.reduce((n, l) => n + (l.shareSatang ?? 0), 0))}` : ''}`]
  }
  /** What was seen, or what there is now. */
  const productAt = (productId: number, at: 'from' | 'to') => Object.assign({}, cart.seen.find((s) => s.productId === productId)?.product, at === 'to' && Object.fromEntries(changes.flatMap((c) => (c.what === 'product' && c.productId === productId ? [[c.field, c.to]] : [])))) as Partial<ProductToSell>
  const changed = changes.map((c): Item => {
    switch (c.what) {
      case 'gone': return { group: 'blocked', title: 'ไม่มีสินค้าหรือหน่วยนี้ในเครื่องแล้ว', lines: [`${productName(c.productId)} · ${unitName(c.productId, c.unitId)}`], next: 'เอาบรรทัดนี้ออกจากบิล', who: 'คนขายทำได้', count: 1 }
      case 'product': return fromTo(`${productName(c.productId)}: ${Object.hasOwn(fieldNames, c.field) ? fieldNames[c.field as Field] : c.field}`, valueOf(c.field, c.from, productAt(c.productId, 'from')), valueOf(c.field, c.to, productAt(c.productId, 'to')))
      case 'unit': return fromTo(`${productName(c.productId)}: ${c.field === 'name' ? 'ชื่อหน่วย' : `จำนวนใน 1 ${unitName(c.productId, c.unitId)}`}`, `${c.from}`, `${c.to}`)
      case 'price': return { ...fromTo(`${productName(c.productId)}: ราคาปกติของบรรทัดนี้`, amountOf(c.from), amountOf(c.to)), ...(c.isUnsure && { lines: [`ตอนนี้ ${amountOf(c.to)}`] }) }
      case 'lots': return fromTo(`${productName(c.productId)}: ของที่มี`, lotsText(c.from, c.productId), lotsText(c.to, c.productId))
      case 'given': {
        const i = cart.lines.findIndex((l) => l.key === c.key)
        return { ...fromTo(c.key === null ? 'ส่วนลดท้ายบิล' : `${nameOfKey(c.key)}: ราคาหรือส่วนลดที่ให้ไว้`, '', ''), lines: [`${staffName(c.by)} เป็นคนให้`, ...givenOf((cart.lines[i]?.given ?? cart.discount)!, i)] }
      }
      default: return { ...fromTo(`ข้อมูลที่หน้านี้ยังไม่มีคำอธิบาย (${(c as Change).what})`, '', ''), lines: [] }
    }
  }).map((item, i): Item => {
    // acceptChanges leaves a product as it is while one of its units is gone.
    const c = changes[i]!
    const waits = c.what === 'product' && changes.some((g) => g.what === 'gone' && g.productId === c.productId)
    return waits ? { ...item, group: 'blocked', next: 'เอาบรรทัดที่ไม่มีหน่วยนี้แล้วออกจากบิลก่อน', who: 'คนขายทำได้' } : item
  })

  const own: Item[] = [
    ...(isSeller ? [] : [{ group: 'blocked' as const, title: 'บิลนี้อยู่ในชื่อคนขายคนอื่น', lines: [staffName(cart.sellerId)], next: 'รับช่วงบิลก่อน จึงแก้ตะกร้าและรับเงินได้', who: 'คนที่ใช้เครื่องนี้ทำได้', count: 1 }]),
    ...raised.map((key): Item => {
      const line = priced?.lines[cart.lines.findIndex((l) => l.key === key)]
      return { group: 'blocked', title: 'แก้ราคาสูงกว่าราคาปกติ', lines: [nameOfKey(key), ...(line ? [`ปกติ ${amountOf(line.normal)} · บิลนี้ ${amountOf(line)}`] : [])], next: 'ใช้ราคาปกติ หรือให้คนที่มีสิทธิ์แก้ราคารับช่วงบิล', who: 'คนขายใช้ราคาปกติได้เอง', count: 1 }
    }),
  ]
  const wrong: Item[] = wrongLots.length ? [{
    group: 'unknown', title: 'ข้อมูลของ Lot ในเครื่องผิด จึงไม่นับเป็นของที่มี', next: 'ให้คนที่ดูแล Stock แก้ข้อมูล Lot', who: '', count: wrongLots.length,
    // They are wrong, so nothing in them can be relied on.
    lines: wrongLots.map((lot: unknown) => {
      const { id, productId, expiresOn } = isObject(lot) ? lot : {}
      return `Lot เลขที่ในระบบ ${isWhole(id, 1) ? id : UNKNOWN} · ${isWhole(productId, 1) ? productName(productId) : 'ไม่ทราบว่าเป็นของสินค้าใด'} · หมดอายุ ${formatExpiry(typeof expiresOn === 'string' ? expiresOn : null)}`
    }),
  }] : []
  return [...own, ...found, ...changed, ...wrong]
}

const amountOf = ({ totalSatang }: Pick<PricedLine, 'totalSatang'>) => (totalSatang === null ? `${UNKNOWN}ราคา` : bahtOf(totalSatang))

type Field = keyof ProductToSell | keyof Pick<SaleFacts, (typeof topicNames)[number]>
const fieldNames: Record<Field, string> = {
  kind: 'ชนิดสินค้า', legalClass: 'ประเภทตามกฎหมาย', isForSale: 'ร้านเปิดขาย', needsPharmacist: 'รอเภสัชกรตรวจ', namedLikeDrug: 'ชื่อ เลขทะเบียน หรือ Barcode ตรงกับฐานยา',
  isInfantFormula: 'เป็นนมผงทารก', hasIngredient: 'มีตัวยา', dosageForm: 'รูปแบบยา', baseUnit: 'หน่วยฐาน', bottleMl: 'มิลลิลิตรต่อขวด', drugBulkPrice: 'ร้านเปิดราคาซื้อมากของยา', drugItemDiscount: 'ร้านเปิดส่วนลดรายการของยา', drugBillDiscount: 'ร้านเปิดส่วนลดท้ายบิลของยา',
}
function valueOf(field: string, value: unknown, product: Partial<ProductToSell>) {
  if (typeof value === 'boolean') return value ? 'ใช่' : 'ไม่ใช่'
  if (typeof value === 'number') return value.toLocaleString('en-US')
  if (typeof value !== 'string') return field === 'legalClass' && isNoDrug(product) ? 'ไม่ระบุ' : UNKNOWN
  return [...(field === 'legalClass' ? legalClasses : field === 'dosageForm' ? dosageForms : field === 'kind' ? kinds : [])].find(([code]) => code === value)?.[1] ?? value
}
