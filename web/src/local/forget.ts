import type { Problem } from '@/api/api.gen.schemas'
import { getDrugSet } from '@/api/sale'
import { printStore } from './label-print'
import { tillIn, type Till } from './sale-data'
import { isSame, saleStore } from './sale-store'
import { openStore } from './store'

// Clears the data to sell with once this browser is not that device any more (test/scenarios/OFF-01.md, S54 and from S129 on). Never a
// bill, and never the numbers of bills: with those gone a number would be used twice.

/** Set until the data of a device that this browser is not any more is gone. No tab sells from it, also when the page is loaded again. */
export const owed = 'pharmaflow-sale-forget'
/** gone: whose data has to go. Null: nobody knows, so all of it but that of but. */
export interface Mark { gone: Till | null; but: Till | null }
const all: Mark = { gone: null, but: null }
/** Whether what is of this device goes with that. */
export const goesWith = ({ gone, but }: Mark, its: Till) => (gone ? isSame(its, gone) : !but || !isSame(its, but))
export function readMark(text: string): Mark {
  try { const { gone, but } = JSON.parse(text) as Record<string, unknown>; return { gone: tillIn(gone), but: tillIn(but) } } catch { return all }
}

/** As owed, when the browser keeps nothing. Of the page. */
let unkept: string | null = null
/** For what is read by itself: this is still here, and has to go. */
export function hasToGo(its: Till) {
  let text = unkept
  try { text = localStorage.getItem(owed) ?? unkept } catch { /* Then only this page knows. */ }
  return text !== null && goesWith(readMark(text), its)
}

const hearers = new Set<(mark: Mark) => void>()
/** For what a page holds in memory. It hears at once, from this tab and the others, also when clearing the store fails then. Gives what stops it. */
export function watchForget(hear: (mark: Mark) => void) {
  const other = ({ key, newValue }: StorageEvent) => { if (key === owed && newValue !== null) hear(readMark(newValue)) }
  hearers.add(hear)
  addEventListener('storage', other)
  return () => { hearers.delete(hear); removeEventListener('storage', other) }
}

/** onMark: at once, before anything is cleared, so that whoever holds some of it lets go. */
export function forgetter(store: Pick<ReturnType<typeof saleStore>, 'belongTo'>, onMark = () => {}) {
  // A browser may refuse to keep the mark. Then this tab looks after itself.
  let mine: string | null = null
  const marked = () => { try { return localStorage.getItem(owed) ?? mine } catch { return mine } }
  return {
    marked,
    isBarred(its: Till) {
      const text = marked()
      if (text === null) return false
      return goesWith(readMark(text), its)
    },
    /** given: a mark, or the text of one that is there. Failed: it is still owed. */
    async forget(given: Mark | string) {
      const asText = typeof given === 'string' ? given : JSON.stringify({ gone: tillIn(given.gone), but: tillIn(given.but) } satisfies Mark)
      // Two that differ: nobody knows any more whose it is.
      const text = (marked() ?? asText) === asText ? asText : JSON.stringify(all)
      // Not both: another tab may be done with it, and this one would not know.
      try { localStorage.setItem(owed, text); mine = null } catch { mine = unkept = text }
      onMark()
      const { gone, but } = readMark(text)
      for (const hear of hearers) hear({ gone, but })
      // Another tab may be done with it before this one has its turn, and have a new set since.
      const done = await store.belongTo(but, gone ?? undefined, { isOwed: () => marked() === text })
      if (done.is !== 'failed') {
        mine = unkept = null
        // Not what another tab marked since.
        try { if (localStorage.getItem(owed) === text) localStorage.removeItem(owed) } catch { /* See above. */ }
      }
      return done
    },
  }
}

/** How often it tries again, and asks again whether this device was revoked. */
export const again = 60_000

/** For as long as the program is open, whatever page is shown. Only what the server said counts, or that somebody left: a session that is over,
 *  a lock or a net that is away clears nothing, as the shop goes on selling. */
export function keepForgetting() {
  const stopped = new AbortController()
  const { signal } = stopped
  const opened = openStore()
  const store = saleStore(opened)
  const prints = printStore(opened)
  const { marked, forget } = forgetter(store)
  let isOut = false
  /** That the sign-in screen came is kept. Without it nobody can tell whether the bills here are of this server (origin.ts). */
  let isNoted = false
  const note = async () => { if (!isNoted) isNoted = (await store.noteOut()) === null }

  /** Without a session only some answers say that the device was revoked (guard.go). This is the smallest of them. */
  async function askRevoked() {
    const its = await store.whose()
    if ('is' in its || !its.till || its.isEmpty || signal.aborted) return
    const answer = await getDrugSet(undefined, { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) }).catch(() => null)
    // Not for whoever signed in since: gone says whose it was.
    if (answer?.status === 401 && (answer.data as Problem | null)?.code === 'device_revoked') await forget({ gone: its.till, but: null })
  }
  async function turn() {
    if (isOut) await note()
    const left = marked()
    if (left !== null) await forget(left)
    if (isOut && !signal.aborted) await askRevoked()
    await prints.sweep()
    await store.customers.tidy()
  }
  void turn()
  const timer = setInterval(() => void turn(), again)
  return {
    signedOut: () => void forget(all),
    /** Before each time that somebody tries, as another tab may have a new set since the sign-in screen came here, and sends bills. */
    signingIn: () => store.noteOut(),
    /** deviceId null: a new one, so nothing here is of it. */
    signedIn: ({ shopId, deviceId }: { shopId: number | null; deviceId: number | null }) => { void store.noteOut(); void forget({ gone: null, but: tillIn({ shopId, deviceId }) }) },
    /** While nobody is signed in on this device. Gives what ends that. */
    whileOut() {
      ;[isOut, isNoted] = [true, false]
      void turn()
      return () => { isOut = false }
    },
    stop() { stopped.abort(); clearInterval(timer); opened.db.close() },
  }
}
