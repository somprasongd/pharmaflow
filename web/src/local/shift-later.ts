import type { Dexie } from 'dexie'
import { floatOf, isBegin, isUnknown, laterIn, namedIn, netsOf, opensOf, toldIn, type ShiftRow } from './shift'

// Somebody counts the whole drawer once for all shifts that were cut before (test/scenarios/PAY-08.md, from S91 on). What is there without the cash since the last cut was there at that cut, and the difference of all of them is
// at the last one, just as internal/modules/sale/shift_later.go works it out. Everything here is for within a transaction.

/** The server keeps no event that is longer than for so many. Those before wait for the next count. */
const most = 100
/** The shifts that were cut, and that nobody closed or counted since. */
export const waitsOf = (rows: readonly ShiftRow[]) =>
  rows.flatMap(({ cut }) => (cut && !rows.some((r) => r.later?.of.includes(cut.shiftId) || (r.kind === 'close' && r.shiftId === cut.shiftId)) ? [cut] : []))
/** Those that went on one after the other until this one, the last one first. */
function before(rows: readonly ShiftRow[], open: ShiftRow) {
  const all: ShiftRow[] = []
  for (let at: ShiftRow | undefined = open; at?.cut;) {
    const id: string = at.cut.shiftId
    at = rows.find((r) => isBegin(r) && r.shiftId === id)
    if (at) all.push(at)
  }
  return all
}

/** Those whose returns may still have their money in the drawer: back to the one in which somebody said what was there at first. */
function sinceSaid(rows: readonly ShiftRow[]) {
  const opens = opensOf(rows)
  const said = opens.findIndex((r) => r.amountSatang !== null)
  return (said < 0 ? opens : opens.slice(0, said + 1)).map((r) => r.shiftId)
}

/** net and mark: of the shift that is open (netOf). While others wait for a count, mark also changes with what is in those. It does as well once the outcome of a return is known whose money a count had in it, or this one would. And cutSatang is how much there should have been when the last one was cut.
 *  Null: not known, as nobody knows what was there at first, or something of one is gone. Not async, as in origin.ts. */
export function cashNow(db: Dexie, rows: readonly ShiftRow[], open: ShiftRow) {
  const last = waitsOf(rows).at(-1)
  const all = last ? before(rows, open) : []
  // What was counted for one is known from there on.
  const from = all.findIndex((r) => laterIn(rows, r))
  const chain = from < 0 ? all : all.slice(0, from + 1)
  const [ids, told] = [sinceSaid(rows), toldIn(rows, open)]
  const known = rows.filter((r) => r.kind === 'return' && !isUnknown(r) && (last ? ids.includes(r.shiftId) : told && namedIn(told).includes(r.id))).length
  return netsOf(db, rows, [open, ...chain]).then(([own, ...nets]) => {
    let [sum, cutSatang, first] = [0, null as number | null, open]
    for (const [i, { satang }] of last?.shiftId === open.cut?.shiftId ? nets.entries() : []) {
      if (satang === null) break
      sum += satang
      // The one farthest back stays, so that what was missing before a count during a shift is not lost.
      const float = floatOf(rows, chain[i]!)
      if (float !== null) [cutSatang, first] = [float + sum, chain[i]!]
    }
    // The money of a return that this one tells of, and the count that told the float did not, may have been in that too, and nobody knows.
    const its = laterIn(rows, first) ? undefined : toldIn(rows, first)
    if (its && laterFor(rows).unknownReturns?.some((id) => !namedIn(its).includes(id))) cutSatang = null
    return { net: own!.satang, mark: [own!, ...nets].map(({ mark }) => mark).join(' · ') + (last || told ? ` · ${known}` : ''), cutSatang }
  })
}

/** What the server has to know besides what somebody counted. A return of one that was counted before may still have its money in the drawer. */
export function laterFor(rows: readonly ShiftRow[]) {
  const ids = sinceSaid(rows)
  const unknownReturns = rows.filter((r) => isUnknown(r) && ids.includes(r.shiftId)).map((r) => r.id)
  return { settles: waitsOf(rows).map((cut) => cut.shiftId).slice(-most), ...(unknownReturns.length && { unknownReturns }) }
}
