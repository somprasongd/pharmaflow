import type { BillReturnRequest, Problem } from '@/api/api.gen.schemas'
import { getReturnGoodsUrl } from '@/api/sale'
import { askServer, json } from './ask'
import { isObject, isWhole } from './cart'
import { isTime, thaiTime } from './clock'
import type { Till } from './sale-data'
import { isSame } from './sale-store'
import { keepNumber, nextPlace, seriesTables } from './series-store'
import { addRow, isUnknown, join, rowsOf, shiftsOf, type Refusal, type ShiftRow } from './shift'
import { cutFirst } from './shift-cut'
import { hereNow } from './shift-store'
import type { Failed, Store } from './store'

// Gives money back for goods of a bill, once and for sure (test/scenarios/BIL-03.md, from S30 on). It keeps what it asks for before it asks, with a number of this device, so that a lost answer, a page that
// was closed or a device that was turned off leaves something here that is asked again. Nothing here goes into a log: it may say something about health.

/** For one answer. */
const patience = 30_000
/** One at a time in this browser, or what the server said of one could be noted after what it said later. */
const lock = 'pharmaflow-return'

/** id: a UUID (newKey), and the same one when somebody presses again, so that it is there once. With anything else than before it is another return, and gets another. billNo: null when the bill has none. isLooked: somebody was told that people still have to look at another return of this bill (waits_for_people). asks: what whoever is here saw and wants. */
export interface ToReturn { till: Till; id: string; billId: number; billNo: string | null; isLooked?: boolean; staffId: number; at: number; asks: Omit<BillReturnRequest, 'series' | 'seq' | 'staffId' | 'epoch'> }
/** returned: the money may be given now, amountSatang of it, and not before. refused: nothing came back, and nothing is asked any more. look_first: untold has another return of this bill. still_sending: this device gave some of it back without the server (return-here.ts), which does not know yet. waits_for_people: or which could not record it. unknown: nobody knows, so give no money. It is asked again by itself, and at once when somebody presses again.
 *  because: no_answer. not_in: nobody whom the server knows is here. server_error. not_told: the server said something that leaves it open. Or the store of this device cannot be used, and then it may not be asked again. */
export type Outcome = { is: 'returned'; no: string; amountSatang: number } | { is: 'refused'; because: Refusal } | { is: 'unknown'; because: 'no_answer' | 'not_in' | 'server_error' | 'not_told' | Failed['because'] }
/** One whose outcome nobody was told of. cashSatang: what of amountSatang is cash. over: that cash is of a shift that somebody closed since, or that was cut. */
export interface Untold extends Pick<ShiftRow, 'id' | 'at'> { staffId: number; billId: number; billNo?: string | null; amountSatang: number; cashSatang: number; over: 'closed' | 'cut' | null; outcome: Outcome }

const unknown = (because: Extract<Outcome, { is: 'unknown' }>['because']) => ({ is: 'unknown' as const, because })
const refused = (code: string) => ({ is: 'refused' as const, because: { code } })
const cashIn = ({ payments }: ToReturn['asks']) => payments.reduce((sum, p) => sum + (p.method === 'cash' ? p.amountSatang : 0), 0)
const isRight = ({ billId, staffId, at, asks: { amountSatang, payments } }: ToReturn) =>
  [billId, staffId].every((n) => isWhole(n, 1)) && isTime(at) && payments.every((p) => isWhole(p.amountSatang, 1)) && payments.reduce((sum, p) => sum + p.amountSatang, 0) === amountSatang

function outcomeOf(row: ShiftRow): Outcome {
  if (row.kind === 'unused') return { is: 'refused', because: row.back?.because ?? { code: 'unknown' } }
  return isUnknown(row) ? unknown('no_answer') : { is: 'returned', no: row.back?.no ?? '', amountSatang: row.back?.amountSatang ?? 0 }
}
/** The server looks for the return first. So only what it says after that tells that there is none: not that nobody is here, that this person may not, or that there is no such bill. */
const isSure = (status: number, code: string) => (status === 409 && code !== 'request_reused') || status === 422 || (status === 403 && code === 'needs_pharmacist')
function read(status: number, data: unknown): Outcome {
  if (status === 200 && isObject(data) && typeof data.no === 'string' && isWhole(data.amountSatang, 0)) return { is: 'returned', no: data.no, amountSatang: data.amountSatang }
  const { code, message, fields, line, amountSatang } = (data ?? {}) as Partial<Problem & Refusal>
  if (typeof code === 'string' && isSure(status, code)) return { is: 'refused', because: { code, message, fields, line, amountSatang } }
  return unknown(!status ? 'no_answer' : status === 401 ? 'not_in' : status >= 500 || status === 200 || status === 429 ? 'server_error' : 'not_told')
}

export function returnStore({ db, inOne, watch }: Store) {
  const [numbers, shifts] = [seriesTables(db), shiftsOf(db)]
  const all = [db.table('sale'), db.table('bills'), shifts, db.table('server'), numbers.held, numbers.numbers, db.table('events')]
  const mine = async () => { const here = await hereNow(db); return { here, ...(here ? await rowsOf(db, here) : { rows: [], damaged: [] }) } }

  const keep = (its: ToReturn) => inOne('rw', all, async (): Promise<{ is: 'kept' } | Outcome> => {
    const { till, id, billId, billNo, isLooked, staffId, at, asks } = its
    const [{ here, ...kept }, before] = [await mine(), await shifts.get(id)]
    const { rows } = kept
    if (before) return { is: 'kept' }
    if (!isRight(its)) return refused('wrong')
    if (!here || !isSame(here, till)) return refused('other_till')
    // Or somebody who opened the page again would give the money for the same goods twice.
    if (rows.some((r) => r.kind === 'return' && r.back && !r.back.isSeen && (r.back.billNo && billNo ? r.back.billNo === billNo : r.back.billId === billId))) return refused('look_first')
    // The server does not know of those yet, and would let the same goods come back twice.
    const alone = rows.filter((r) => r.gave && (r.gave.no ?? billNo) === (billNo ?? r.gave.no))
    if (alone.some((r) => r.sentTo !== here.epoch)) return refused('still_sending')
    if (!isLooked && alone.some((r) => r.isKept)) return refused('waits_for_people')
    const given = await nextPlace(db, numbers, here)
    if (!given) return refused('number_unknown')
    const { open, place } = await cutFirst(db, here, kept, given, at)
    const { setAt, ...device } = here
    const of = { ...place.next, staffId, epoch: here.epoch }
    const unused = JSON.stringify({ eventId: id, shiftId: open?.shiftId ?? null, ...of, kind: 'unused', at: thaiTime(at), setAt: new Date(setAt).toISOString() })
    await addRow(db, rows, { ...device, ...of, id, shiftId: open?.shiftId ?? '', at, kind: 'return', amountSatang: cashIn(asks), text: '', back: { billId, billNo, amountSatang: asks.amountSatang, asks: { ...asks, ...of }, unused } })
    if (open) await join(db, open)
    await keepNumber(numbers, here, { ...place.last, ...place.next })
    return { is: 'kept' }
  })

  async function ask(id: string, signal: AbortSignal): Promise<Outcome> {
    const found = await inOne('r', all, async () => { const { here, rows } = await mine(); return { epoch: here?.epoch, row: rows.find((r) => r.id === id) } })
    if ('is' in found) return unknown(found.because)
    const { row, epoch } = found
    if (!row?.back) return unknown('not_told') // it is of another till, or damaged
    const { asks, unused, ...back } = row.back
    if (!isUnknown(row)) return outcomeOf(row)
    if (!asks || !unused) return unknown('not_told') // damaged, so it cannot be asked
    const sent = json(asks)
    const { status, data } = await askServer(getReturnGoodsUrl(back.billId), { ...sent, headers: { ...sent.headers, 'Idempotency-Key': id }, cache: 'no-store', signal })
    const its = read(status, data)
    if (its.is === 'unknown') return its
    const kept = await inOne('rw', [shifts], async () => {
      if (its.is === 'returned') await shifts.update(id, { kind: 'return', text: '', sentTo: epoch, back: { ...back, no: its.no } })
      else await shifts.where('id').equals(id).filter(isUnknown).modify({ kind: 'unused', text: unused, back: { ...back, because: its.because } })
      return null
    })
    // The server has it, and says so again the next time. What it refused is asked again as well, and it might not refuse it then.
    return kept && its.is === 'refused' ? unknown(kept.because) : its
  }
  /** Without HTTPS there is no lock. Then two tabs may ask for the same one, and the server records it once. */
  const askAlone = (id: string, signal: AbortSignal) => { const { locks } = navigator as { locks?: LockManager }; return locks ? locks.request(lock, () => ask(id, signal)) : ask(id, signal) }

  return {
    /** The one way to give money back. */
    giveBack: async (its: ToReturn, within = patience): Promise<Outcome> => {
      const is = await keep(its)
      return is.is === 'kept' ? askAlone(its.id, AbortSignal.timeout(within)) : is.is === 'failed' ? unknown(is.because) : is
    },
    /** What nobody was told of yet, or nobody knows, the first one first. For a page that was closed meanwhile. */
    untold: () => inOne('r', all, async () => {
      const { rows } = await mine()
      const over = new Map(rows.flatMap((r): [string, 'closed' | 'cut'][] => (r.kind === 'close' ? [[r.shiftId, 'closed']] : r.cut ? [[r.cut.shiftId, 'cut']] : [])))
      return rows.flatMap((r): Untold[] => (r.back && !r.back.isSeen ? [{ id: r.id, at: r.at, staffId: r.staffId!, billId: r.back.billId, billNo: r.back.billNo, amountSatang: r.back.amountSatang, cashSatang: r.amountSatang ?? 0, over: over.get(r.shiftId) ?? null, outcome: outcomeOf(r) }] : []))
    }),
    /** For whoever begins a return. Null: nobody knows which till this browser is now. */
    till: () => inOne('r', all, async (): Promise<Till | null> => { const here = await hereNow(db); return here && { shopId: here.shopId, deviceId: here.deviceId } }),
    /** seen: somebody was told, also in another tab, so the money may have been given. waits: nobody was. none: it was never kept, and so never asked. */
    standing: (id: string) => inOne('r', [shifts], async () => { const row = await shifts.get(id); return { as: !row ? 'none' as const : row.back?.isSeen ? 'seen' as const : 'waits' as const } }),
    /** Somebody was told. */
    see: (id: string) => inOne('rw', [shifts], () => shifts.where('id').equals(id).filter((r) => !!r.back && !isUnknown(r)).modify((r) => { r.back!.isSeen = true })),
    watch: (tell: () => void) => watch(['shifts'], tell),

    // For event-send.ts, which asks until it is known.
    toSend: () => inOne('r', all, async () => (await mine()).rows.filter(isUnknown).map(({ id, text }) => ({ id, text }))),
    give: async (some: { id: string }[], signal: AbortSignal) => {
      const left: string[] = []
      for (const { id } of some) {
        const its = await askAlone(id, signal)
        if (its.is !== 'unknown') continue
        if (its.because === 'server_error' || its.because === 'no_answer') return 'busy' as const // the others go first then, as it may be only this one
        if (its.because !== 'not_told') return 'later' as const
        left.push(id)
      }
      return left
    },
    answered: () => Promise.resolve([]),
    watchEvents: (tell: () => void) => watch(['shifts', 'sale', 'server'], tell),
  }
}
