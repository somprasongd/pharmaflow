import type { Dexie } from 'dexie'
import { codeOf, isLastNumber, readNumber, type KeptBill, type LastNumber } from './bill'
import { isObject } from './cart'
import { newKey } from './new-key'
import { formKey, tillIn, type SetInfo, type Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import type { Failed, Store } from './store'

// The series of bill numbers that this browser may use, and the last number of each (test/scenarios/OFF-01.md, from S121 on). The server
// gives a series to a key, and never the same one to two keys. So there is no number twice as long as a last number is only used with
// the key that it was made with, and nothing here is ever deleted but the key and what it holds.

interface KeyRow { key: 'store'; store: string }
/** What a device uses for its next bill. of: the key that got it. With another one now, it is used until that one gets its own. */
interface HeldRow { key: string; series: string; of: string; epoch: string }
type NumberRow = LastNumber & Till

/** Who is signed in, as GET /api/me says it. A device keeps its code, until the server is restored: then one with the same deviceId may have another. */
export interface Who { shopId: number; code: string }
/** What the server is asked with. held: null also when the series is of another code. series: what the next bill gets until then, or null. isNeeded: this key was not given one in this epoch. */
export interface AskedSeries { is: 'asking'; till: Till; epoch: string; store: string; held: string | null; series: string | null; isNeeded: boolean }
/** Ask again after replaced and changed. replaced: there is a new key now, as another browser was this device since, or as nobody can tell what
 *  the last number was. changed: the answer is for what was here before. */
export type Taken = { is: 'taken'; series: string } | { is: 'refused'; because: 'replaced' | 'changed' | 'other_till' | 'wrong' } | Failed

const refused = (because: 'replaced' | 'changed' | 'other_till' | 'wrong') => ({ is: 'refused' as const, because })
const rowOf = ({ shopId, deviceId }: Till) => `${shopId} ${deviceId}`
export const seriesTables = (db: Dexie) => ({ held: db.table<KeyRow | HeldRow, string>('series'), numbers: db.table<NumberRow, [number, number, string]>('numbers') })
type Tables = ReturnType<typeof seriesTables>

/** The old key is never used again. Not async: after some of those, one in another, Dexie does not know any more which transaction it is in. */
function startOver({ held }: Tables) {
  const store = newKey()
  return held.put({ key: 'store', store }).then(() => store)
}
/** Nobody can tell which number comes next in the series that this device uses, so it needs another. */
export const dropSeries = (tables: Tables, till: Till) => tables.held.delete(rowOf(till)).then(() => startOver(tables))
/** In a transaction. The last number of the series that this device uses. Null: it has none, also when that cannot be read. Then it has a new key. */
export async function lastNumberOf(tables: Tables, till: Till): Promise<LastNumber | null> {
  const row = (await tables.held.get(rowOf(till))) as HeldRow | undefined
  if (!row) return null
  const last = codeOf(row.series) === null ? null : await tables.numbers.get([till.shopId, till.deviceId, row.series])
  if (isLastNumber(last)) return last
  await dropSeries(tables, till)
  return null
}
/** Whether the server said since this epoch which series this device uses. Before that no bill is sent to it. */
export const isAnswered = ({ held }: Tables, till: Till, epoch: string) => held.get(rowOf(till)).then((row) => (row as HeldRow | undefined)?.epoch === epoch)
/** In the same transaction as the bill. */
export const keepNumber = ({ numbers }: Tables, { shopId, deviceId }: Till, last: LastNumber) => numbers.put({ shopId, deviceId, ...last })

type Place = Pick<LastNumber, 'series' | 'seq'>
/** The last place that an event of a shift has in each series, in the table of origin.ts. Bills ask this and not those events, as they have to get their numbers also when nothing of the shifts can be read. */
const shiftPlaces = (db: Dexie) => db.table<{ key: string; seq: number }, string>('server')
const placeKey = (till: Till, series: string) => `shift ${rowOf(till)} ${series}`
/** In the same transaction as the event of the shift. */
export const keepShiftPlace = (db: Dexie, till: Till, { series, seq }: Place) => shiftPlaces(db).put({ key: placeKey(till, series), seq })
/** In a transaction. Whether a bill or an event here (unlock-store.ts, shift.ts) has this place in the series, or a later one. */
export const isGiven = (db: Dexie, till: Till, { series, seq }: Place) => Promise.all([
  shiftPlaces(db).get(placeKey(till, series)).then((row) => row !== undefined && !(row.seq < seq)),
  ...['bills', 'events'].map((its) => db.table(its).where('[shopId+deviceId+series+seq]').between([till.shopId, till.deviceId, series, seq], [till.shopId, till.deviceId, series, Infinity]).count()),
]).then((all) => all.some(Boolean))

/** In a transaction. The last number of the series that this device uses, and the place after it. Null: nobody can tell which that is, and then it asks for another series. */
export async function nextPlace(db: Dexie, tables: Tables, till: Till) {
  const last = await lastNumberOf(tables, till)
  if (!last) return null
  const next = { series: last.series, seq: last.seq + 1 }
  if (!(await isGiven(db, till, next))) return { last, next }
  await dropSeries(tables, till)
  return null
}

/** A bill has its number twice. One from before there were series was of the first, so when no number of it can be read it may be any of that. */
function mayBeOf({ series: its, no, content }: KeptBill, series: string) {
  const read = [no, isObject(content) ? content.no : null].flatMap((each) => readNumber(each)?.series ?? [])
  return its === series || read.includes(series) || (read.length < 2 && codeOf(its) === null && codeOf(series) === series)
}

export function seriesStore({ db, inOne, watch }: Store) {
  const [rows, bills, tables] = [db.table<TillRow | SetInfo, string>('sale'), db.table<KeptBill, string>('bills'), seriesTables(db)]
  const all = [rows, bills, tables.held, tables.numbers, db.table('events'), db.table('server')]

  async function now(who: Who): Promise<AskedSeries | { is: 'none' }> {
    const [till, info] = [tillIn(await rows.get('till')), (await rows.get(formKey)) as SetInfo | undefined]
    if (!till || !info || till.shopId !== who.shopId) return { is: 'none' }
    const last = await lastNumberOf(tables, till)
    // Somebody signed in as another device, and its set did not come yet. Then the answer is for that one, and take refuses it. Or the server
    // was restored, and gave this device another code.
    const isOther = last !== null && codeOf(last.series) !== who.code
    const [key, row] = [(await tables.held.get('store')) as KeyRow | undefined, (await tables.held.get(rowOf(till))) as HeldRow | undefined]
    const store = typeof key?.store === 'string' ? key.store : await startOver(tables)
    const isMine = !isOther && row?.of === store
    return { is: 'asking', till, epoch: info.epoch, store, held: isMine ? row.series : null, series: isOther ? null : (last?.series ?? null), isNeeded: !isMine || row.epoch !== info.epoch }
  }

  return {
    /** Before the server is asked. It makes the key, so that all tabs ask with the same one. none: there is no set of this shop or device yet. */
    asking: (who: Who): Promise<AskedSeries | { is: 'none' } | Failed> => inOne('rw', all, () => now(who)),

    /** sent: what the server answered to asked, as it came (POST /api/bill-series). */
    take: async (sent: unknown, asked: AskedSeries, who: Who): Promise<Taken> => {
      const its = tillIn(sent)
      const { series, isLast } = isObject(sent) ? sent : {}
      if (!its || typeof series !== 'string' || typeof isLast !== 'boolean') return refused('wrong')
      if (!isSame(its, asked.till)) return refused('other_till')
      if (codeOf(series) !== who.code) return refused('wrong')
      return inOne('rw', all, async (): Promise<Taken> => {
        const is = await now(who)
        if (is.is === 'none' || !isSame(is.till, its)) return refused('other_till')
        if (is.store !== asked.store || is.held !== asked.held || is.epoch !== asked.epoch) return refused('changed')
        const last = await tables.numbers.get([its.shopId, its.deviceId, series])
        const isUsed = !last && (await bills.filter((b) => isSame(b, its) && mayBeOf(b, series)).count()) + Number(await isGiven(db, its, { series, seq: 0 })) > 0
        if (!isLast || isUsed || (last && !isLastNumber(last))) {
          await startOver(tables)
          return refused('replaced')
        }
        if (!last) await keepNumber(tables, its, { series, seq: 0, period: '', n: 0 })
        if (is.isNeeded || is.held !== series) await tables.held.put({ key: rowOf(its), series, of: is.store, epoch: is.epoch })
        return { is: 'taken', series }
      })
    },

    watch: (tell: () => void) => watch(['sale', 'series'], tell),
  }
}
