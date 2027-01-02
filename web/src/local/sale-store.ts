import type { Table } from 'dexie'
import { isOf, soldFrom, type KeptBill } from './bill'
import { forgetTime } from './clock'
import { customerStore } from './customer-store'
import { drugStore } from './drug-store'
import { dropSeals, eventsOf } from './event'
import { labelStore } from './label-store'
import { formKey, isSame, readChange, readSent, tillIn, together, type ProductInShop, type SaleChange, type SaleSet, type SetInfo, type Till, type Wrong } from './sale-data'
import { isSameHere, noteOut, noteServer, originOf, originTables, type Here } from './origin'
import { withAdded } from './added-products'
import type { AddedRow, NewProduct } from './new-product'
import type { Failed, Store } from './store'

// Keeps the data to sell with: all of a set or nothing of it (test/scenarios/OFF-01.md, from S27 on). It asks no server.

/** broken: something of it is gone, so all of it has to be asked for again. */
export type Kept = ({ is: 'ready' } & SaleSet) | { is: 'none' | 'other' | 'broken' } | Failed
/** needs_all: what changed does not make a whole set of what is here, so ask for all of it. other_till: this browser is not that device any
 *  more. older: there is a later one. unclear: another tab kept one meanwhile, and nothing tells which is newer. Then ask again. */
export type Saved = { is: 'saved' } | { is: 'refused'; because: 'needs_all' | 'other_till' | 'older' | 'unclear' } | { is: 'refused'; because: 'wrong'; wrong: Wrong[] } | Failed

type Lot = SaleSet['lots'][number]
/** With how many there have to be, so that half of it is never taken for all. mark: another one each time that something is kept. wholeAt:
 *  the serverTime of the last set that came whole. A page from before 28 Dec 2026 keeps neither, and then the next one comes whole.
 *  hasKeys: 4: a page that knows labelKey, pictureId, isQuick, replaces and lotNo kept it. One from before says 3, 2, true or nothing, and leaves out what it does not know, with the
 *  fingerprint of all that the server gave. */
type InfoRow = SetInfo & { key: typeof formKey; products: number; lots: number; mark?: number; wholeAt?: number; hasKeys?: true | 2 | 3 | 4 }
export type TillRow = Till & { key: 'till' }
/** Only while this browser is no device yet: whoever asks then has nothing else to tell by that all was cleared since. */
interface FirstRow { key: 'first'; mark: number }
type Point = Pick<InfoRow, 'epoch' | 'position' | 'serverTime' | 'mark'>
/** What was here when the server was asked. sent: bills that it had by then, so what it answers is without what they took. products: what to
 *  ask with for only what changed, as the server gave it. Null: there is no whole set here. sinceWhole: how long after the last whole one,
 *  by the clock of the server, this is from. NaN: not known. first: when till is null, what is gone after everything was cleared. outs: see origin.ts. */
export interface Asked { till: Till | null; first?: number | null; point: Point | null; sent: readonly string[]; products: Pick<ProductInShop, 'id' | 'fingerprint'>[] | null; sinceWhole: number; outs?: number | undefined }

export { isSame }
type NoteLost = (goes: (row: Here) => boolean) => Promise<void>
/** Of how many bills labels went before the server had them, until somebody was told. Also the event that says so in the same tab, which no storage event does. */
export const lostLabels = 'pharmaflow-labels-lost'
const isOther = (set: SetInfo) => (r: Here) => !!tillIn(r) && !isSameHere(r, set)
const isSamePoint = (a: Point, b: Point | null) => a.epoch === b?.epoch && a.position === b.position && a.serverTime === b.serverTime && a.mark === b.mark
const refused = (because: 'needs_all' | 'other_till' | 'older' | 'unclear'): Saved => ({ is: 'refused', because })

export function saleStore({ db, inOne, watch }: Store) {
  const added = db.table<AddedRow, number>('added')
  const [rows, products, lots] = [db.table<InfoRow | TillRow | FirstRow, string>('sale'), db.table<ProductInShop, number>('products'), db.table<Lot, number>('lots')]
  /** Only these: a bill that was not sent is in another table. carts: what is being sold (cart-store.ts). unlock: what it is unlocked with (unlock-store.ts).
   *  printed: labels, with who takes the drug (label-print.ts). added: products that the server may not have yet. A bill that was not sent says all of those again. */
  const mine = [rows, products, lots, db.table('drugs'), db.table('labels'), db.table('carts'), db.table('unlock'), added, db.table('printed')]
  /** Of another installation, or of a device of before that had the same numbers. One that does not say whose it is stays. In the transaction of a set. */
  const clearOthers = async (set: SetInfo, noteLost: NoteLost) => { await noteLost(isOther(set)); await Promise.all([dropSeals(db, (e) => !isSameHere(e, set)), dropReasons(isOther(set)), ...['carts', 'unlock', 'added', 'printed'].map((its) => db.table<Here>(its).filter(isOther(set)).delete())]) }
  /** Not in mine: whatever is wrong with these keeps no price and no bill from being kept. When this browser is of another device or server they are gone before it says so, and else nothing waits for them (forget.ts looks each minute). */
  const customers = customerStore({ db, inOne, watch })
  const bills = db.table<KeptBill, string>('bills')
  /** Why somebody went past a gate, and the prescription, next to bills that this browser can no longer send as who it was. Of health, so it does not stay. The bill does. No other state has one. */
  const dropReasons = (goes: (row: Here) => boolean) => bills.where('state').anyOf('waiting', 'stuck', 'again').filter((b) => !!(b.reasons ?? b.prescription) && goes(b)).modify((b) => { delete b.reasons; delete b.prescription })
  const origin = originTables(db)
  const withEvents = [...mine, eventsOf(db)]
  const withBills = [...withEvents, bills, origin.server]
  const till = () => rows.get('till') as Promise<TillRow | undefined>
  const info = () => rows.get(formKey) as Promise<InfoRow | undefined>
  const first = async () => ((await rows.get('first')) as FirstRow | undefined)?.mark ?? null
  const clear = () => Promise.all([dropSeals(db), dropReasons(() => true), ...mine.map((each) => each.clear())])
  /** Labels of bills that were sold go too, also what the server does not have yet, and the sign-in screen and the page to sell on say so. Not what somebody was told before. */
  async function countLost(goes: (row: Here) => boolean, lost: { n: number }) {
    const unsent = await db.table<Here & { bill: string; text?: string; why?: string; isSent?: true; isSeen?: true }>('printed').filter((r) => typeof r.bill === 'string' && !r.isSent && !r.isSeen && goes(r)).toArray()
    const sold = await bills.bulkGet(unsent.map(({ bill }) => bill))
    lost.n = new Set(unsent.flatMap((r, i) => (r.text || r.why || sold[i] ? [r.bill] : []))).size
  }
  /** As inOne. Somebody is told only once they are gone. noteMoved: this browser is of another device or server now. */
  async function inOneTold(tables: Table[], act: (noteLost: NoteLost, noteMoved: () => void) => Promise<Saved>): Promise<Saved> {
    const [lost, moved] = [{ n: 0 }, { is: false }]
    const did = await inOne('rw', tables, () => act((goes) => countLost(goes, lost), () => { moved.is = true }))
    if (lost.n && did.is === 'saved') try { localStorage.setItem(lostLabels, `${lost.n + (Number(localStorage.getItem(lostLabels)) || 0)}`); dispatchEvent(new Event(lostLabels)) } catch { /* Then nobody is told. */ }
    if (did.is === 'saved' && moved.is) await customers.tidy()
    return did
  }
  const noteInfo = ({ shopId, deviceId, epoch, position, serverTime, settings, shop, products: { length: ofProducts }, lots: { length: ofLots } }: SaleSet, wholeAt: number | undefined) =>
    rows.put({ key: formKey, shopId, deviceId, epoch, position, serverTime, settings, shop, products: ofProducts, lots: ofLots, mark: Math.random(), wholeAt, hasKeys: 4 })
  /** In the transaction of a set. The same numbers may be of another installation now, or of another device. */
  const noteFrom = async (set: SetInfo, before: string | undefined, outs: number | undefined, noteMoved: () => void) => {
    const from = await originOf(origin)
    if (from && !isSameHere({ ...set, installation: from.installation, deviceAddedAt: from.deviceAddedAt }, set)) noteMoved()
    await noteServer(origin, set, before, outs)
  }
  /** What the server gave now is without what these took. So it is also when their lots did not come, as they are the same there. */
  const settle = ({ sent }: Asked, { shopId, epoch, serverTime }: SetInfo) => bills.where('id').anyOf(sent).filter((b) => b.state === 'sent' && b.shopId === shopId && isOf(b, epoch)).modify({ state: 'settled', sentAt: serverTime })

  async function all(): Promise<SaleSet | 'none' | 'broken'> {
    const [is, itsProducts, itsLots] = await Promise.all([info(), products.toArray(), lots.toArray()])
    if (!is) return 'none'
    const { key: _, mark: __, wholeAt: ___, hasKeys: ____, ...rest } = is
    return is.products === itsProducts.length && is.lots === itsLots.length ? { ...rest, products: itsProducts, lots: itsLots } : 'broken'
  }

  /** Whose browser this is now. For another shop or device, or null as when it was revoked, the data goes, and the time with it, and what
   *  still comes for the one before is not kept. was: whose it was when the server was asked, and first is of then too (Asked). Nothing is done
   *  when that is not so any more. isOwed: whether it still has to be done, asked when it is its turn. */
  const belongTo = (who: Till | null, was?: Till | null, { first: before, isOwed }: { first?: number | null | undefined; isOwed?: () => boolean } = {}) => inOneTold([...withEvents, bills], async (noteLost, noteMoved) => {
    const now = await till()
    if ((now && isSame(now, who)) || isOwed?.() === false) return { is: 'saved' }
    if (was !== undefined && !isSame(now, was)) return refused('other_till')
    if (!now && before !== undefined && before !== (await first())) return refused('other_till')
    await noteLost(() => true)
    await clear()
    if (now || !who) { forgetTime(); noteMoved() }
    if (who) await rows.put({ key: 'till', shopId: who.shopId, deviceId: who.deviceId })
    return { is: 'saved' }
  })

  return {
    /** What drugs are checked with. It goes whenever the set to sell with goes, and is kept and read apart from it. */
    drugs: drugStore({ db, inOne }),
    /** The same of the labels. No page holds these. */
    labels: labelStore({ db, inOne }),
    /** The same of the customers. No page holds these either. */
    customers,
    belongTo,

    /** Before the server is asked. */
    async asking(): Promise<Asked | Failed> {
      const asked = await inOne('r', withBills, async (): Promise<Asked> => {
        const [whose = null, kept = null, sent, its, ofLots, from] = await Promise.all([till(), info(), bills.where('state').equals('sent').primaryKeys(), products.toArray(), lots.count(), originOf(origin)])
        const isWhole = kept?.products === its.length && kept.lots === ofLots
        // Else all come again, once: nothing tells a product without a picture from one of which it was left out, and an older server has none to give.
        const known = kept?.hasKeys === 4 ? its : []
        return { till: whose, point: kept, sent, products: isWhole ? known.map(({ id, fingerprint }) => ({ id, fingerprint })) : null, sinceWhole: kept ? kept.serverTime - (kept.wholeAt ?? NaN) : NaN, outs: from?.outs }
      })
      if ('is' in asked || asked.till) return asked
      // One for all tabs that ask now.
      const mark = await inOne('rw', [rows], async () => {
        const before = await first()
        if (before === null && !(await till())) await rows.put({ key: 'first', mark: Math.random() })
        return first()
      })
      return typeof mark === 'object' && mark ? mark : { ...asked, first: mark }
    },

    /** Whose browser this is, null when nobody's, and whether it has anything to sell with. */
    whose: () => inOne('r', mine, async (): Promise<{ till: Till | null; isEmpty: boolean }> => {
      const [its = null, ...counts] = await Promise.all([till(), rows.where('key').noneOf(['till', 'first']).count(), ...mine.slice(1).map((each) => each.count())])
      return { till: its, isEmpty: counts.every((count) => !count) }
    }),

    /** sent: what the server answered, as it came. It says whose browser this is, too. */
    async take(sent: unknown, asked: Asked): Promise<Saved> {
      const { data: set, wrong } = readSent(sent)
      if (!set) return { is: 'refused', because: 'wrong', wrong }
      // By itself, so that what is there of another shop goes even when there is no room for this.
      const belongs = await belongTo(set, asked.till, { first: asked.first })
      if (belongs.is !== 'saved') return belongs
      return inOneTold(withBills, async (noteLost, noteMoved) => {
        if (!isSame(await till(), set)) return refused('other_till')
        const kept = await info()
        // When nothing was kept since the server was asked, this is the newer one, whatever the numbers say: the database or its
        // clock may have been put back. Otherwise the position says it, and with the same one the time of the server.
        if (kept && !isSamePoint(kept, asked.point)) {
          if (kept.epoch !== set.epoch) return refused('unclear')
          if ((set.position - kept.position || set.serverTime - kept.serverTime) < 0) return refused('older')
        }
        await Promise.all([products.clear(), lots.clear(), rows.where('key').notEqual('till').delete()]) // also one in an older form, whose pages let go of the store
        await products.bulkAdd(set.products)
        await lots.bulkAdd(set.lots)
        await noteInfo(set, set.serverTime)
        await noteFrom(set, kept?.epoch, asked.outs, noteMoved)
        await settle(asked, set)
        await clearOthers(set, noteLost)
        return { is: 'saved' }
      })
    },

    /** sent: what the server answered to asked.products, as it came. It only goes onto that very set, and makes the whole one of now. */
    async change(sent: unknown, asked: Asked): Promise<Saved> {
      const { data: its, wrong } = readChange(sent)
      if (!its) return { is: 'refused', because: 'wrong', wrong }
      return inOneTold(withBills, async (noteLost, noteMoved) => {
        if (!isSame(await till(), its)) return refused('other_till')
        const [is, kept] = [await info(), await all()]
        if (!is || typeof kept === 'string' || kept.epoch !== its.epoch) return refused('needs_all')
        if (!isSamePoint(is, asked.point)) return refused('unclear')
        const { set, goneLots } = changed(kept, its)
        const next = together(set)
        if (!next.data) return { is: 'refused', because: 'wrong', wrong: next.wrong }
        if (set.products.length !== its.productCount || set.lots.length !== its.lotCount) return refused('needs_all')
        await Promise.all([products.bulkDelete([...its.goneProducts]), lots.bulkDelete(goneLots)])
        await products.bulkPut(its.products)
        await lots.bulkPut(its.lots)
        await noteInfo(set, is.wholeAt)
        await noteFrom(its, kept.epoch, asked.outs, noteMoved)
        await settle(asked, its)
        await clearOthers(its, noteLost)
        return { is: 'saved' }
      })
    },

    /** who: whoever this browser is signed in as. A page knows its shop, and only the server says which device it is. The lots are
     *  without what was sold here and the server did not know. */
    read: (who: Pick<Till, 'shopId'> & Partial<Till>): Promise<Kept> => inOne('r', withBills, async (): Promise<Kept> => {
      const is = await till()
      if (is && !isSame(is, { ...is, ...who })) return { is: 'other' }
      const kept = await all()
      if (typeof kept === 'string') return { is: kept }
      const sold = await soldFrom(bills, kept.shopId, kept.epoch)
      const from = await originOf(origin)
      return { is: 'ready', ...kept, products: withAdded(kept.products, await added.toArray()), ...(from?.installation !== undefined && { installation: from.installation }), ...(from?.deviceAddedAt !== undefined && { deviceAddedAt: from.deviceAddedAt }), lots: kept.lots.map((l) => ({ ...l, sellable: Math.max(0, l.sellable - (sold.get(l.id) ?? 0)) })) }
    }),

    /** One that somebody added while they sold. here: the set that they sold from. */
    add: ({ id, name, unit, satang, barcode, by, at, drug }: NewProduct, { shopId, deviceId, installation, deviceAddedAt }: Here) => inOne('rw', [rows, added], async (): Promise<Saved> => {
      if (!isSame(await till(), { shopId, deviceId })) return refused('other_till')
      await added.add({ shopId, deviceId, installation, deviceAddedAt, id, name, unit, satang, barcode, by, at, ...(drug && { drug }) })
      return { is: 'saved' }
    }),

    /** Whenever the set, what was added to it, the drugs or, with the last number, the lots are not the same any more (store.ts). */
    watch: (tell: () => void) => watch(['sale', 'added', 'drugs', 'numbers'], tell),

    /** The sign-in screen is there. */
    noteOut: () => inOne('rw', [origin.server], async () => noteOut(origin)),

    /** Whenever the sign-in screen came, as in another tab: nothing is sold until the next set. Not at the beginning. */
    watchOut(tell: () => void) {
      let isFirst = true
      return watch(['server'], () => {
        if (!isFirst) void inOne('r', [origin.server], async () => (await originOf(origin))?.isOut === true).then((isOut) => { if (isOut === true) tell() })
        isFirst = false
      })
    },

    /** Whenever something changed in the bills and the server has some that the set here may not know. Not at the beginning. */
    watchSent(tell: () => void) {
      let isFirst = true
      return watch(['bills'], () => {
        if (!isFirst) void inOne('r', [bills], () => bills.where('state').equals('sent').count()).then((n) => { if (typeof n === 'number' && n) tell() })
        isFirst = false
      })
    },
  }
}

/** One that would be there twice is missing in the count then. */
const byId = <T extends { id: number }>(all: T[]) => [...new Map(all.map((each) => [each.id, each])).values()]
function changed(kept: SaleSet, { products, lots, goneProducts, epoch, position, serverTime, settings, shop }: SaleChange) {
  const without = new Set([...goneProducts, ...products.map(({ id }) => id)])
  const staying = kept.lots.filter((l) => !without.has(l.productId))
  const set: SaleSet = { shopId: kept.shopId, deviceId: kept.deviceId, epoch, position, serverTime, settings, shop, products: byId([...kept.products.filter(({ id }) => !without.has(id)), ...products]), lots: byId([...staying, ...lots]) }
  return { set, goneLots: kept.lots.filter((l) => without.has(l.productId)).map(({ id }) => id) }
}
