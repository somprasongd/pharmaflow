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

/** Who is signed in, as GET /api/me says it. A device keeps its code, and no other of the shop ever gets it. */
export interface Who { shopId: number; code: string }
/** What the server is asked with. series: what the next bill gets until then, or null. isNeeded: this key was not given one in this epoch. */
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
/** In a transaction. The last number of the series that this device uses. Null: it has none, also when that cannot be read. Then it has a new key. */
export async function lastNumberOf(tables: Tables, till: Till): Promise<LastNumber | null> {
  const row = (await tables.held.get(rowOf(till))) as HeldRow | undefined
  if (!row) return null
  const last = codeOf(row.series) === null ? null : await tables.numbers.get([till.shopId, till.deviceId, row.series])
  if (isLastNumber(last)) return last
  await tables.held.delete(row.key)
  await startOver(tables)
  return null
}
/** In the same transaction as the bill. */
export const keepNumber = ({ numbers }: Tables, { shopId, deviceId }: Till, last: LastNumber) => numbers.put({ shopId, deviceId, ...last })

export function seriesStore({ db, inOne, watch }: Store) {
  const [rows, bills, tables] = [db.table<TillRow | SetInfo, string>('sale'), db.table<KeptBill, string>('bills'), seriesTables(db)]
  const all = [rows, bills, tables.held, tables.numbers]

  async function now(who: Who): Promise<AskedSeries | { is: 'none' }> {
    const [till, info] = [tillIn(await rows.get('till')), (await rows.get(formKey)) as SetInfo | undefined]
    if (!till || !info || till.shopId !== who.shopId) return { is: 'none' }
    const last = await lastNumberOf(tables, till)
    // Somebody signed in as another device, and its set did not come yet.
    if (last && codeOf(last.series) !== who.code) return { is: 'none' }
    const [key, row] = [(await tables.held.get('store')) as KeyRow | undefined, (await tables.held.get(rowOf(till))) as HeldRow | undefined]
    const store = typeof key?.store === 'string' ? key.store : await startOver(tables)
    const isMine = row?.of === store
    return { is: 'asking', till, epoch: info.epoch, store, held: isMine ? row.series : null, series: last?.series ?? null, isNeeded: !isMine || row.epoch !== info.epoch }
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
        const isUsed = !last && (await bills.filter((b) => isSame(b, its) && (b.series === series || readNumber(b.no)?.series === series)).count()) > 0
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
