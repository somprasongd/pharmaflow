// Gate 5, a specially controlled drug without a prescription, and gate 10, what the book of the law needs and the prescription lacks (docs/design/02-flows-rules.md section 1,
// docs/design/04-legal.md section 6; test/scenarios/POS-07.md, from S80 on). These rules never know who is named in it. That a pharmacist saw this very one is in seal.ts.
import { isObject } from '../price/line-price'
import { isSpecial, mayBeDrug } from './kind'
import { perLine, say, type Finding, type PrescriptionField, type SaleBill } from './sale'

/** A physician, a dentist, and a veterinarian of the first class. prescribed.go of the server has the same. */
const mayPrescribe: unknown[] = ['physician', 'dentist', 'veterinarian']
/** Without one of them there is no prescription (docs/design/02-flows-rules.md section 1). */
const ofWho: readonly PrescriptionField[] = ['prescriberName', 'prescriberProfession']
const fields: readonly PrescriptionField[] = [...ofWho, 'prescriberPlace', 'patientName', 'patientAge', 'patientAddress', 'prescriptionNo']

/** null: there is none, it is for nothing in the bill, or nobody can tell which one it is. What cannot be read of it is missing. */
export function prescriptionOf({ prescription: its, lines }: SaleBill) {
  if (!its || !isObject(its) || !/^[0-9a-f]{64}$/.test(String(its.seal)) || !lines.some((l) => l.isPrescribed === true)) return null
  return { seal: its.seal, lacks: fields.filter((field) => !Array.isArray(its.missing) || its.missing.includes(field)), isAllowed: mayPrescribe.includes(its.profession), renamed: its.renamed }
}

export function prescriptionGates(bill: SaleBill): Finding[] {
  const its = prescriptionOf(bill)
  const lacksWho = its?.lacks.filter((field) => ofWho.includes(field)) ?? []
  const stops = perLine(5, bill.lines.map(({ product, isPrescribed }) => {
    if (!isSpecial(product)) return []
    if (!its) return [say('blocked', 'no_prescription', 'nobody')]
    if (isPrescribed !== true) return [say('blocked', 'not_on_prescription', 'nobody')]
    if (lacksWho.length) return [{ ...say('blocked', 'no_prescriber', 'nobody'), lacks: lacksWho }]
    return its.isAllowed ? [] : [say('blocked', 'prescriber_not_allowed', 'nobody')]
  }))
  const lacks = its?.lacks.filter((field) => !stops.some((f) => f.lacks?.includes(field))) ?? []
  const lines = bill.lines.flatMap(({ product, isPrescribed }, i) => (isPrescribed === true && mayBeDrug(product) ? [i] : []))
  return [...stops, ...(lacks.length && lines.length ? [{ gate: 10, ...say('warning', 'prescription_incomplete', 'seller'), lines, lacks }] : [])]
}
