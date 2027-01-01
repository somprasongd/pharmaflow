import { getSendOfflineReturnsUrl, getSendShiftEventsUrl } from '@/api/sale'
import { first, longest, rest } from './bill-send'
import { ofLabels } from './label-print'
import { ofCustomers } from './new-customer'
import { give, screenUrl, type Events, type One } from './event-give'
import { shiftStore } from './shift-store'
import { returnHereStore } from './return-here'
import { returnStore } from './return-store'
import { openStore } from './store'
import { unlockStore, type Unsent } from './unlock-store'

// Gives the server what this device did with its screen without it, and what people approved, so that it looks at the PINs (test/scenarios/OFF-01.md, from S232 on). Nobody has to
// press anything. What the server says of a PIN is only for whoever has to enter it again: nothing else here may show it.
// And, by itself, what happened to the cash (test/scenarios/PAY-03.md, from S50 on): neither waits for the other, nor for a bill.

/** For one answer. */
const patience = 30_000
/** The server takes no more at once. */
export const most = 50

/** lock: only the tab that has this sends. */
interface Kind<Its> { url: string; lock: string; /** One that does not get through goes first again. The store says when the others need not wait for it. */ isInOrder?: true; /** When the server takes fewer at once. */ atMost?: number; of: (opened: ReturnType<typeof openStore>) => Events<Its> }
const ofScreen = { url: screenUrl, lock: 'pharmaflow-send-events', of: (opened: ReturnType<typeof openStore>) => unlockStore(opened) }
const ofShifts = { url: getSendShiftEventsUrl(), lock: 'pharmaflow-send-shifts', of: shiftStore }
const ofReturns = { url: '', lock: 'pharmaflow-send-returns', of: returnStore }
/** Returns that this device made without the server, each after its bill and all that came before it. */
const ofReturnsHere = { url: getSendOfflineReturnsUrl(), lock: 'pharmaflow-send-returns-here', isInOrder: true as const, of: returnHereStore }
interface How { opened?: ReturnType<typeof openStore>; within?: number }
/** For as long as this browser is signed in as a device, also when it is locked. Gives what stops it. */
export const keepSendingEvents = (how?: How) => keepGiving(ofScreen, how)
export const keepSendingShifts = (how?: How) => keepGiving(ofShifts, how)
export const keepSendingReturns = (how?: How) => keepGiving(ofReturnsHere, how)
/** Each after its bill. */
export const keepSendingLabels = (how?: How) => keepGiving(ofLabels, how)
/** They begin before the bills that name them, and no bill waits for them. */
export const keepSendingCustomers = (how?: How) => keepGiving(ofCustomers, how)
/** Only while somebody is here whom the server knows, as each return is of a person. */
export const keepAskingForReturns = (how?: How) => keepGiving(ofReturns, how)
function keepGiving<Its extends One>({ url, lock, of, isInOrder, atMost = most }: Kind<Its>, { opened = openStore(), within = patience }: How = {}) {
  const store = of(opened)
  const stopped = new AbortController()
  const { signal } = stopped
  /** Those that the server did not want, each until its own rest is over. */
  const resting = new Map<string, ReturnType<typeof setTimeout>>()
  /** How often one failed that went alone. The others go first, so that no number of bad ones hides a good one. */
  const failed = new Map<string, number>()
  let [atOnce, failures] = [atMost, 0]

  /** All that can go now. False: try again later. old: this page is, and a newer one can do it. */
  async function round(): Promise<boolean | 'old'> {
    for (;;) {
      const its = await store.toSend()
      if (signal.aborted) return true
      if ('is' in its) return its.because === 'newer_page' && 'old'
      const [ready, times] = [its.filter(({ id }) => !resting.has(id)), ({ id }: Its) => failed.get(id) ?? 0]
      const fewest = Math.min(...ready.map(times))
      const some = ready.filter((e) => isInOrder || times(e) === fewest).slice(0, atOnce)
      if (!some.length) return true
      const left = await give(url, store, some, AbortSignal.any([signal, AbortSignal.timeout(within)]))
      if (signal.aborted) return true
      if (left === 'bad' || left === 'busy') {
        // It may be only one of them.
        if (some.length > 1) atOnce = 1
        else failed.set(some[0]!.id, fewest + 1)
      }
      if (typeof left === 'string') return false
      for (const id of left) resting.set(id, setTimeout(() => { resting.delete(id); void turn() }, rest))
      ;[atOnce, failures] = [atMost, 0]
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
  const signal = AbortSignal.timeout(within)
  async function all<Its extends One>({ url, of, atMost = most }: Kind<Its>) {
    const store = of(opened)
    const its = await store.toSend()
    if ('is' in its) return
    for (let i = 0; i < its.length && !signal.aborted; i += atMost) if (typeof (await give(url, store, its.slice(i, i + atMost), signal)) === 'string') return
  }
  await Promise.race([Promise.all([all(ofScreen), all(ofShifts), all(ofReturnsHere), all(ofLabels), all(ofCustomers)]), new Promise((done) => signal.addEventListener('abort', done))])
  opened.db.close()
}

/** For a screen: at the beginning, and whenever it may not be the same. Gives what stops it. */
export function watchUnsent(opened: ReturnType<typeof openStore>, tell: (its: Unsent) => void) {
  const store = unlockStore(opened)
  let last = 0
  const stop = store.watchEvents(() => {
    const its = ++last
    void store.unsent().then((unsent) => { if (its === last && !('is' in unsent)) tell(unsent) })
  })
  // What is still being read when it stops is told to nobody.
  return () => { last++; stop() }
}
