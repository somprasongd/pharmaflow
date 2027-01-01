import type { DrugSet, Problem } from '@/api/api.gen.schemas'
import { getGetLabelSetUrl } from '@/api/label'
import { getGetCustomerSetUrl, getGetDrugSetUrl, getGetSaleSetChangesUrl, getGetSaleSetUrl } from '@/api/sale'
import { askServer, json } from './ask'
import { spacing, type SavedCustomers } from './customer-store'
import type { SavedDrugs } from './drug-store'
import { forgetter, owed, readMark } from './forget'
import type { SavedLabels } from './label-store'
import { asProduct } from './added-products'
import type { NewProduct } from './new-product'
import { tillIn, timed, type SaleSet } from './sale-data'
import { isSame, type Saved, type saleStore } from './sale-store'
import type { Failed } from './store'

// Gets the data to sell with from the server, keeps it, and holds what was read (test/scenarios/OFF-01.md, from S51 on). After each
// set it asks for what drugs are checked with, and nothing that goes wrong there keeps anybody from selling (from S86 on). Then come the labels, when they are due (from S370 on), and last the customers (test/scenarios/CUS-02.md, from S24 on).

export const every = 5 * 60_000
/** It asks for only what changed. All of it is some 10 MB in a shop with 5,000 products, and 1 MB on the line, so that is for when there is
 *  no set, when the changes do not make one or do not come (see tries), and this long after the last whole one, by the clock of the server.
 *  That is once in each day that a shop is open: a fingerprint tells what the device got once, and not that it was kept or put together right. */
export const wholeEvery = 12 * 3_600_000
/** After so many rounds in a row in which the changes did not come, or could not be kept, all of it is asked for too. The changes are always
 *  asked for first, so a net that comes back does not bring all of it. */
const tries = 2
/** The server takes no more fingerprints than this (KeptSet in api/openapi.yaml). */
const mostKept = 20_000
/** At least between two of them when the net comes and goes. Without anything to sell from it does not wait. */
const apart = 60_000
/** For one answer, all of it, also over a slow net. */
const patience = 3 * 60_000

/** no_answer: nothing came, or not in time, or a proxy says that the server is away. busy: the server is answering this device already, as for
 *  another tab. server_error: it said that something is wrong with it, or what came is not from this program. */
export interface NoData { is: 'no_answer' | 'signed_out' | 'busy' | 'server_error' }
const noData = (status: number): NoData => ({ is: status === 401 ? 'signed_out' : status === 429 ? 'busy' : status ? 'server_error' : 'no_answer' })

export interface Held {
  /** All of it, as it was read last. It stays when the store cannot be read any more, as on a full disk. Null: there is nothing to sell from. */
  set: SaleSet | null
  /** What is wrong with the store. other: what is in it is of another shop. */
  store: Failed | { is: 'broken' | 'other' } | null
  /** What came of asking last. Null: nothing yet. left: why the data of a device that was revoked is still on the disk. */
  pull: Saved | NoData | { is: 'revoked'; left: Failed | null } | null
  /** What the server said the time was in the last answer that was kept. set is older until it is read again. */
  savedAt?: number
  /** What came of asking last for what drugs are checked with, which is in set. Missing: nothing yet. */
  drugPull?: SavedDrugs | NoData
  /** The same for the labels, which nobody holds (label-store.ts). */
  labelPull?: SavedLabels | NoData
  /** The same for the customers (customer-store.ts). */
  customerPull?: SavedCustomers | NoData
  /** Whether the browser promised not to delete it when the disk is nearly full. Null: not known yet. */
  isLasting: boolean | null
}

let keepers = 0
/** How many keep it in this tab now. */
export const keeping = () => keepers

/** For as long as a page needs the data. tell: everything that is known, whenever something of it changed. shopId: of whoever is
 *  signed in. For another shop stop this and begin anew. hear: a time that the server has just said, for the clock. within: how long to wait for one answer. Gives what stops it.
 *  again: ask again, though not before wait is over since the last time. now: at once. add: keeps a product that somebody added, and sells it from then on. */
export function keepSaleData({ store, shopId, tell, hear, wait = apart, within = patience }: { store: ReturnType<typeof saleStore>; shopId: number; tell: (held: Held) => void; hear?: (server: number) => void; wait?: number; within?: number }) {
  const stopped = new AbortController()
  const { signal } = stopped
  let held: Held = { set: null, store: null, pull: null, isLasting: null }
  const say = (more: Partial<Held>) => { if (!signal.aborted) tell((held = { ...held, ...more })) }

  const { marked, isBarred, forget: clear } = forgetter(store, () => { if (held.set && isBarred(held.set)) drop() })

  let reads = 0
  const drop = () => { reads++; say({ set: null }) }
  async function look() {
    const its = ++reads
    const kept = await store.read({ shopId })
    // Apart, so that the set is there whatever is wrong with these.
    const read = kept.is === 'ready' ? await store.drugs.read(kept) : null
    if (its !== reads) return
    const had = kept.is === 'ready' && isSame(held.set, kept) ? (held.set?.drugs ?? null) : null
    const isFailed = read !== null && 'is' in read
    if (isFailed) say({ drugPull: read })
    // The same object as long as nothing is new, so that nobody has to go through all of it again.
    const drugs = isFailed || (had && read?.version === had.version && read.centralVersion === had.centralVersion) ? had : read
    if (kept.is === 'failed') say({ store: kept })
    else if (kept.is === 'broken') say({ store: { is: 'broken' } })
    else say({ set: kept.is === 'ready' && !isBarred(kept) ? { ...kept, drugs } : null, store: kept.is === 'other' ? { is: 'other' } : null })
  }

  async function forget(given: Parameters<typeof clear>[0]) {
    const done = await clear(given)
    void look()
    return done
  }

  /** In how many rounds in a row the changes did not come, or could not be kept. */
  let failures = 0
  /** isAgain, isWhole: this is once more, as the answer before did not fit. Each only once, so it ends. isExtra: what changed is kept already. */
  async function pull({ isAgain = false, isWhole = false, isExtra = false } = {}): Promise<void> {
    const left = marked()
    if (left !== null) {
      const done = await forget(left)
      // What this tab still holds is of another device, and it has to hear when that one is revoked.
      if (done.is === 'failed' && !held.set) return say({ pull: readMark(left).but ? done : { is: 'revoked', left: done } })
    }
    // Without the store too: it still has to hear that the device was revoked.
    const asked = await store.asking()
    if (signal.aborted) return
    const isUnknown = 'is' in asked
    // It may have come back while nothing else happens to it, as without the net.
    if (!isUnknown && held.store) void look()
    const before = held.set
    askedAt = performance.now()
    const had = isUnknown || isWhole || (asked.products?.length ?? 0) > mostKept ? null : asked.products
    const options = { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(within)]) } as const
    const answer = await (had ? askServer(getGetSaleSetChangesUrl(), { ...options, ...json({ products: had }) }) : askServer(getGetSaleSetUrl(), options))
    if (signal.aborted) return
    const { status } = answer
    // It does not take what this device has. 401 and 429 are the same for all of it.
    if (had && status >= 400 && status < 500 && status !== 401 && status !== 429) return pull({ isAgain, isWhole: true })
    if (had && (!status || status >= 500) && ++failures >= tries) return pull({ isAgain, isWhole: true })
    const isRevoked = status === 401 && (answer.data as Problem | null)?.code === 'device_revoked'
    if (status !== 200 && !isRevoked) {
      // The set is as the server has it all the same. Nobody signed in is still told.
      return isExtra && status !== 401 ? undefined : say({ pull: noData(status) })
    }

    // Whose browser this is counts by itself, whatever else is wrong with the answer or the store. What was here when the server
    // was asked is older than the answer. What came since may not be.
    const now = isRevoked ? null : tillIn(answer.data)
    if (now || isRevoked) {
      if (before && !isSame(before, now) && isSame(held.set, before)) drop()
      const isOther = isUnknown ? !before || !isSame(before, now) : asked.till !== null && !isSame(asked.till, now)
      const done = isOther ? await forget({ gone: isUnknown ? null : asked.till, but: now }) : isRevoked ? await store.belongTo(null, null) : null
      // After that, as the time goes with what is cleared.
      if (now && !signal.aborted) hear?.((timed({ serverTime: (answer.data as SaleSet).serverTime }) as { serverTime: number }).serverTime)
      if (isRevoked) {
        // Somebody signed in as another device since.
        if (done?.is === 'refused') return isAgain ? say({ pull: done }) : pull({ isAgain: true })
        return say({ pull: { is: 'revoked', left: done?.is === 'failed' ? done : null } })
      }
      if (done?.is === 'failed') return say({ pull: done })
    }
    const saved = isUnknown ? asked : await (had ? store.change(answer.data, asked) : store.take(answer.data, asked))
    const because = saved.is === 'refused' && saved.because
    // Then all of it also says what is wrong, if it is.
    if (had && (because === 'needs_all' || because === 'wrong')) return pull({ isAgain, isWhole: true })
    // Another tab was first, and nothing tells which is right. What is asked for now is.
    if ((because === 'other_till' || because === 'unclear') && !isAgain) return pull({ isAgain: true, isWhole, isExtra })
    // As when a row here is damaged.
    if (had && saved.is === 'failed' && saved.because === 'storage' && ++failures >= tries) return pull({ isAgain, isWhole: true })
    say({ pull: because === 'older' ? { is: 'saved' } : saved, ...(saved.is === 'saved' && { savedAt: (timed({ serverTime: (answer.data as SaleSet).serverTime }) as { serverTime: number }).serverTime }) })
    if (!had || isUnknown || saved.is !== 'saved') return
    failures = 0
    if (!(asked.sinceWhole >= 0 && asked.sinceWhole < wholeEvery)) return pull({ isAgain, isWhole: true, isExtra: true })
  }

  /** Asks for what is not the set to sell with. Null: that one has to be asked for again now, or this is over. */
  async function askAfter(url: string) {
    waiting = new AbortController()
    if (signal.aborted || isWanted) return null
    const answer = await askServer(url, { cache: 'no-store', signal: AbortSignal.any([signal, waiting.signal, AbortSignal.timeout(within)]) })
    return signal.aborted || (!answer.status && isWanted) ? null : answer
  }

  /** The data of drugs, unless it could not be asked for just now, or something came between. */
  async function pullDrugs(isAgain = false): Promise<void> {
    if (['no_answer', 'signed_out', 'busy', 'server_error', 'revoked'].includes(held.pull?.is ?? 'no_answer')) {
      // Told until there are some, and not only until somebody hears of the server again.
      if (held.set && !held.set.drugs && !held.drugPull) say({ drugPull: { is: 'no_answer' } })
      return
    }
    const asked = await store.drugs.asking()
    if ('is' in asked) return say({ drugPull: asked })
    const answer = await askAfter(getGetDrugSetUrl(asked.version === null ? undefined : { have: asked.version }))
    if (!answer) return
    // The set to sell with is what tells whose browser this is.
    if (answer.status === 401 && (answer.data as Problem | null)?.code === 'device_revoked') return pull()
    if (answer.status !== 200) return say({ drugPull: noData(answer.status) })
    const saved = await store.drugs.take(answer.data, asked)
    if (saved.is === 'refused' && saved.because === 'unclear' && !isAgain) return pullDrugs(true)
    if (saved.is === 'saved') central = (answer.data as DrugSet).centralVersion
    say({ drugPull: saved })
  }

  /** The release of the central data that the server had last. */
  let central: number | null = null
  /** The labels, when they are due and the server gave the rest just now. */
  async function pullLabels(isAgain = false): Promise<void> {
    if (held.pull?.is !== 'saved' || held.drugPull?.is === 'signed_out') return
    // What just came may not be read yet, and a new product needs its label.
    if (held.set?.serverTime !== held.savedAt) await look()
    // A server from before labelKey says for no product which labels are its own.
    if (!held.set || signal.aborted || held.set.products.some((p) => p.labelKey === undefined)) return
    const asked = await store.labels.asking(held.set, central)
    // Another tab may have got them since this one could not.
    if (!asked) return held.labelPull && held.labelPull.is !== 'saved' ? say({ labelPull: { is: 'saved' } }) : undefined
    if ('is' in asked) return say({ labelPull: asked })
    const { haveTexts, haveProducts } = asked
    const answer = await askAfter(getGetLabelSetUrl({ haveTexts, haveProducts }))
    if (!answer) return
    if (answer.status === 401 && (answer.data as Problem | null)?.code === 'device_revoked') return pull()
    if (answer.status !== 200) return say({ labelPull: noData(answer.status) })
    const saved = await store.labels.take(answer.data, asked)
    if (saved.is === 'refused' && saved.because === 'unclear' && !isAgain) return pullLabels(true)
    say({ labelPull: saved })
  }

  /** When something last came of asking for the customers, whatever it was. */
  let customersAt = -Infinity
  /** Prices wait for nothing of the customers: each round leaves what still runs of them, and no other begins until that is over. */
  let [round, isAtCustomers] = [0, false]
  /** The customers, when they are due and the server gave the set to sell with just now. */
  async function pullCustomers(isAgain = false): Promise<void> {
    if (held.pull?.is !== 'saved' || held.drugPull?.is === 'signed_out') return
    const [its, asked] = [round, await store.customers.asking()]
    if (its !== round) return
    // Another tab may have got them since this one could not.
    if (!asked) return held.customerPull && held.customerPull.is !== 'saved' ? say({ customerPull: { is: 'saved' } }) : undefined
    if ('is' in asked) return say({ customerPull: asked })
    if (!isAgain && asked.version !== null && Math.abs(Date.now() - customersAt) < spacing) return
    const answer = await askAfter(getGetCustomerSetUrl(asked.version === null ? undefined : { have: asked.version }))
    if (!answer || its !== round) return
    customersAt = Date.now()
    if (answer.status === 401 && (answer.data as Problem | null)?.code === 'device_revoked') return pull()
    if (answer.status !== 200) return say({ customerPull: noData(answer.status) })
    const saved = await store.customers.take(answer.data, asked)
    if (saved.is === 'refused' && saved.because === 'unclear' && !isAgain && its === round) return pullCustomers(true)
    say({ customerPull: saved })
  }

  let waiting: AbortController | undefined
  let [isGoing, isWanted, askedAt] = [false, false, -Infinity]
  let soon: ReturnType<typeof setTimeout> | undefined
  /** One after the other. The net may come back while a request still waits on the one before, so then it asks once more. */
  async function turn() {
    isWanted = true
    // Prices come first.
    waiting?.abort()
    round++
    // This does for the one that waits, too.
    clearTimeout(soon)
    soon = undefined
    if (isGoing) return
    isGoing = true
    try { while (isWanted && !signal.aborted) { isWanted = false; await pull(); if (!isWanted) await pullDrugs(); if (!isWanted) await pullLabels() } } finally { isGoing = false }
    if (signal.aborted || isAtCustomers) return
    isAtCustomers = true
    try { await pullCustomers() } finally { isAtCustomers = false }
  }

  function back() {
    const left = held.set ? askedAt + wait - performance.now() : 0
    if (left <= 0) return void turn()
    soon ??= setTimeout(() => void turn(), left)
  }

  keepers++
  say({})
  const stopWatching = store.watch(() => void look())
  // What was asked for before the server had a bill may have it taken off twice.
  const stopSent = store.watchSent(back)
  const stopOut = store.watchOut(() => void turn())
  void turn()
  const timer = setInterval(() => void turn(), every)
  addEventListener('online', back, { signal })
  addEventListener('storage', ({ key, newValue }) => {
    if (key !== owed) return
    if (newValue === null) void look()
    else if (held.set && isBarred(held.set)) drop()
  }, { signal })
  void Promise.resolve(navigator.storage?.persist?.()).then((is = false) => say({ isLasting: is }), () => say({ isLasting: false }))
  const stop = () => { if (!signal.aborted) keepers--; stopped.abort(); clearInterval(timer); clearTimeout(soon); stopWatching(); stopSent(); stopOut() }
  async function add(its: NewProduct): Promise<Saved> {
    if (!held.set) return { is: 'refused', because: 'other_till' }
    const saved = await store.add(its, held.set)
    if (saved.is === 'saved' && held.set) {
      // At once. What is being read now may be from before it, so all is read again.
      say({ set: { ...held.set, products: [...held.set.products, asProduct(its)] } })
      void look()
    }
    return saved
  }
  return Object.assign(stop, { again: back, now: () => void turn(), add })
}
