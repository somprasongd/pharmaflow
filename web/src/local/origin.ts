import type { Dexie } from 'dexie'
import type { KeptBill } from './bill'

// Which database of the server the bills of this browser are of (test/scenarios/OFF-01.md, from S149 on). Its epoch is another one after a
// restore, and also after somebody installed the program anew at the same address, where the shop and the device may have the same numbers.
// The server does not say which of them it was. But one that was restored knows this browser without anybody signing in, and a new one cannot.

/** outs: how often the sign-in screen came. isOut: since the last set it did, so whose browser this is, and of which server, is not known. */
interface OriginRow { key: 'origin'; epoch: string | null; outs: number; isOut: boolean }
/** Why the last bill did not get through. no_answer: nothing came, or not in time. server_error: also when what came is not from this program. storage: this device
 *  could not read or keep what became of it. */
export type Trouble = 'no_answer' | 'signed_out' | 'revoked' | 'server_error' | 'storage'
interface TroubleRow { key: 'trouble'; because: Trouble | null }

export const originTables = (db: Dexie) => ({ server: db.table<OriginRow | TroubleRow, string>('server'), bills: db.table<KeptBill, string>('bills') })
type Tables = ReturnType<typeof originTables>
// None of these is async: after some of those, one in another, Dexie does not know any more which transaction it is in.
export const originOf = ({ server }: Tables) => server.get('origin') as PromiseLike<OriginRow | undefined>
export const troubleOf = ({ server }: Tables) => server.get('trouble').then((row) => (row as TroubleRow | undefined)?.because ?? null)

/** Before anybody can sign in, as the answer to that may never come. */
export const noteOut = (tables: Tables) =>
  originOf(tables).then((row) => tables.server.put({ key: 'origin', epoch: row?.epoch ?? null, outs: (row?.outs ?? 0) + 1, isOut: true })).then(() => null)

/** In the transaction that keeps a set. before: the epoch of the set that was here. outs: how many there were when the server was asked. */
export const noteEpoch = (tables: Tables, epoch: string, before: string | undefined, outs: number | undefined) => originOf(tables).then((row) => {
  const was = row?.epoch ?? before
  const isOut = !!row?.isOut && row.outs !== outs
  // The server gave a set, so it knows this device.
  const known = () => troubleOf(tables).then((because) => (because === 'revoked' || because === 'signed_out' ? tables.server.delete('trouble') : undefined))
  const keep = () => tables.server.put({ key: 'origin', epoch, outs: row?.outs ?? 0, isOut }).then(known)
  if (was === undefined || was === epoch) return keep()
  return tables.bills.filter((b) => (b.epoch ?? was) === was).modify((b) => {
    b.epoch = row?.isOut ? was : epoch
    if (row?.isOut) return
    Object.assign(b, { state: b.state === 'settled' || b.state === 'again' ? 'again' : 'waiting', sentAt: null })
    for (const each of ['why', 'isSeen', 'sentHere'] as const) delete b[each]
  }).then(keep)
})
