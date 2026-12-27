// Which lots a bill takes (docs/design/02-flows-rules.md section 1, gates 11 and 12). The server has the same rule in
// internal/modules/stock/take.go, and test/cases/sale-lots.json holds for both. Every quantity is in the base unit.
import { isObject, isWhole } from '../price/line-price'

/** As the server gives it, with the product that it is of. */
export interface LotInShop {
  /** Of two lots that expire on the same day, the one with the lower number came in first. */
  id: number
  productId: number
  /** The last day on which it may be used, such as 2026-12-31. null: not known. */
  expiresOn: string | null
  sellable: number
  quarantined: number
  toDestroy: number
}

export interface PickedLot { lotId: number; quantity: number }

export interface LineToTake {
  productId: number
  quantity: number
  /**
   * What the seller has in hand, for the whole quantity. null: nobody said, so the rule chooses. The server does the same,
   * but the sale is over there: it takes what there is, and what is short becomes a backorder.
   */
  picked: readonly PickedLot[] | null
}

export interface BillToTake {
  lines: readonly LineToTake[]
  lots: readonly LotInShop[]
  /** The Thai day, such as 2026-06-15. */
  today: string
}

/** expiresOn null: nobody knows whether it has expired, so the seller has to look. */
export interface TakenLot extends PickedLot { expiresOn: string | null }

/**
 * What a line lacks, and what else there is of its product, or of the lot that somebody picked. Both 0: nothing has expired
 * or is kept apart. There may still be some that can be sold, only not enough.
 */
export interface ShortLine {
  /** Which one, from 0. */
  line: number
  /** The lot that somebody picked, or null. */
  lotId: number | null
  missing: number
  expired: number
  /** In quarantine, or to be destroyed. */
  keptApart: number
}

/** wrongLots: places in the list of lots, from 0, of those that cannot be right. They are never taken. */
export type TakenLots =
  /** For each line of the bill. */
  | { lines: TakenLot[][]; wrongLots: number[] }
  /** Nothing is taken for any line. */
  | { lines: null; why: 'short'; short: ShortLine[]; wrongLots: number[] }
  | { lines: null; why: 'wrong_input' }

export function takeLots(bill: BillToTake): TakenLots {
  if (!isRight(bill)) return { lines: null, why: 'wrong_input' }
  const all = [...bill.lots]
  const times = new Map<unknown, number>()
  for (const lot of all) if (isObject(lot)) times.set(lot.id, (times.get(lot.id) ?? 0) + 1)
  const isGood = (lot: LotInShop) => isLot(lot) && times.get(lot.id) === 1
  const lots = all.filter(isGood).toSorted(firstToExpire).map((lot) => {
    const isExpired = lot.expiresOn !== null && lot.expiresOn < bill.today
    return { ...lot, left: isExpired ? 0 : lot.sellable, expired: isExpired ? lot.sellable : 0, keptApart: lot.quarantined + lot.toDestroy }
  })

  const short: ShortLine[] = []
  const take = (line: number, productId: number, lotId: number | null, quantity: number) => {
    const taken: TakenLot[] = []
    const these = lots.filter((lot) => lot.productId === productId && (lotId === null || lot.id === lotId))
    let missing = quantity
    for (const lot of these) {
      const some = Math.min(missing, lot.left)
      if (!some) continue
      taken.push({ lotId: lot.id, quantity: some, expiresOn: lot.expiresOn })
      lot.left -= some
      missing -= some
    }
    if (missing) short.push({ line, lotId, missing, expired: sum(these, 'expired'), keptApart: sum(these, 'keptApart') })
    return taken
  }
  // What somebody has in hand is not there for the lines for which the rule chooses.
  const inHand = bill.lines.map(({ productId, picked }, i) => picked?.flatMap((p) => take(i, productId, p.lotId, p.quantity)))
  const lines = bill.lines.map(({ productId, quantity }, i) => inHand[i] ?? take(i, productId, null, quantity))
  const wrongLots = all.flatMap((lot, i) => (isGood(lot) ? [] : [i]))
  return short.length ? { lines: null, why: 'short', short: short.toSorted((a, b) => a.line - b.line), wrongLots } : { lines, wrongLots }
}

const sum = <Name extends string>(all: readonly Record<Name, number>[], name: Name) => all.reduce((n, one) => n + one[name], 0)

/** What has no known day comes last. Days as text are in the order of the calendar. */
function firstToExpire(a: LotInShop, b: LotInShop) {
  if (a.expiresOn === b.expiresOn) return a.id - b.id
  return b.expiresOn === null || (a.expiresOn !== null && a.expiresOn < b.expiresOn) ? -1 : 1
}

/** The database keeps no larger one. */
const isCount = (n: number, least: number) => isWhole(n, least) && n < 2 ** 31

/** A day that there is, in a Christian year. As one, 2569 would never expire. */
export function isDay(day: unknown) {
  const [, year, month, date] = (typeof day === 'string' && /^(\d{4})-(\d\d)-(\d\d)$/.exec(day)) || []
  const y = Number(year)
  const february = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28
  const days = [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(month) - 1] ?? 0
  return y < 2400 && Number(date) >= 1 && Number(date) <= days
}

/** Counts days, so that two of them can be taken from each other. It has no clock and no time zone. */
export function dayNumber(day: string) {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [year, month] = m > 2 ? [y, m - 3] : [y - 1, m + 9] // a year that begins in March has the odd day last
  return 365 * year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400) + Math.floor((153 * month + 2) / 5) + d
}

// The data comes from a store in the browser, which keeps no types. A lot whose day was not sent is not one whose day
// nobody knows.
export const isLot = (lot: LotInShop) =>
  isObject(lot) && isWhole(lot.id, 1) && isWhole(lot.productId, 1) && (lot.expiresOn === null || isDay(lot.expiresOn)) && isCount(lot.sellable, 0) && isCount(lot.quarantined, 0) && isCount(lot.toDestroy, 0)

// A clock that is wrong would let through what has expired: 1970 is what a computer says that lost its time.
const isRight = (bill: BillToTake) =>
  isObject(bill) && isDay(bill.today) && bill.today >= '2000' && Array.isArray(bill.lots) && Array.isArray(bill.lines) && [...bill.lines].every(isLine)

export const isLine = (line: LineToTake) =>
  isObject(line) && isWhole(line.productId, 1) && isCount(line.quantity, 1) && (line.picked === null || (Array.isArray(line.picked) && isPicked([...line.picked], line.quantity)))

const isPicked = (all: PickedLot[], quantity: number) =>
  all.every((p) => isObject(p) && isWhole(p.lotId, 1) && isCount(p.quantity, 1)) && sum(all, 'quantity') === quantity && new Set(all.map((p) => p.lotId)).size === all.length
