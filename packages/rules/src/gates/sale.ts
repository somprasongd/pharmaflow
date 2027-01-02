// What the gates before payment read and say (docs/design/02-flows-rules.md section 1). Every fact may be missing, as the
// data comes from a store in the browser. What nobody knows never counts as fine.
import type { DrugFacts } from '../checks/drug-facts'
import type { Answers, Gap, KnownCodes, Topic } from '../history/answers'
import type { FileGap, OnFile } from '../history/on-file'
import type { BillToTake, PickedLot } from '../lots/take-lots'
import type { BillToPrice, LineInBill } from '../price/bill-discount'
import type { ProductToPrice } from '../price/line-price'

export interface ProductToSell extends ProductToPrice {
  /** The code of drugref.legal_class, such as general, dangerous or special. null: nobody said, or it is no drug. */
  legalClass: string | null
  /** false: there is none, such as in gauze. null: not known. */
  hasIngredient: boolean | null
  /** This shop sells it and has not suspended it. Only true counts. */
  isForSale: boolean
  /** For gate 26. A code of drugref.dosage_form. null or missing: not known, as of the next two. */
  dosageForm?: string | null | undefined
  /** The name of the smallest unit, of which baseUnits are in one that is sold. */
  baseUnit?: string | null | undefined
  /** Whole millilitres in one of the base unit, when that is a bottle. No product can say it yet (issue 59). */
  bottleMl?: number | null | undefined
}

export interface SaleLine extends LineInBill {
  product: ProductToSell
  /** How many of the base unit are in one of the unit that is sold. */
  baseUnits: number
  /** What the seller has in hand, in the base unit. null: the rule chooses. */
  picked: readonly PickedLot[] | null
  /** The last day on the box in hand, which is of a lot that nobody received yet. null: nobody said. */
  newLotExpiresOn: string | null
  /** So many satang for so many of the base unit. null: not known, or this device may not know it. */
  cost: { satang: number; baseUnits: number } | null
  /** Who gave the price or discount of the line. null: nobody. */
  givenBy?: number | null | undefined
  /** The prescription of the bill is for this. Only true counts. */
  isPrescribed?: boolean | undefined
}

/** What a prescription may lack. An age is known by its years or its months. */
export type PrescriptionField = 'prescriberName' | 'prescriberProfession' | 'prescriberPlace' | 'patientName' | 'patientAge' | 'patientAddress' | 'prescriptionNo'
/** What these rules know of it: never what anybody typed. seal: another one with each change of it (test/cases/prescription-seal.json). profession: of who prescribed, as a code. renamed: how often it stayed with the bill although another name of who takes the drug was typed. Missing: never. */
export interface OfPrescription { seal: string; missing: readonly PrescriptionField[]; profession: string | null; renamed?: number }

/** held: which lots nobody may sell, and how many of each, when it was said. */
export interface InDateItem { productId: number; quantity: number; held: readonly PickedLot[] }

/** What people chose. A field that is not here yet makes an approval go when it changes, until seal.ts says what it means. */
export interface SaleBill {
  /** Made when the bill begins (event_id in docs/design/06-offline-printing.md). The printed number comes only after payment. */
  id: string
  rulesVersion: number
  sellerId: number
  /** Who takes the drug, for the label. null: nobody said. */
  receiver: string | null
  /** Who buys it, when that is somebody else. null: nobody said. */
  buyer: string | null
  /** null: nobody said, which is taken as for oneself. */
  isForAnother: boolean | null
  /** Of who takes the drug. They are here for the gates and for an approval. A bill that is kept or sent must not have them (ADR 0039). */
  answers: Answers
  /** The key of the file of who takes the drug. null or missing: none was chosen, as of the next one. */
  customer?: string | null | undefined
  /** Of who buys it, when that is somebody else. */
  buyerCustomer?: string | null | undefined
  /** What the file of who takes the drug says, which no answer takes the place of. null or missing: no file was chosen. */
  onFile?: OnFile | null | undefined
  /** Whoever sells says that what is in hand of these has not expired, up to so many of the base unit, whether the day was read out or not. It counts
   *  only for who said it, on that Thai day, and while no lot of it is held (quarantined or to destroy) that was not then, nor more of one. */
  inDate?: { by: number; on: string; items: readonly InDateItem[] } | null | undefined
  /** Of the lines that say so. null or missing: there is none. */
  prescription?: OfPrescription | null | undefined
  isMember: boolean
  discount: BillToPrice['discount']
  /** Who gave it. null: nobody. */
  discountBy?: number | null | undefined
  lines: readonly SaleLine[]
}

/** The rights of docs/design/03-screens-permissions.md section 3 in this shop, now. Only true counts. */
export interface Staff { id: number; mayDispense: boolean; /** Past gates 6 and 7. */ mayOverrideSafety: boolean; mayExceedDiscount: boolean }

/** Who is the pharmacist in charge of this shop, or stands in: the rows of pharmacist_post that hold. Days are Thai days. */
export interface Post { staffId: number; type: 'in_charge' | 'substitute'; startsOn: string; endsOn: string | null; notifiedOn: string | null }

/** What says who is a pharmacist here now. */
export interface DutyFacts extends Pick<BillToTake, 'today'> {
  staff: readonly Staff[]
  /** Pharmacists on duty on this device. Empty: nobody. null: not known. */
  onDuty: readonly number[] | null
  posts: readonly Post[] | null
}

/** What is so around the bill now, whatever people chose. */
export interface SaleFacts extends DutyFacts, Pick<BillToTake, 'lots'>, Pick<BillToPrice, 'at' | 'ceiling' | 'drugBulkPrice' | 'drugItemDiscount' | 'drugBillDiscount'> {
  /** The shop can turn gate 1 off. Only false does. */
  needsShift: boolean | undefined
  isShiftOpen: boolean | null
  /** A pharmacist who sells such drugs is asked for a PIN again after half an hour. Only true does: otherwise the screen that locks itself is
   *  enough (docs/adr/0040-block-warn-or-review-later.md row 10). */
  asksPinAgain?: boolean | undefined
  /** When the seller last gave a PIN on this device, in milliseconds since 1970. */
  sellerPinAt: number | null
  /** Whether whoever sees the screen may see costs. Only true counts. */
  seesCost: boolean
  isOnCredit: boolean | undefined
  /** The shop sells tramadol. Only true does, and false says that somebody chose not to. The set to sell with does not say it yet (issue 59). */
  sellsTramadol?: boolean | undefined
  /** The shop wants somebody to approve a discount over the ceiling before payment. Only true does. */
  blocksOverCeiling?: boolean | undefined
  /** Missing: this device has no data of drugs, so no code in an answer can be checked. */
  codes?: KnownCodes | null | undefined
  /** Of the same data as codes. Missing: nobody can tell what is in a product. */
  drugs?: DrugFacts | null | undefined
}

/** seller: whoever sells puts it right. pharmacist: one in charge of this shop, on duty here. nobody: it cannot be skipped. */
export type ReleasedBy = 'seller' | 'pharmacist' | 'owner_or_pharmacist' | 'nobody'

export type LimitedGroup = 'dextromethorphan' | 'antihistamine'
/** What is over the limit of gate 26, of all lines together: tablets and capsules, or bottles and the millilitres in them. */
export interface OverLimit { of: LimitedGroup; count: number; most: number; liquid: { ml: number; mostMl: number } | null }

/** Two ingredients that a rule of the data speaks of. inBill is in a product of the bill, and other is where from says: in another product, or only what
 *  the person takes. Then its name is part of an answer, and so may be the texts. They come from the data as they are. */
export interface FoundInteraction {
  code: string; severity: string; effect: string; management: string; applies: string | null
  inBill: { id: number; name: string }; other: { id: number; name: string }; from: readonly ('bill' | 'medicine')[]
  /** Which of the two the person takes. Missing: neither. A screen that others see never names them by itself. */
  taken?: readonly { id: number; name: string }[]
}

/** One warning of the data about what somebody answered, with every ingredient of the bill that it is about. All but the ingredients tells the answer, so a
 *  screen that others see does not show it by itself. The texts come from the data as they are. */
export interface FoundForPatient {
  code: string; severity: string; topic: string; message: string; advice: string
  /** Whom it is for, in months as in PatientWarning. null: any age. */
  ages: { from: number | null; below: number | null } | null
  trimesters: readonly number[] | null
  ingredients: readonly { id: number; name: string }[]
}

type Told = { outcome: 'blocked' | 'unknown' | 'warning'; because: string; by: ReleasedBy | null
  /** What a finding about a drug is about, by the data of drugs. With an allergy or a medicine it is part of an answer. */
  ingredient?: { id: number; name: string }
  /** false: no pharmacist checked what this goes by, and the screen has to say so (docs/adr/0037-unchecked-drug-content-is-usable.md). */
  isChecked?: boolean
  /** What somebody said and nobody could match, in their words. null: a code that this device does not know, or what cannot be read. */
  said?: readonly (string | null)[]
  limit?: OverLimit
  /** What the prescription does not say. */
  lacks?: readonly PrescriptionField[]
  interaction?: FoundInteraction
  patient?: FoundForPatient
  /** What documents say of a drug in the bill, and no rule has yet. First what they say of more than one of them. */
  notCovered?: readonly string[]
  /** Only the file of who takes the drug says so, as of that Thai day. null: nobody knows the day. isDenied: that person was asked now too, and said none. It is part of what the file says. */
  onFile?: { on: string | null; isDenied: boolean }
}

export interface Finding extends Told {
  /** Its number in the document. null: the document has none for it. */
  gate: number | null
  /** Which ones, from 0. Empty: the whole bill. */
  lines: number[]
  /** Which answers are missing, for the one finding that is about them. */
  gaps?: readonly Gap[]
  /** What of the file could not be compared, for the one finding that is about it. */
  fileGaps?: readonly FileGap[]
  /** What to ask, as drugs of these lines have a warning about it. */
  ask?: readonly Topic[]
}

/** Whoever takes the money says with that button that these were seen (docs/adr/0040-block-warn-or-review-later.md). They stop nothing, and the others that do not stop may be folded. */
export const isToSee = ({ gate, outcome, because, by }: Finding) => outcome === 'warning' && by === 'seller' && (gate === 8 || gate === 10 || because === 'allergy_unmatched' || because === 'tramadol_unknown' || because === 'regulated_no_data')

/** by null: it is only told. */
export const say = (outcome: Told['outcome'], because: string, by: ReleasedBy | null): Told => ({ outcome, because, by })

/** The same thing about more lines is said once. What stops one line and only warns of another is two things. */
export function perLine(gate: number | null, all: readonly (readonly Told[])[]): Finding[] {
  const found = new Map<string, Finding>()
  for (const [line, told] of all.entries()) {
    for (const one of told) {
      const key = `${one.outcome} ${one.because} ${one.by} ${one.ingredient?.id} ${one.isChecked}`
      const is = found.get(key) ?? { gate, ...one, lines: [] }
      if (is.lines.at(-1) !== line) is.lines.push(line)
      found.set(key, is)
    }
  }
  return [...found.values()]
}
