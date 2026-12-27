import { takeLots, type PickedLot } from '@pharmaflow/rules'
import type { Table } from 'dexie'
import { isObject, isWhole, type Around, type ProductForSale } from './cart'
import type { CheckedCart } from './cart-check'
import { thaiDay } from './clock'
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
}
/** As the server takes it (POST /api/bills), with every name in test/cases/sent-bill.json and no other. Bills are never changed or
 *  deleted there, so nothing that somebody answered may get in here (ADR 0039). */
export interface BillContent {
  no: string; soldAt: string; seller: number; rulesVersion: number; shop: ShopInSet
  discount: { satang: number | null; share: number | null; by: number } | null
  total: number
  cash: { amount: number; tendered: number; change: number }
  lines: LineOfSale[]
}

/** settled: sent, and what it took is off the lots that the server gave since. stuck: the server did not keep it, and somebody has to look. */
export const states = ['waiting', 'sent', 'settled', 'stuck'] as const
/** id: the event_id. seq: the device_seq. */
export interface KeptBill extends Till { id: string; seq: number; no: string; state: (typeof states)[number]; content: BillContent; took: PickedLot[]; sentAt: number | null }

/** What a page sells from. */
export type AroundSale = Omit<Around, 'products'> & { products: ReadonlyMap<number, ProductForSale & { tradeName: string }> }

/** Each field is named here, so that a new one in the cart or in the data does not get into a bill by itself. */
export function contentOf({ cart, bill, checked }: CheckedCart, { products, at }: AroundSale, shop: ShopInSet, no: string, tendered: number, picks: (PickedLot[] | null)[]): BillContent {
  const { name, legalName, addressShort, taxAddress, phone, licenseNo, taxId, taxBranch, vatRegistered, vatRate } = shop
  const { discount } = cart
  const total = checked.priced!.totalSatang!
  return {
    no, soldAt: new Date(at + 7 * 3_600_000).toISOString().replace('Z', '+07:00'), seller: bill.sellerId, rulesVersion: bill.rulesVersion,
    shop: { name, legalName, addressShort, taxAddress, phone, licenseNo, taxId, taxBranch, vatRegistered, vatRate },
    discount: discount && { satang: 'satang' in discount.how ? discount.how.satang : null, share: 'share' in discount.how ? discount.how.share : null, by: discount.by },
    total, cash: { amount: total, tendered, change: tendered - total },
    lines: bill.lines.map((l, i): LineOfSale => {
      const [its, priced] = [products.get(l.productId)!, checked.priced!.lines[i]!]
      return {
        product: l.productId, name: its.tradeName, unit: l.unitId, unitName: its.units.find((u) => u.id === l.unitId)!.name, factor: l.baseUnits, qty: l.quantity,
        from: 'from' in priced ? priced.from : '', normal: priced.normal.totalSatang, override: l.overrideSatang, overrideBy: l.overrideSatang === null ? null : (cart.lines[i]!.given?.by ?? null),
        total: priced.totalSatang, discount: priced.shareSatang, picked: picks[i]?.map(({ lotId, quantity }) => ({ lot: lotId, qty: quantity })) ?? null, onBox: l.newLotExpiresOn,
      }
    }),
  }
}

/** took: all that leaves the lots here. picks: what the bill says of each line. A line that is short takes what there is, as on the server,
 *  and only names lots that somebody picked. So does one with a box in hand of a lot that nobody received yet. */
export function lotsOf({ bill, checked: { taken } }: CheckedCart, { lots, today }: AroundSale): { took: PickedLot[]; picks: (PickedLot[] | null)[] } | null {
  const short = taken && !taken.lines && taken.why === 'short' ? taken.short : []
  const lines = bill.lines.map(({ productId, quantity, baseUnits, picked }, i) => {
    const missing = (lotId: number | null) => short.filter((s) => s.line === i && s.lotId === lotId).reduce((n, s) => n + s.missing, 0)
    const inHand = picked && picked.map((p) => ({ lotId: p.lotId, quantity: p.quantity - missing(p.lotId) })).filter((p) => p.quantity > 0)
    return { productId, quantity: inHand ? inHand.reduce((n, p) => n + p.quantity, 0) : quantity * baseUnits - missing(null), picked: inHand }
  })
  const some = takeLots({ today, lots, lines: lines.filter((l) => l.quantity > 0) })
  if (!some.lines) return null
  const all = [...some.lines]
  const each = lines.map((l) => (l.quantity > 0 ? all.shift()! : []).map(({ lotId, quantity }) => ({ lotId, quantity })))
  const picks = bill.lines.map(({ picked, newLotExpiresOn }, i) => picked?.map(({ lotId, quantity }) => ({ lotId, quantity })) ?? (newLotExpiresOn !== null || short.some((s) => s.line === i) ? null : each[i]!))
  return { took: [...sumOf(each.flat())].map(([lotId, quantity]) => ({ lotId, quantity })), picks }
}
function sumOf(all: readonly PickedLot[]) {
  const sum = new Map<number, number>()
  for (const { lotId, quantity } of all) sum.set(lotId, (sum.get(lotId) ?? 0) + quantity)
  return sum
}

const isTook = (x: unknown): x is PickedLot[] => Array.isArray(x) && x.every((p) => isObject(p) && isWhole(p.lotId, 1) && isWhole(p.quantity, 1))
/** What the bills here took of the lots of a shop, and the server did not know when it gave them. */
export async function soldFrom(bills: Table<KeptBill, string>, shopId: number) {
  const open = await bills.where('state').notEqual('settled').filter((b) => b.shopId === shopId && isTook(b.took)).toArray()
  return sumOf(open.flatMap((b) => b.took))
}

export function isBill(x: unknown): x is KeptBill {
  if (!isObject(x) || !isObject(x.content) || typeof x.no !== 'string') return false
  const { no, total, lines } = x.content
  return typeof x.id === 'string' && tillIn(x) !== null && isWhole(x.seq, 1) && readNumber(x.no) !== null && no === x.no && (states as readonly unknown[]).includes(x.state) && isTook(x.took) && isWhole(total, 0) && Array.isArray(lines) && lines.length > 0 && lines.every(isObject)
}

/** The number that was given last. period: the Buddhist year and the month. n begins anew with each, seq never does. */
export interface LastNumber { code: string; seq: number; period: string; n: number }
/** A clock that went back does not bring back a month: its numbers would come twice, or before the last one. */
export function nextNumber({ code, seq, period, n }: LastNumber, at: number): LastNumber {
  const day = thaiDay(at)
  const now = `${Number(day.slice(0, 4)) + 543}-${day.slice(5, 7)}`
  return { code, seq: seq + 1, ...(now > period ? { period: now, n: 1 } : { period, n: n + 1 }) }
}
export const numberOf = ({ code, period, n }: LastNumber) => `RX-${period}-${code}-${String(n).padStart(6, '0')}`
export function readNumber(no: string): Omit<LastNumber, 'seq'> | null {
  const [, period, code, n] = /^RX-(\d{4}-\d\d)-([A-Z]+)-(\d{6,15})$/.exec(no) ?? []
  return period && code && n ? { period, code, n: Number(n) } : null
}
/** Of each the later one. */
export function laterOf(a: LastNumber, b: LastNumber): LastNumber {
  const isB = b.period > a.period || (b.period === a.period && b.n > a.n)
  return { ...(isB ? b : a), seq: Math.max(a.seq, b.seq) }
}
