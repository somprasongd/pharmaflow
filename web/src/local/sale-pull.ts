import type { Problem } from '@/api/api.gen.schemas'
import { getDrugSet, getSaleSet, getSaleSetChanges } from '@/api/sale'
import type { SavedDrugs } from './drug-store'
import { tillIn, timed, type SaleSet, type Till } from './sale-data'
import { isSame, type Saved, type saleStore } from './sale-store'
import type { Failed } from './store'

// Gets the data to sell with from the server, keeps it, and holds what was read (test/scenarios/OFF-01.md, from S51 on). After each
// set it asks for what drugs are checked with, and nothing that goes wrong there keeps anybody from selling (from S86 on).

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
/** Set until the data of a device that this browser is not any more is gone. No tab sells from it, also when the page is loaded again. */
const owed = 'pharmaflow-sale-forget'
/** gone: whose data has to go. Null: nobody knows, so all of it but that of but. */
interface Mark { gone: Till | null; but: Till | null }
const all = JSON.stringify({ gone: null, but: null } satisfies Mark)
function readMark(text: string): Mark {
  try { const { gone, but } = JSON.parse(text) as Record<string, unknown>; return { gone: tillIn(gone), but: tillIn(but) } } catch { return { gone: null, but: null } }
}

/** no_answer: nothing came, or not in time. busy: the server is answering this device already, as for another tab. server_error: it said that
 *  something is wrong with it, or what came is not from this program. */
export interface NoData { is: 'no_answer' | 'signed_out' | 'busy' | 'server_error' }
const noData = (status: number): NoData => ({ is: status === 401 ? 'signed_out' : status === 429 ? 'busy' : status ? 'server_error' : 'no_answer' })
/** In place of an answer, when there is none that can be read. */
export const unread = (e: unknown) => {
  const { name } = e as { name?: unknown }
  return { status: name === 'SyntaxError' ? 500 : 0, data: null } as const
}

export interface Held {
  /** All of it, as it was read last. It stays when the store cannot be read any more, as on a full disk. Null: there is nothing to sell from. */
  set: SaleSet | null
  /** What is wrong with the store. other: what is in it is of another shop. */
  store: Failed | { is: 'broken' | 'other' } | null
  /** What came of asking last. Null: nothing yet. left: why the data of a device that was revoked is still on the disk. */
  pull: Saved | NoData | { is: 'revoked'; left: Failed | null } | null
  /** What came of asking last for what drugs are checked with, which is in set. Missing: nothing yet. */
  drugPull?: SavedDrugs | NoData
  /** Whether the browser promised not to delete it when the disk is nearly full. Null: not known yet. */
  isLasting: boolean | null
}

/** For as long as a page needs the data. tell: everything that is known, whenever something of it changed. shopId: of whoever is
 *  signed in. For another shop stop this and begin anew. hear: a time that the server has just said, for the clock. within: how long to wait for one answer. Gives what stops it. */
export function keepSaleData({ store, shopId, tell, hear, wait = apart, within = patience }: { store: ReturnType<typeof saleStore>; shopId: number; tell: (held: Held) => void; hear?: (server: number) => void; wait?: number; within?: number }) {
  const stopped = new AbortController()
  const { signal } = stopped
  let held: Held = { set: null, store: null, pull: null, isLasting: null }
  const say = (more: Partial<Held>) => { if (!signal.aborted) tell((held = { ...held, ...more })) }

  // A browser may refuse to keep the mark. Then this tab looks after itself.
  let mine: string | null = null
  const marked = () => { try { return localStorage.getItem(owed) ?? mine } catch { return mine } }
  function isBarred(its: Till) {
    const text = marked()
    if (text === null) return false
    const { gone, but } = readMark(text)
    return gone ? isSame(its, gone) : !but || !isSame(its, but)
  }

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

  /** Only what sale-store.ts has: never a bill. */
  async function forget(given: string) {
    // Two that differ: nobody knows any more whose it is.
    const text = (marked() ?? given) === given ? given : all
    mine = text
    try { localStorage.setItem(owed, text) } catch { /* See above. */ }
    if (held.set && isBarred(held.set)) drop()
    const { gone, but } = readMark(text)
    const done = await store.belongTo(but, gone ?? undefined)
    if (done.is !== 'failed') {
      mine = null
      // Not what another tab marked since.
      try { if (localStorage.getItem(owed) === text) localStorage.removeItem(owed) } catch { /* See above. */ }
    }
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
    const answer = await (had ? getSaleSetChanges({ products: had }, options) : getSaleSet(options)).catch(unread)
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
    if (now) hear?.((timed({ serverTime: (answer.data as unknown as SaleSet).serverTime }) as { serverTime: number }).serverTime)
    if (now || isRevoked) {
      if (before && !isSame(before, now) && isSame(held.set, before)) drop()
      const isOther = isUnknown ? !before || !isSame(before, now) : asked.till !== null && !isSame(asked.till, now)
      const done = isOther ? await forget(JSON.stringify({ gone: isUnknown ? null : tillIn(asked.till), but: now } satisfies Mark)) : isRevoked ? await store.belongTo(null, null) : null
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
    say({ pull: because === 'older' ? { is: 'saved' } : saved })
    if (!had || isUnknown || saved.is !== 'saved') return
    failures = 0
    if (!(asked.sinceWhole >= 0 && asked.sinceWhole < wholeEvery)) return pull({ isAgain, isWhole: true, isExtra: true })
  }

  /** The data of drugs, unless it could not be asked for just now, or something came between. */
  async function pullDrugs(isAgain = false): Promise<void> {
    if (['no_answer', 'signed_out', 'busy', 'server_error', 'revoked'].includes(held.pull?.is ?? 'no_answer')) return
    const asked = await store.drugs.asking()
    if ('is' in asked) return say({ drugPull: asked })
    waiting = new AbortController()
    if (signal.aborted || isWanted) return
    const answer = await getDrugSet(asked.version === null ? undefined : { have: asked.version }, { cache: 'no-store', signal: AbortSignal.any([signal, waiting.signal, AbortSignal.timeout(within)]) }).catch(unread)
    if (signal.aborted || (!answer.status && isWanted)) return
    // The set to sell with is what tells whose browser this is.
    if (answer.status === 401 && (answer.data as Problem | null)?.code === 'device_revoked') return pull()
    if (answer.status !== 200) return say({ drugPull: noData(answer.status) })
    const saved = await store.drugs.take(answer.data, asked)
    if (saved.is === 'refused' && saved.because === 'unclear' && !isAgain) return pullDrugs(true)
    say({ drugPull: saved })
  }

  let waiting: AbortController | undefined
  let [isGoing, isWanted, askedAt] = [false, false, -Infinity]
  let soon: ReturnType<typeof setTimeout> | undefined
  /** One after the other. The net may come back while a request still waits on the one before, so then it asks once more. */
  async function turn() {
    isWanted = true
    // Prices come first.
    waiting?.abort()
    // This does for the one that waits, too.
    clearTimeout(soon)
    soon = undefined
    if (isGoing) return
    isGoing = true
    try { while (isWanted && !signal.aborted) { isWanted = false; await pull(); if (!isWanted) await pullDrugs() } } finally { isGoing = false }
  }

  function back() {
    const left = held.set ? askedAt + wait - performance.now() : 0
    if (left <= 0) return void turn()
    soon ??= setTimeout(() => void turn(), left)
  }

  say({})
  const stopWatching = store.watch(() => void look())
  void turn()
  const timer = setInterval(() => void turn(), every)
  addEventListener('online', back, { signal })
  addEventListener('storage', ({ key, newValue }) => {
    if (key !== owed) return
    if (newValue === null) { mine = null; void look() } else if (held.set && isBarred(held.set)) drop()
  }, { signal })
  void Promise.resolve(navigator.storage?.persist?.()).then((is = false) => say({ isLasting: is }), () => say({ isLasting: false }))
  return () => { stopped.abort(); clearInterval(timer); clearTimeout(soon); stopWatching() }
}
