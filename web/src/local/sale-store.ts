import Dexie from 'dexie'
import { soldFrom, type KeptBill, type LastNumber } from './bill'
import { drugStore } from './drug-store'
import { formKey, readChange, readSent, together, type ProductInShop, type SaleSet, type SetInfo, type Till, type Wrong } from './sale-data'
import type { Failed, Store } from './store'

// Keeps the data to sell with: all of a set or nothing of it (test/scenarios/OFF-01.md, from S27 on). It asks no server.

/** broken: something of it is gone, so all of it has to be asked for again. */
export type Kept = ({ is: 'ready' } & SaleSet) | { is: 'none' | 'other' | 'broken' } | Failed
/** needs_all: a change does not go on from what is here. other_till: this browser is not that device any more. older: there is a later
 *  one. unclear: another tab kept one of another epoch meanwhile, and nothing tells which is newer. Then ask again. */
export type Saved = { is: 'saved' } | { is: 'refused'; because: 'needs_all' | 'other_till' | 'older' | 'unclear' } | { is: 'refused'; because: 'wrong'; wrong: Wrong[] } | Failed

type Lot = SaleSet['lots'][number]
/** With how many there have to be, so that half of it is never taken for all. */
type InfoRow = SetInfo & { key: typeof formKey; products: number; lots: number }
/** last: the number that was given last (bill-store.ts). It goes with the row, so whoever is this device again has to ask the server. */
export type TillRow = Till & { key: 'till'; last?: LastNumber }
type Point = Pick<SetInfo, 'epoch' | 'position' | 'serverTime'>
/** What was here when the server was asked. sent: bills that it had by then, so what it answers is without what they took. */
export interface Asked { till: Till | null; point: Point | null; sent: readonly string[] }

export const isSame = (a: Till | undefined | null, b: Till | undefined | null) => a?.shopId === b?.shopId && a?.deviceId === b?.deviceId
const isSamePoint = (a: Point, b: Point | null) => a.epoch === b?.epoch && a.position === b.position && a.serverTime === b.serverTime
const refused = (because: 'needs_all' | 'other_till' | 'older' | 'unclear'): Saved => ({ is: 'refused', because })

export function saleStore({ db, inOne, onLetGo }: Store) {
  const [rows, products, lots] = [db.table<InfoRow | TillRow, string>('sale'), db.table<ProductInShop, number>('products'), db.table<Lot, number>('lots')]
  /** Only these: a bill that was not sent is in another table. */
  const mine = [rows, products, lots, db.table('drugs')]
  const bills = db.table<KeptBill, string>('bills')
  const till = () => rows.get('till') as Promise<TillRow | undefined>
  const info = () => rows.get(formKey) as Promise<InfoRow | undefined>
  const clear = () => Promise.all(mine.map((each) => each.clear()))
  const noteInfo = ({ shopId, deviceId, epoch, position, serverTime, settings, shop, products: { length: ofProducts }, lots: { length: ofLots } }: SaleSet) =>
    rows.put({ key: formKey, shopId, deviceId, epoch, position, serverTime, settings, shop, products: ofProducts, lots: ofLots })

  async function all(): Promise<SaleSet | 'none' | 'broken'> {
    const [is, itsProducts, itsLots] = await Promise.all([info(), products.toArray(), lots.toArray()])
    if (!is) return 'none'
    const { key: _, ...rest } = is
    return is.products === itsProducts.length && is.lots === itsLots.length ? { ...rest, products: itsProducts, lots: itsLots } : 'broken'
  }

  /** Whose browser this is now. For another shop or device, or null as when it was revoked, the data goes, and what still comes for
   *  the one before is not kept. was: whose it was when the server was asked. Nothing is done when that is not so any more. */
  const belongTo = (who: Till | null, was?: Till | null) => inOne('rw', mine, async (): Promise<Saved> => {
    const now = await till()
    if (isSame(now, who)) return { is: 'saved' }
    if (was !== undefined && !isSame(now, was)) return refused('other_till')
    await clear()
    if (who) await rows.put({ key: 'till', shopId: who.shopId, deviceId: who.deviceId })
    return { is: 'saved' }
  })

  return {
    /** What drugs are checked with. It goes whenever the set to sell with goes, and is kept and read apart from it. */
    drugs: drugStore({ db, inOne }),
    belongTo,

    /** Before the server is asked for all of it. */
    asking: () => inOne('r', [...mine, bills], async (): Promise<Asked> => {
      const [whose = null, kept = null, sent] = await Promise.all([till(), info(), bills.where('state').equals('sent').primaryKeys()])
      return { till: whose, point: kept, sent }
    }),

    /** sent: what the server answered, as it came. It says whose browser this is, too. */
    async take(sent: unknown, asked: Asked): Promise<Saved> {
      const { data: set, wrong } = readSent(sent)
      if (!set) return { is: 'refused', because: 'wrong', wrong }
      // By itself, so that what is there of another shop goes even when there is no room for this.
      const belongs = await belongTo(set, asked.till)
      if (belongs.is !== 'saved') return belongs
      return inOne('rw', [...mine, bills], async (): Promise<Saved> => {
        if (!isSame(await till(), set)) return refused('other_till')
        const kept = await info()
        // When nothing was kept since the server was asked, this is the newer one, whatever the numbers say: the database or its
        // clock may have been put back. Otherwise the position says it, and with the same one the time of the server.
        if (kept && !isSamePoint(kept, asked.point)) {
          if (kept.epoch !== set.epoch) return refused('unclear')
          if ((set.position - kept.position || set.serverTime - kept.serverTime) < 0) return refused('older')
        }
        await Promise.all([products.clear(), lots.clear(), rows.where('key').notEqual('till').delete()]) // also one in another form
        await products.bulkAdd(set.products)
        await lots.bulkAdd(set.lots)
        await noteInfo(set)
        await bills.where('id').anyOf(asked.sent).filter((b) => b.state === 'sent' && b.shopId === set.shopId).modify({ state: 'settled' })
        return { is: 'saved' }
      })
    },

    /** given: a SaleChange as it came. Nothing asks for one yet. Bills that were sent stay off the lots until a whole set comes (take). */
    async change(given: unknown): Promise<Saved> {
      const { data: its, wrong } = readChange(given)
      if (!its) return { is: 'refused', because: 'wrong', wrong }
      return inOne('rw', mine, async (): Promise<Saved> => {
        if (!isSame(await till(), its)) return refused('other_till')
        const kept = await all()
        if (typeof kept === 'string' || kept.epoch !== its.epoch || kept.position !== its.from || its.position < its.from) return refused('needs_all')
        const next = together({ ...its, products: merged(kept.products, its.products, its.goneProducts), lots: merged(kept.lots, its.lots, its.goneLots) })
        if (!next.data) return { is: 'refused', because: 'wrong', wrong: next.wrong }
        await Promise.all([products.bulkDelete([...its.goneProducts]), lots.bulkDelete([...its.goneLots])])
        await products.bulkPut(its.products)
        await lots.bulkPut(its.lots)
        await noteInfo(next.data)
        return { is: 'saved' }
      })
    },

    /** who: whoever this browser is signed in as. A page knows its shop, and only the server says which device it is. The lots are
     *  without what was sold here and the server did not know. */
    read: (who: Pick<Till, 'shopId'> & Partial<Till>): Promise<Kept> => inOne('r', [...mine, bills], async (): Promise<Kept> => {
      const is = await till()
      if (is && !isSame(is, { ...is, ...who })) return { is: 'other' }
      const kept = await all()
      if (typeof kept === 'string') return { is: kept }
      const sold = await soldFrom(bills, kept.shopId)
      return { is: 'ready', ...kept, lots: kept.lots.map((l) => ({ ...l, sellable: Math.max(0, l.sellable - (sold.get(l.id) ?? 0)) })) }
    }),

    /** Tells once at the beginning, and whenever a tab kept, changed or cleared the set or the drugs, or a newer page took the store. Then read again. */
    watch(tell: () => void) {
      // Not liveQuery: that one hears nothing more when the store could not be opened at first.
      const hear = (parts: object) => { if (Object.keys(parts).some((part) => part === 'all' || ['sale', 'drugs'].some((its) => part.startsWith(`idb://${db.name}/${its}/`)))) tell() }
      Dexie.on('storagemutated', hear)
      queueMicrotask(tell)
      const stop = onLetGo(tell)
      return () => { Dexie.on('storagemutated').unsubscribe(hear); stop() }
    },
  }
}

function merged<T extends { id: number }>(kept: readonly T[], changed: readonly T[], gone: readonly number[]) {
  const without = new Set([...gone, ...changed.map(({ id }) => id)])
  return [...kept.filter(({ id }) => !without.has(id)), ...changed]
}
