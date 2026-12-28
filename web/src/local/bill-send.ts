import type { Problem } from '@/api/api.gen.schemas'
import { sendBill } from '@/api/files'
import type { KeptBill, Stuck } from './bill'
import { billStore, type Queue } from './bill-store'
import { isObject } from './cart'
import type { Trouble } from './origin'
import { unread } from './sale-pull'
import { openStore } from './store'

// Sends the bills that wait on this device to the server, one after the other (test/scenarios/OFF-01.md, from S144 on). Nobody has to press
// anything, and no sale waits for it. Nothing here goes into a log: it says what somebody bought.

/** How long until it tries again. Each time in a row that nothing gets through it is twice as long, and never longer than longest. */
export const [first, longest] = [5_000, 5 * 60_000]
/** For one answer. */
const patience = 30_000
/** After so many rounds in which the same bill did not get through, the ones after it are tried too. */
const tries = 3
/** Only the tab that has this sends. The browser gives it to the next one when that tab goes, however it goes. */
const lock = 'pharmaflow-send-bills'

/** isThere: the server had it already. */
type Answer = { is: 'sent'; isThere: boolean } | { is: 'stuck'; why: Stuck } | { is: 'trouble'; because: Trouble }
const trouble = (because: Trouble) => ({ is: 'trouble' as const, because })
/** What of the shop and the device is in the bill is not sent, as the server only goes by who signed in. So isNext has to be asked first. */
async function send({ id, series, seq, content }: KeptBill, signal: AbortSignal): Promise<Answer> {
  const { status, data } = await sendBill(new Blob([JSON.stringify(content)]), { event: id, seq: `${seq}`, ...(series !== undefined && { series }) }, { cache: 'no-store', signal }).catch(unread)
  const [{ code }, result] = [(data ?? {}) as Partial<Problem>, isObject(data) && data.result]
  if (status === 200 && (result === 'recorded' || result === 'same')) return { is: 'sent', isThere: result === 'same' }
  if (status === 200 && (result === 'kept' || result === 'other')) return { is: 'stuck', why: result }
  if (status === 409 && code === 'bill_not_kept') return { is: 'stuck', why: 'not_kept' }
  if (status === 401 && (code === 'signed_out' || code === 'device_revoked')) return trouble(code === 'signed_out' ? 'signed_out' : 'revoked')
  return trouble(status ? 'server_error' : 'no_answer')
}

/** It is nothing about the bill. */
const isForAll = (is: Trouble) => is === 'signed_out' || is === 'revoked' || is === 'storage'

/** For as long as this browser is signed in as a device, whatever page is shown and also when it is locked. Gives what stops it. */
export function keepSending({ opened = openStore(), within = patience }: { opened?: ReturnType<typeof openStore>; within?: number } = {}) {
  const store = billStore(opened)
  const stopped = new AbortController()
  const { signal } = stopped
  /** In how many rounds a bill did not get through, and which ones were tried once more since this began. */
  const [failed, retried] = [new Map<string, number>(), new Set<string>()]

  /** done: the server said what became of it. moved: something else happened to it here, so it is not this one's turn. */
  async function give(bill: KeptBill, at: number): Promise<'done' | 'moved' | Trouble> {
    // Once more the next time that this begins, when somebody may have looked at it.
    if (bill.state === 'stuck') retried.add(bill.id)
    const isNext = await store.isNext(bill)
    if (signal.aborted || isNext === false) return 'moved'
    if (isNext !== true) return 'storage'
    const its = await send(bill, AbortSignal.any([signal, AbortSignal.timeout(within)]))
    if (signal.aborted) return 'moved'
    if (its.is === 'trouble') return its.because
    const epoch = { epoch: bill.epoch }
    if (its.is === 'stuck') retried.add(bill.id)
    const kept = its.is === 'stuck' ? await store.mark(bill, bill.id, 'stuck', at, { why: its.why, ...epoch })
      // It was off the lots before the server was restored, and the server still had it. So it is off those that came since.
      : await store.mark(bill, bill.id, bill.state === 'again' && its.isThere ? 'settled' : 'sent', at, epoch)
    if (kept.is === 'failed') return 'storage'
    failed.delete(bill.id)
    return 'done'
  }

  /** Gives why it has to be tried again later. Null: there is nothing left that can go now. */
  async function round({ ready, at }: Queue): Promise<Trouble | null> {
    /** The one that others may pass. */
    let behind: { bill: KeptBill; because: Trouble } | undefined
    let isPassed = false
    for (const bill of ready) {
      if (signal.aborted) return null
      if (bill.state === 'stuck' && retried.has(bill.id)) continue
      const is = await give(bill, at)
      if (is === 'done') isPassed ||= behind !== undefined
      if (is === 'done' || is === 'moved' || (bill.state === 'stuck' && is === 'server_error')) continue
      if (isForAll(is)) return is
      const times = (failed.get(bill.id) ?? 0) + 1
      failed.set(bill.id, times)
      if (behind || times < tries) return is
      behind = { bill, because: is }
    }
    if (!behind || !isPassed) return behind?.because ?? null
    // The server takes others, so it is this one. Once more, as the server may have come back just between them.
    const is = await give(behind.bill, at)
    if (is === 'done' || is === 'moved') return null
    if (isForAll(is)) return is
    retried.add(behind.bill.id)
    await store.mark(behind.bill, behind.bill.id, 'stuck', at, { why: 'server_error', epoch: behind.bill.epoch })
    return null
  }

  let [isGoing, isWanted, failures] = [false, false, 0]
  let timer: ReturnType<typeof setTimeout> | undefined
  /** One after the other, and not before the time that it waits is over. */
  async function turn() {
    isWanted = true
    if (isGoing || timer !== undefined) return
    isGoing = true
    try {
      while (isWanted && !signal.aborted) {
        isWanted = false
        const queue = await store.queue()
        const isLost = 'is' in queue
        // This page is old. A newer one can do it.
        if (isLost && queue.because === 'newer_page') return stop()
        const because = isLost ? 'storage' : await round(queue)
        if (signal.aborted) return
        if (because || (!isLost && queue.ready.length)) await store.note(because)
        if (!because) { failures = 0; continue }
        timer = setTimeout(() => { timer = undefined; void turn() }, Math.min(first * 2 ** failures++, longest))
        return
      }
    } finally { isGoing = false }
  }

  let stopWatching: (() => void) | undefined
  function begin() {
    stopWatching = store.watch(() => void turn())
    addEventListener('online', () => { clearTimeout(timer); timer = undefined; void turn() }, { signal })
  }
  function stop() { stopped.abort(); clearTimeout(timer); stopWatching?.(); opened.db.close() }
  // Without HTTPS there is none. Then two tabs may send the same bill, and the server keeps it once.
  const { locks } = navigator as { locks?: LockManager }
  if (!locks) begin()
  else locks.request(lock, { signal }, () => { begin(); return new Promise<void>((done) => signal.addEventListener('abort', () => done())) }).catch(() => { /* It was stopped before its turn. */ })
  return stop
}

/** For a page that shows it: at the beginning, and whenever it is not the same. Gives what stops it. */
export function watchQueue(opened: ReturnType<typeof openStore>, tell: (queue: Queue) => void) {
  const store = billStore(opened)
  let last = 0
  return store.watch(() => {
    const its = ++last
    void store.queue().then((queue) => { if (its === last && !('is' in queue)) tell(queue) })
  })
}
