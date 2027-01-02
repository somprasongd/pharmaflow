import { isText, type OfPrescription, type PrescriptionField, type ProductToSell, type SaleBill } from '@pharmaflow/rules'
import type { CheckedCart } from './cart-check'

// The prescription of a bill on this device, and the seal that ties the bill and the PIN of the pharmacist to it (test/scenarios/POS-07.md, from S80 on). internal/modules/sale/prescribed.go
// makes the same seal, and test/cases/prescription-seal.json holds both to it. It names a patient: in memory alone until the bill is sold, then next to that bill until the server has it (bill-send.ts), and never in a log or in an error.

/** As in test/cases/sent-bill.json. null: not known. prescriberProfession: a code. The server can read no other than physician, dentist and veterinarian. */
export interface PrescriptionSaid {
  patientName: string | null; patientYears: number | null; patientMonths: number | null; patientAddress: string | null
  prescriberName: string | null; prescriberProfession: string | null; prescriberPlace: string | null; prescriptionNo: string | null
}
/** billId: the seal is for that one alone. salt: made anew with every change. It goes with the prescription, and never into the bill or an approval. */
export interface SealedPrescription extends PrescriptionSaid { billId: string; salt: string; seal: string }
/** keys: of the lines that it is for. of: the name that somebody typed for who takes the drug, as it was when this came to them (withTheirPaper in cart.ts). Missing: nobody typed one.
 *  ofBuyer: the same of who buys for them, once somebody changed it. null: it is somebody else by now. renamed: how often it stayed although another name was typed. Nothing but the cart has these three. */
export interface PrescriptionOfCart extends SealedPrescription { keys: readonly number[]; of?: string | undefined; ofBuyer?: string | null | undefined; renamed?: number }
/** Next to a bill, and no part of it. lines: as the bill says them. */
export interface SentPrescription extends PrescriptionSaid { lines: number[]; salt: string }

/** In the order of the seal, each with the most that the server takes: letters, or the number. */
const most: Record<keyof PrescriptionSaid, number> = { patientName: 200, patientYears: 150, patientMonths: 11, patientAddress: 500, prescriberName: 200, prescriberProfession: 200, prescriberPlace: 500, prescriptionNo: 100 }
const names = Object.keys(most) as (keyof PrescriptionSaid)[]
export const sealedFields = [...names, 'billId', 'salt', 'seal'] as const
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
async function hashOf(...parts: readonly (string | number | null | Uint8Array<ArrayBuffer>)[]) {
  const all = parts.flatMap((part) => {
    const its = part === null ? null : part instanceof Uint8Array ? part : new TextEncoder().encode(String(part))
    const size = new Uint8Array(4)
    new DataView(size.buffer).setUint32(0, its?.length ?? 0xff_ff_ff_ff)
    return its ? [size, its] : [size]
  })
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(all).arrayBuffer())))
}
/** pictures: as pictureOf names each, in their order. Without any the seal is as before there were pictures. */
export const sealOf = (billId: string, salt: string, said: PrescriptionSaid & { pictures?: readonly string[] }) => hashOf(salt, billId, 'prescription', ...names.map((name) => said[name]), ...(said.pictures ?? []))
/** What a prescription with this salt calls a picture. Nobody who only has the picture can tell. No page sends one yet. */
export const pictureOf = (salt: string, picture: Uint8Array<ArrayBuffer>) => hashOf(salt, 'picture', picture)
const made = new WeakSet<object>()
/** Whether it is as sealed gave it: a copy is not, as somebody may have changed what it says. */
export const isMade = (its: object) => made.has(its)
/** After every change of what it says. It fails without https, as the PIN does (pin.ts). */
export async function sealed(billId: string, typed: PrescriptionSaid): Promise<SealedPrescription> {
  const said = Object.fromEntries(names.map((name) => { const its = typed[name]; return [name, typeof its === 'string' && !isText(its) ? null : its] })) as unknown as PrescriptionSaid
  const salt = hex(crypto.getRandomValues(new Uint8Array(32)))
  const its = Object.freeze({ ...said, billId, salt, seal: await sealOf(billId, salt, said) })
  made.add(its)
  return its
}

/** As isSpecial in the rules, for which gate 5 stops. */
export const needsPrescription = ({ legalClass, needsPharmacist, namedLikeDrug }: ProductToSell) => legalClass === 'special' && needsPharmacist === false && namedLikeDrug === false
/** Whether both say the same, whatever their seals. */
export const saysSame = (one: PrescriptionSaid, two: PrescriptionSaid) => names.every((name) => one[name] === two[name])
/** What was known before is so still, and there may be more: the same paper, filled in further. */
export const isSamePaper = (was: PrescriptionSaid, now: PrescriptionSaid) => names.every((name) => was[name] === null || was[name] === now[name])
/** Whether it may be for this product. One of a profession that the server cannot read is for nothing but what gate 5 stops and says why, so no bill that has it can be paid. */
export const mayBeFor = ({ prescriberProfession: of }: PrescriptionSaid, product: ProductToSell) =>
  of === null || ['physician', 'dentist', 'veterinarian'].includes(of) || needsPrescription(product)
/** What the rules get of it: nothing that anybody typed, but for the code of the profession. */
export function forRules(its: PrescriptionOfCart): OfPrescription {
  const is: Record<PrescriptionField, unknown> = { ...its, patientAge: its.patientYears ?? its.patientMonths }
  const fields = ['prescriberName', 'prescriberProfession', 'prescriberPlace', 'patientName', 'patientAge', 'patientAddress', 'prescriptionNo'] as const satisfies readonly PrescriptionField[]
  return { seal: its.seal, missing: fields.filter((field) => is[field] === null), profession: its.prescriberProfession, ...(its.renamed && { renamed: its.renamed }) }
}
/** As the bill and the text of an approval say it: lines from 1, in the order that they have there. */
export function prescribedIn({ prescription, lines }: Pick<SaleBill, 'prescription' | 'lines'>) {
  return prescription ? { lines: lines.flatMap((l, i) => (l.isPrescribed ? [i + 1] : [])), seal: prescription.seal } : null
}
/** For the bill of this cart. null: that says none. */
export function toSendWith({ cart: { prescription: its }, bill }: Pick<CheckedCart, 'cart' | 'bill'>): SentPrescription | null {
  const said = prescribedIn(bill)
  return its && said && { lines: said.lines, ...(Object.fromEntries(names.map((name) => [name, its[name]])) as unknown as PrescriptionSaid), salt: its.salt }
}
