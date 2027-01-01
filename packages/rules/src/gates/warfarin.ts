// The part of gate 8 about somebody who takes warfarin and gets another drug (docs/design/02-flows-rules.md section 11, test/scenarios/POS-07.md, from
// S30 on). What is in the bill is for gate 24. It never says that an INR is right, nor to stop a drug or to go on with it.
import { isAllAsked, warfarinIn } from '../history/answers'
import { asIfAnswered } from '../history/on-file'
import { isDrugOrHerbal, linesOf, mayHaveIngredient } from './kind'
import { takesWarfarin } from './law'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'

/** Also when only the file says so, and when this device cannot tell which medicine it is: to ask harms nobody, and to stop each bill of such a person would. */
export const asksOfWarfarin = (bill: SaleBill, facts: SaleFacts) => linesOf(bill, isDrugOrHerbal).length > 0 && [bill, ...onFile(bill, facts)].some((its) => takesWarfarin(its, facts) !== null)

function onFile(bill: SaleBill, { today }: SaleFacts) {
  const all = asIfAnswered(bill, 'medicines', today)
  return typeof all === 'string' ? [] : all.map((its) => its.bill)
}

export function warfarinGate(bill: SaleBill, facts: SaleFacts): Finding[] {
  const lines = linesOf(bill, mayHaveIngredient)
  if (!lines.length || takesWarfarin(bill, facts) === null) return []
  const tell = (...its: Parameters<typeof say>): Finding => ({ gate: 8, ...say(...its), lines })
  const review = tell('warning', 'warfarin_review', null)
  if (!asksOfWarfarin(bill, facts)) return [review]
  const its = warfarinIn(bill.answers)
  const { bleeding, headInjury, inr } = its
  const value = inr.is === 'yes' ? inr.hundredths : null
  const isForHospital = bleeding === 'yes' || headInjury === 'yes' || (value !== null && value > 800)
  // Nobody here knows the range that the doctor set, so the wider limits count.
  const isForDoctor = value !== null && (value >= 400 || value < 150)
  const stops = isForHospital || (value !== null && value >= 500)
  const isOpen = !isAllAsked(its)
  return [
    ...(isForHospital || isForDoctor ? [tell(stops ? 'blocked' : 'warning', isForHospital ? 'warfarin_hospital' : 'warfarin_doctor', stops ? 'pharmacist' : 'seller')] : []),
    ...(isOpen ? [tell('warning', 'warfarin_not_asked', 'seller')] : []),
    ...([bleeding, headInjury, inr.is].includes('unknown') ? [tell('unknown', 'warfarin_unknown', null)] : []),
    ...(stops || isOpen ? [] : [review]),
  ]
}
