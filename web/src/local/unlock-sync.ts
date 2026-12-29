import { getGetOfflineUnlockUrl } from '@/api/org'
import { askServer } from './ask'
import { openStore } from './store'
import { unlockStore } from './unlock-store'

// Gets from the server what this device is unlocked with while there is none (test/scenarios/OFF-01.md, from S220 on). Nobody has to press
// anything.

/** For one answer. */
const patience = 30_000
/** How often it looks whether the data is due, and how long it waits when it did not come. */
export const [look, wait] = [60_000, 5 * 60_000]

/** When the data did not come last, by a clock that nobody sets. Of the page, as people lock and unlock it all day. */
let failedAt = -Infinity
/** Since the data was asked for last there is a reason to ask at once. */
let isBack = false
const askSoon = () => { [failedAt, isBack] = [-Infinity, true] }

/** While somebody has this device unlocked with the server. Gives what stops it. */
export function keepUnlockData({ opened = openStore(), within = patience }: { opened?: ReturnType<typeof openStore>; within?: number } = {}) {
  const store = unlockStore(opened)
  const stopped = new AbortController()
  const { signal } = stopped
  let [isGoing, isAgain] = [false, false]
  async function turn() {
    if (isGoing) isAgain = true
    if (isGoing || signal.aborted || performance.now() - failedAt < wait) return
    ;[isGoing, isAgain] = [true, false]
    try {
      const asked = await store.asking()
      if (!asked || 'is' in asked || signal.aborted) return
      isBack = false
      const { status, data } = await askServer(getGetOfflineUnlockUrl(), { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(within)]) })
      if (signal.aborted) return
      const taken = status === 200 ? await store.take(data, asked) : 'wrong'
      failedAt = taken === 'kept' || taken === 'changed' || isBack ? -Infinity : performance.now()
    } finally {
      isGoing = false
      if (isAgain) void turn() // something may be due since
    }
  }
  const stopWatching = store.watchDue(() => void turn())
  const timer = setInterval(() => void turn(), look)
  addEventListener('online', () => { askSoon(); void turn() }, { signal })
  return () => { stopped.abort(); clearInterval(timer); stopWatching(); opened.db.close() }
}

/** For one thing. Nobody waits for it: what cannot be kept is asked for in its time. */
async function once(act: (store: ReturnType<typeof unlockStore>) => Promise<unknown>) {
  const opened = openStore()
  try { await act(unlockStore(opened)) } finally { opened.db.close() }
}
/** This person just unlocked this device with the server. */
export const unlockedOnline = (staffId: number) => once((store) => store.unlockedOnline(staffId))
/** Somebody has another PIN now, or somebody else is in charge of the shop, or may be. The server was there, so it is asked at once. */
export const newPin = () => { askSoon(); return once((store) => store.askAnew()) }
