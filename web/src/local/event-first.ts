import { getGetMeUrl } from '@/api/org'
import { getSendOfflineReturnsUrl, getSendShiftEventsUrl } from '@/api/sale'
import { askServer } from './ask'
import { inOrder, type KeptBill } from './bill'
import { give, screenUrl, type Events, type One } from './event-give'
import type { Trouble } from './origin'
import { shiftStore } from './shift-store'
import type { Store } from './store'
import { unlockStore } from './unlock-store'

// What this device numbered before a bill goes to the server before it (test/scenarios/OFF-01.md, from S295 on), or people would have to look at a bill that is right.
// It is not left to event-send.ts, which may wait for its next turn while the server is back. Both may send the same event, and it counts once.

/** For one answer, and between two tries. After those the bill goes without: no sale waits for it, and no bill for longer. */
export const [forAnswer, between] = [3_000, 1_000]
/** Then the next bills do not wait for the same again. */
const calm = 60_000
/** At once. Fewer than event-send.ts, as the server takes a while for each PIN and has to answer in time. */
const most = 20
/** The server takes no more returns at once. */
export const mostReturns = 8
/** After so many rounds in a row that the server was away or busy a bill goes without, or it might wait for ever. */
const holds = 3

type Placed = Pick<KeptBill, 'series' | 'seq'>
/** A bill, or a return that this device made (return-here.ts). */
type Going = Placed & { content: Pick<KeptBill['content'], 'approvals'> }
/** done: nothing has to go before the bill any more. calm: something does, and nobody waits for it now. some: not all got through. none: nothing did. busy: nor did it, and the server said that it cannot now. */
type Went = 'done' | 'calm' | 'some' | 'none' | 'busy'
const isOver = (went: Went) => went === 'done' || went === 'calm'

/** What happened to the screen, or to the shifts: when one does not get through the other one still goes. */
function kindOf<Its extends One & Placed>(url: string, store: Events<Its>, isFor: (its: Its, bill: Going) => boolean = () => true, atOnce = most) {
  /** Those that the server did not want, each until then. */
  const refused = new Map<string, number>()
  /** What a bill went without, and until when no other one waits, as long as none of it got through. */
  let [missed, silent] = [[] as string[], undefined as { ids: string[]; until: number } | undefined]
  return {
    /** limit: for the first answer. The others have their own. */
    async send(bill: Going, limit: () => AbortSignal, stopped: AbortSignal): Promise<Went> {
      for (let went: Went = 'none'; ; went = 'some') {
        missed = []
        const [its, now] = [await store.toSend(), performance.now()]
        if ('is' in its || stopped.aborted) return 'done'
        const ready = its.filter(({ id }) => !(refused.get(id)! > now))
        const ids = ready.flatMap((e) => (inOrder(e, bill) < 0 && isFor(e, bill) ? [e.id] : []))
        if (!ids.length) return 'done'
        if (silent && now < silent.until && silent.ids.every((id) => ready.some((e) => e.id === id))) return 'calm'
        // Those after the bill too, so that hundreds of bills do not ask one by one.
        const left = await give(url, store, ready.slice(0, atOnce), AbortSignal.any([stopped, went === 'none' ? limit() : AbortSignal.timeout(forAnswer)]))
        if (typeof left === 'string') { missed = ids; return went === 'none' && left === 'busy' ? left : went }
        for (const id of left) refused.set(id, now + calm)
      }
    },
    /** isTaken: the server had its say on the bill. One that is in trouble is no such server: once it is back all goes first again. isFirst: the bill went
     *  as it had waited long enough. The server may be back since, so the next one tries once more. */
    heard: (isTaken: boolean, isFirst: boolean) => { if (!isTaken) silent = undefined; else if (missed.length && !isFirst) silent = { ids: missed, until: performance.now() + calm }; missed = [] },
  }
}

/** returns: those that this device made (return-here.ts), for whatever waits for them too. */
export function eventsFirst<Its extends One & Placed>(opened: Store, stopped: AbortSignal, within: number, returns?: Events<Its>) {
  const back = returns && kindOf(getSendOfflineReturnsUrl(), returns, undefined, mostReturns)
  // A bill from before there were approvals does not wait for one.
  const kinds = [kindOf(screenUrl, unlockStore(opened), (e, { content }) => Array.isArray(content.approvals) || !e.text.includes('"kind":"approve"')), kindOf(getSendShiftEventsUrl(), shiftStore(opened)), ...(back ? [back] : [])]
  /** Each return goes after the events before it, or waits with them. */
  const sendAll = (some: typeof kinds, bill: Going, limit: () => AbortSignal) => {
    const events = some.filter((kind) => kind !== back).map((kind) => kind.send(bill, limit, stopped))
    return Promise.all([...events, ...(back && some.includes(back) ? [Promise.all(events).then((went) => (went.every(isOver) ? back.send(bill, limit, stopped) : 'none'))] : [])])
  }
  const inTime = () => AbortSignal.timeout(Math.min(within, forAnswer))
  /** How many rounds in a row a bill waited for the next one. One more: a bill went without after that, and no other one waits for a round until all got through. */
  let held = 0

  /** Whether the server is in trouble, whatever becomes of a bill. */
  async function trouble(limit = inTime()): Promise<Trouble | null> {
    if (held >= holds) return null
    const { status } = await askServer(getGetMeUrl(), { cache: 'no-store', signal: AbortSignal.any([stopped, limit]) })
    return status > 0 && status < 500 ? null : hold(status ? 'server_error' : 'no_answer')
  }
  function hold(because: Trouble): Trouble { held++; return because }

  return {
    trouble,
    /** Null: the bill may go. Otherwise the server is in trouble, and it waits. */
    async before(bill: Going): Promise<Trouble | null> {
      for (;;) {
        const went = await sendAll(kinds, bill, inTime)
        const again = kinds.filter((_, i) => !isOver(went[i]!))
        if (went.every((its) => its === 'done')) held = 0
        if (!again.length || stopped.aborted) return null
        await new Promise((done) => setTimeout(done, between))
        // The server may have come back since. So it is asked first, and what it does not take after that it does not want. All of that is one wait.
        const last = inTime()
        const because = await trouble(last)
        if (because || stopped.aborted) return because
        const then = await sendAll(again, bill, () => last)
        // A server that is busy takes it later. One that says no, or nothing at all, may never.
        if (!then.includes('some')) return then.includes('busy') && held < holds && !stopped.aborted ? hold('server_error') : null
      }
    },
    /** isRefused: the server is there and failed with this bill. Then the count stays, or one bad bill would begin it again each time, and the good ones behind it never go. */
    heard(isTaken: boolean, isRefused = false) {
      for (const kind of kinds) kind.heard(isTaken, held === holds)
      if (held < holds || !isRefused) held = isTaken && held >= holds ? holds + 1 : 0
    },
  }
}
