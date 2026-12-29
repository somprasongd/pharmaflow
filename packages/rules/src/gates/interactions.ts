// Gate 7, two drugs that must not be taken together, and of gate 8 every other interaction (docs/design/02-flows-rules.md sections 1 and 7,
// test/scenarios/SAF-03.md): of the products in the bill with each other, and with what the person who takes them takes already. What a rule says
// comes from the data, never from here. It may tell what somebody answered, so it never goes into a bill or a log (ADR 0039).
import { interactionsIn, readable, type Ingredient, type Interaction } from '../checks/drug-facts'
import { gapsOf, medicinesIn } from '../history/answers'
import { contentsIn } from './drugs'
import { isDrugOrHerbal, linesOf } from './kind'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'

/** One ingredient of a product, or of what the person takes: then productId is null, and nobody said in which form. */
interface Part { ingredient: Ingredient; productId: number | null; area: string | null; lines: readonly number[]; isConfirmed: boolean }
interface Pair { rule: Interaction; a: Part; b: Part; lines: Set<number>; from: Set<'bill' | 'medicine'>; isConfirmed: boolean }

const told = new Map([['caution', 'interaction_caution'], ['separate', 'interaction_separate'], ['inform', 'interaction_inform']])
/** The strongest last. A severity that is new here counts as avoid. */
const ranks = ['inform', 'separate', 'caution', 'avoid', 'stop']
const rankOf = ({ severity, isChecked }: Interaction) => (ranks.includes(severity) ? ranks.indexOf(severity) : ranks.indexOf('avoid')) * 2 + (isChecked === true ? 1 : 0)
/** Below 0: x goes before y, always in the same order. */
const byStrength = (x: Interaction, y: Interaction) => rankOf(y) - rankOf(x) || (x.code < y.code ? -1 : x.code > y.code ? 1 : 0)

function sayOf({ rule: { severity, isChecked }, from }: Pair, hasDrug: boolean) {
  const light = told.get(severity)
  if (light) return { gate: 8, ...say('warning', light, null) }
  // As with the same drug twice (drugs.ts): without a drug in the bill nothing stops, and only what is about the person is asked to be seen.
  const by = hasDrug || from.has('medicine') ? 'seller' : null
  if (severity === 'stop' && isChecked === true) return hasDrug ? { gate: 7, ...say('blocked', 'interaction_stop', 'pharmacist') } : { gate: 8, ...say('warning', 'interaction_stop', by) }
  return { gate: 8, ...say('warning', severity === 'stop' ? 'interaction_stop_unchecked' : severity === 'avoid' ? 'interaction_avoid' : 'interaction_level_unknown', by) }
}

const inOrder = (its: Set<number>) => [...its].toSorted((x, y) => x - y)
const nameOf = ({ ingredient: { id, nameEn: name } }: Part) => ({ id, name })

export function interactionGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const drugs = readable(facts.drugs)
  if (!drugs) return [] // drugs.ts says so
  const all = contentsIn(bill, drugs)
  const products = [...new Set(all.flatMap((its) => its?.productId ?? []))].map((id) => ({ ...all.find((its) => its?.productId === id)!, lines: all.flatMap((its, n) => (its?.productId === id ? [n] : [])) }))
    .filter((p) => p.ingredients.length > 0 || p.gap !== null)
  const medicines = medicinesIn(bill.answers, facts.codes)
  const taken = [...new Set(medicines.ingredientIds)].map((id) => drugs.ingredient(id))
  const isAllMatched = medicines.isAll && !taken.includes(null)

  const why = new Map<string, { lines: Set<number>; notCovered: Set<string> }>()
  const cannot = (because: string, lines: readonly number[], words: readonly string[] = []) => {
    const its = why.get(because) ?? { lines: new Set(), notCovered: new Set() }
    lines.forEach((line) => its.lines.add(line))
    words.forEach((each) => its.notCovered.add(each))
    why.set(because, its)
  }
  // Those that there is something else to compare with. The same drug twice is no pair. What is not known of a product is said by drugs.ts.
  const compared = products.filter((p) => !isAllMatched || [...products.filter((q) => q !== p), ...taken.map((i) => ({ ingredients: [i!], gap: null }))]
    .some((q) => p.gap !== null || q.gap !== null || p.ingredients.some((i) => q.ingredients.some(({ id }) => id !== i.id))))
  const lines = compared.flatMap((p) => p.lines)
  // askedGate says it too, but only of a bill with a drug or a herbal.
  const hasDrug = linesOf(bill, isDrugOrHerbal).length > 0
  const isSaid = hasDrug && gapsOf(bill.answers, facts.codes).some(({ topic, why: its }) => topic === 'medicines' && its === 'unmatched')
  if (lines.length && !isAllMatched && !isSaid) cannot('interaction_medicine_unmatched', lines)

  const pairs = new Map<string, Pair>()
  const data = interactionsIn(drugs)
  if (!data && lines.length) cannot('interaction_no_data', lines)
  if (data && lines.length) {
    const parts: Part[] = [
      ...compared.flatMap((p) => p.ingredients.map((ingredient) => ({ ...p, ingredient }))),
      ...taken.filter((i) => i !== null).map((ingredient) => ({ ingredient, productId: null, area: null, lines: [], isConfirmed: true })),
    ]
    for (const { ingredient: { id }, productId, lines: its } of parts) {
      const { hasSources, notCovered } = data.gapsOf(id)
      if (!hasSources) cannot('interaction_no_sources', productId === null ? lines : its)
      // The words about what the person takes would name it.
      if (notCovered.length) cannot('interaction_not_covered', productId === null ? lines : its, productId === null ? [] : notCovered)
    }
    const areasOf = ({ sides }: Interaction, { ingredient }: Part) => sides.find((s) => drugs.ingredient(s.ingredientId)?.id === ingredient.id)?.areas ?? null
    /** Where nobody knows the area, it counts. */
    const isAbout = (rule: Interaction, part: Part) => part.area === null || (areasOf(rule, part)?.includes(part.area) ?? true)
    for (const [n, a] of parts.entries()) for (const b of parts.slice(n + 1)) {
      // What is in one product was registered together, and what the person takes is not of this bill.
      if (a.productId === b.productId || a.ingredient.id === b.ingredient.id) continue
      const rules = data.between(a.ingredient.id, b.ingredient.id)
      if (!rules.length) continue
      const both = [...a.lines, ...b.lines]
      const [rule] = rules.filter((r) => isAbout(r, a) && isAbout(r, b)).toSorted(byStrength)
      if (!rule) { cannot('interaction_other_area', both); continue }
      const blind = [a, b].filter((p) => p.productId !== null && p.area === null)
      if (blind.length) cannot('interaction_area_unknown', blind.flatMap((p) => p.lines))
      const key = [a.ingredient.id, b.ingredient.id].toSorted((x, y) => x - y).join()
      const pair: Pair = pairs.get(key) ?? { rule, a, b, lines: new Set(), from: new Set(), isConfirmed: true }
      if (byStrength(rule, pair.rule) < 0) pair.rule = rule
      both.forEach((line) => pair.lines.add(line))
      pair.from.add(b.productId === null ? 'medicine' : 'bill')
      pair.isConfirmed &&= a.isConfirmed && b.isConfirmed
      pairs.set(key, pair)
    }
  }

  return [
    ...[...pairs.values()].map((pair): Finding => {
      const { rule: { code, severity, effect, management, applies, isChecked }, a, b, from } = pair
      // The same whichever was put in first. What only the person takes is never the first.
      const [inBill, other] = from.has('bill') && a.ingredient.id > b.ingredient.id ? [b, a] : [a, b]
      return {
        ...sayOf(pair, hasDrug), lines: inOrder(pair.lines), isChecked: isChecked === true && pair.isConfirmed,
        interaction: { code, severity, effect, management, applies, inBill: nameOf(inBill), other: nameOf(other), from: [...from].toSorted() },
      }
    }),
    ...[...why].map(([because, its]): Finding => ({ gate: 8, ...say('unknown', because, null), lines: inOrder(its.lines), ...(its.notCovered.size > 0 && { notCovered: [...its.notCovered] }) })),
  ]
}
