import type { OfflineUnlock } from '@/api/api.gen.schemas'
import { elapsing, thaiDay } from './clock'
import { hasToGo } from './forget'
import { newKey } from './new-key'
import { isSameHere, originOf, originTables, type Here } from './origin'
import { mayBePin, sealPin } from './pin'
import type { TillRow } from './sale-store'
import { dropSeries, isGiven, keepNumber, lastNumberOf, seriesTables } from './series-store'
import type { Failed, Store } from './store'
import { personOn, readUnlock, type Person } from './unlock'

// Unlocks this device while it has no server, and keeps for the server that it did (test/scenarios/OFF-01.md, from S220 on). It says who uses
// the device, and stops nobody who tries hard: only the server knows whether a PIN is right (docs/adr/0031). A PIN is nowhere here but
// in its seal, and neither is ever in a log, in an error or in what a function gives to a screen.

/** So many wrong ones in a row, and then so long without a try. */
export const [most, pause] = [5, 5 * 60_000]
/** So old, and the data is asked for again. */
export const every = 10 * 60_000

/** gone: how long after issuedAt it was when it was looked at last, and clock: what the clock of this device said then. got: another
 *  one for each answer of the server. */
interface SetRow extends Here { key: 'set'; set: OfflineUnlock; gone: number; clock: number; got: string }
/** Ask for the data again now. id: of the last order to do so. */
interface DueRow { key: 'due'; id: string }
/** tries: how many began since the last right one. clock: when the last one did. */
interface PersonRow extends Here { key: string; staffId: number; tries: number; clock: number }
/** Waits for the server. id: the event_id. seq: the device_seq. text: what is to be sent, always the very same. */
interface EventRow extends Here { id: string; series: string; seq: number; staffId: number | null; text: string }

/** no_data: nothing of this device is here, or nobody knows whose it is now. */
type Shut = { is: 'no_data' | 'expired' | 'no_role' | 'no_pin' } | { is: 'cannot'; because: Failed['because'] | 'crypto' }
/** Whoever has the screen now, with what they may do today. */
export type Now = { is: 'open'; person: Person } | Shut
/** Only open unlocks. left: how many tries before a pause. until: by the clock of this device, as it is now. */
export type Tried = Now | { is: 'wrong'; left: number } | { is: 'paused'; until: number } | { is: 'no_series' }
const cannot = (because: Failed['because'] | 'crypto') => ({ is: 'cannot' as const, because })
const orCannot = <T extends { is: string }>(its: T | Failed) => ('because' in its && its.is === 'failed' ? cannot(its.because) : its as Exclude<T, Failed>)
const hereOf = ({ shopId, deviceId, installation, deviceAddedAt }: Here): Here => ({ shopId, deviceId, installation, deviceAddedAt })
const keyOf = (staffId: number) => `person ${staffId}`
/** Of the page: a store that it opens later knows as well how long something has been. */
const ofPage = elapsing()

export function unlockStore({ db, inOne, watch }: Store, clocks?: { device: () => number; ticks: () => number }) {
  const [device, { ago, begin, since }] = [clocks?.device ?? (() => Date.now()), clocks ? elapsing(clocks) : ofPage]
  const [origin, numbers] = [originTables(db), seriesTables(db)]
  const [sale, rows, events] = [db.table<TillRow, string>('sale'), db.table<SetRow | DueRow | PersonRow, string>('unlock'), db.table<EventRow, string>('events')]
  const all = [sale, origin.server, rows, events, numbers.held, numbers.numbers, origin.bills]
  const setRow = () => rows.get('set') as PromiseLike<SetRow | undefined>
  const order = () => rows.put({ key: 'due', id: newKey() })
  // What another tab began this one sees at once, before somebody sets the clock.
  const stop = watch(['unlock'], () => {
    if (db.hasBeenClosed()) stop()
    else void inOne('r', [rows], () => rows.toArray((there) => { for (const row of there) if ('clock' in row) since(row.clock) }))
  })

  /** Null: nobody knows whose browser this is now, or what is here has to go. Not async, as in origin.ts. */
  const whose = () => Promise.all([sale.get('till'), originOf(origin)]).then(([till, from]) =>
    (!till || !from || from.isOut || hasToGo(till) ? null : { ...hereOf({ ...from, ...till }), outs: from.outs }))

  /** The time of the data only goes on, whatever somebody sets. With a clock that was ahead before nobody knows how old it is, so it is due. */
  const goOn = (row: SetRow) => {
    const isAhead = row.clock > device()
    const now = { ...row, gone: row.gone + since(row.clock).most, clock: begin() }
    return Promise.all([rows.put(now), isAhead && order()]).then(() => now)
  }

  /** Whether this person may have the screen now. In a transaction. */
  async function look(staffId: number) {
    const [here, row] = [await whose(), await setRow()]
    if (!here || !row || !isSameHere(row, here)) return { is: 'no_data' as const }
    const { set, gone } = await goOn(row)
    const at = Date.parse(set.issuedAt) + gone
    if (at >= Date.parse(set.expiresAt)) return { is: 'expired' as const }
    const its = personOn(thaiDay(at), set, staffId)
    if (!its) return { is: 'no_role' as const }
    const { pinCheck, ...person } = its
    if (!pinCheck) return { is: 'no_pin' as const }
    return { is: 'open' as const, person, pinCheck, key: set.key, here: hereOf(here) }
  }
  type Looked = Awaited<ReturnType<typeof look>>

  /** Keeps an event in the next place of the order that the bills have too. The place is in the seal, and nothing can be sealed in a transaction. So
   *  that is done before, and once more when another tab took the place meanwhile. may: asked in the transaction that keeps it. */
  async function record<T extends { is: string }>(staffId: number | null, more: (id: string, seq: number) => Promise<object>, may: () => PromiseLike<T & { here?: Here }>) {
    const id = newKey()
    for (let left = 20; left; left--) {
      const next = await inOne('rw', all, async () => { const till = await sale.get('till'); return till ? lastNumberOf(numbers, till) : null })
      if (!next) return { is: 'no_series' as const }
      if ('is' in next) return next
      const [series, seq] = [next.series, next.seq + 1]
      const text = JSON.stringify({ eventId: id, series, seq, at: new Date(device() + 7 * 3_600_000).toISOString().replace('Z', '+07:00'), ...(await more(id, seq)) })
      const done = await inOne('rw', all, async () => {
        const is = await may()
        if (!is.here) return is
        const last = await lastNumberOf(numbers, is.here)
        if (last?.series !== series || last.seq + 1 !== seq) return null
        if (await isGiven(db, is.here, { series, seq })) { await dropSeries(numbers, is.here); return { is: 'no_series' as const } }
        await events.add({ ...is.here, id, series, seq, staffId, text })
        await keepNumber(numbers, is.here, { ...last, seq })
        if (staffId !== null) await rows.delete(keyOf(staffId))
        return is
      })
      if (done) return done
    }
    return cannot('no_answer')
  }

  /** Nothing was wrong with the PIN. Another tab may have counted since. */
  const giveBack = (staffId: number) => inOne('rw', [rows], () => rows.where('key').equals(keyOf(staffId)).modify((row) => { (row as PersonRow).tries-- }))

  return {
    /** Of a PIN that somebody entered. It counts before it is looked at, so closing the page meanwhile gives no try back. Only when
     *  this device cannot do it, or does not let that person in any more, it does not count. */
    async unlock(staffId: number, pin: string): Promise<Tried> {
      if (!(globalThis.crypto as Crypto | undefined)?.subtle) return cannot('crypto')
      const begun = await inOne('rw', all, async () => {
        const is = await look(staffId)
        if (is.is !== 'open') return is
        const [{ here }, mine] = [is, await (rows.get(keyOf(staffId)) as PromiseLike<PersonRow | undefined>)]
        let tries = mine?.tries ?? 0
        if (mine && tries >= most) {
          const { even } = since(mine.clock)
          if (even < pause) {
            // As this page knows it, so that a page that is opened later does too, wherever the clock was set.
            await rows.put({ ...mine, clock: ago(even) })
            return { is: 'paused' as const, until: device() + pause - even }
          }
          tries = 0
        }
        if (!(await lastNumberOf(numbers, here))) return { is: 'no_series' as const }
        const clock = begin()
        await rows.put({ ...here, key: keyOf(staffId), staffId, tries: tries + 1, clock })
        return { ...is, tries: tries + 1, clock }
      })
      if (!('tries' in begun)) return orCannot(begun)
      const { key, pinCheck, here: { deviceId }, tries, clock } = begun
      try {
        if (!/^\d{6}$/.test(pin) || !(await mayBePin(pinCheck, pin))) return tries < most ? { is: 'wrong', left: most - tries } : { is: 'paused', until: clock + pause }
        const done = orCannot(await record(staffId, async (eventId, deviceSeq) => ({ kind: 'unlock', staffId, keyId: key.id, sealedPin: await sealPin(key, { kind: 'unlock', deviceId, eventId, deviceSeq }, pin) }), (): Promise<Looked> => look(staffId)))
        if (done.is === 'open') return { is: 'open', person: done.person }
        await giveBack(staffId)
        return done
      } catch { // not what it says, as nobody knows what is in it
        await giveBack(staffId)
        return cannot('crypto')
      }
    },
    /** For the screen that is open: ask now and then, as a role or a right may be over. */
    async now(staffId: number): Promise<Now> {
      const is = orCannot(await inOne('rw', all, () => look(staffId)))
      return is.is === 'open' ? { is: 'open', person: is.person } : is
    },
    /** The screen was locked without the server. Never wait for it: the screen is locked whatever this says. False: it is not kept. */
    noteLock: () => record(null, async () => ({ kind: 'lock' }), () => whose().then((here) => (here ? { is: 'kept', here: hereOf(here) } : { is: 'no_data' }))).then(({ is }) => is === 'kept', () => false),
    /** This person just unlocked with the server, which looked at the PIN. */
    unlockedOnline: (staffId: number) => inOne('rw', all, async () => {
      const set = await setRow()
      if (set && !set.set.people.find((p) => p.id === staffId)?.pinCheck) await order()
      await rows.delete(keyOf(staffId))
    }),

    /** Somebody has another PIN now. */
    askAnew: () => inOne('rw', [rows], order),

    /** Before the server is asked for the data. Null: nothing is due, or nobody knows whose browser this is. */
    asking: () => inOne('rw', [sale, origin.server, rows], async () => {
      const [here, kept] = [await whose(), await setRow()]
      if (!here) return null
      const row = kept && kept.clock > device() ? await goOn(kept) : kept
      const due = await (rows.get('due') as PromiseLike<DueRow | undefined>)
      return !row || due || !isSameHere(row, here) || row.gone + since(row.clock).most >= every ? { ...here, got: row?.got, due: due?.id } : null
    }),
    /** sent: what the server answered to asked. What is here stays unless all of it is right, and when another tab got it since. An order that came
     *  since stays too. */
    async take(sent: unknown, asked: Here & { outs: number; got?: string | undefined; due?: string | undefined }): Promise<'kept' | 'changed' | 'wrong' | Failed> {
      const set = readUnlock(sent)
      if (!set) return 'wrong'
      return inOne('rw', all, async () => {
        const [here, row, due] = [await whose(), await setRow(), await (rows.get('due') as PromiseLike<DueRow | undefined>)]
        if (row?.got !== asked.got || !here || !isSameHere(here, asked) || here.outs !== asked.outs || set.deviceId !== here.deviceId) return 'changed'
        await rows.put({ ...hereOf(here), key: 'set', set, gone: 0, clock: begin(), got: newKey() })
        if (due?.id === asked.due) await rows.delete('due')
        return 'kept'
      })
    },
    /** Whenever the data may be due. */
    watchDue: (tell: () => void) => watch(['sale', 'unlock'], tell),
  }
}
