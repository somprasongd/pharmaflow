import type { Problem } from '@/api/api.gen.schemas'
import { getSaleSet } from '@/api/sale'
import type { SaleSet, Till } from './sale-data'
import type { Saved, saleStore } from './sale-store'
import type { Failed } from './store'

// Gets the data to sell with from the server, keeps it, and holds what was read (test/scenarios/OFF-01.md, from S51 on).

/** The server sends all of it every time, which is some 9 MB in a shop with 5,000 products. Only the changes: issue 301. */
export const every = 5 * 60_000
/** For one answer, all of it. */
const patience = 60_000
/** Set until the data of a device that was revoked is gone. No tab sells from it, also when the page is loaded again. */
const owed = 'pharmaflow-sale-forget'

export interface Held {
  /** All of it, as it was read last. It stays when the store cannot be read any more, as on a full disk. Null: there is nothing to sell from. */
  set: SaleSet | null
  /** What is wrong with the store. */
  store: Failed | { is: 'broken' } | null
  /** What came of asking last. Null: nothing yet. left: why the data of a device that was revoked is still on the disk. */
  pull: Saved | { is: 'no_answer' | 'signed_out' } | { is: 'revoked'; left: Failed | null } | null
  /** Whether the browser promised not to delete it when the disk is nearly full. Null: not known yet. */
  isLasting: boolean | null
}

/** For as long as a page needs the data. tell: everything that is known, whenever something of it changed. shopId: of whoever is
 *  signed in. For another shop stop this and begin anew. Gives what stops it. */
export function keepSaleData({ store, shopId, tell }: { store: ReturnType<typeof saleStore>; shopId: number; tell: (held: Held) => void }) {
  const stopped = new AbortController()
  const { signal } = stopped
  let held: Held = { set: null, store: null, pull: null, isLasting: null }
  const say = (more: Partial<Held>) => { if (!signal.aborted) tell((held = { ...held, ...more })) }

  // A browser may refuse to keep the mark. Then this tab looks after itself.
  let isMine = false
  const isOwed = () => { try { return isMine || localStorage.getItem(owed) !== null } catch { return isMine } }
  function owe(on: boolean) {
    isMine = on
    try { if (on) localStorage.setItem(owed, '1'); else localStorage.removeItem(owed) } catch { /* See above. */ }
  }

  let reads = 0
  const drop = () => { reads++; say({ set: null }) }
  async function look() {
    const mine = ++reads
    const kept = await store.read({ shopId })
    if (mine !== reads) return
    if (kept.is === 'failed') say({ store: kept })
    else if (kept.is === 'broken') say({ store: { is: 'broken' } })
    else say({ set: kept.is === 'ready' && !isOwed() ? kept : null, store: null })
  }

  /** Only what sale-store.ts has: never a bill. was: whose it was when the server was asked. */
  async function forget(was?: Till | null) {
    owe(true)
    drop()
    const gone = await store.belongTo(null, was)
    if (gone.is === 'failed') say({ pull: { is: 'revoked', left: gone } })
    else { owe(false); void look() }
    return gone.is
  }

  async function pull(isAgain = false): Promise<void> {
    if (isOwed() && (await forget()) === 'failed') return
    // Without the store too: it still has to hear that the device was revoked.
    const asked = await store.asking()
    if (signal.aborted) return
    const answer = await getSaleSet({ cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(patience)]) }).catch(() => null)
    if (signal.aborted) return
    if (answer?.status !== 200) {
      const isOut = answer?.status === 401
      if (!isOut || (answer.data as Problem | null)?.code !== 'device_revoked') return say({ pull: { is: isOut ? 'signed_out' : 'no_answer' } })
      const gone = await forget('is' in asked ? undefined : asked.till)
      if (gone === 'saved') say({ pull: { is: 'revoked', left: null } })
      // Somebody signed in as another device since.
      if (gone === 'refused' && !isAgain) return pull(true)
      return
    }
    const saved = 'is' in asked ? asked : await store.take(answer.data, asked)
    const because = saved.is === 'refused' && saved.because
    // Another tab was first, and nothing tells which is right. What is asked for now is.
    if ((because === 'other_till' || because === 'unclear') && !isAgain) return pull(true)
    say({ pull: because === 'older' ? { is: 'saved' } : saved })
  }

  let [isGoing, isWanted] = [false, false]
  /** One after the other. The net may come back while a request still waits on the one before, so then it asks once more. */
  async function turn() {
    isWanted = true
    if (isGoing) return
    isGoing = true
    try { while (isWanted && !signal.aborted) { isWanted = false; await pull() } } finally { isGoing = false }
  }

  say({})
  const stopWatching = store.watch(() => void look())
  void turn()
  const timer = setInterval(() => void turn(), every)
  addEventListener('online', () => void turn(), { signal })
  addEventListener('storage', ({ key, newValue }) => {
    if (key !== owed) return
    if (newValue) return drop()
    isMine = false
    void look()
  }, { signal })
  void Promise.resolve(navigator.storage?.persist?.()).then((is = false) => say({ isLasting: is }), () => say({ isLasting: false }))
  return () => { stopped.abort(); clearInterval(timer); stopWatching() }
}
