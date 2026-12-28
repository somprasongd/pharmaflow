import { isObject, isWhole } from './cart'

// The time by which a device sells (test/scenarios/OFF-01.md, from S36 on). The clock of the device may be wrong or set back.
// So the time is the latest of what is known: too late stops a good lot, and too early sells one that has expired.

// server: the time it said last, and turn: how often it did. off: how far the device was ahead of it then. used: the latest time
// since. floor: one from before that, a little later, which is waited for. ahead: as off, until the clock is set back.
interface Kept { server: number; turn: number; off: number; used: number; floor: number; ahead: number }

/** As far as the server lets the time of a bill be from its own. */
const limit = 5 * 60_000
const key = 'pharmaflow-sale-clock'
const [first, end] = [Date.UTC(2000), Date.UTC(2400)]
/** A time at which something can be sold: not 1970, and no Buddhist year. As the rules have it for a day. */
export const isTime = (x: unknown): x is number => isWhole(x, first, end - 1)
/** Thailand has no summer time. */
export const thaiDay = (at: number) => new Date(at + 7 * 3_600_000).toISOString().slice(0, 10)
/** As the server takes a time. */
export const thaiTime = (at: number) => new Date(at + 7 * 3_600_000).toISOString().replace('Z', '+07:00')

function readKept(text: string | null): Kept | null {
  const kept: unknown = JSON.parse(text ?? 'null')
  const isRight = isObject(kept) && isTime(kept.used) && [kept.server, kept.floor].every((x) => x === 0 || isTime(x)) && [kept.turn, kept.off, kept.ahead].every(Number.isSafeInteger)
  return isRight ? (kept as unknown as Kept) : null
}

/** Nothing is known. Another turn each time that it begins, or one from before it was forgotten would look the same. */
const anew = (): Kept => ({ server: 0, turn: Math.floor(Math.random() * 1e12), off: 0, used: 0, floor: 0, ahead: 0 })
/** When what is kept to sell with goes. A page that is open sees that it is not there any more, and lets go of its own too. */
export const forgetTime = () => { try { localStorage.removeItem(key) } catch { /* Nothing is kept then. */ } }

/** begin: what the clock of this device says now. since: how long ago it said then. even: since this page saw that first it goes on evenly, whatever somebody sets, but it may
 *  stand still while the device sleeps. most: at least that, and as the clock says. ago: a then for what began so long ago, which this page goes on to know. For one page. */
export function elapsing({ device = () => Date.now(), ticks = () => performance.now() }: { device?: (() => number) | undefined; ticks?: (() => number) | undefined } = {}) {
  const seen = new Map<number, { clock: number; tick: number }>()
  const ago = (ms: number) => { const clock = device() - ms; seen.set(clock, { clock, tick: ticks() - ms }); return clock }
  const begin = () => ago(0)
  const since = (then: number) => {
    const [clock, tick] = [device(), ticks()]
    const saw = seen.get(then) ?? { clock, tick }
    seen.set(then, saw)
    const even = Math.max(0, saw.clock - then) + Math.max(0, tick - saw.tick)
    return { even, most: Math.max(even, clock - then) }
  }
  return { ago, begin, since }
}

/** One for each page. All tabs share what is kept. ticks: goes on evenly while the page is open, whatever somebody sets. */
export function saleClock({ keep, device = Date.now, ticks = () => performance.now() }: { keep?: Pick<Storage, 'getItem' | 'setItem'>; device?: () => number; ticks?: () => number } = {}) {
  let mine = anew()
  /** Something was there, so when there is nothing it was forgotten. */
  let isKept = false
  let last = { turn: -1, at: 0, tick: 0 }
  /** The latest time that this page knows the server said, and how far it went back from there. */
  let [latest, back] = [0, 0]
  /** What both said when the server said the time of this turn, or when this page saw it first. */
  let seen = { turn: -1, device: device(), tick: ticks() }
  // A browser may refuse to keep anything. Then this tab looks after itself.
  const read = () => {
    try {
      const text = (keep ?? localStorage).getItem(key)
      if (text === null && isKept) [mine, last, latest, back] = [anew(), { turn: -1, at: 0, tick: 0 }, 0, 0]
      isKept = text !== null
      return readKept(text) ?? mine
    } catch { return mine }
  }
  const write = (next: Kept) => {
    mine = next
    try { (keep ?? localStorage).setItem(key, JSON.stringify(next)); isKept = true } catch { /* See above. */ }
  }

  function reckon() {
    const [kept, clock, tick] = [read(), device(), ticks()]
    // Another tab may have heard from the server since, and it may have put the time right.
    const goneOn = last.turn === kept.turn ? last.at + Math.floor(tick - last.tick) : 0
    const byClock = [clock, clock - kept.ahead].filter(isTime)
    const known = [...byClock, kept.used, goneOn].filter(isTime)
    const used = known.length ? Math.max(...known) : null
    // Set back: from here on the time goes with the clock as it is now, also in a page that is opened later.
    const next = used === null ? null : { ...kept, used, ahead: byClock.includes(used) ? kept.ahead : clock - used }
    return { at: used === null ? clock : Math.max(used, kept.floor), next, tick }
  }
  /** For SaleFacts. The day may be another one the next time. Without the server it always goes on, in every tab. */
  function now() {
    const { at, next, tick } = reckon()
    if (next) { write(next); last = { turn: next.turn, at: next.used, tick } }
    return { at, today: thaiDay(at) }
  }
  /** What now() would say. Nothing is kept of it, so when somebody sees that it is wrong, the clock can still be put right. */
  const peek = () => reckon().at
  /** Only a time that the server has just said, not one that was kept with the data. False: it cannot be right, and counts as none. */
  function hear(server: number) {
    if (!isTime(server)) return false
    const { used, floor, turn, server: said } = read()
    latest = Math.max(latest, said)
    back = latest - server
    const [before, ahead] = [Math.max(used, floor), device() - server]
    // So far ahead only a wrong clock of the device was, and the time may go back this once.
    write({ server, turn: turn + 1, off: ahead, used: server, floor: before > server + limit ? 0 : before, ahead })
    last = { turn: turn + 1, at: server, tick: ticks() }
    seen = { turn: turn + 1, device: device(), tick: ticks() }
    return true
  }
  /** What to tell the people. slow and fast: until the server says a time again, so also when somebody has put the clock right
   *  since. unsure: it was set back, and nobody can tell which time is right. */
  function off(): { is: 'fast' | 'slow' | 'unsure'; byMs: number } | null {
    const kept = read()
    const setBack = Math.max(kept.used - device(), -kept.ahead)
    const slow = Math.max(kept.server - device(), -kept.off)
    if (slow > limit) return { is: 'slow', byMs: Math.max(slow, setBack) }
    if (setBack > limit) return { is: 'unsure', byMs: setBack }
    return kept.off > limit ? { is: 'fast', byMs: kept.off } : null
  }
  /** How far somebody set the clock of this device while the page was open, and since the server said the time. Less than 0: back. Null: not more
   *  than counts. A device that slept looks the same in some browsers, as there the ticks stood still. */
  function moved() {
    const { turn } = read()
    if (seen.turn !== turn) seen = seen.turn < 0 ? { ...seen, turn } : { turn, device: device(), tick: ticks() }
    const by = Math.round(device() - seen.device - (ticks() - seen.tick))
    return Math.abs(by) > limit ? by : null
  }
  /** For when it is off: what this device and the server said when the server answered last, or this device now when that is even
   *  before it, and then isNow. Nobody here can tell which of them is right. */
  function bothSaid() {
    const { server, off: ahead } = read()
    const [then, here] = [server + ahead, device()]
    const isNow = here < server - limit && here < then
    return { here: isNow ? here : then, server, isNow }
  }
  /** Since the server said a time. Null: it never did, or the clock was set back since. */
  function silence() {
    const kept = read()
    const since = device() - kept.off - kept.server
    return kept.server && since >= 0 && off()?.is !== 'unsure' ? since : null
  }
  /** How far the time of the server went back while this page was open, or since the page before. Until it is past it again. */
  const wentBack = () => { read(); return back > limit ? back : null }
  return { now, peek, hear, off, moved, bothSaid, silence, wentBack }
}
