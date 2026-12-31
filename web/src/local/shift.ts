import type { Dexie } from 'dexie'
import type { BillReturnConflict, BillReturnedLineCondition, BillReturnRequest, Problem } from '@/api/api.gen.schemas'
import { inOrder, isBill, type KeptBill } from './bill'
import { isObject, isWhole } from './cart'
import { isTime, thaiTime } from './clock'
import { newKey } from './new-key'
import { isSameHere, type Here } from './origin'
import { keepShiftPlace } from './series-store'

// What happened to the cash of this device, one row for each time (test/scenarios/PAY-03.md, from S41 on). The device has the shifts, and the
// server only what is sent of them. Everything here is for within a transaction: bill-store.ts opens a shift with a bill, and shift-store.ts does the rest.

interface Pieces { pieces?: { valueSatang: number; qty: number }[] | null }
/** As the server takes it (ShiftEvents in api/openapi.yaml). Null: not known, which is never 0. */
export type What =
  | { kind: 'open'; amountSatang: number | null; isByProgram?: true }
  | { kind: 'cash_in' | 'cash_out'; amountSatang: number; reason: string }
  | ({ kind: 'count'; amountSatang: number; unknownReturns?: string[] } & Pieces)
  | ({ kind: 'close'; amountSatang: number; reason?: string | null; removedSatang?: number | null; shownExpectedSatang?: number | null; shownCashSatang?: number | null } & Pieces)
  | ({ kind: 'settle'; amountSatang: number; isClosing: boolean; reason?: string | null; removedSatang?: number | null; settles?: string[]; unknownReturns?: string[] } & Pieces)
/** What is here of a return (return-store.ts). billNo: what people call the bill, also after a restore. Null: it has none. Missing: made before that was kept. asks and unused: what the server is asked, and what it hears once it refused that. Neither is there any more when it is over, and with them what somebody typed and what came
 *  back. no: of the return, once the server has it. because: why it does not. isSeen: somebody was told which of the two. */
export interface Back { billId: number; billNo?: string | null; amountSatang: number; asks?: BillReturnRequest; unused?: string; no?: string; because?: Refusal; isSeen?: true }
/** What is here of a return that this device made without a server (return-here.ts). bill: its id here. no: of the bill. lines: what came back, until the bill goes. text of the row is what is sent. */
export interface Gave { bill: string; no: string; amountSatang: number; isVoid: boolean; lines: { line: number; lotId: number | null; qty: number; condition: BillReturnedLineCondition }[] }
/** code: as the server says it, or why this device did not ask. */
export type Refusal = { code: string } & Partial<BillReturnConflict> & Pick<Problem, 'fields'>
/** text: what is sent, always the very same. Empty for a return that the server decides, which is sent in another way. A return has in amountSatang what of it was cash, and sentTo once the server has it. When that refuses it the row becomes unused. sentTo: the epoch of the server that has it. After a restore that is another one, so it goes again.
 *  isKept: that server only keeps it for people. isLeft: somebody was told that the server that is there now never takes it.
 *  cut: only of cut, which is the open of the next shift too: the shift that it ended, and the time of the shop. staffId null: nobody did it.
 *  nth: only of open and cut, which shift of this device it is, as another series may be a lower one than that before. over: only of these, the rows that nobody could read when somebody began anew: they do not count any more. has: only of these, how many bills and events the shift has, so that one that is gone or damaged is missed. floatSatang: only of a count while the float was not
 *  known, what it was then. later: of a count, or a close, of the whole drawer for shifts that were cut before (shift-later.ts): which ones, the returns that nobody knew the outcome of then, and what was taken out with it. */
export interface ShiftRow extends Here {
  id: string; shiftId: string; series: string; seq: number; epoch: string; at: number; staffId: number | null; kind: Exclude<What['kind'], 'settle'> | 'cut' | 'return' | 'unused'; cut?: { shiftId: string; at: number }; back?: Back; gave?: Gave; amountSatang: number | null; isByProgram?: true
  text: string; sentTo?: string; isKept?: true | undefined; isLeft?: true; nth?: number; over?: string[]; has?: number; floatSatang?: number | null; later?: { of: string[]; unknown: string[]; removedSatang: number }
}
/** The server keeps no longer one. In bytes. */
const longest = 8000
const kinds: readonly unknown[] = ['open', 'cut', 'count', 'cash_in', 'cash_out', 'close', 'return', 'unused'] satisfies ShiftRow['kind'][]

export const shiftsOf = (db: Dexie) => db.table<ShiftRow, string>('shifts')

/** A shift begins with it. */
export const isBegin = ({ kind }: { kind?: unknown }) => kind === 'open' || kind === 'cut'
const isGave = (x: unknown) => isObject(x) && typeof x.bill === 'string' && isWhole(x.amountSatang, 0) && Array.isArray(x.lines) && x.lines.every((l) => isObject(l) && isWhole(l.line, 1) && isWhole(l.qty, 1))
const isRow = (x: unknown): boolean => isObject(x) && [x.id, x.shiftId, x.series, x.text].every((each) => typeof each === 'string') && isWhole(x.seq, 1) && isTime(x.at) &&
  kinds.includes(x.kind) && (x.kind !== 'return' || isObject(x.back) || isGave(x.gave)) && (x.kind !== 'cut' || (isObject(x.cut) && typeof x.cut.shiftId === 'string' && isTime(x.cut.at))) && (x.later === undefined || (isObject(x.later) && Array.isArray(x.later.of) && Array.isArray(x.later.unknown) && isWhole(x.later.removedSatang, 0))) && (!isBegin(x) || (isWhole(x.nth, 1) && (x.over === undefined || Array.isArray(x.over)))) && (isWhole(x.amountSatang, 0) || (isBegin(x) && x.amountSatang === null))
/** Now, and the data to sell with that is here: which database the server had, and its time then (soldWith of a bill). */
export type HereNow = Here & { epoch: string; setAt: number }
/** After another epoch it is the same server, restored, only when both of these are known. Otherwise nobody can tell (OFF-01/S151). */
const isSure = (r: ShiftRow, here: HereNow) => r.epoch === here.epoch || [r.installation, r.deviceAddedAt, here.installation, here.deviceAddedAt].every((each) => each !== undefined)
/** rows: those of this very device that can be read, in their order. damaged: all others that may be of it. */
export const rowsOf = (db: Dexie, here: HereNow) => shiftsOf(db).toArray().then((all) => ({
  rows: all.filter((r) => isRow(r) && isSameHere(r, here) && isSure(r, here)).toSorted(inOrder),
  damaged: all.filter((r) => !isRow(r) && (isSameHere(r, here) ? isSure(r, here) : !(isWhole(r.shopId, 1) && isWhole(r.deviceId, 1)))),
}))
const nthOf = ({ nth = 0 }: ShiftRow) => nth
/** Those that were opened, the last one first. */
export const opensOf = (rows: readonly ShiftRow[]) => rows.filter(isBegin).toSorted((a, b) => nthOf(b) - nthOf(a))
/** The one that is open now: only the last one may be. */
export function openOf(rows: readonly ShiftRow[]) {
  const [last] = opensOf(rows)
  return last && !rows.some((r) => r.kind === 'close' && r.shiftId === last.shiftId) ? last : null
}
/** What became of the shift that this is of, for whoever still holds its cash. Null: it goes on. */
export const overOf = (rows: readonly ShiftRow[], { shiftId }: ShiftRow) => (rows.some((r) => r.kind === 'close' && r.shiftId === shiftId) ? 'closed' as const : rows.some((r) => r.cut?.shiftId === shiftId) ? 'cut' as const : null)
/** Of those that are damaged: what may have opened or closed a shift since somebody last began anew. Without any other only some cash is not known. */
export const unreadOf = (rows: readonly ShiftRow[], damaged: readonly ShiftRow[]) =>
  damaged.filter((r) => !['count', 'cash_in', 'cash_out', 'return', 'unused'].includes(r.kind) && !opensOf(rows)[0]?.over?.includes(r.id))
/** The count that says what was in the drawer when the shift before this one was cut. */
export const laterIn = (rows: readonly ShiftRow[], { shiftId, cut }: ShiftRow) => rows.find((r) => r.shiftId === shiftId && cut && r.later?.of.includes(cut.shiftId))
/** The count that says what was in the drawer at first: that one, or the first one when nobody said it. */
export const toldIn = (rows: readonly ShiftRow[], open: ShiftRow) =>
  laterIn(rows, open) ?? (open.amountSatang === null ? rows.find((r) => r.shiftId === open.shiftId && typeof r.floatSatang === 'number') : undefined)
/** The returns that nobody knew the outcome of when somebody counted. */
export function namedIn({ later, text }: ShiftRow): readonly unknown[] {
  if (later) return later.unknown
  try { const its: unknown = JSON.parse(text); return isObject(its) && Array.isArray(its.unknownReturns) ? its.unknownReturns : [] } catch { return [] }
}
/** What was in the drawer at first, as far as anybody knows. */
export function floatOf(rows: readonly ShiftRow[], open: ShiftRow) {
  const its = toldIn(rows, open)
  if (!its) return open.amountSatang
  // The money of a return of a shift before was still there, and nobody knew. One of this shift is in its own sum.
  const paid = rows.filter((r) => r.kind === 'return' && !isUnknown(r) && r.shiftId !== open.shiftId && namedIn(its).includes(r.id))
  return paid.reduce((sum, r) => sum === null ? null : sum - r.amountSatang!, its.floatSatang ?? null)
}

/** Null: what is sent of it is too long. */
export function rowFrom(here: HereNow, { series, seq }: Pick<ShiftRow, 'series' | 'seq'>, { id = newKey(), shiftId = newKey(), staffId, at }: { id?: string; shiftId?: string; staffId: number; at: number }, { kind, ...more }: What): ShiftRow | null {
  const { shopId, deviceId, installation, deviceAddedAt, epoch, setAt } = here
  const text = JSON.stringify({ eventId: id, shiftId, series, seq, kind, at: thaiTime(at), staffId, epoch, setAt: new Date(setAt).toISOString(), ...more })
  if (new TextEncoder().encode(text).length > longest) return null
  const its = 'isClosing' in more ? { kind: more.isClosing ? 'close' as const : 'count' as const, later: { of: more.settles ?? [], unknown: more.unknownReturns ?? [], removedSatang: more.removedSatang ?? 0 } } : { kind: kind as Exclude<typeof kind, 'settle'> }
  return { shopId, deviceId, installation, deviceAddedAt, epoch, id, shiftId, series, seq, at, staffId, ...its, amountSatang: more.amountSatang, ...('isByProgram' in more && { isByProgram: true }), ...(kind === 'open' && { has: 0 }), text }
}
/** rows: what is here before it. over: see ShiftRow. Of all rows there are at least as many as shifts, so nth is after that of a damaged one too, which may be read again later.
 *  What was noted of bills apart is of the shift before from then on, and nobody asks for that any more. */
export const addRow = (db: Dexie, rows: readonly ShiftRow[], row: ShiftRow, over = opensOf(rows)[0]?.over) =>
  shiftsOf(db).count().then((n) => shiftsOf(db).add(isBegin(row) ? { ...row, nth: Math.max(n, nthOf(opensOf(rows)[0] ?? row)) + 1, ...(over && { over }) } : row)).then(() => keepShiftPlace(db, row, row))
    .then(() => (row.kind === 'open' || row.kind === 'close' ? apartsOf(db).filter((b) => isSameHere(b, row)).delete() : 0))
/** Something more is in this shift. */
export const join = (db: Dexie, { id, has }: ShiftRow) => shiftsOf(db).update(id, { has: (has ?? NaN) + 1 })

/** What a bill put in the drawer: rounded, and without the change. Null: nobody can say. */
function cashOf({ content: { payments, cash } }: KeptBill) {
  const all: unknown[] = Array.isArray(payments) ? payments.filter((p: unknown) => !isObject(p) || p.method === 'cash').map((p: unknown) => isObject(p) && p.amount) : [cash?.amount]
  return all.every((n) => isWhole(n, 0)) ? all.reduce((sum: number, n) => sum + n, 0) : null
}
const apartOf = (db: Dexie) => db.table<Here & Pick<KeptBill, 'id' | 'series' | 'seq'> & { key: string }, string>('server')
const apartsOf = (db: Dexie) => apartOf(db).where('key').startsWith('apart ')
/** Whether no shift was opened or closed since this bill was kept without one. */
export const isApart = (db: Dexie, { id }: KeptBill) => apartOf(db).get(`apart ${id}`).then((row) => row !== undefined)
/** Together with a bill that no shift counts: once that is damaged or gone nobody else would miss it. The table is that of origin.ts. */
export const noteApart = (db: Dexie, { shopId, deviceId, installation, deviceAddedAt }: Here, { id, series, seq }: KeptBill) =>
  apartOf(db).put({ key: `apart ${id}`, id, shopId, deviceId, installation, deviceAddedAt, ...(series !== undefined && { series }), seq })
/** Nobody knows yet whether the server has this return, so nobody gave the money. */
export const isUnknown = ({ kind, sentTo, gave }: ShiftRow) => kind === 'return' && sentTo === undefined && !gave
/** satang: the cash of an open shift without the float. Null: something of it is gone, also as it was old, or cannot be read, so nobody knows. mark: another one whenever there is
 *  something more in the shift, or less. It says nothing of how much, so it is also for whoever may not see that. */
export const netOf = (db: Dexie, rows: readonly ShiftRow[], open: ShiftRow) => netsOf(db, rows, [open]).then(([net]) => net!)
/** The same of several, also of those that were cut, up to then. Not async, as in origin.ts. */
export const netsOf = (db: Dexie, rows: readonly ShiftRow[], begins: readonly ShiftRow[]) =>
  Promise.all([db.table<KeptBill, string>('bills').filter((b) => isBill(b) && isSameHere(b, begins[0]!)).toArray(), apartsOf(db).filter((b) => isSameHere(b, begins[0]!)).toArray()])
    .then(([bills, aparts]) => begins.map((open) => netIn(bills, aparts, rows, open)))
function netIn(kept: readonly KeptBill[], aparts: readonly Pick<KeptBill, 'id' | 'series' | 'seq'>[], rows: readonly ShiftRow[], open: ShiftRow) {
  const end = rows.find((r) => r.cut?.shiftId === open.shiftId)
  const isIn = (b: Pick<KeptBill, 'series' | 'seq'>) => inOrder(open, b) < 0 && (!end || inOrder(b, end) < 0)
  const bills = kept.filter(isIn)
  const moved = rows.filter((r) => r.shiftId === open.shiftId && r.id !== open.id)
  const isBack = (r: ShiftRow) => r.kind === 'return' && !isUnknown(r)
  const mark = `${bills.length} ${moved.length + moved.filter(isBack).length}`
  if (bills.filter((b) => !b.isNoShift).length + moved.length !== open.has) return { satang: null, mark }
  const here = new Set(bills.map((b) => b.id))
  if (aparts.some((b) => isIn(b) && !here.has(b.id))) return { satang: null, mark }
  const all = [...bills.map(cashOf), ...moved.map((r) => (r.kind === 'cash_in' ? r.amountSatang : r.kind === 'cash_out' || isBack(r) ? -r.amountSatang! : r.kind === 'count' ? -(r.later?.removedSatang ?? 0) : 0))]
  return { satang: all.reduce((sum, n) => (sum === null || n === null ? null : sum + n), 0), mark }
}
