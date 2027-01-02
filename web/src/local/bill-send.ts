import type { Problem } from '@/api/api.gen.schemas'
import { getSendBillUrl } from '@/api/files'
import { askServer, bill as sentAs } from './ask'
import type { KeptBill, Stuck } from './bill'
import { billStore, type Queue } from './bill-store'
import { isObject, isWhole } from './cart'
import { thaiTime } from './clock'
import { eventsFirst } from './event-first'
import type { Trouble } from './origin'
import { returnHereStore } from './return-here'
import { openStore } from './store'

// Sends the bills that wait on this device to the server, one after the other (test/scenarios/OFF-01.md, from S144 on). Nobody has to press
// anything, and no sale waits for it. Nothing here goes into a log: it says what somebody bought.

/** How long until it tries again. Each time in a row that nothing gets through it is twice as long, and never longer than longest. */
export const [first, longest] = [5_000, 5 * 60_000]
/** For one answer. */
const patience = 30_000
/** After so many times that the same bill did not get through it finds out whether that is the bill or the server. */
const tries = 3
/** How long until one of those that were set apart is tried again, as the server may only have failed to record any new bill for a while. And how
 *  often it looks whether that is over. */
export const [rest, look] = [10 * 60_000, 60_000]
/** Only the tab that has this sends. The browser gives it to the next one when that tab goes, however it goes. */
const lock = 'pharmaflow-send-bills'

/** isThere: the server had it already. */
type Answer = { is: 'sent'; isThere: boolean; serverId?: number } | { is: 'stuck'; why: Stuck } | { is: 'trouble'; because: Trouble }
const trouble = (because: Trouble) => ({ is: 'trouble' as const, because })
/** The prescription comes last: of what is cut off or cannot be read the server drops all from there on. What of the shop and the device is in the bill is not sent, as the server only goes by who signed in. So isNext has to be asked first. */
async function send({ id, series, seq, soldWith, content, reasons, prescription }: KeptBill, signal: AbortSignal): Promise<Answer> {
  const { status, data } = await askServer(getSendBillUrl({ event: id, seq: `${seq}`, ...(series !== undefined && { series }), ...(soldWith && { epoch: soldWith.epoch, setAt: new Date(soldWith.at).toISOString() }), clock: thaiTime(Date.now()) }), { ...sentAs({ ...content, ...(reasons && { reasons }), ...(prescription && { prescription }) }), cache: 'no-store', signal })
  const [{ code }, result] = [(data ?? {}) as Partial<Problem>, isObject(data) && data.result]
  const serverId = isObject(data) && isWhole(data.billId, 1) ? data.billId : undefined
  if (status === 200 && (result === 'recorded' || result === 'same')) return { is: 'sent', isThere: result === 'same', ...(serverId !== undefined && { serverId }) }
  if (status === 200 && (result === 'kept' || result === 'other')) return { is: 'stuck', why: result }
  if (status === 409 && code === 'bill_not_kept') return { is: 'stuck', why: 'not_kept' }
  if (status === 401 && (code === 'signed_out' || code === 'device_revoked')) return trouble(code === 'signed_out' ? 'signed_out' : 'revoked')
  return trouble(status ? 'server_error' : 'no_answer')
}

/** Keeps what the server said of it. */
const keep = (store: ReturnType<typeof billStore>, bill: KeptBill, its: Exclude<Answer, { is: 'trouble' }>, at: number) => (its.is === 'stuck'
  ? store.mark(bill, bill.id, 'stuck', at, { why: its.why, epoch: bill.epoch })
  // It was off the lots before the server was restored, and the server still had it. So it is off those that came since.
  : store.mark(bill, bill.id, bill.state === 'again' && its.isThere ? 'settled' : 'sent', at, { epoch: bill.epoch, serverId: its.serverId }))

/** Set apart here. One that the server refused only goes again when this begins, as somebody has to do something about it. */
const isApart = ({ state, why }: KeptBill) => state === 'stuck' && why === 'server_error'
/** It is nothing about the bill. */
const isForAll = (is: Trouble) => is === 'signed_out' || is === 'revoked' || is === 'storage'

/** For as long as this browser is signed in as a device, whatever page is shown and also when it is locked. Gives what stops it. */
export function keepSending({ opened = openStore(), within = patience }: { opened?: ReturnType<typeof openStore>; within?: number } = {}) {
  const store = billStore(opened)
  const stopped = new AbortController()
  const { signal } = stopped
  const events = eventsFirst(opened, signal, within, returnHereStore(opened).events)
  /** How often a bill did not get through, and which stuck ones had their turn since this began. */
  const [failed, retried] = [new Map<string, number>(), new Set<string>()]
  const miss = ({ id }: KeptBill) => { const times = (failed.get(id) ?? 0) + 1; failed.set(id, times); return times }
  /** One that the server took since this began. Sent again it changes nothing there, and tells whether the server is there. None with a prescription, which is not here any more. */
  let taken: KeptBill | undefined
  /** The last one that it took. */
  let passed = ''
  /** The last time it did not get through either. Then it is the turn of one that waits, in case the server only fails with that one now. */
  let isDoubted = false
  /** When one that was set apart was tried last, by a clock that nobody sets, and how often each of them was. */
  let restedAt = performance.now()
  const turns = new Map<string, number>()
  /** How many rounds in a row nothing got through. */
  let failures = 0

  /** Whether the server answered the last time that it was asked in this round, whatever it said. */
  let isHeard = false
  async function ask(bill: KeptBill) {
    const its = await send(bill, AbortSignal.any([signal, AbortSignal.timeout(within)]))
    isHeard = its.is !== 'trouble' || its.because !== 'no_answer'
    if (its.is === 'trouble') events.heard(false, its.because === 'server_error')
    return its
  }

  /** Whether the last one that had its turn did not go, as the server is away or busy. That says nothing about the bill. */
  let isHeld = false
  const isNotIts = (is: Trouble) => isHeld || isForAll(is)

  /** done: the server said what became of it. moved: something else happened to it here, so it is not this one's turn. */
  async function give(bill: KeptBill, at: number): Promise<'done' | 'moved' | Trouble> {
    const because = await events.before(bill)
    isHeld = !!because && !signal.aborted
    if (because && isHeld) return because
    const isNext = await store.isNext(bill)
    if (signal.aborted || isNext === false) return 'moved'
    if (isNext !== true) return 'storage'
    const its = await ask(bill)
    if (its.is !== 'trouble') events.heard(true)
    if (signal.aborted) return 'moved'
    if (its.is === 'trouble') return its.because
    // Once more the next time that this begins, when somebody may have looked at it.
    if (its.is === 'stuck') retried.add(bill.id)
    else { passed = bill.id; if (!bill.content.prescribed) taken = bill }
    const kept = await keep(store, bill, its, at)
    if (kept.is === 'failed') { miss(bill); return 'storage' }
    failed.delete(bill.id)
    failures = 0
    return 'done'
  }

  /** Whether the server takes bills now, though it did not take one. true: it does, so it is that one. Null: there is nothing to find out with. */
  async function takesOthers(others: KeptBill[], at: number): Promise<true | Trouble | null> {
    if (taken && (await store.isOurs(taken)) !== true) taken = undefined
    if (taken && !(isDoubted && others.length)) {
      const its = await ask(taken)
      isDoubted = its.is === 'trouble'
      // The server was restored, which the set here does not say yet, and it has this one only from now.
      if (its.is === 'sent' && !its.isThere) await store.mark(taken, taken.id, 'waiting', at, { epoch: taken.epoch })
      return its.is === 'trouble' ? its.because : true
    }
    isDoubted = false
    // Each round another one, so that no number of bad ones hides a good one.
    const other = others.toSorted((a, b) => (failed.get(a.id) ?? 0) - (failed.get(b.id) ?? 0))[0]
    const is = other ? await give(other, at) : 'moved'
    if (is === 'done') return true
    if (is === 'moved') return null
    if (!isHeld) miss(other!)
    return is
  }

  /** Those that were set apart, now and then. One of them, and the others only when that got through, until the server seems to be away again.
   *  Those that are left are the first ones the next time. They stay stuck meanwhile, so nobody is told again. */
  async function sweep(apart: KeptBill[], at: number): Promise<Trouble | null> {
    if (!apart.length || performance.now() - restedAt < rest) return null
    restedAt = performance.now()
    let [isPassed, missed] = [false, 0]
    for (const bill of apart.toSorted((a, b) => (turns.get(a.id) ?? 0) - (turns.get(b.id) ?? 0))) {
      if (signal.aborted) return null
      turns.set(bill.id, (turns.get(bill.id) ?? 0) + 1)
      const is = await give(bill, at)
      if (is === 'done') missed = 0
      else if (is !== 'moved') {
        if (isNotIts(is)) return is
        if (is === 'no_answer' || ++missed === 2) return null
      }
      isPassed ||= passed === bill.id
      if (!isPassed) return null
    }
    return null
  }

  /** While the server is away this asks it once or twice, however many bills wait. Gives why it has to be tried again later. Null: there is nothing left that can go now. */
  async function round({ ready, at }: Queue): Promise<Trouble | null> {
    const apart = ready.filter((b) => isApart(b) && retried.has(b.id))
    for (const [i, bill] of ready.entries()) {
      if (signal.aborted) return null
      const isStuck = bill.state === 'stuck'
      if (isStuck && retried.has(bill.id)) continue
      // Before it is said to be the bill: while the server is away no other one may go first.
      const because = !isStuck && (failed.get(bill.id) ?? 0) >= tries - 1 ? await events.trouble() : null
      if (because) return because
      const is = await give(bill, at)
      if (is === 'done' || is === 'moved') continue
      if (isNotIts(is)) return is
      const times = miss(bill)
      if (!isStuck && times < tries) return is
      const takes = await takesOthers(isStuck ? [] : ready.slice(i + 1).filter((b) => b.state !== 'stuck'), at)
      if (takes !== true && !(isStuck && takes === null && times >= tries)) return takes ?? is
      if (!isStuck) {
        // Once more, as the server may have come back just between them.
        const again = await give(bill, at)
        if (again === 'done' || again === 'moved') continue
        if (isNotIts(again)) return again
        await store.mark(bill, bill.id, 'stuck', at, { why: 'server_error', epoch: bill.epoch })
        failures = 0
      }
      retried.add(bill.id)
    }
    return sweep(apart, at)
  }

  /** isBack: the net came back since the last bill was tried. */
  let [isGoing, isWanted, isBack] = [false, false, false]
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Only while something is set apart. */
  let looking: ReturnType<typeof setInterval> | undefined
  /** One after the other, and not before the time that it waits is over. */
  async function turn() {
    isWanted = true
    if (isGoing || timer !== undefined) return
    isGoing = true
    try {
      while (isWanted && !signal.aborted) {
        ;[isWanted, isBack, isHeard] = [false, false, false]
        const queue = await store.queue()
        const isLost = 'is' in queue
        // This page is old. A newer one can do it.
        if (isLost && queue.because === 'newer_page') return stop()
        if (signal.aborted) return
        clearInterval(looking)
        const because = isLost ? 'storage' : await round(queue)
        if (signal.aborted) return
        // Those that were set apart, or that had no turn, do not say that the server is there.
        if (because || isHeard) await store.note(because)
        if (signal.aborted) return
        if (!because) {
          failures = 0
          if (!isLost && queue.ready.some(isApart)) looking = setInterval(() => void turn(), look)
          continue
        }
        if (isBack) { isWanted = true; continue }
        timer = setTimeout(() => { timer = undefined; void turn() }, Math.min(first * 2 ** failures++, longest))
        return
      }
    } finally { isGoing = false }
  }

  let stopWatching: (() => void) | undefined
  function begin() {
    stopWatching = store.watch(() => void turn())
    addEventListener('online', () => { clearTimeout(timer); timer = undefined; isBack = true; void turn() }, { signal })
  }
  function stop() { stopped.abort(); clearTimeout(timer); clearInterval(looking); stopWatching?.(); opened.db.close() }
  // Without HTTPS there is none. Then two tabs may send the same bill, and the server keeps it once.
  const { locks } = navigator as { locks?: LockManager }
  if (!locks) begin()
  else locks.request(lock, { signal }, () => { begin(); return new Promise<void>((done) => signal.addEventListener('abort', () => done())) }).catch(() => { /* It was stopped before its turn. */ })
  return stop
}

/** Once, before this browser leaves the shop account, as keepSending may wait for minutes. Until the first one that does not get through, and it always ends in
 *  time. The tab that keeps sending may send the same one, and the server keeps it once. */
export async function sendBillsOnce(stopped: AbortSignal, within = 5_000, opened = openStore()) {
  const store = billStore(opened)
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(within)])
  const events = eventsFirst(opened, signal, within, returnHereStore(opened).events)
  async function all() {
    const queue = await store.queue()
    if ('is' in queue) return
    for (const bill of queue.ready) {
      if ((await events.before(bill)) || signal.aborted) return
      const isNext = await store.isNext(bill)
      if (isNext === false) continue
      if (signal.aborted) return // in the meantime, and who called this went on already
      const its = isNext === true && await send(bill, signal)
      if (!its || its.is === 'trouble') return
      await keep(store, bill, its, queue.at)
    }
  }
  await Promise.race([all().finally(() => opened.db.close()), new Promise((done) => signal.addEventListener('abort', done))])
}

/** For a page that shows it: at the beginning, and whenever it is not the same. unread: what was told last may not hold any more. Gives what stops it. */
export function watchQueue(opened: ReturnType<typeof openStore>, tell: (queue: Queue) => void, unread?: () => void) {
  const store = billStore(opened)
  let last = 0
  const stop = store.watch(() => {
    const its = ++last
    void store.queue().then((queue) => { if (its !== last) return; if ('is' in queue) unread?.(); else tell(queue) })
  })
  // What is still being read when it stops is told to nobody.
  return () => { last++; stop() }
}
