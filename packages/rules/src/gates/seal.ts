// What a bill was when somebody approved it, and whether that still holds for the bill as it is now (docs/adr/0040-block-warn-or-review-later.md
// rows 9 and 10, docs/design/02-flows-rules.md section 1). It does not prove who approved: it has no secret, so whoever controls the browser
// can write one. The PIN and the check on the server do that (issue 41).
import { contentsOf, readable } from '../checks/drug-facts'
import { isText } from '../history/answers'
import { unmatchedOnFile } from '../history/on-file'
import type { TakenLots } from '../lots/take-lots'
import { isObject, isWhole } from '../price/line-price'
import type { PricedBill } from '../price/bill-discount'
import { written } from '../written'
import { levelOf } from './interactions'
import { isDrugOrHerbal } from './kind'
import { prescriptionOf } from './prescription'
import type { Finding, ProductToSell, SaleBill, SaleFacts, SaleLine } from './sale'

/** It has names and answers about health in it, so it stays in memory: never in a log, on the device or in what is sent. */
export interface Seal {
  /** All of the bill, also fields that these rules do not know, and what the gates said. The same only for the same bill. */
  whole: string
  /** What it costs and which discounts it has. */
  money: string
  /** The discounts that somebody has to approve. More of them come with a lower ceiling, at the same price. */
  asked: string[]
  /** The fields that these rules do not know, of the bill and of each line. */
  strange: string
  /** What the approval of drugs needs to be just as it was, and that has no name of its own here. */
  rest: string
  answers: string
  isForAnother: string
  /** null: there was no name, so one may still come. */
  receiver: string | null
  buyer: string | null
  /** Which files were chosen. Missing: none. */
  customers?: string
  /** Its own seal. Missing: there was none. */
  prescription?: string
  /** As in OfPrescription. Another number, and the approval is lost, also when there was no name yet (POS-07/S191). */
  renamed?: number
  /** How many of the base unit there are of each drug, over all lines that say the same of it. Also of what may have an ingredient. What the prescription is for counts apart. */
  drugs: Record<string, number>
  /** What the gates said about drugs, each with the product. Of two drugs together it is a SeenPair. */
  warnings: string[]
}

/** What somebody saw of two drugs together, or of a drug and who takes it, in numbers and codes alone. strength: only told, to be seen, or it stopped the bill.
 *  words: a digest of all that the data say of it, to know other words from the same. */
export interface SeenPair { ids: string; code: string; severity: string; because: string; words: string; strength: number; isChecked: boolean; from: readonly string[]; products: readonly number[] }
/** FNV-1a in 64 bits. It finds words that changed, and proves nothing to anybody who wants to hide a change. */
function digestOf(words: unknown): string {
  let digest = 0xcbf29ce484222325n
  for (const char of String(written(words))) digest = BigInt.asUintN(64, (digest ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n)
  return digest.toString(36)
}
/** products: of its lines. A warning about the person is one too, from each ingredient that it is about. null: it is neither. */
export function pairOf({ interaction, patient, because, outcome, by, isChecked }: Finding, products: readonly number[]): SeenPair | null {
  const its = interaction ?? patient
  if (!its) return null
  const [ids, from] = interaction ? [[interaction.inBill.id, interaction.other.id].toSorted((a, b) => a - b).join(), interaction.from] : [its.code, patient!.ingredients.map(({ id }) => `${id}`)]
  const words = digestOf(interaction ? [interaction.effect, interaction.management, interaction.applies] : [patient!.topic, patient!.message, patient!.advice, patient!.ages, patient!.trimesters])
  return { ids, code: its.code, severity: its.severity, because, words, strength: outcome === 'blocked' ? 2 : by === null ? 0 : 1, isChecked: isChecked === true, from, products }
}
/** Everything else there is a list in writing. */
const pairIn = (warning: string) => (warning.startsWith('{') ? (JSON.parse(warning) as SeenPair) : null)
/** Whether nothing of a pair got worse, as when something goes out of the bill. Another rule of the same level counts as worse, and so do other words of the same rule: nobody read what it says. */
export const isNoWorse = (was: SeenPair, now: SeenPair) =>
  now.ids === was.ids && now.strength <= was.strength && (!was.isChecked || now.isChecked)
  && (levelOf(now.severity) < levelOf(was.severity) || (now.code === was.code && now.severity === was.severity && now.because === was.because))
  && (now.code !== was.code || now.words === was.words) && now.from.every((each) => was.from.includes(each)) && now.products.every((id) => was.products.includes(id))

/** Why an approval does not hold any more. more: of a drug that was there. ceiling: a discount that nobody had to approve then. prescription: another one, or for other drugs. other: a field that these rules do not know, or another bill. */
export type Lost = 'price' | 'ceiling' | 'drug' | 'more' | 'warning' | 'answers' | 'who' | 'prescription' | 'other'

// A field that is in none of these lists has to be as it was, or the approval is lost. Whoever adds one to a bill decides here. Another file is another
// person, as with a name (who). What a file says counts by the warnings that it brings: more of them and the approval is lost, and a later day alone is no news.
const ofBill = ['lines', 'sellerId', 'receiver', 'buyer', 'isForAnother', 'answers', 'customer', 'buyerCustomer', 'onFile', 'inDate', 'prescription', 'isMember', 'discount', 'discountBy'] satisfies (keyof SaleBill)[]
const ofLine = ['productId', 'unitId', 'product', 'quantity', 'baseUnits', 'prices', 'unitRetiredAt', 'cost', 'picked', 'newLotExpiresOn', 'overrideSatang', 'givenBy', 'isPrescribed'] satisfies (keyof SaleLine)[]
const ofProduct = ['kind', 'needsPharmacist', 'namedLikeDrug', 'isInfantFormula', 'legalClass', 'hasIngredient', 'isForSale', 'dosageForm', 'baseUnit', 'bottleMl'] satisfies (keyof ProductToSell)[]
/** Facts around a line that nobody chose. What follows from the prices is in the answer. A cost would be told to all. */
const notOfTheBill = ['prices', 'unitRetiredAt', 'cost']
/** Gates that say nothing about drugs, but for 4, which is what an approval is for. They look at the bill again by themselves. What 10 says hangs on the prescription alone, which has a seal. */
const notOfDrugs = [null, 1, 4, 10, 11, 12, 13, 14, 15]

const nameOf = (name: string | null) => (isText(name) ? name : null)
const without = (x: object, fields: readonly string[]) => Object.fromEntries(Object.entries(x).filter(([field]) => !fields.includes(field)))

/** The bill in writing. null: something in it cannot be written. */
export function wholeOf(bill: SaleBill, priced: PricedBill, taken: TakenLots, findings: readonly Finding[]): string | null {
  // Gate 14 is not the same for everybody who looks at the bill.
  return written([{ ...bill, lines: bill.lines.map((line) => without(line, notOfTheBill)) }, priced, taken, findings.filter((f) => f.gate !== 14)])
}

/** Of what the prescription is for. */
const mark = '* '
/** null: nobody can approve it. */
export function sealOf(bill: SaleBill, facts: SaleFacts, priced: PricedBill, taken: TakenLots, findings: readonly Finding[]): Seal | null {
  const whole = wholeOf(bill, priced, taken, findings)
  if (whole === null) return null
  const known = readable(facts.drugs)
  const drugs: Seal['drugs'] = {}
  const ofPlain: string[] = []
  const prescription = prescriptionOf(bill)
  const lines = bill.lines.map((line) => {
    const { productId, unitId, product, quantity, baseUnits, overrideSatang, givenBy } = line
    const more = [without(line, ofLine), without(product, ofProduct)]
    const { ingredients, isAgreed } = contentsOf(known, productId, product.hasIngredient)
    const isSurelyNone = !isDrugOrHerbal(product) && product.hasIngredient === false && isAgreed && !ingredients.length
    if (!isSurelyNone) {
      const its = (prescription && line.isPrescribed === true ? mark : '') + String(written([productId, without(product, ['isForSale']), more, ingredients.map(({ id }) => id).toSorted((a, b) => a - b)]))
      const baseQuantity = isWhole(quantity, 1) && isWhole(baseUnits, 1) ? quantity * baseUnits : NaN
      drugs[its] = (drugs[its] ?? 0) + baseQuantity
    } else if (more.some((fields) => Object.keys(fields).length)) ofPlain.push(String(written([productId, more])))
    return { chosen: [productId, unitId, quantity, baseUnits, overrideSatang, givenBy], more }
  })
  const rest = without(bill, ofBill)
  const warnings = findings.filter(({ gate }) => !notOfDrugs.includes(gate)).flatMap((f) => {
    const pair = pairOf(f, f.lines.map((i) => bill.lines[i]!.productId))
    if (pair) return [JSON.stringify(pair)]
    // Less that is still over a limit is no new warning, and more is lost by the quantity.
    const [told, products] = [without(f, ['lines', 'by', 'gaps', 'ingredient', 'limit', 'notCovered', 'ask', 'onFile', 'fileGaps']), f.lines.length ? f.lines.map((i) => bill.lines[i]!.productId) : [null]]
    return products.flatMap((productId) => (f.gaps ?? f.fileGaps ?? [null]).map((each) => String(written([told, f.ingredient?.id, each, productId]))))
  })
  const customers = [bill.customer ?? null, bill.buyerCustomer ?? null]
  return {
    whole, drugs, warnings: [...warnings, ...unmatchedOnFile(bill, facts.codes, facts.today)], rest: String(written([rest, ofPlain.toSorted()])), strange: String(written([rest, lines.map(({ more }) => more)])),
    // Who has to approve hangs on who sells, and is no price.
    money: String(written([bill.isMember, bill.discount, bill.discountBy, lines.map(({ chosen }) => chosen), without(priced, ['ask'])])), asked: ('ask' in priced ? priced.ask : []).map((each) => String(written(each))),
    answers: String(written(bill.answers)), isForAnother: String(written(bill.isForAnother)), receiver: nameOf(bill.receiver), buyer: nameOf(bill.buyer), ...(customers.some((key) => key !== null) && { customers: String(written(customers)) }), ...(prescription && { prescription: prescription.seal }), ...(prescription?.renamed && { renamed: prescription.renamed }),
  }
}

/** Whether the approval of this gate still holds. null: it does. was is always what that person saw, so what was taken out may come back. */
export function whyLost(was: Seal, now: Seal | null, gate: number): Lost | null {
  if (!isObject(was) || !now) return 'other'
  if (gate === 15) {
    if (was.money !== now.money) return 'price'
    if (was.strange !== now.strange) return 'other'
    return now.asked.every((each) => was.asked.includes(each)) ? null : 'ceiling'
  }
  if (was.rest !== now.rest) return 'other'
  if (was.answers !== now.answers) return 'answers'
  if (was.isForAnother !== now.isForAnother || was.customers !== now.customers || (['receiver', 'buyer'] as const).some((who) => was[who] !== null && was[who] !== now[who])) return 'who'
  if (was.prescription !== now.prescription) return 'prescription'
  if (was.renamed !== now.renamed) return 'who'
  const its = Object.entries(now.drugs)
  const fresh = its.map(([drug]) => drug).filter((drug) => !Object.hasOwn(was.drugs, drug))
  if (fresh.length) return fresh.every((drug) => Object.hasOwn(was.drugs, drug.startsWith(mark) ? drug.slice(mark.length) : mark + drug)) ? 'prescription' : 'drug'
  // An amount that cannot be read is no amount that somebody approved.
  if (its.some(([drug, baseQuantity]) => !(baseQuantity <= was.drugs[drug]!))) return 'more'
  const isSeen = (each: string) => {
    const pair = pairIn(each)
    return was.warnings.some((one) => { const seen = pair && pairIn(one); return seen ? isNoWorse(seen, pair) : one === each })
  }
  return now.warnings.every(isSeen) ? null : 'warning'
}
