import { getSendDeviceEventsUrl } from '@/api/org'
import { askServer, json } from './ask'
import { first, longest, rest } from './bill-send'
import { isObject } from './cart'
import { openStore } from './store'
import { unlockStore, type Unsent } from './unlock-store'

// Gives the server what this device did with its screen without it, so that it looks at the PINs (test/scenarios/OFF-01.md, from S232 on). Nobody has to
// press anything. What the server says of a PIN is only for whoever has to enter it again: nothing else here may show it.

/** For one answer. */
const patience = 30_000
/** The server takes no more at once. */
export const most = 50
/** Only the tab that has this sends. */
const lock = 'pharmaflow-send-events'

type Store = ReturnType<typeof unlockStore>
type ToSend = Exclude<Awaited<ReturnType<Store['toSend']>>, { is: 'failed' }>
/** Gives what of it stays here. later: nobody knows what became of it. bad: the server is there, and something is wrong with it or with what was sent. */
async function give(store: Store, some: ToSend, signal: AbortSignal): Promise<string[] | 'later' | 'bad'> {
  const { status, data } = await askServer(getSendDeviceEventsUrl(), { ...json({ events: some.map(({ text }) => text) }), cache: 'no-store', signal })
  if (status === 401 && isObject(data) && data.code === 'device_revoked') await store.giveUp(some[0]!)
  const results: unknown = status === 200 && isObject(data) && data.results
  if (!Array.isArray(results) || results.length !== some.length) return !status || status === 401 ? 'later' : 'bad'
  const left = await store.answered(some, results)
  return 'is' in left ? 'later' : left
}

/** For as long as this browser is signed in as a device, also when it is locked. Gives what stops it. */
export function keepSendingEvents({ opened = openStore(), within = patience }: { opened?: ReturnType<typeof openStore>; within?: number } = {}) {
  const store = unlockStore(opened)
  const stopped = new AbortController()
  const { signal } = stopped
  /** Those that the server did not want, each until its own rest is over. */
  const resting = new Map<string, ReturnType<typeof setTimeout>>()
  /** How often one failed that went alone. The others go first, so that no number of bad ones hides a good one. */
  const failed = new Map<string, number>()
  let [atOnce, failures] = [most, 0]

  /** All that can go now. False: try again later. old: this page is, and a newer one can do it. */
  async function round(): Promise<boolean | 'old'> {
    for (;;) {
      const its = await store.toSend()
      if (signal.aborted) return true
      if ('is' in its) return its.because === 'newer_page' && 'old'
      const [ready, times] = [its.filter(({ id }) => !resting.has(id)), ({ id }: ToSend[number]) => failed.get(id) ?? 0]
      const fewest = Math.min(...ready.map(times))
      const some = ready.filter((e) => times(e) === fewest).slice(0, atOnce)
      if (!some.length) return true
      const left = await give(store, some, AbortSignal.any([signal, AbortSignal.timeout(within)]))
      if (signal.aborted) return true
      if (left === 'bad') {
        // It may be only one of them.
        if (some.length > 1) atOnce = 1
        else failed.set(some[0]!.id, fewest + 1)
      }
      if (typeof left === 'string') return false
      for (const id of left) resting.set(id, setTimeout(() => { resting.delete(id); void turn() }, rest))
      ;[atOnce, failures] = [most, 0]
    }
  }

  let [isGoing, isWanted, isBack] = [false, false, false]
  let timer: ReturnType<typeof setTimeout> | undefined
  /** One after the other, and not before the time that it waits is over. */
  async function turn() {
    isWanted = true
    if (isGoing || timer !== undefined) return
    isGoing = true
    try {
      while (isWanted && !signal.aborted) {
        ;[isWanted, isBack] = [false, false]
        const is = await round()
        if (is === 'old') return stop()
        if (is) continue
        if (isBack) { isWanted = true; continue }
        timer = setTimeout(() => { timer = undefined; void turn() }, Math.min(first * 2 ** failures++, longest))
        return
      }
    } finally { isGoing = false }
  }

  let stopWatching: (() => void) | undefined
  function begin() {
    stopWatching = store.watchEvents(() => void turn())
    addEventListener('online', () => { clearTimeout(timer); timer = undefined; isBack = true; void turn() }, { signal })
  }
  /** The lock goes too, or an old tab would keep a new one from sending. */
  function stop() { stopped.abort(); clearTimeout(timer); for (const its of resting.values()) clearTimeout(its); stopWatching?.(); opened.db.close() }
  // Without HTTPS there is none. Then two tabs may send the same event, and the server gives both the same answer.
  const { locks } = navigator as { locks?: LockManager }
  if (!locks) begin()
  else locks.request(lock, { signal }, () => { begin(); return new Promise<void>((done) => signal.addEventListener('abort', () => done())) }).catch(() => { /* It was stopped before its turn. */ })
  return stop
}

/** Once, before this browser leaves the shop account: nothing of it can go after that. It always ends in time, and nobody has to know how. */
export async function sendLast(within = 5_000, opened = openStore()) {
  const store = unlockStore(opened)
  const signal = AbortSignal.timeout(within)
  async function all() {
    const its = await store.toSend()
    if ('is' in its) return
    for (let i = 0; i < its.length && !signal.aborted; i += most) if (typeof (await give(store, its.slice(i, i + most), signal)) === 'string') return
  }
  await Promise.race([all(), new Promise((done) => signal.addEventListener('abort', done))])
  opened.db.close()
}

/** For a screen: at the beginning, and whenever it may not be the same. Gives what stops it. */
export function watchUnsent(opened: ReturnType<typeof openStore>, tell: (its: Unsent) => void) {
  const store = unlockStore(opened)
  let last = 0
  return store.watchEvents(() => {
    const its = ++last
    void store.unsent().then((unsent) => { if (its === last && !('is' in unsent)) tell(unsent) })
  })
}
