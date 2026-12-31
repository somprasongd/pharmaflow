import Dexie from 'dexie'
import { inOrder, isBill, isLastNumber, type KeptBill } from './bill'
import { thaiTime } from './clock'
import { nextCutoff } from './cutoffs'
import { newKey } from './new-key'
import { isSameHere } from './origin'
import { formKey, isSame, type Cutoffs, type SetInfo } from './sale-data'
import { keepNumber, seriesTables, type nextPlace } from './series-store'
import { addRow, openOf, unreadOf, type HereNow, type rowsOf, type ShiftRow } from './shift'

// Cuts the shift of this device at a time that the shop set, and goes on with the next one at once (test/scenarios/PAY-08.md, from S46 on). Whatever gets a number asks here first, so it is in the
// right shift also when no page was open at that time. Everything here is for within a transaction with sale, bills, shifts, server and numbers.

type Kept = Awaited<ReturnType<typeof rowsOf>>
type Place = NonNullable<Awaited<ReturnType<typeof nextPlace>>>
/** at: the time of the shop, which may be over or still to come. */
export interface Due { open: ShiftRow; at: number; mode: Cutoffs['mode'] }

/** The last bill of the shift that is so. Every sale asks this, so it does not read all of them. */
const lastBill = (db: Dexie, open: ShiftRow, isSo = isBill) => seriesTables(db).numbers.filter((n) => isSame(n, open) && isLastNumber(n) && inOrder(open, n) < 0).toArray()
  .then((all) => Promise.all(all.map(({ shopId, deviceId, series }) => db.table<KeptBill, string>('bills').where('[shopId+deviceId+series+seq]').between([shopId, deviceId, series, Dexie.minKey], [shopId, deviceId, series, Dexie.maxKey]).filter(isSo).last())))
  .then((all) => all.filter((b) => b !== undefined && isSameHere(b, open) && inOrder(open, b) < 0).toSorted((a, b) => inOrder(a!, b!)).at(-1))

/** When the shift that is open is cut, or people are told to close it. Null: never as it is now, or nobody can tell. One that went on by itself and has nothing in it yet needs neither. Not async, as in origin.ts. */
export function dueOf(db: Dexie, { rows, damaged }: Kept): PromiseLike<Due | null> {
  const open = openOf(rows)
  if (!open || unreadOf(rows, damaged).length) return Promise.resolve(null)
  return Promise.all([db.table<SetInfo, string>('sale').get(formKey), lastBill(db, open), lastBill(db, open, (b): b is KeptBill => isBill(b) && !b.isNoShift)]).then(([info, any, bill]) => {
    const plan = info?.settings.cutoffs
    const row = rows.filter((r) => r.shiftId === open.shiftId && r.kind !== 'cut' && r.kind !== 'unused').at(-1)
    if (!plan || (!row && !any)) return null
    // One that was kept without a shift cut nothing, so the time before it is still to be cut.
    const last = bill && (!row || inOrder(row, bill) < 0) ? Date.parse(bill.content.soldAt) : (row ?? open).at
    // Who is only told goes on with the same shift, so what is sold after that time does not put it off. Never from before the shift began: a clock that was set back cuts no second time at the same time.
    const after = Math.max(open.at, plan.mode === 'cut' ? last : 0)
    const times = plan.times.flatMap((time) => nextCutoff([time], Math.max(after, time.since)) ?? [])
    return times.length ? { open, at: Math.min(...times), mode: plan.mode } : null
  })
}
export const isCutBy = (due: Due | null, now: number): due is Due => due?.mode === 'cut' && due.at <= now

/** The end of one shift and the beginning of the next. Nobody counted, so what is in the drawer is not known. */
export function cutRow({ setAt, ...device }: HereNow, { series, seq }: Place['next'], { open, at: cutAt }: Due, at: number): ShiftRow {
  const [id, shiftId] = [newKey(), newKey()]
  const text = JSON.stringify({ eventId: id, shiftId: open.shiftId, nextShiftId: shiftId, series, seq, kind: 'cut', at: thaiTime(at), cutAt: thaiTime(cutAt), isByProgram: true, epoch: device.epoch, setAt: new Date(setAt).toISOString() })
  return { ...device, id, shiftId, series, seq, at, staffId: null, kind: 'cut', amountSatang: null, isByProgram: true, has: 0, cut: { shiftId: open.shiftId, at: cutAt }, text }
}

/** Before something gets place, which happens now: the shift that it goes into, and its place after a cut. Not async, as in origin.ts. */
export const cutFirst = (db: Dexie, here: HereNow, kept: Kept, place: Place, now: number) => dueOf(db, kept).then((due): { open: ShiftRow | null; place: Place } | PromiseLike<{ open: ShiftRow; place: Place }> => {
  if (!isCutBy(due, now)) return { open: openOf(kept.rows), place }
  const [open, last] = [cutRow(here, place.next, due, now), { ...place.last, ...place.next }]
  return addRow(db, kept.rows, open).then(() => keepNumber(seriesTables(db), here, last)).then(() => ({ open, place: { last, next: { ...place.next, seq: place.next.seq + 1 } } }))
})
