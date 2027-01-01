import { isPharmacistHere } from '@pharmaflow/rules'
import type { OfflinePost, OfflineUnlock } from '@/api/api.gen.schemas'
import type { Proof, ToApprove } from './approval'
import { codeOf, inOrder } from './bill'
import { elapsing, thaiDay, thaiTime } from './clock'
import { dropSeals, eventsOf, type EventRow } from './event'
import { hasToGo } from './forget'
import { newKey } from './new-key'
import { isSameHere, originOf, originTables, type Here } from './origin'
import { hashOf, mayBePin, sealPin, toBase64 } from './pin'
import { formKey, type SetInfo } from './sale-data'
import type { TillRow } from './sale-store'
import { dropSeries, isGiven, keepNumber, lastNumberOf, seriesTables } from './series-store'
import type { Failed, Store } from './store'
import { mayOf, personOn, readUnlock, type Person } from './unlock'

// Unlocks this device while it has no server, and keeps for the server what happened to the screen, also with it (test/scenarios/OFF-01.md, from S220 and S307 on). It says who uses
// the device, and stops nobody who tries hard: only the server knows whether a PIN is right (docs/adr/0031). A PIN is nowhere here but
// in its seal, and neither is ever in a log, in an error or in what a function gives to a screen.
// It takes the PIN of an approval too, also with a server (from S279 on).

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
/** The server said that the PIN of this person did not fit. So they unlock with it first. */
interface OnlineRow extends Here { key: string; online: number }
/** This pharmacist is on duty on this device until somebody says that they left (test/scenarios/SYS-04.md, from S30 on). epoch: of the database that knew them.
 *  since, seen: when they went on duty, and when they last gave a PIN since, by the clock that bills are sold by. event: the last one with a PIN for it. Without one the row is of a
 *  version that told the server nothing, and is no duty: they give their PIN once more. */
interface DutyRow extends Here, OnDuty { key: string; duty: true; epoch: string | null; event?: string }
/** When somebody last went off duty here, by the clock that bills are sold by. */
interface LeftRow extends Here { key: string; leftDuty: number }
/** What a PIN that was right on this device can still be sealed for, as long as somebody needs to go on duty with it. The PIN itself is only in seal. */
interface ReadyDuty { here: Here; keyId: string; seal: (eventId: string, deviceSeq: number) => Promise<string> }
export interface OnDuty { staffId: number; since: number; seen: number }
/** posts: who is in charge of the shop or stands in. on: who is on duty here. Null: not known, which is not nobody. leftAt: when somebody last went off duty here. Missing: not known. */
export interface DutyHere { posts: OfflinePost[] | null; on: OnDuty[] | null; leftAt?: number | undefined }

/** no_data: nothing of this device is here, or nobody knows whose it is now. */
type Shut = { is: 'no_data' | 'expired' | 'no_role' | 'no_pin' | 'go_online' } | { is: 'cannot'; because: Failed['because'] | 'crypto' }
/** What a screen may say of the events. waiting: how many go to the server. notKept: how many of those it did not keep. lost: which can never go, and isElsewhere: not known to be of this very device, so its staffId may be somebody else here. goOnline: whose PIN did not fit. */
export interface Unsent { waiting: number; notKept: number; lost: (Pick<EventRow, 'staffId' | 'at' | 'series' | 'seq'> & { isElsewhere?: true })[]; goOnline: number[] }
/** Whoever has the screen now, with what they may do today. */
export type Now = { is: 'open'; person: Person } | Shut
/** Only open unlocks. left: how many tries before a pause. until: by the clock of this device, as it is now. */
export type Tried = Now | NotYet
type NotYet = { is: 'wrong'; left: number } | { is: 'paused'; until: number } | { is: 'no_series' }
/** Only approved counts. That the PIN is right only the server knows, as when somebody unlocks. */
export type TriedToApprove<Its = Proof> = { is: 'approved'; proof: Its } | NotInCharge | Shut | NotYet
/** Only of a duty: the list of the shop does not name them today. */
type NotInCharge = { is: 'not_in_charge' }
/** Whether somebody goes on duty with a PIN. kept: with the one that approved a bill, and this device has both (approve). */
export type GoesOnDuty = boolean | 'kept'
/** So long after it was typed a PIN is good for a duty: the page asks for it at once. */
const readyFor = 10_000
const cannot = (because: Failed['because'] | 'crypto') => ({ is: 'cannot' as const, because })
const orCannot = <T extends { is: string }>(its: T | Failed) => ('because' in its && its.is === 'failed' ? cannot(its.because) : its as Exclude<T, Failed>)
const hereOf = ({ shopId, deviceId, installation, deviceAddedAt }: Here): Here => ({ shopId, deviceId, installation, deviceAddedAt })
const keyOf = (staffId: number) => `person ${staffId}`
const onlineKey = (staffId: number) => `online ${staffId}`
const dutyKey = (staffId: number) => `duty ${staffId}`
const leftKey = 'left duty'
/** Another installation may have somebody else with that number. One that does not say whose it is counts. */
const isMarkOf = (row: OnlineRow, here: Here) => !('shopId' in row) || isSameHere(row, here)
/** Of these the server has what it wants, and none but the second one changes anything here. */
const isTaken = (result: unknown) => ['ok', 'enter_pin', 'cannot_check', 'later', 'kept'].includes(result as string)
/** Of the page: a store that it opens later knows as well how long something has been. */
const ofPage = elapsing()

export function unlockStore({ db, inOne, watch }: Store, clocks?: { device: () => number; ticks: () => number }) {
  const [device, { ago, begin, since }] = [clocks?.device ?? (() => Date.now()), clocks ? elapsing(clocks) : ofPage]
  const [origin, numbers] = [originTables(db), seriesTables(db)]
  const [sale, rows, events] = [db.table<TillRow, string>('sale'), db.table<SetRow | DueRow | PersonRow | OnlineRow | DutyRow | LeftRow, string>('unlock'), eventsOf(db)]
  const all = [sale, origin.server, rows, events, numbers.held, numbers.numbers, origin.bills]
  const ready = new Map<number, ReadyDuty>()
  const setRow = () => rows.get('set') as PromiseLike<SetRow | undefined>
  const order = () => rows.put({ key: 'due', id: newKey() })
  // What another tab began this one sees at once, before somebody sets the clock.
  const stop = watch(['unlock'], () => {
    if (db.hasBeenClosed()) stop()
    else void inOne('r', [rows], () => rows.toArray((there) => { for (const row of there) if ('clock' in row) since(row.clock) }))
  })

  /** Null: nobody knows whose browser this is now, or what is here has to go. Not async, as in origin.ts. */
  const whose = () => Promise.all([sale.get('till'), originOf(origin)]).then(([till, from]) =>
    (!till || !from || from.isOut || hasToGo(till) ? null : { ...hereOf({ ...from, ...till }), outs: from.outs, epoch: from.epoch }))

  /** The time of the data only goes on, whatever somebody sets. With a clock that was ahead before nobody knows how old it is, so it is due. */
  const goOn = (row: SetRow) => {
    const isAhead = row.clock > device()
    const now = { ...row, gone: row.gone + since(row.clock).most, clock: begin() }
    return Promise.all([rows.put(now), isAhead && order()]).then(() => now)
  }

  /** Whether this person may have the screen now. In a transaction. got: of the data that the PIN was looked at with. changed: there is other data now, which may have another PIN. */
  async function look(staffId: number, got?: string) {
    const [here, row] = [await whose(), await setRow()]
    if (!here || !row || !isSameHere(row, here)) return { is: 'no_data' as const }
    const { set, gone } = await goOn(row)
    const at = Date.parse(set.issuedAt) + gone
    if (at >= Date.parse(set.expiresAt)) return { is: 'expired' as const }
    const its = personOn(thaiDay(at), set, staffId)
    if (!its) return { is: 'no_role' as const }
    const { pinCheck, ...person } = its
    if (!pinCheck) return { is: 'no_pin' as const }
    const mark = await (rows.get(onlineKey(staffId)) as PromiseLike<OnlineRow | undefined>)
    if (mark && isMarkOf(mark, here)) return { is: 'go_online' as const }
    if (got !== undefined && got !== row.got) return { is: 'changed' as const }
    return { is: 'open' as const, person, pinCheck, key: set.key, got: row.got, here: hereOf(here) }
  }

  type Looked = Awaited<ReturnType<typeof look>>
  type LookedDuty = Exclude<Looked, { is: 'open' }> | NotInCharge | (Extract<Looked, { is: 'open' }> & { row: DutyRow | undefined })

  /** The same of who goes on duty, at that time by the clock that bills are sold by, and the row that says so. event: with the PIN for it. Missing: they were on duty before, and the row is, if it is still there. Not async, as in origin.ts. */
  const lookDuty = (staffId: number, at: number, event?: string, got?: string): Promise<LookedDuty> => look(staffId, got).then((is) => (is.is !== 'open' ? is : Promise.all([whose(), setRow(), rows.get(dutyKey(staffId)) as PromiseLike<DutyRow | undefined>]).then(([here, set, was]) => {
    const facts = { staff: [{ id: staffId, ...mayOf(is.person.rights) }], onDuty: [staffId], posts: set!.set.posts ?? null, today: thaiDay(at) }
    if (!isPharmacistHere(staffId, facts)) return { is: 'not_in_charge' as const }
    const before = was?.event && was.epoch === here!.epoch && isSameHere(was, here!) ? was : undefined
    const row: DutyRow | undefined = event ? { ...is.here, epoch: here!.epoch, key: dutyKey(staffId), duty: true, staffId, since: before?.since ?? at, seen: at, event } : before && { ...before, seen: at }
    return { ...is, row }
  })))

  /** Keeps an event in the next place of the order that the bills have too. The place is in the seal, and nothing can be sealed in a transaction. So
   *  that is done before, and once more when another tab took the place meanwhile. may: asked in the transaction that keeps it. when: missing, now. also: what else is kept with
   *  it, or neither is. Then it does not end the count of wrong PINs. */
  async function record<T extends { is: string }>(id: string, staffId: number | null, more: (seq: number) => Promise<object>, may: () => PromiseLike<T & { here?: Here }>, when?: number, also?: () => PromiseLike<unknown>) {
    for (let left = 20; left; left--) {
      const next = await inOne('rw', all, async () => { const till = await sale.get('till'); return till ? lastNumberOf(numbers, till) : null })
      if (!next) return { is: 'no_series' as const }
      if ('is' in next) return next
      const [series, seq] = [next.series, next.seq + 1]
      const at = thaiTime(when ?? device())
      const text = JSON.stringify({ eventId: id, series, seq, at, ...(await more(seq)) })
      const done = await inOne('rw', all, async () => {
        const is = await may()
        if (!is.here) return is
        const last = await lastNumberOf(numbers, is.here)
        if (last?.series !== series || last.seq + 1 !== seq) return null
        if (await isGiven(db, is.here, { series, seq })) { await dropSeries(numbers, is.here); return { is: 'no_series' as const } }
        await events.add({ ...is.here, id, series, seq, staffId, at, text })
        await keepNumber(numbers, is.here, { ...last, seq })
        if (also) await also()
        else if (staffId !== null) await rows.delete(keyOf(staffId))
        return is
      })
      if (done) return done
    }
    return cannot('no_answer')
  }

  /** Nothing was wrong with the PIN. Another tab may have counted since. */
  const giveBack = (staffId: number) => inOne('rw', [rows], () => rows.where('key').equals(keyOf(staffId)).modify((row) => { (row as PersonRow).tries-- }))

  /** what: missing, to unlock. Null: only whether the PIN fits, as to go on duty (goOnDuty). All count the same tries. Gives null: once more, as other data came meanwhile. event: the one that was kept. */
  async function tryOnce(staffId: number, pin: string, what?: ToApprove | null, isStill?: () => boolean): Promise<{ is: 'open'; person: Person; event: string } | NotInCharge | Shut | NotYet | null> {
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
    if (!('tries' in begun)) return begun.is === 'changed' ? null : orCannot(begun)
    const { key, pinCheck, got, here: { deviceId }, tries, clock } = begun
    try {
      if (!/^\d{6}$/.test(pin) || !(await mayBePin(pinCheck, pin))) return tries < most ? { is: 'wrong', left: most - tries } : { is: 'paused', until: clock + pause }
      const mine: ReadyDuty = { here: begun.here, keyId: key.id, seal: (eventId, deviceSeq) => sealPin(key, { kind: 'duty', deviceId, eventId, deviceSeq }, pin) }
      if (what !== undefined && !what?.isDuty) {
        ready.set(staffId, mine)
        setTimeout(() => { if (ready.get(staffId) === mine) ready.delete(staffId) }, readyFor)
      }
      if (what === null) {
        // The server hears of it only when they do go on duty with it. So it does not end the count, or somebody could guess on without the server ever knowing.
        await giveBack(staffId)
        const is = orCannot(await inOne('rw', all, () => look(staffId, got)))
        return is.is === 'changed' ? null : is.is === 'open' ? { is: 'open', person: is.person, event: '' } : is
      }
      const [event, kind] = [newKey(), !what ? 'unlock' : what.isDuty ? 'duty_approve' : 'approve']
      const contentHash = what && await hashOf(what.content)
      const more = async (deviceSeq: number) => ({
        kind, staffId, keyId: key.id, ...(contentHash && { contentHash: toBase64(contentHash) }),
        sealedPin: await sealPin(key, { deviceId, eventId: event, ...(!contentHash ? { kind: 'unlock', deviceSeq } : what.isDuty ? { kind: 'duty_approve', contentHash, deviceSeq } : { kind: 'approve', contentHash }) }, pin),
      })
      let row: DutyRow | undefined
      const may = (): Promise<Looked | LookedDuty> => {
        if (isStill?.() === false) return Promise.resolve({ is: 'no_data' })
        return what?.isDuty ? lookDuty(staffId, what.at, event, got).then((is) => { if ('row' in is) row = is.row; return is }) : look(staffId, got)
      }
      const done = orCannot(await record(event, staffId, more, may, what?.at, what?.isDuty && (() => Promise.all([rows.put(row!), rows.delete(keyOf(staffId))]))))
      if (done.is === 'open') return { is: 'open', person: done.person, event }
      await giveBack(staffId)
      return done.is === 'changed' ? null : done
    } catch { // not what it says, as nobody knows what is in it
      await giveBack(staffId)
      return cannot('crypto')
    }
  }

  /** Who has a role today, and nothing of their PIN but why this device cannot look at it. */
  const everybody = () => inOne('r', all, async (): Promise<{ is: 'people'; posts: OfflinePost[] | null; people: (Person & { shut: 'no_pin' | 'go_online' | null })[] } | { is: 'no_data' | 'expired' }> => {
    const [here, row, others] = [await whose(), await setRow(), (await rows.toArray()).flatMap((r) => ('online' in r ? [r] : []))]
    if (!here || !row || !isSameHere(row, here)) return { is: 'no_data' }
    const at = Date.parse(row.set.issuedAt) + row.gone + since(row.clock).most
    if (at >= Date.parse(row.set.expiresAt)) return { is: 'expired' }
    return { is: 'people', posts: row.set.posts ?? null, people: row.set.people.flatMap(({ id }) => {
      const its = personOn(thaiDay(at), row.set, id)
      if (!its) return []
      const { pinCheck, ...person } = its
      return [{ ...person, shut: !pinCheck ? 'no_pin' : others.some((r) => r.online === id && isMarkOf(r, here)) ? 'go_online' : null }]
    }) }
  })

  /** Who is in charge of the shop or stands in, for the gates of a sale. Null: not known, which is not nobody. */
  const posts = () => everybody().then((its) => (its.is === 'people' ? its.posts : null))

  async function enter(staffId: number, pin: string, what?: ToApprove | null, isStill?: () => boolean) {
    for (;;) { const is = await tryOnce(staffId, pin, what, isStill); if (is) return is }
  }

  return {
    /** Of a PIN that somebody entered. It counts before it is looked at, so closing the page meanwhile gives no try back. Only when
     *  this device cannot do it, or does not let that person in any more, it does not count. isStill: asked in the transaction that keeps it, and
     *  without it nothing is kept. A lock that is kept after that comes after it. */
    async unlock(staffId: number, pin: string, isStill?: () => boolean): Promise<Tried> {
      const is = await enter(staffId, pin, undefined, isStill)
      return is.is === 'open' ? { is: 'open', person: is.person } : (is as Shut | NotYet)
    },
    /** This person approves a bill with their PIN, whether there is a server or not. It counts as in unlock, and with it, but nobody has the screen
     *  after it who had not before. With isDuty they are on duty then, and one event says both. isStill: as in unlock. */
    async approve(staffId: number, pin: string, its: ToApprove, isStill?: () => boolean): Promise<TriedToApprove> {
      const is = await enter(staffId, pin, its, isStill)
      return is.is === 'open' ? { is: 'approved', proof: { event: is.event, ...its } } : is
    },
    /** Of a PIN that approves nothing, as to go on duty. It counts as in unlock, and no event is kept before goOnDuty. */
    fits: (staffId: number, pin: string) => enter(staffId, pin, null).then((is): TriedToApprove<null> => (is.is === 'open' ? { is: 'approved', proof: null } : is)),
    /** For the screen that is open: ask now and then, as a role or a right may be over. */
    async now(staffId: number): Promise<Now> {
      const is = orCannot(await inOne('rw', all, () => look(staffId)))
      if (is.is === 'changed') return cannot('no_answer') // never, as it was asked of no data
      return is.is === 'open' ? { is: 'open', person: is.person } : is
    },
    /** The screen was locked. Never wait for it: the screen is locked whatever this says. False: it is not kept. */
    noteLock: () => record(newKey(), null, async () => ({ kind: 'lock' }), () => whose().then((here) => (here ? { is: 'kept', here: hereOf(here) } : { is: 'no_data' }))).then(({ is }) => is === 'kept', () => false),
    /** The same of this person, who unlocked with the server. No PIN is in it: the server knows that it did. isStill: as in unlock. Whatever this says, they have the screen. */
    noteOpened: (staffId: number, isStill: () => boolean) => record(newKey(), staffId, async () => ({ kind: 'opened', staffId }), () => whose().then((here) => (here && isStill() ? { is: 'kept', here: hereOf(here) } : { is: 'no_data' }))).then(({ is }) => is === 'kept', () => false),
    /** This person just unlocked with the server, which looked at the PIN. */
    unlockedOnline: (staffId: number) => inOne('rw', all, async () => {
      const [set, mark] = [await setRow(), await rows.get(onlineKey(staffId))]
      if (set && (mark || !set.set.people.find((p) => p.id === staffId)?.pinCheck)) await order()
      await rows.bulkDelete([keyOf(staffId), onlineKey(staffId)])
      await events.filter((e) => e.staffId === staffId).modify({ isProven: true })
    }),

    /** Somebody has another PIN now, or somebody else is in charge of the shop. */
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

    /** Who could unlock it without the server now, and nothing of their PIN. */
    async people() {
      const its = await everybody()
      return its.is === 'people' ? { is: its.is, people: its.people.flatMap(({ id, name, roles, shut }) => (shut ? [] : [{ id, name, roles }])) } : its
    },
    /** Who may approve something in a bill today, or say the legal class of a new product, for the page to sell on. shut: why this device cannot look at their PIN now, and then they approve nothing here. */
    async approvers() {
      const its = await everybody()
      return its.is === 'people' ? { is: its.is, people: its.people.map(({ id, name, rights, shut }) => ({ id, name, ...mayOf(rights), ...(rights.includes('classify-drugs') && { mayClassify: true as const }), shut })).filter((p) => p.mayDispense || p.mayExceedDiscount || p.mayClassify) } : its
    },

    posts,
    /** For the page to sell on. A duty stays whatever becomes of the person: the gates look at that. */
    async duty(): Promise<DutyHere | Failed> {
      const [known, on] = await Promise.all([posts(), inOne('r', all, async () => {
        const [here, its] = [await whose(), await rows.toArray()]
        return here && { on: its.flatMap((r) => ('duty' in r && r.event && r.epoch === here.epoch && isSameHere(r, here) ? [{ staffId: r.staffId, since: r.since, seen: r.seen }] : [])).toSorted((a, b) => a.since - b.since), leftAt: its.flatMap((r) => ('leftDuty' in r && isSameHere(r, here) ? [r.leftDuty] : []))[0] }
      })])
      return on && 'is' in on ? on : { posts: known, on: null, ...on }
    },
    /** This person just gave their PIN, at that time by the clock that bills are sold by. isNew false: they were on duty then, and nobody who left since comes back.
     *  With isNew the server hears of it with that PIN, and they are on duty only when this device keeps both. */
    async goOnDuty(staffId: number, at: number, isNew = true): Promise<{ is: 'on' } | NotInCharge | { is: 'no_series' } | Shut> {
      const its = ready.get(staffId)
      ready.delete(staffId)
      const event = newKey()
      let row: DutyRow | undefined
      const may = () => lookDuty(staffId, at, isNew ? event : undefined).then((is) => {
        if (is.is !== 'open') return is
        row = is.row
        return { is: 'on' as const, here: is.here }
      })
      const keep = async () => { if (row) await rows.put(row) }
      try {
        // Before anything is sealed, so that whoever may not hears why.
        const is = orCannot(await inOne('rw', all, () => may().then(async (now) => { if (!isNew) await keep(); return now })))
        if (is.is === 'changed') return cannot('no_answer') // never, as in now
        if (is.is !== 'on') return is
        if (!isNew) return { is: 'on' }
        if (!its || !isSameHere(its.here, is.here)) return cannot('no_answer')
        const done = orCannot(await record(event, staffId, async (seq) => ({ kind: 'duty', staffId, keyId: its.keyId, sealedPin: await its.seal(event, seq) }), may, at, keep))
        return done.is === 'on' ? { is: 'on' } : done.is === 'changed' ? cannot('no_answer') : done
      } catch { // as in tryOnce
        return cannot('crypto')
      }
    },
    /** Null: they left, and the server hears of it. Otherwise they are still on duty. at: by the clock that bills are sold by. */
    async goOffDuty(staffId: number, at: number): Promise<{ is: 'no_series' } | Shut | null> {
      const may = async () => {
        const [here, row] = [await whose(), await rows.get(dutyKey(staffId))]
        return !here ? { is: 'no_data' as const } : row ? { is: 'left' as const, here: hereOf(here) } : { is: 'gone' as const }
      }
      const is = orCannot(await record(newKey(), staffId, async () => ({ kind: 'off_duty', staffId }), may, at, async () => { await rows.delete(dutyKey(staffId)); await rows.put({ key: leftKey, ...hereOf((await whose())!), leftDuty: at }) }))
      return is.is === 'left' || is.is === 'gone' ? null : is
    },

    /** What the server did not get yet of this very device, in the order in which it happened. */
    toSend: () => inOne('r', all, async () => {
      const here = await whose()
      return here ? (await events.toArray()).flatMap((e) => (typeof e.text === 'string' && isSameHere(e, here) ? [{ ...e, text: e.text }] : [])).toSorted(inOrder) : []
    }),
    /** results: what the server said of each of sent. Gives those that stay here. What the server has goes, with its seal. */
    answered: (sent: readonly EventRow[], results: readonly unknown[]) => inOne('rw', [rows, events], async () => {
      const left: string[] = []
      for (const [i, { id }] of sent.entries()) {
        const [e, is] = [await events.get(id), results[i]]
        if (!e) continue // another tab had an answer
        // Whoever unlocked with the server since may have another PIN than the data here knows.
        if (is === 'enter_pin' && e.staffId !== null) await (e.isProven ? order() : rows.put({ ...hereOf(e), key: onlineKey(e.staffId), online: e.staffId }))
        // That PIN put them on duty, or said that they are still there. A later one may have said so too.
        if (is === 'enter_pin' && e.staffId !== null) await rows.where('key').equals(dutyKey(e.staffId)).filter((r) => 'duty' in r && r.event === id).delete()
        if (isTaken(is)) { await events.delete(id); continue }
        if (is === 'not_kept' && !e.isNotKept) await events.update(id, { isNotKept: true })
        left.push(id)
      }
      return left
    }),
    /** This device was revoked, so no server takes any of its events any more. */
    giveUp: (its: Here) => inOne('rw', [events], () => dropSeals(db, (e) => isSameHere(e, its))),
    unsent: () => inOne('r', all, async (): Promise<Unsent> => {
      const [here, its, others] = [await whose(), await events.toArray(), await rows.toArray()]
      const [go, lost] = [its.filter((e) => e.text !== undefined), its.filter((e) => e.text === undefined)]
      return {
        waiting: go.length, notKept: go.filter((e) => e.isNotKept).length,
        lost: lost.toSorted(inOrder).map((e) => ({ staffId: e.staffId, at: e.at, series: e.series, seq: e.seq, ...(here && isSameHere(e, here) ? {} : { isElsewhere: true as const }) })),
        goOnline: others.flatMap((r) => ('online' in r && here && isMarkOf(r, here) ? [r.online] : [])),
      }
    }),
    /** What the page to sell on has to know of this device, when no server says it. */
    till: () => inOne('rw', all, async () => {
      const here = await whose()
      const [last, info] = here ? [await lastNumberOf(numbers, here), await (sale.get(formKey) as PromiseLike<unknown> as PromiseLike<SetInfo | undefined>)] : [null, undefined]
      return here && last ? { shopId: here.shopId, deviceCode: codeOf(last.series)!, shop: info?.shop.name ?? '' } : null
    }),
    /** Whenever events may go, or say something else. */
    watchEvents: (tell: () => void) => watch(['events', 'unlock', 'sale', 'server'], tell),
  }
}
