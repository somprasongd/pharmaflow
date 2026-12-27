import { isObject, isWhole } from './cart'

// The time by which a device sells (test/scenarios/OFF-01.md, from S36 on). The clock of the device may be wrong or set back,
// and then what has expired would look good again. So the time is the latest of what is known: too late stops a good lot, and
// too early sells a bad one.

/** server: the time it said last. used: the latest time that was given. off: how far the device was ahead of the server then. */
interface Kept { server: number; used: number; off: number }

/** As far as the server lets the time of a bill be from its own. */
const limit = 5 * 60_000
const key = 'pharmaflow-sale-clock'
const [first, last] = [Date.UTC(2000), Date.UTC(2400)]
/** A time at which something can be sold: not 1970, and no Buddhist year. As the rules have it for a day. */
export const isTime = (x: unknown): x is number => isWhole(x, first, last - 1)
/** Thailand has no summer time. */
export const thaiDay = (at: number) => new Date(at + 7 * 3_600_000).toISOString().slice(0, 10)

function readKept(text: string | null): Kept | null {
  const kept: unknown = JSON.parse(text ?? 'null')
  return isObject(kept) && isTime(kept.used) && (kept.server === 0 || isTime(kept.server)) && Number.isSafeInteger(kept.off) ? (kept as unknown as Kept) : null
}

interface Parts { keep?: Pick<Storage, 'getItem' | 'setItem'>; device?: () => number; ticks?: () => number }
/** One for each page. All tabs share what is kept. ticks: goes on evenly while the page is open, whatever somebody sets. */
export function saleClock({ keep, device = Date.now, ticks = () => performance.now() }: Parts = {}) {
  let mine: Kept = { server: 0, used: 0, off: 0 }
  let heard = { server: 0, tick: 0 }
  // A browser may refuse to keep anything. Then this tab looks after itself.
  const read = () => {
    try { return readKept((keep ?? localStorage).getItem(key)) ?? mine } catch { return mine }
  }
  const write = (next: Kept) => {
    mine = next
    try { (keep ?? localStorage).setItem(key, JSON.stringify(next)) } catch { /* See above. */ }
  }

  /** For SaleFacts. The day may be another one the next time. */
  function now() {
    const kept = read()
    // Another tab may have heard from the server since, and it may have put its clock right.
    const goneOn = heard.server === kept.server ? heard.server + Math.floor(ticks() - heard.tick) : 0
    const known = [device(), kept.used, goneOn].filter(isTime)
    const at = known.length ? Math.max(...known) : device()
    if (at !== kept.used && isTime(at)) write({ ...kept, used: at })
    return { at, today: thaiDay(at) }
  }
  /** Only a time that the server has just said, not one that was kept with the data. */
  function hear(server: number) {
    if (!isTime(server)) return
    const { used } = read()
    // So far ahead only a wrong clock of the device was, and the time may go back this once.
    write({ server, used: used > server + limit ? server : Math.max(used, server), off: device() - server })
    heard = { server, tick: ticks() }
  }
  /** What to tell the people: the clock of the device has to be put right. null: nothing is known to be wrong. */
  function off(): { is: 'fast' | 'slow'; byMs: number } | null {
    const kept = read()
    const behind = Math.max(kept.server - device(), -kept.off)
    if (behind > limit) return { is: 'slow', byMs: behind }
    return kept.off > limit ? { is: 'fast', byMs: kept.off } : null
  }
  return { now, hear, off }
}
