import { goesWith, hasToGo, type Mark } from './forget'
import { formKey, isSame, type ProductInShop, type SaleSet, type SetInfo, type Till } from './sale-data'
import { openStore, type Store } from './store'

// Keeps the pictures of products for when the server is away (test/scenarios/OFF-01.md, from S406 on). They have a database of their own: one that is
// damaged or full takes no bill with it, and all of it may go at any time, as it can be loaded again. It asks no server.

/** Of which set they are. After the server was restored the same number may be the picture of another product, so then none of them counts. */
type Of = Pick<SetInfo, 'shopId' | 'deviceId' | 'epoch'>
/** mark: another one each time that all of them went, so that what was asked for before is not kept after. */
type OfRow = Of & { key: 'of'; mark: number }
/** at: when the disk was full, by the clock of this device. */
interface FullRow { key: 'full'; at: number }
/** data: a Blob, as Chrome keeps each of those in a file of its own and gives the room back at once. With an ArrayBuffer it did not, even after all were cleared. */
export interface Loaded { id: number; size: number; data: Blob }
/** ids: the most needed one first. quick: those of the quick buttons. */
export interface Wanted extends Of { ids: readonly number[]; quick: ReadonlySet<number> }

/** So long nothing is loaded after the disk was full. Else it would load all of them again and again. */
export const fullFor = 24 * 3_600_000
const isOf = (row: OfRow | undefined, set: Of): row is OfRow => isSame(row, set) && row?.epoch === set.epoch

/** main: where the set to sell with is. */
export function pictureStore(main: Store, { db, inOne }: Store = openStore({ name: 'pharmaflow-pictures', versions: [{ pictures: 'id, [id+size]', about: 'key' }], wait: 2_000, mayGiveRoom: false })) {
  const [pictures, about] = [db.table<Loaded, number>('pictures'), db.table<OfRow | FullRow, string>('about')]
  const both = [pictures, about]
  const head = () => about.get('of') as PromiseLike<OfRow | undefined>
  const clear = () => Promise.all([pictures.clear(), about.delete('of')])

  return {
    db,
    /** What the set that is here says. Null: there is none to sell from, or the shop shows no pictures. */
    wanted: () => main.inOne('r', [main.db.table('sale'), main.db.table('products')], async (): Promise<{ its: Wanted | null }> => {
      const [till, info] = [await main.db.table<Till, string>('sale').get('till'), await main.db.table<SetInfo, string>('sale').get(formKey)]
      if (!info || !isSame(till, info) || info.settings.showPictures === false || hasToGo(info)) return { its: null }
      const products = (await main.db.table<ProductInShop, number>('products').toArray()).filter((p) => p.pictureId !== undefined)
      products.sort((a, b) => Number(!!b.isQuick) - Number(!!a.isQuick) || (b.timesSold ?? 0) - (a.timesSold ?? 0))
      return { its: { shopId: info.shopId, deviceId: info.deviceId, epoch: info.epoch, ids: products.map((p) => p.pictureId!), quick: new Set(products.flatMap((p) => (p.isQuick ? [p.pictureId!] : []))) } }
    }),

    /** Throws away whatever is not wanted, and says what is here then. */
    tidy: (wanted: Wanted | null) => inOne('rw', both, async () => {
      const kept = await head()
      const isMine = wanted !== null && isOf(kept, wanted)
      if (!isMine) await clear()
      if (!wanted) return null
      const mark = isMine ? kept.mark : Math.random()
      if (!isMine) await about.put({ key: 'of', shopId: wanted.shopId, deviceId: wanted.deviceId, epoch: wanted.epoch, mark })
      // From the index, so that no picture is read for it.
      const sizes = new Map((await pictures.orderBy('[id+size]').keys()) as unknown as [number, number][])
      const ids = new Set(wanted.ids)
      const gone = [...sizes.keys()].filter((id) => !ids.has(id))
      await pictures.bulkDelete(gone)
      for (const id of gone) sizes.delete(id)
      const full = (await about.get('full')) as FullRow | undefined
      return { mark, sizes, isFull: !!full && Math.abs(Date.now() - full.at) < fullFor }
    }),

    /** mark: as tidy said it. False: all of them went since, so this one is not kept. */
    keep: (picture: Loaded, mark: number) => inOne('rw', both, async () => {
      if ((await head())?.mark !== mark) return false
      await pictures.put(picture)
      return true
    }),

    /** The disk is full. Whether they are gone now. */
    async drop() {
      const noted = await inOne('rw', both, async () => { await clear(); await about.put({ key: 'full', at: Date.now() }); return true })
      return noted === true || (await inOne('rw', both, async () => { await clear(); return true })) === true
    },

    /** This browser is not that device any more. */
    forget: (mark: Mark) => inOne('rw', both, async () => { const its = await head(); if (!its || goesWith(mark, its)) await clear() }),

    /** The one way to a picture, with or without the server. set: what is sold from now, which says which picture this product has. Null: there is none here. */
    async read(set: Pick<SaleSet, 'shopId' | 'deviceId' | 'epoch' | 'settings' | 'products'>, productId: number): Promise<Blob | null> {
      const id = set.products.find((p) => p.id === productId)?.pictureId
      if (id === undefined || set.settings.showPictures === false || hasToGo(set)) return null
      const found = await inOne('r', both, async () => (isOf(await head(), set) ? ((await pictures.get(id)) ?? null) : null))
      return found && 'data' in found ? found.data : null
    },
  }
}
