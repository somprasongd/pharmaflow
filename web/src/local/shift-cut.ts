import Dexie from 'dexie'
import { inOrder, isBill, isLastNumber, type KeptBill, type LastNumber } from './bill'
import { thaiTime } from './clock'
import { nextCutoff } from './cutoffs'
import { newKey } from './new-key'
import { formKey, isSame, type Cutoffs, type SetInfo } from './sale-data'
import { keepNumber, seriesTables, type nextPlace } from './series-store'
import { addRow, openOf, unreadOf, type HereNow, type rowsOf, type ShiftRow } from './shift'

// Cuts the shift of this device at a time that the shop set, and goes on with the next one at once (test/scenarios/PAY-08.md, from S46 on). Whatever gets a number asks here first, so it is in the
// right shift also when no page was open at that time. Everything here is for within a transaction with sale, bills, shifts, server and numbers.

type Kept = Awaited<ReturnType<typeof rowsOf>>
type Place = NonNullable<Awaited<ReturnType<typeof nextPlace>>>
/** at: the time of the shop, which may be over or still to come. */
export interface Due { open: ShiftRow; at: number; mode: Cutoffs['mode'] }

/** The last bill of the shift. Every sale asks this, so it does not read all of them. */
async function lastBill(db: Dexie, open: ShiftRow) {
  const all = await seriesTables(db).numbers.toArray()
  const later = all.filter((n): n is LastNumber & typeof n => isSame(n, open) && isLastNumber(n) && inOrder(open, n) < 0).toSorted(inOrder).toReversed()
  for (const { series } of later) {
    const place = [open.shopId, open.deviceId, series]
    const bill = await db.table<KeptBill, string>('bills').where('[shopId+deviceId+series+seq]').between([...place, Dexie.minKey], [...place, Dexie.maxKey]).reverse().filter(isBill).first()
    if (bill) return inOrder(open, bill) < 0 ? bill : null
  }
  return null
}

/** When the shift that is open is cut, or people are told to close it. Null: never as it is now, or nobody can tell. One that went on by itself and has nothing in it yet needs neither. */
export async function dueOf(db: Dexie, { rows, damaged }: Kept): Promise<Due | null> {
  const plan = (await db.table<SetInfo, string>('sale').get(formKey))?.settings.cutoffs
  const open = openOf(rows)
  if (!plan || !open || unreadOf(rows, damaged).length) return null
  const [row, bill] = [rows.filter((r) => r.shiftId === open.shiftId && r.kind !== 'cut').at(-1), await lastBill(db, open)]
  if (!row && !bill) return null
  const last = bill && (!row || inOrder(row, bill) < 0) ? Date.parse(bill.content.soldAt) : row!.at
  // Who is only told goes on with the same shift, so what is sold after that time does not put it off. And no clock that was set back cuts twice at the same time.
  const after = Math.max(plan.mode === 'cut' ? last : open.at, open.cut?.at ?? 0)
  const times = plan.times.flatMap((time) => nextCutoff([time], Math.max(after, time.since)) ?? [])
  return times.length ? { open, at: Math.min(...times), mode: plan.mode } : null
}
export const isCutBy = (due: Due | null, now: number): due is Due => due?.mode === 'cut' && due.at <= now

/** The end of one shift and the beginning of the next. Nobody counted, so what is in the drawer is not known. */
export function cutRow({ setAt, ...device }: HereNow, { series, seq }: Place['next'], { open, at: cutAt }: Due, at: number): ShiftRow {
  const [id, shiftId] = [newKey(), newKey()]
  const text = JSON.stringify({ eventId: id, shiftId: open.shiftId, nextShiftId: shiftId, series, seq, kind: 'cut', at: thaiTime(at), cutAt: thaiTime(cutAt), isByProgram: true, epoch: device.epoch, setAt: new Date(setAt).toISOString() })
  return { ...device, id, shiftId, series, seq, at, staffId: null, kind: 'cut', amountSatang: null, isByProgram: true, has: 0, cut: { shiftId: open.shiftId, at: cutAt }, text }
}

/** Before something gets place, which happens now: the shift that it goes into, and its place after a cut. */
export async function cutFirst(db: Dexie, here: HereNow, kept: Kept, place: Place, now: number): Promise<{ open: ShiftRow | null; place: Place }> {
  const due = await dueOf(db, kept)
  if (!isCutBy(due, now)) return { open: openOf(kept.rows), place }
  const open = cutRow(here, place.next, due, now)
  await addRow(db, kept.rows, open)
  const last = { ...place.last, ...place.next }
  await keepNumber(seriesTables(db), here, last)
  return { open, place: { last, next: { ...place.next, seq: place.next.seq + 1 } } }
}
