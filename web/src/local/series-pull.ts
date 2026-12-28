import type { Problem } from '@/api/api.gen.schemas'
import { getGetBillSeriesUrl } from '@/api/sale'
import { askServer, json } from './ask'
import type { seriesStore, Taken, Who } from './series-store'
import type { Failed } from './store'

// Asks the server for the series of bill numbers of this browser (test/scenarios/OFF-01.md, from S121 on). Nobody has to press anything.

/** How long until it asks again when no series came. */
export const again = 60_000
/** The same when the store of this device could not be used: that is over in a moment, and nobody can sell until then. */
export const soon = 2_000
/** For one answer. */
const patience = 30_000
/** Another tab may ask at the same time, or a key turn out to be of no use. Each is over after once more. */
const tries = 4

/** no_answer: nothing came, or not in time. locked: nobody unlocked the screen. may_not_sell: who unlocked it has not the right to. used_up: this
 *  device got too many, and says has the text of the server, with how long it takes. server_error: it said that something is wrong with it, or
 *  what came is not from this program. */
export type NoSeries = { is: 'no_answer' | 'signed_out' | 'locked' | 'may_not_sell' | 'revoked' | 'server_error' } | { is: 'used_up'; says: string }
function noSeries(status: number, data: unknown): NoSeries {
  const { code, message } = (data ?? {}) as Partial<Problem>
  if (code === 'device_revoked') return { is: 'revoked' }
  if (code === 'series_used_up') return { is: 'used_up', says: String(message) }
  if (status === 401) return { is: code === 'locked' ? 'locked' : 'signed_out' }
  return { is: status === 403 ? 'may_not_sell' : status ? 'server_error' : 'no_answer' }
}

export interface Numbers {
  /** What the next bill is of. Null: this device cannot sell, and ask says why, as when it was revoked or the store cannot be used. With one it
   *  can, whatever ask says. */
  series: string | null
  /** What came of asking last. Null: nothing yet, as before there is a set to sell with. */
  ask: Taken | NoSeries | Failed | null
}

/** For as long as a page to sell on is open. The gate begins that page anew each time that somebody signed in, so it always asks once: another
 *  browser may have been this device since. Then it asks when the epoch is another one, or the key. Gives what stops it. */
export function keepSeries({ store, who, tell, within = patience }: { store: ReturnType<typeof seriesStore>; who: Who; tell: (numbers: Numbers) => void; within?: number }) {
  const stopped = new AbortController()
  const { signal } = stopped
  let numbers: Numbers = { series: null, ask: null }
  /** Until a series comes all the same, nothing else counts: not a net that is away, nor that the data of the device went. */
  let isRevoked = false
  const say = (more: Partial<Numbers>) => { if (!signal.aborted && !isRevoked) tell((numbers = { ...numbers, ...more })) }

  /** Nothing was given since this page opened. */
  let isOwed = true
  let retry: ReturnType<typeof setTimeout> | undefined
  /** What it asked with last. The same is only asked again when it is due. */
  let tried = ''

  async function ask(isDue: boolean) {
    for (let left = tries; left; left--) {
      const asked = await store.asking(who)
      if (signal.aborted) return
      if (asked.is === 'failed') {
        // Once it can be used again there is news to tell.
        [isOwed, tried] = [true, '']
        clearTimeout(retry)
        if (asked.because !== 'newer_page') retry = setTimeout(() => void turn(false), soon)
        return say({ series: null, ask: asked })
      }
      if (asked.is === 'none') return say({ series: null, ask: null })
      if (asked.series !== numbers.series) say({ series: asked.series })
      const now = JSON.stringify([asked.till, asked.epoch, asked.store, asked.held])
      if (!(isOwed || asked.isNeeded) || (now === tried && !isDue)) return
      tried = now
      const { status, data } = await askServer(getGetBillSeriesUrl(), { ...json({ store: asked.store, held: asked.held }), cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(within)]) })
      if (signal.aborted) return
      if (status !== 200) {
        const its = noSeries(status, data)
        say(its.is === 'revoked' ? { series: null, ask: its } : { ask: its })
        isRevoked ||= its.is === 'revoked'
        return
      }
      const taken = await store.take(data, asked, who)
      if (taken.is === 'taken') {
        [isOwed, isRevoked] = [false, false]
        return say({ series: taken.series, ask: taken })
      }
      if (taken.is === 'failed' || (taken.because !== 'changed' && taken.because !== 'replaced') || left === 1) return say({ ask: taken })
      isDue = true
    }
  }

  let [isGoing, isWanted, isDue] = [false, false, false]
  /** One after the other. */
  async function turn(due: boolean) {
    isWanted = true
    isDue ||= due
    if (isGoing) return
    isGoing = true
    try {
      while (isWanted && !signal.aborted) {
        const its = isDue
        ;[isWanted, isDue] = [false, false]
        await ask(its)
      }
    } finally { isGoing = false }
  }

  const stopWatching = store.watch(() => void turn(false))
  const timer = setInterval(() => void turn(true), again)
  addEventListener('online', () => void turn(true), { signal })
  return () => { stopped.abort(); clearInterval(timer); clearTimeout(retry); stopWatching() }
}
