import { isText, type OfPrescription, type PrescriptionField, type SaleBill } from '@pharmaflow/rules'

// The prescription of a bill on this device, and the seal that ties the bill and the PIN of the pharmacist to it (test/scenarios/POS-07.md, from S80 on). internal/modules/sale/prescribed.go
// makes the same seal, and test/cases/prescription-seal.json holds both to it. It names a patient: in memory alone, never in what is kept on the device, in a log or in an error.

/** As in test/cases/sent-bill.json. null: not known. prescriberProfession: a code. The server can read no other than physician, dentist and veterinarian. */
export interface PrescriptionSaid {
  patientName: string | null; patientYears: number | null; patientMonths: number | null; patientAddress: string | null
  prescriberName: string | null; prescriberProfession: string | null; prescriberPlace: string | null; prescriptionNo: string | null
}
/** billId: the seal is for that one alone. salt: made anew with every change. It goes with the prescription, and never into the bill or an approval. */
export interface SealedPrescription extends PrescriptionSaid { billId: string; salt: string; seal: string }
/** keys: of the lines that it is for. */
export interface PrescriptionOfCart extends SealedPrescription { keys: readonly number[] }

/** In the order of the seal, each with the most that the server takes: letters, or the number. */
const most: Record<keyof PrescriptionSaid, number> = { patientName: 200, patientYears: 150, patientMonths: 11, patientAddress: 500, prescriberName: 200, prescriberProfession: 200, prescriberPlace: 500, prescriptionNo: 100 }
const names = Object.keys(most) as (keyof PrescriptionSaid)[]
export const sealedFields = [...names, 'billId', 'salt', 'seal']
const isHex = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
/** What is blank is not known, and has to be null before it is sealed. */
export const isSealed = (x: unknown): x is SealedPrescription => {
  const its = x as Record<string, unknown> | null
  const isRight = (name: keyof PrescriptionSaid) => {
    const said = its![name]
    if (said === null) return true
    if (name === 'patientYears' || name === 'patientMonths') return Number.isInteger(said) && (said as number) >= 0 && (said as number) <= most[name]
    return isText(said) && !said.includes('\0') && [...said].length <= most[name]
  }
  return typeof its === 'object' && its !== null && typeof its.billId === 'string' && isHex(its.salt) && isHex(its.seal) && names.every(isRight)
}

const hex = (from: Uint8Array) => [...from].map((each) => each.toString(16).padStart(2, '0')).join('')
/** SHA-256 of each part after its length, or after ff ff ff ff for what is not known. */
export async function sealOf(billId: string, salt: string, said: PrescriptionSaid) {
  const parts = [salt, billId, 'prescription', ...names.map((name) => said[name])].flatMap((part) => {
    const its = part === null ? null : new TextEncoder().encode(String(part))
    const size = new Uint8Array(4)
    new DataView(size.buffer).setUint32(0, its?.length ?? 0xff_ff_ff_ff)
    return [...size, ...(its ?? [])]
  })
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(parts))))
}
/** After every change of what it says. It fails without https, as the PIN does (pin.ts). */
export async function sealed(billId: string, typed: PrescriptionSaid): Promise<SealedPrescription> {
  const said = Object.fromEntries(names.map((name) => { const its = typed[name]; return [name, typeof its === 'string' && !isText(its) ? null : its] })) as unknown as PrescriptionSaid
  const salt = hex(crypto.getRandomValues(new Uint8Array(32)))
  return { ...said, billId, salt, seal: await sealOf(billId, salt, said) }
}

/** What the rules get of it: nothing that anybody typed, but for the code of the profession. */
export function forRules(its: PrescriptionOfCart): OfPrescription {
  const is: Record<PrescriptionField, unknown> = { ...its, patientAge: its.patientYears ?? its.patientMonths }
  const fields = ['prescriberName', 'prescriberProfession', 'prescriberPlace', 'patientName', 'patientAge', 'patientAddress', 'prescriptionNo'] as const satisfies readonly PrescriptionField[]
  return { seal: its.seal, missing: fields.filter((field) => is[field] === null), profession: its.prescriberProfession }
}
/** As the bill and the text of an approval say it: lines from 1, in the order that they have there. */
export function prescribedIn({ prescription, lines }: Pick<SaleBill, 'prescription' | 'lines'>) {
  return prescription ? { lines: lines.flatMap((l, i) => (l.isPrescribed ? [i + 1] : [])), seal: prescription.seal } : null
}
