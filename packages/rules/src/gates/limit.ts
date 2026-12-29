// Gate 26: how much of a cough medicine or a liquid antihistamine one person may get at a time (docs/design/02-flows-rules.md section 1,
// docs/design/04-legal.md section 6). The law says it of dangerous drugs. Nobody can skip it, and what cannot be counted is not sold.
import { isWhole } from '../price/line-price'
import { isSpecial, mayBeControlled } from './kind'
import { regulatedIn } from './law'
import { perLine, say, type Finding, type LimitedGroup, type SaleBill, type SaleFacts, type SaleLine } from './sale'

const [mostTablets, mostBottles, mostMl] = [20, 3, 180]

const codes = (all: string) => new Set(all.split(' '))
/** The codes of drugref.dosage_form. Nobody has said whether the notice means oral_powder, so that is in none of these and cannot be counted, as a
 *  code that is new here. gates_test.go of the server fails when another one is left out. */
const tablets = codes('tablet tablet_mr tablet_ec tablet_chew tablet_odt tablet_eff tablet_disp capsule capsule_mr capsule_ec')
const liquids = codes('oral_liquid oral_drops')
/** The notice says nothing of them. */
const unlimited = codes('gum sublingual lozenge gargle mouth_paste mouth_spray eye_drops eye_ointment ear nasal inhaler nebuliser vapour cream ointment gel lotion skin_solution skin_spray skin_powder skin_paste shampoo plaster patch vaginal_tablet vaginal_cream suppository enema injection')

interface Count { count: number; ml: number | null }

/** A reason: nobody can count it here. null: it has no limit. */
function countOf({ product: { dosageForm, baseUnit, bottleMl }, quantity, baseUnits }: SaleLine, hasDextromethorphan: boolean): Count | string | null {
  if (typeof dosageForm !== 'string') return 'limit_form_unknown'
  const isTablet = tablets.has(dosageForm)
  if (unlimited.has(dosageForm) || (isTablet && !hasDextromethorphan)) return null
  const count = isWhole(quantity, 1) && isWhole(baseUnits, 1) ? quantity * baseUnits : NaN
  if (isTablet) return (baseUnit === 'เม็ด' || baseUnit === 'แคปซูล') && isWhole(count, 1) ? { count, ml: null } : 'limit_unit_unknown'
  if (!liquids.has(dosageForm)) return 'limit_form_uncountable'
  const ml = count * (bottleMl ?? NaN)
  return baseUnit === 'ขวด' && isWhole(bottleMl ?? NaN, 1) && isWhole(ml, 1) ? { count, ml } : 'limit_liquid_uncountable'
}

export function limitGate(bill: SaleBill, facts: SaleFacts): Finding[] {
  const lines = bill.lines.map((line) => {
    const { hasDextromethorphan, hasAntihistamine } = regulatedIn(line, facts)
    const isLimited = (hasDextromethorphan || hasAntihistamine) && mayBeControlled(line.product) && !isSpecial(line.product)
    return { dextromethorphan: hasDextromethorphan, antihistamine: hasAntihistamine, its: isLimited ? countOf(line, hasDextromethorphan) : null }
  })
  const counted = lines.flatMap(({ its, ...has }, i) => (its !== null && typeof its !== 'string' ? [{ ...its, ...has, i }] : []))
  /** Of all lines with the same group in them. One that has both counts in both. */
  function over(of: LimitedGroup, isLiquid: boolean): Finding[] {
    const these = counted.filter((c) => c[of] && (c.ml !== null) === isLiquid)
    const [count, ml] = [these.reduce((n, c) => n + c.count, 0), these.reduce((n, c) => n + (c.ml ?? 0), 0)]
    const most = isLiquid ? mostBottles : mostTablets
    if (count <= most && ml <= mostMl) return []
    return [{ gate: 26, ...say('blocked', 'over_limit', 'nobody'), lines: these.map(({ i }) => i), limit: { of, count, most, liquid: isLiquid ? { ml, mostMl } : null } }]
  }
  return [
    ...perLine(26, lines.map(({ its }) => (typeof its === 'string' ? [say('blocked', its, 'nobody')] : []))),
    ...over('dextromethorphan', false), ...over('dextromethorphan', true), ...over('antihistamine', true),
    // What the same person bought before that day counts too (section 1), and no device looks at it yet. So it is told and stops nothing.
    ...(counted.length ? [{ gate: 26, ...say('unknown', 'limit_earlier_unchecked', null), lines: counted.map(({ i }) => i) }] : []),
  ]
}
