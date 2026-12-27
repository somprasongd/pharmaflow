import Dexie from 'dexie'
import { readChange, readSet, together, type ProductInShop, type SaleSet, type SetInfo, type Till, type Wrong } from './sale-data'
import type { Failed, Store } from './store'

// Keeps the data to sell with: all of a set or nothing of it (test/scenarios/OFF-01.md, from S27 on). It asks no server.

/** broken: something of it is gone, so all of it has to be asked for again. */
export type Kept = ({ is: 'ready' } & SaleSet) | { is: 'none' | 'other' | 'broken' } | Failed
/** needs_all: a change does not go on from what is here. other_till: this browser is not that device any more. older: there is a later one. */
export type Saved = { is: 'saved' } | { is: 'refused'; because: 'needs_all' | 'other_till' | 'older' } | { is: 'refused'; because: 'wrong'; wrong: Wrong[] } | Failed

type Lot = SaleSet['lots'][number]
/** With how many there have to be, so that half of it is never taken for all. */
type InfoRow = SetInfo & { key: 'set'; products: number; lots: number }
type TillRow = Till & { key: 'till' }

const isSame = (a: Till | undefined | null, b: Till | undefined | null) => a?.shopId === b?.shopId && a?.deviceId === b?.deviceId
const refused = (because: 'needs_all' | 'other_till' | 'older'): Saved => ({ is: 'refused', because })
const numbersOf = (all: readonly { id: number }[]) => all.map(({ id }) => id)

export function saleStore({ db, table, inOne, onLetGo }: Store) {
  const [rows, products, lots] = [table<InfoRow | TillRow, string>('sale'), table<ProductInShop>('products'), table<Lot>('lots')]
  /** Only these: a bill that was not sent is in another table. */
  const mine = [rows, products, lots]
  const till = () => rows.get('till') as Promise<TillRow | undefined>
  const info = () => rows.get('set') as Promise<InfoRow | undefined>
  const clear = () => Promise.all(mine.map((each) => each.clear()))
  const noteInfo = ({ shopId, deviceId, epoch, position, serverTime, settings, products: { length: ofProducts }, lots: { length: ofLots } }: SaleSet) =>
    rows.put({ key: 'set', shopId, deviceId, epoch, position, serverTime, settings, products: ofProducts, lots: ofLots })

  async function all(): Promise<SaleSet | 'none' | 'broken'> {
    const [is, itsProducts, itsLots] = await Promise.all([info(), products.toArray(), lots.toArray()])
    if (!is) return 'none'
    const { key: _, ...rest } = is
    return is.products === itsProducts.length && is.lots === itsLots.length ? { ...rest, products: itsProducts, lots: itsLots } : 'broken'
  }

  return {
    /**
     * Whose browser this is now. When it is another shop or device than before, or null as when it was revoked, the data goes
     * that was here. What is still on its way for the one before is not kept any more.
     */
    belongTo: (who: Till | null) => inOne('rw', mine, async () => {
      if (!isSame(await till(), who)) {
        await clear()
        if (who) await rows.put({ key: 'till', shopId: who.shopId, deviceId: who.deviceId })
      }
      return { is: 'saved' as const }
    }),

    /** given: a SaleSet as it came. */
    async replace(given: unknown): Promise<Saved> {
      const { data: set, wrong } = readSet(given)
      if (!set) return { is: 'refused', because: 'wrong', wrong }
      return inOne('rw', mine, async (): Promise<Saved> => {
        const is = await till()
        if (!is || !isSame(is, set)) return refused('other_till')
        const kept = await info()
        if (kept?.epoch === set.epoch && set.position < kept.position) return refused('older')
        await Promise.all([products.clear(), lots.clear()])
        await products.bulkAdd(set.products)
        await lots.bulkAdd(set.lots)
        await noteInfo(set)
        return { is: 'saved' }
      })
    },

    /** given: a SaleChange as it came. */
    async change(given: unknown): Promise<Saved> {
      const { data: its, wrong } = readChange(given)
      if (!its) return { is: 'refused', because: 'wrong', wrong }
      return inOne('rw', mine, async (): Promise<Saved> => {
        const is = await till()
        if (!is || !isSame(is, its)) return refused('other_till')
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

    /** who: whoever this browser is signed in as. */
    read: (who: Till): Promise<Kept> => inOne('r', mine, async (): Promise<Kept> => {
      const is = await till()
      if (is && !isSame(is, who)) return { is: 'other' }
      const kept = await all()
      return typeof kept === 'string' ? { is: kept } : { is: 'ready', ...kept }
    }),

    /** Tells once at the beginning, and whenever a tab kept, changed or cleared the set, or a newer page took the store. Then read again. */
    watch(tell: () => void) {
      // Not liveQuery: that one hears nothing more when the store could not be opened at first.
      const hear = (parts: object) => { if (Object.keys(parts).some((part) => part === 'all' || part.startsWith(`idb://${db.name}/sale/`))) tell() }
      Dexie.on('storagemutated', hear)
      queueMicrotask(tell)
      const stop = onLetGo(tell)
      return () => { Dexie.on('storagemutated').unsubscribe(hear); stop() }
    },
  }
}

function merged<T extends { id: number }>(kept: readonly T[], changed: readonly T[], gone: readonly number[]) {
  const without = new Set([...gone, ...numbersOf(changed)])
  return [...kept.filter(({ id }) => !without.has(id)), ...changed]
}
