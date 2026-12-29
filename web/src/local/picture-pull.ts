import { getGetFileUrl } from '@/api/files'
import { billStore } from './bill-store'
import { watchForget } from './forget'
import { pictureStore, type Loaded } from './picture-store'
import { isFailed, openStore, roomFrom } from './store'

// Loads the pictures that the set to sell with names, one after the other, and throws away the others (test/scenarios/OFF-01.md, from S406 on). Bills go
// first, and nothing that goes wrong here is told to anybody: whoever sells does it by the name and the strength.

/** How long until it tries again. Each time in a row it is twice as long, and never longer than longest. */
export const [first, longest] = [5_000, 10 * 60_000]
/** Between two of them, so that the page and the net have time for the sale. */
export const gap = 100
/** All of them together. One that somebody took with the program is some 20 to 40 kB, so that is enough for 5,000, and a small part of what a browser gives.
 *  Those of the quick buttons come also above it: there are at most 24, of at most 1 MB each. */
export const most = 200 * 1024 * 1024
const patience = 30_000
/** Only the tab that has this loads, as with the bills (bill-send.ts). */
const lock = 'pharmaflow-load-pictures'

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  if (ms <= 0 || signal.aborted) return done()
  const over = () => { clearTimeout(timer); signal.removeEventListener('abort', over); done() }
  const timer = setTimeout(over, ms)
  signal.addEventListener('abort', over)
})

/** bad: the server is there, and has no such picture. Null: no other one would come now either. */
async function load(id: number, signal: AbortSignal): Promise<Loaded | 'bad' | null> {
  try {
    const answer = await fetch(getGetFileUrl('product_picture', id), { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(patience)]) })
    const data = await answer.blob()
    if (answer.status !== 200) return answer.status === 404 ? 'bad' : null
    // Something between may answer with a page of its own, and then says no time either. The time has no parts of a second.
    const at = Date.parse(answer.headers.get('Date') ?? '') + 1_000
    return /^image\/(jpeg|png|webp)$/.test(data.type) && data.size && at ? { id, size: data.size, data, at } : 'bad'
  } catch { return null }
}

/** For as long as the program is open, whatever page is shown and also when nobody is signed in: what has to go goes then too. It loads only in whileOpen. */
export function keepPictures({ main = openStore(), store = pictureStore(main), limit = most } = {}) {
  const bills = billStore(main)
  const stopped = new AbortController()
  /** Of the round that goes on. Whatever changes ends it, with the picture that is on its way: also when nobody may load any more. */
  let current = new AbortController()
  let [isOpen, isGoing, isWanted] = [false, false, false]
  /** Until the store says that no bill waits, one may. */
  let isBusy = true
  let [failures, lastAt] = [0, -Infinity]
  /** Of those that are bad: how often each one was. */
  const tries = new Map<number, number>()

  async function round({ signal }: AbortController) {
    const wanted = await store.wanted()
    if ('is' in wanted || stopped.signal.aborted) return
    const kept = await store.tidy(wanted.its)
    if (!wanted.its || !kept || isFailed(kept) || !isOpen || isBusy) return
    const { ids, quick } = wanted.its
    const missing = new Set(ids.filter((id) => !kept.sizes.has(id)))
    let size = [...kept.sizes.values()].reduce((sum, each) => sum + each, 0)
    while (!signal.aborted) {
      const its = [...missing].filter((id) => size < limit || quick.has(id))
      if (!its.length) return
      // The bad ones go last and wait by themselves, so that they hold nobody up.
      const id = its.reduce((a, b) => ((tries.get(b) ?? 0) < (tries.get(a) ?? 0) ? b : a))
      const inARow = failures || (tries.get(id) ?? 0)
      await sleep(lastAt + (inARow ? Math.min(first * 2 ** (inARow - 1), longest) : gap) - performance.now(), signal)
      if (signal.aborted) return
      const picture = await load(id, signal)
      if (signal.aborted) return
      lastAt = performance.now()
      if (!picture) { failures++; continue }
      failures = 0
      if (picture === 'bad') { tries.set(id, (tries.get(id) ?? 0) + 1); continue }
      const isKept = await store.keep(picture, kept.mark)
      if (isKept === null || isFailed(isKept)) { if (isKept?.because === 'no_room') await store.drop(); return }
      if (!isKept) { isWanted = true; return }
      missing.delete(id)
      size += picture.size
    }
  }
  async function turn() {
    current.abort()
    isWanted = true
    if (isGoing) return
    isGoing = true
    try { while (isWanted && !stopped.signal.aborted) { isWanted = false; await round((current = new AbortController())) } } finally { isGoing = false }
  }

  const begin = () => { isOpen = true; void turn(); void lookAtBills() }
  let asked = 0
  async function lookAtBills() {
    const its = ++asked
    const queue = await bills.queue()
    if (its !== asked) return
    const was = isBusy
    isBusy = 'is' in queue || queue.waiting > 0
    if (isBusy) current.abort()
    else if (was) void turn()
  }

  roomFrom(store.drop)
  // Products are written only when something about them is new, and whenever all of a set comes or goes.
  const stops = [main.watch(['products'], () => void turn()), main.watch(['bills'], () => void lookAtBills()), watchForget((mark) => { current.abort(); void store.forget(mark).then(turn) })]
  const back = () => { [failures, lastAt] = [0, -Infinity]; tries.clear(); void turn(); void lookAtBills() }
  addEventListener('online', back)

  return {
    /** While somebody who may sell has the screen, and the server knows it: it gives pictures to nobody else. Only a tab that can be seen loads, as a browser
     *  lets the pauses of another one take up to a minute each. Gives what ends that. */
    whileOpen() {
      let turnOf: AbortController | undefined
      const leave = () => { isOpen = false; turnOf?.abort(); turnOf = undefined; current.abort() }
      function look() {
        if (document.visibilityState !== 'visible') return leave()
        if (turnOf) return
        const { signal } = turnOf = new AbortController()
        const { locks } = navigator as { locks?: LockManager }
        if (!locks) return begin()
        locks.request(lock, { signal }, () => {
          if (signal.aborted) return undefined
          begin()
          return new Promise<void>((done) => signal.addEventListener('abort', () => done()))
        }).catch(() => { /* It was over before its turn. */ })
      }
      look()
      document.addEventListener('visibilitychange', look)
      return () => { document.removeEventListener('visibilitychange', look); leave() }
    },
    stop() {
      stopped.abort()
      current.abort()
      for (const stop of stops) stop()
      removeEventListener('online', back)
      roomFrom(null)
      main.db.close()
      store.close()
    },
  }
}
