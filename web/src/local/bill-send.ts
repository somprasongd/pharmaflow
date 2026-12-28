import type { Problem } from '@/api/api.gen.schemas'
import { getSendBillUrl } from '@/api/files'
import { askServer, bill as sentAs } from './ask'
import type { KeptBill, Stuck } from './bill'
import { billStore, type Queue } from './bill-store'
import { isObject } from './cart'
import { give as giveEvents, screenUrl } from './event-give'
import type { Trouble } from './origin'
import { openStore } from './store'
import { unlockStore } from './unlock-store'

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
/** What was approved in a bill goes before it, or people would have to look at a bill that is right. For one answer, and between two tries. After those the bill goes without:
 *  no sale waits for it, and no bill for longer. */
export const [forApproval, between] = [3_000, 1_000]
/** Only the tab that has this sends. The browser gives it to the next one when that tab goes, however it goes. */
const lock = 'pharmaflow-send-bills'

/** isThere: the server had it already. */
type Answer = { is: 'sent'; isThere: boolean } | { is: 'stuck'; why: Stuck } | { is: 'trouble'; because: Trouble }
const trouble = (because: Trouble) => ({ is: 'trouble' as const, because })
/** What of the shop and the device is in the bill is not sent, as the server only goes by who signed in. So isNext has to be asked first. */
async function send({ id, series, seq, soldWith, content }: KeptBill, signal: AbortSignal): Promise<Answer> {
  const { status, data } = await askServer(getSendBillUrl({ event: id, seq: `${seq}`, ...(series !== undefined && { series }), ...(soldWith && { epoch: soldWith.epoch, setAt: new Date(soldWith.at).toISOString() }) }), { ...sentAs(content), cache: 'no-store', signal })
  const [{ code }, result] = [(data ?? {}) as Partial<Problem>, isObject(data) && data.result]
  if (status === 200 && (result === 'recorded' || result === 'same')) return { is: 'sent', isThere: result === 'same' }
  if (status === 200 && (result === 'kept' || result === 'other')) return { is: 'stuck', why: result }
  if (status === 409 && code === 'bill_not_kept') return { is: 'stuck', why: 'not_kept' }
  if (status === 401 && (code === 'signed_out' || code === 'device_revoked')) return trouble(code === 'signed_out' ? 'signed_out' : 'revoked')
  return trouble(status ? 'server_error' : 'no_answer')
}

/** What the server has to know before this bill. It comes from the store, where anything may be. */
const eventsIn = ({ content: { approvals } }: KeptBill): unknown[] => (Array.isArray(approvals) ? approvals.map((a: unknown) => isObject(a) && a.event) : [])

/** Set apart here. One that the server refused only goes again when this begins, as somebody has to do something about it. */
const isApart = ({ state, why }: KeptBill) => state === 'stuck' && why === 'server_error'
/** It is nothing about the bill. */
const isForAll = (is: Trouble) => is === 'signed_out' || is === 'revoked' || is === 'storage'

/** For as long as this browser is signed in as a device, whatever page is shown and also when it is locked. Gives what stops it. */
export function keepSending({ opened = openStore(), within = patience }: { opened?: ReturnType<typeof openStore>; within?: number } = {}) {
  const [store, events] = [billStore(opened), unlockStore(opened)]
  const stopped = new AbortController()
  const { signal } = stopped
  /** How often a bill did not get through, and which stuck ones had their turn since this began. */
  const [failed, retried] = [new Map<string, number>(), new Set<string>()]
  const miss = ({ id }: KeptBill) => { const times = (failed.get(id) ?? 0) + 1; failed.set(id, times); return times }
  /** One that the server took since this began. Sent again it changes nothing there, and tells whether the server is there. */
  let taken: KeptBill | undefined
  /** The last time it did not get through either. Then it is the turn of one that waits, in case the server only fails with that one now. */
  let isDoubted = false
  /** When one that was set apart was tried last, by a clock that nobody sets, and how often each of them was. */
  let restedAt = performance.now()
  const turns = new Map<string, number>()
  /** How many rounds in a row nothing got through. */
  let failures = 0

  /** Whether the server answered the last time that it was asked in this round, whatever it said. */
  let isHeard = false
  /** The server had its say on this bill, and said nothing at all of what was approved in it. Until then no other one waits, as long as it is so. One that is away or in trouble is no such server: once it is back, what was approved goes first again. */
  let silent: { until: number; bill: KeptBill } | undefined
  async function ask(bill: KeptBill) {
    const its = await send(bill, AbortSignal.any([signal, AbortSignal.timeout(within)]))
    isHeard = its.is !== 'trouble' || its.because !== 'no_answer'
    if (its.is === 'trouble') silent = undefined
    return its
  }

  /** What was approved in these, and the server did not get yet. */
  async function unproven(bills: readonly KeptBill[]) {
    const ids = new Set(bills.flatMap(eventsIn))
    const its = ids.size ? await events.toSend() : []
    return 'is' in its ? [] : its.filter(({ id }) => ids.has(id))
  }
  /** Not left to event-send.ts, which may wait for its next turn while the server is back. Both may send the same event, and it counts once. True: no answer came at all. */
  async function prove(bill: KeptBill): Promise<boolean> {
    if (silent && performance.now() < silent.until && (await unproven([silent.bill])).length) return false
    for (const isLast of [false, true]) {
      if (signal.aborted) return false
      const its = await unproven([bill])
      const is = its.length ? await giveEvents(screenUrl, events, its, AbortSignal.any([signal, AbortSignal.timeout(Math.min(within, forApproval))])) : []
      if (typeof is !== 'string') return false
      if (!isLast) await new Promise((done) => setTimeout(done, between))
      else return is === 'later'
    }
    return false
  }

  /** done: the server said what became of it. moved: something else happened to it here, so it is not this one's turn. */
  async function give(bill: KeptBill, at: number): Promise<'done' | 'moved' | Trouble> {
    const isSilent = await prove(bill)
    const isNext = await store.isNext(bill)
    if (signal.aborted || isNext === false) return 'moved'
    if (isNext !== true) return 'storage'
    const its = await ask(bill)
    if (isSilent && its.is !== 'trouble') silent = { until: performance.now() + look, bill }
    if (signal.aborted) return 'moved'
    if (its.is === 'trouble') return its.because
    // Once more the next time that this begins, when somebody may have looked at it.
    if (its.is === 'stuck') retried.add(bill.id)
    else taken = bill
    const { epoch } = bill
    const kept = its.is === 'stuck' ? await store.mark(bill, bill.id, 'stuck', at, { why: its.why, epoch })
      // It was off the lots before the server was restored, and the server still had it. So it is off those that came since.
      : await store.mark(bill, bill.id, bill.state === 'again' && its.isThere ? 'settled' : 'sent', at, { epoch })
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
    miss(other!)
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
        if (isForAll(is)) return is
        if (is === 'no_answer' || ++missed === 2) return null
      }
      isPassed ||= taken === bill
      if (!isPassed) return null
    }
    return null
  }

  /** While the server is away this asks it once or twice, however many bills wait. Gives why it has to be tried again later. Null: there is nothing left that can go now. */
  async function round({ ready: all, at }: Queue): Promise<Trouble | null> {
    // Whatever waits for nothing goes first.
    const late = new Set((await unproven(all)).map(({ id }) => id as unknown))
    const placeOf = (b: KeptBill) => (b.state === 'stuck' ? 2 : Number(eventsIn(b).some((id) => late.has(id))))
    const ready = all.toSorted((a, b) => placeOf(a) - placeOf(b))
    const apart = ready.filter((b) => isApart(b) && retried.has(b.id))
    for (const [i, bill] of ready.entries()) {
      if (signal.aborted) return null
      const isStuck = bill.state === 'stuck'
      if (isStuck && retried.has(bill.id)) continue
      const is = await give(bill, at)
      if (is === 'done' || is === 'moved') continue
      if (isForAll(is)) return is
      const times = miss(bill)
      if (!isStuck && times < tries) return is
      const takes = await takesOthers(isStuck ? [] : ready.slice(i + 1).filter((b) => b.state !== 'stuck'), at)
      if (takes !== true && !(isStuck && takes === null && times >= tries)) return takes ?? is
      if (!isStuck) {
        // Once more, as the server may have come back just between them.
        const again = await give(bill, at)
        if (again === 'done' || again === 'moved') continue
        if (isForAll(again)) return again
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
