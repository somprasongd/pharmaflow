import { goesWith, hasToGo, type Mark } from './forget'
import { formKey, isSame, type ProductInShop, type SaleSet, type SetInfo, type Till } from './sale-data'
import { isFailed, openStore, type Failed, type Store } from './store'

// Keeps the pictures of products for when the server is away (test/scenarios/OFF-01.md, from S406 on). All of them may go at any time, as they can be loaded
// again, and the bills may not. So they are in a storage bucket of their own: the browser clears that one by itself, and it can be thrown away on a full disk,
// when no store can be opened any more. It asks no server.

/** Of which set they are. After the server was restored the same number may be the picture of another product, so then none of them counts. */
type Of = Pick<SetInfo, 'shopId' | 'deviceId' | 'epoch'>
/** mark: another one each time that all of them went, so that what was asked for before is not kept after. */
type OfRow = Of & { key: 'of'; mark: number }
/** data: a Blob, as Chrome keeps each of those in a file of its own. at: when the server gave it, by its own clock. */
export interface Loaded { id: number; size: number; data: Blob; at: number }
/** ids: the most needed one first. quick: those of the quick buttons. */
export interface Wanted extends Of { ids: readonly number[]; quick: ReadonlySet<number> }

/** So long nothing is loaded after the disk was full. Else it would load all of them again and again. */
export const fullFor = 24 * 3_600_000
/** The name of the bucket. In localStorage: 'kept' while there is one, and when the disk was full, by the clock of this device. */
export const name = 'pharmaflow-pictures'
const note = (its: string | null) => { try { if (its === null) localStorage.removeItem(name); else localStorage.setItem(name, its) } catch { /* Then they are loaded again sooner. */ } }
const noted = () => { try { return localStorage.getItem(name) } catch { return null } }
const wasFull = (within: number) => Math.abs(Date.now() - Number(noted() ?? NaN)) < within

/** What Chrome and Edge have, from version 122 on. */
interface Buckets { open(name: string): Promise<{ indexedDB: IDBFactory }>; delete(name: string): Promise<void>; keys(): Promise<string[]> }
/** Null: no picture is kept here. Without a bucket, or when the browser may clear the bills too, pictures would put the bills in danger. */
async function buckets(): Promise<Buckets | null> {
  const { storageBuckets: its } = navigator as { storageBuckets?: Buckets }
  return its && (await navigator.storage.persisted()) ? its : null
}
const isOf = (row: OfRow | undefined, set: Of): row is OfRow => isSame(row, set) && row?.epoch === set.epoch
/** A bill may wait for it. */
const inTime = <T>(its: Promise<T>, otherwise: T) => new Promise<T>((done) => { const timer = setTimeout(() => done(otherwise), 5_000); void its.catch(() => otherwise).then((x) => { clearTimeout(timer); done(x) }) })

async function open() {
  const its = await buckets()
  if (!its) return null
  // The browser cleared it, as the disk was almost full.
  if (noted() === 'kept' && !(await its.keys()).includes(name)) note(`${Date.now()}`)
  if (wasFull(fullFor)) return null
  return openStore({ name, versions: [{ pictures: 'id, [id+size]', about: 'key' }], wait: 2_000, mayGiveRoom: false, from: (await its.open(name)).indexedDB })
}
const tables = ({ db }: Store) => ({ pictures: db.table<Loaded, number>('pictures'), about: db.table<OfRow, string>('about') })

/** main: where the set to sell with is. */
export function pictureStore(main: Store) {
  let opened: Promise<Store | null> | null = null
  /** Whoever still reads then opens it no more: nobody would close that. */
  let isOver = false
  const close = () => { const its = opened; opened = null; void its?.then((store) => store?.db.close(), () => {}) }
  /** Null: nothing is kept here now. */
  async function use<T>(mode: 'r' | 'rw', act: (its: ReturnType<typeof tables>, head: OfRow | undefined) => Promise<T>, isAgain = false): Promise<T | Failed | null> {
    if (isOver) return null
    const mine = opened ??= open()
    const store = await mine.catch(() => null)
    const its = store && tables(store)
    const done = its && (await store.inOne(mode, [its.pictures, its.about], async () => act(its, await its.about.get('of'))))
    if ((!done || isFailed(done)) && opened === mine) close()
    // Another tab may have thrown it away, and there is a new one since.
    return isFailed(done) && done.because === 'storage' && !isAgain ? use(mode, act, true) : done
  }
  /** Whether there was one, and it is gone. The browser may have been first. */
  const clear = (then: string | null = null) => inTime((async function again(tries = 5, wasKept = noted() === 'kept'): Promise<boolean> {
    close()
    const { storageBuckets: its } = navigator as { storageBuckets?: Buckets }
    let isThere
    try {
      isThere = !!(await its?.keys())?.includes(name)
      // First, or whoever reads meanwhile takes it for one that the browser cleared (open), and then none are kept for a day.
      if (wasKept && !then) note(null)
      if (isThere) await its!.delete(name)
    } catch {
      // While Chrome makes room by itself.
      if (!tries) { if (wasKept) note('kept'); return false }
      await new Promise((done) => setTimeout(done, 200))
      return again(tries - 1, wasKept)
    }
    const was = isThere || wasKept
    // Again: another tab may have kept one until it was gone.
    if (was) note(then)
    return was
  })(), false)
  let dropping: Promise<boolean> | null = null

  return {
    close: () => { isOver = true; close() },
    /** What the set that is here says. Null: there is none to sell from, or the shop shows no pictures. */
    wanted: () => main.inOne('r', [main.db.table('sale'), main.db.table('products')], async (): Promise<{ its: Wanted | null }> => {
      const [till, info] = [await main.db.table<Till, string>('sale').get('till'), await main.db.table<SetInfo, string>('sale').get(formKey)]
      if (!info || !isSame(till, info) || info.settings.showPictures === false || hasToGo(info)) return { its: null }
      const products = (await main.db.table<ProductInShop, number>('products').toArray()).filter((p) => p.pictureId !== undefined)
      products.sort((a, b) => Number(!!b.isQuick) - Number(!!a.isQuick) || (b.timesSold ?? 0) - (a.timesSold ?? 0))
      return { its: { shopId: info.shopId, deviceId: info.deviceId, epoch: info.epoch, ids: products.map((p) => p.pictureId!), quick: new Set(products.flatMap((p) => (p.isQuick ? [p.pictureId!] : []))) } }
    }),

    /** Throws away whatever is not wanted, and says what is here then. */
    async tidy(wanted: Wanted | null) {
      if (!wanted?.ids.length || !(await buckets().catch(() => null))) { await clear(); return null }
      const isMine = await use('r', async (_, head) => !head || isOf(head, wanted))
      if (isMine === false) await clear()
      return use('rw', async ({ pictures, about }, head) => {
        const mark = isOf(head, wanted) ? head.mark : Math.random()
        await about.put({ key: 'of', shopId: wanted.shopId, deviceId: wanted.deviceId, epoch: wanted.epoch, mark })
        // From the index, so that no picture is read for it.
        const sizes = new Map((await pictures.orderBy('[id+size]').keys()) as unknown as [number, number][])
        const ids = new Set(wanted.ids)
        const gone = [...sizes.keys()].filter((id) => !ids.has(id))
        await pictures.bulkDelete(gone)
        for (const id of gone) sizes.delete(id)
        return { mark, sizes }
      })
    },

    /** mark: as tidy said it. False: all of them went since, so this one is not kept. */
    async keep(picture: Loaded, mark: number) {
      const set = await main.inOne('r', [main.db.table('sale')], () => main.db.table<SetInfo, string>('sale').get(formKey))
      if (!set || isFailed(set)) return false
      return use('rw', async ({ pictures }, head) => {
        if (head?.mark !== mark || head.epoch !== set.epoch) return false
        // Never before the set that is here, also when the clock of a restored server is behind.
        await pictures.put({ ...picture, at: Math.max(picture.at, set.serverTime) })
        if (noted() !== 'kept') note('kept')
        return true
      })
    },

    /** The disk is full. Whether there is more room now. */
    drop: () => dropping ??= clear(`${Date.now()}`).then((isGone) => isGone || wasFull(10_000)).finally(() => { dropping = null }),

    /** This browser is not that device any more. What cannot be read goes too. */
    async forget(mark: Mark) {
      const its = await use('r', async (_, head) => ({ head }))
      if (!its || isFailed(its) || (its.head && goesWith(mark, its.head))) await clear()
    },

    /** The one way to a picture, with or without the server. set: what is sold from now, which says which picture this product has. Null: there is none here. */
    async read(set: Pick<SaleSet, 'shopId' | 'deviceId' | 'epoch' | 'serverTime' | 'settings' | 'products'>, productId: number): Promise<Blob | null> {
      const id = set.products.find((p) => p.id === productId)?.pictureId
      if (id === undefined || set.settings.showPictures === false || hasToGo(set)) return null
      const found = await use('r', async ({ pictures }, head) => ({ its: isOf(head, set) ? await pictures.get(id) : undefined }))
      // Only a set from after it came tells that the server had not been restored by then, when this number may be of another product.
      return found && 'its' in found && found.its && found.its.at < set.serverTime ? found.its.data : null
    },
  }
}
