import { checkSale, lookedAt, type Looked, type PickedLot, type RoundedCash } from '@pharmaflow/rules'
import type { Table } from 'dexie'
import { discountOf, overrideOf, toSend, type Proven, type SentApproval, type SentReason } from './approval'
import { isObject, isWhole, type Around, type ProductForSale } from './cart'
import type { CheckedCart } from './cart-check'
import { isTime, thaiDay, thaiTime } from './clock'
import { numbersFor, numbersIn, sentOf, type NewProduct, type SentProduct } from './new-product'
import { sumOf } from './named-lots'
import { prescribedIn, type SentPrescription } from './prescription'
import type { OtherPaid, OtherWay } from './paid'
import { tillIn, type ShopInSet, type Till } from './sale-data'

// What a finished sale looks like, and its number (test/scenarios/OFF-01.md, from S90 on). bill-store.ts keeps it.

interface LineOfSale {
  product: number; name: string; unit: number; unitName: string; factor: number; qty: number
  /** Where total comes from, and total without override. */
  from: string; normal: number | null
  override: number | null; overrideBy: number | null
  total: number | null; discount: number | null
  /** The lots in hand. Null: nobody can say which. */
  picked: { lot: number; qty: number }[] | null
  onBox: string | null
  /** The id in newProducts. Then product and unit are 0. Missing: the server gave the product. */
  newProduct?: string
}
/** As the server takes it (POST /api/bills), with every name in test/cases/sent-bill.json and no other. Bills are never changed or
 *  deleted there, so nothing that somebody answered may get in here (ADR 0039). */
export interface BillContent {
  no: string; soldAt: string; seller: number; rulesVersion: number; shop: ShopInSet
  discount: { satang: number | null; share: number | null; by: number } | null
  total: number
  /** All of them make total + rounding. rounding is below 0 when less is paid. confirmedBy: who saw that the money came in. Null for cash, and
   *  only cash has tendered and change. */
  payments?: { method: 'cash' | OtherWay; channel: string; amount: number; reference: string | null; confirmedBy: number | null; tendered: number | null; change: number | null }[]
  rounding?: number
  /** In place of those two, in a bill that this device made before there were any. It is sent as it is. */
  cash?: { amount: number; tendered: number; change: number }
  lines: LineOfSale[]
  /** Empty: nobody approved anything. Missing: made before there were any, and it is sent as it is. */
  approvals?: SentApproval[]
  /** The gates that this device looked at and the server cannot, and whether it was asked what they need: never an answer. Missing: nothing in it may have
   *  an ingredient, or it was made before there was this, and it is sent as it is. */
  checked?: Looked
  /** Who said that what was in hand had not expired, and the lines, from 1, that could not have been sold without it. Missing: there are none, or it was
   *  made before there was this, and it is sent as it is. */
  inDate?: { by: number; lines: number[] }
  /** All of each product that is in the bill and was added here. Missing: there is none. */
  newProducts?: SentProduct[]
  /** The key of the file of who takes the drug, and of who buys it when that is somebody else. Never a name. Missing: none was chosen. */
  customer?: string
  buyerCustomer?: string
  /** That it was sold with a prescription: for which lines, from 1, and the seal of it. Never who is in it. Missing: there was none. */
  prescribed?: { lines: number[]; seal: string }
}

/** settled: sent, and what it took is off the lots that the server gave since. stuck: the server did not keep it, and somebody has to look. again:
 *  it was settled, and the server was restored since. It has to be sent once more, and most of those are off the lots there already. */
export const states = ['waiting', 'sent', 'settled', 'stuck', 'again'] as const
/** kept: the server has it, and could not read or record it. other: it has another bill with this event. not_kept: it did not take it. server_error:
 *  it fails with this one each time, and not with those after it. */
export type Stuck = 'kept' | 'other' | 'not_kept' | 'server_error'
/** id: the event_id. seq: the device_seq, which counts within the series. series: what the bill is sent with. Missing: made before 28 Dec 2026,
 *  and then it is sent without one. epoch: the database of the server that it was sold with. Missing: made before that was kept. isSeen: somebody was told that
 *  the server could not record it, and the server has it and tells too. sentHere: as sentAt, by the clock of this device. tries: how often it was sent
 *  since it is again. installation, deviceAddedAt: of the server and the device that it was sold with. Missing: those in origin.ts, while that
 *  has its epoch too, and else nobody knows. isLeft: somebody was told that it stays here, as it is of another installation, or was sent as
 *  another device before a restore. soldWith: the epoch and the serverTime of the set that it was sold with. Unlike epoch it never changes, so the
 *  server can tell what its numbers meant (BIL-01/S68). Missing: made before that was kept. isNoShift: no shift could be opened or read when it was sold (shift.ts).
 *  serverId: billId of the server that took it last. Missing: none did, or it was before that was kept.
 *  reasons: why somebody went past gate 6 or 7. Of health, and no part of the bill: nothing shows it, and it goes once the server has the bill. prescription: the one that content says, with who the patient is. The same holds for it.
 *  hasReceipt: a receipt may have been printed, so the next one is a copy (receipt.ts). round: of the cart as it was sold (label-print.ts). */
export interface KeptBill extends Till { round?: string; reasons?: SentReason[]; prescription?: SentPrescription; isSeen?: true; isNoShift?: true; hasReceipt?: true; serverId?: number; id: string; series?: string; seq: number; no: string; epoch?: string; soldWith?: { epoch: string; at: number }; installation?: string | undefined; deviceAddedAt?: number | undefined; isLeft?: true; state: (typeof states)[number]; why?: Stuck; content: BillContent; took: PickedLot[]; sentAt: number | null; sentHere?: number; tries?: number }

type Placed = Pick<KeptBill, 'series' | 'seq'>
/** Whoever gets another series gets a later one. */
const placeOf = ({ series }: Placed) => (series === undefined ? 0 : Number(/\d*$/.exec(series)![0]) || 1)
export const inOrder = (a: Placed, b: Placed) => placeOf(a) - placeOf(b) || a.seq - b.seq

/** What a page sells from. */
export type AroundSale = Omit<Around, 'products'> & { products: ReadonlyMap<number, ProductForSale & { tradeName: string; added?: NewProduct; isStandIn?: true }>; cashRounding?: number | null }
/** cash: what is left for it (cashFor). tendered: what the buyer gave in cash. */
export interface Money { others: readonly OtherPaid[]; cash: RoundedCash; tendered: number }

/** What somebody said counts for a line only when gate 12 stops it without that: not when there is enough by now, or a day on the box and nothing held. */
function inDateOf({ bill, facts }: CheckedCart): BillContent['inDate'] {
  if (!bill.inDate) return undefined
  const stopped = checkSale({ ...bill, inDate: null }, facts).findings.filter(({ gate, outcome }) => gate === 12 && outcome === 'blocked')
  const lines = bill.lines.flatMap((_, i) => (stopped.some((f) => f.lines.includes(i)) ? [i + 1] : []))
  return lines.length ? { by: bill.inDate.by, lines } : undefined
}

/** Each field is named here, so that a new one in the cart or in the data does not get into a bill by itself. */
export function contentOf(sold: CheckedCart, { products, at, person }: AroundSale, shop: ShopInSet, no: string, { others, cash: { cashSatang, roundingSatang }, tendered }: Money, picks: (PickedLot[] | null)[], approvals: readonly Proven[]): BillContent {
  const { bill, checked, facts } = sold
  const [looked, inDate, prescribed] = [lookedAt(bill, facts), inDateOf(sold), prescribedIn(bill)]
  const added = [...new Set(bill.lines.map((l) => products.get(l.productId)!.added))].filter((its) => its !== undefined)
  const { name, legalName, addressShort, taxAddress, phone, licenseNo, taxId, taxBranch, vatRegistered, vatRate } = shop
  const total = checked.priced!.totalSatang!
  const cash = { method: 'cash' as const, channel: 'เงินสด', amount: cashSatang, reference: null, confirmedBy: null, tendered, change: tendered - cashSatang }
  return {
    no, soldAt: thaiTime(at), seller: bill.sellerId, rulesVersion: bill.rulesVersion,
    shop: { name, legalName, addressShort, taxAddress, phone, licenseNo, taxId, taxBranch, vatRegistered, vatRate },
    discount: discountOf(sold),
    total, rounding: roundingSatang,
    payments: [...others.map(({ method, channel, amount, reference }) => ({ method, channel, amount, reference, confirmedBy: person.id, tendered: null, change: null })), ...(cashSatang || !others.length ? [cash] : [])],
    lines: bill.lines.map((l, i): LineOfSale => {
      const [its, priced] = [products.get(l.productId)!, checked.priced!.lines[i]!]
      return {
        ...numbersFor(l.productId, l.unitId), name: its.tradeName, unitName: its.units.find((u) => u.id === l.unitId)!.name, factor: l.baseUnits, qty: l.quantity,
        from: 'from' in priced ? priced.from : '', normal: priced.normal.totalSatang, ...overrideOf(sold, i),
        total: priced.totalSatang, discount: priced.shareSatang, picked: picks[i]?.map(({ lotId, quantity }) => ({ lot: lotId, qty: quantity })) ?? null, onBox: l.newLotExpiresOn,
      }
    }),
    approvals: toSend(approvals, checked.seal),
    ...(looked && { checked: { lines: looked.lines.map((l) => l && { gates: l.gates, known: l.known }), asked: looked.asked } }),
    ...(inDate && { inDate }),
    ...(added.length && { newProducts: added.map(sentOf) }),
    ...(bill.customer && { customer: bill.customer }),
    ...(bill.buyerCustomer && { buyerCustomer: bill.buyerCustomer }),
    ...(prescribed && { prescribed }),
  }
}

/** Whether a sale is the one that was kept: the goods and what each costs. Another time, another amount given, a new name or other lots
 *  that the rule chose make no other sale of it. Nor does a day on the box that went, as it is
 *  another day, or the one that somebody else types who sells on. */
export function isSameSale({ content }: KeptBill, { bill, checked: { priced } }: CheckedCart) {
  const now = bill.lines.map((l, i) => [l.productId, l.unitId, l.baseUnits, l.quantity, (bill.sellerId === content.seller ? l.newLotExpiresOn : null) ?? content.lines[i]?.onBox ?? null, priced?.lines[i]?.totalSatang, priced?.lines[i]?.shareSatang])
  const then = content.lines.map((l) => [numbersIn(l).product, numbersIn(l).unit, l.factor, l.qty, l.onBox, l.total, l.discount])
  const isPicked = bill.lines.every(({ picked }, i) => !picked || JSON.stringify(picked.map((p) => [p.lotId, p.quantity])) === JSON.stringify(content.lines[i]?.picked?.map((p) => [p.lot, p.qty])))
  return priced?.totalSatang === content.total && JSON.stringify(now) === JSON.stringify(then) && isPicked
}

export const isOf = (bill: KeptBill, epoch: string) => (bill.epoch ?? epoch) === epoch
const isTook = (x: unknown): x is PickedLot[] => Array.isArray(x) && x.every((p) => isObject(p) && isWhole(p.lotId, 1) && isWhole(p.quantity, 1))
/** What the bills here took of the lots of a shop, and the server did not know when it gave them. Those of another database are of other lots. */
export async function soldFrom(bills: Table<KeptBill, string>, shopId: number, epoch: string) {
  const open = await bills.where('state').noneOf(['settled', 'again']).filter((b) => b.shopId === shopId && isOf(b, epoch) && isTook(b.took)).toArray()
  return sumOf(open.flatMap((b) => b.took))
}

export function isBill(x: unknown): x is KeptBill {
  if (!isObject(x) || !isObject(x.content) || typeof x.no !== 'string') return false
  const { no, total, lines } = x.content
  if (x.series !== undefined && x.series !== readNumber(x.no)?.series) return false
  if ([x.epoch, x.installation].some((each) => each !== undefined && typeof each !== 'string')) return false
  if (x.soldWith !== undefined && !(isObject(x.soldWith) && typeof x.soldWith.epoch === 'string' && isTime(x.soldWith.at))) return false
  return typeof x.id === 'string' && tillIn(x) !== null && isWhole(x.seq, 1) && readNumber(x.no) !== null && no === x.no && (states as readonly unknown[]).includes(x.state) && isTook(x.took) && isWhole(total, 0) && Array.isArray(lines) && lines.length > 0 && lines.every(isObject)
}

/** The number that was given last in a series, such as A2. period: the Buddhist year and the month, or '' when no bill has one yet. n begins
 *  anew with each, seq never does. Unlocking and locking take a seq too, and no n. */
export interface LastNumber { series: string; seq: number; period: string; n: number }
/** A clock that went back does not bring back a month: its numbers would come twice, or before the last one. */
export function nextNumber({ series, seq, period, n }: LastNumber, at: number): LastNumber {
  const day = thaiDay(at)
  const now = `${Number(day.slice(0, 4)) + 543}-${day.slice(5, 7)}`
  return { series, seq: seq + 1, ...(now > period ? { period: now, n: 1 } : { period, n: n + 1 }) }
}
export const numberOf = ({ series, period, n }: LastNumber) => `RX-${period}-${series}-${String(n).padStart(6, '0')}`
/** The first series of a device has no number, and none is called 1. */
const name = '([A-Z]+)(?:[2-9]|[1-9]\\d{1,9})?'
export function readNumber(no: unknown): Omit<LastNumber, 'seq'> | null {
  const its = typeof no === 'string' && new RegExp(`^RX-(\\d{4}-\\d\\d)-(${name})-(\\d{6,15})$`).exec(no)
  return its ? { period: its[1]!, series: its[2]!, n: Number(its[4]) } : null
}
/** The code of the device that a series is of. Null: it is no series. */
export const codeOf = (series: unknown) => (typeof series === 'string' && new RegExp(`^${name}$`).exec(series)?.[1]) || null
export const isLastNumber = (x: unknown): x is LastNumber =>
  isObject(x) && codeOf(x.series) !== null && isWhole(x.seq, 0) && isWhole(x.n, 0) && (x.n === 0 ? x.period === '' : x.seq >= x.n && typeof x.period === 'string' && /^\d{4}-\d\d$/.test(x.period))
