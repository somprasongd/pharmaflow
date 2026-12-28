import type { Dexie } from 'dexie'
import type { KeptBill } from './bill'
import { isSame, type SetInfo, type Till } from './sale-data'

// Which database of the server the bills of this browser are of (test/scenarios/OFF-01.md, from S149 and S158 on). Its epoch is another one
// after a restore, and also after somebody installed the program anew at the same address, where the shop and the device may have the same
// numbers. The number of the installation tells the two apart. For what was kept before there was one: a server that was restored knows this
// browser without anybody signing in, and a new one cannot.

/** installation, deviceAddedAt: see SaleSet in api/openapi.yaml. */
type From = Pick<SetInfo, 'shopId' | 'deviceId' | 'epoch' | 'installation' | 'deviceAddedAt'>

/** outs: how often the sign-in screen came. isOut: since the last set it did, so whose browser this is, and of which server, is not known. */
interface OriginRow extends Partial<Omit<From, 'epoch'>> { key: 'origin'; epoch: string | null; outs: number; isOut: boolean }
/** Why the last bill did not get through. no_answer: nothing came, or not in time, or a proxy says that the server is away. server_error: also when what came is not from this program. storage: this device
 *  could not read or keep what became of it. */
export type Trouble = 'no_answer' | 'signed_out' | 'revoked' | 'server_error' | 'storage'
/** times: how often one did not get through. Missing: not since it is counted. */
interface TroubleRow { key: 'trouble'; because: Trouble | null; times?: number }

export const originTables = (db: Dexie) => ({ server: db.table<OriginRow | TroubleRow, string>('server'), bills: db.table<KeptBill, string>('bills') })
type Tables = ReturnType<typeof originTables>
// None of these is async: after some of those, one in another, Dexie does not know any more which transaction it is in.
export const originOf = ({ server }: Tables) => server.get('origin') as PromiseLike<OriginRow | undefined>
export const troublesOf = ({ server }: Tables) => server.get('trouble').then((row) => { const { because = null, times = 0 } = (row ?? {}) as Partial<TroubleRow>; return { because, times } })
export const troubleOf = (tables: Tables) => troublesOf(tables).then(({ because }) => because)

/** Before anybody can sign in, as the answer to that may never come. */
export const noteOut = (tables: Tables) =>
  originOf(tables).then((row) => tables.server.put({ ...row, key: 'origin', epoch: row?.epoch ?? null, outs: (row?.outs ?? 0) + 1, isOut: true })).then(() => null)

/** Not when either is not known, as of what was kept before there were these numbers. */
const isOtherOf = <T extends string | number>(a: T | undefined, b: T | undefined) => a !== undefined && b !== undefined && a !== b
type Kept = Pick<KeptBill, 'shopId' | 'deviceId' | 'installation' | 'deviceAddedAt'>
/** The device that something is of, with what tells it from another one that has the same numbers. */
export type Here = Kept
export const isSameHere = (a: Here, b: Here) => isSame(a, b) && !isOtherOf(a.installation, b.installation) && !isOtherOf(a.deviceAddedAt, b.deviceAddedAt)
/** Somebody installed the program anew since this bill. It is of no use there, and is never sent to it. */
export const isOfOther = (bill: Kept, from: OriginRow | undefined) => isOtherOf(bill.installation, from?.installation)
/** Whether a bill with the deviceId of now is of the very device. After a restore another one may have got that number. */
export const isOfDevice = (bill: Kept, from: OriginRow | undefined) =>
  !isSame(from as Till, bill) || bill.deviceAddedAt === undefined || from?.deviceAddedAt === undefined || bill.deviceAddedAt === from.deviceAddedAt

/** In the transaction that keeps a set, which says where it is from. before: the epoch of the set that was here. outs: how many there were when
 *  the server was asked. A new bill names neither its installation nor when its device was added: they are those that origin has, and are
 *  written into it before origin gets others. */
export const noteServer = (tables: Tables, { shopId, deviceId, epoch, installation, deviceAddedAt }: From, before: string | undefined, outs: number | undefined) => originOf(tables).then((row) => {
  const [was, now] = [row?.epoch ?? before, { shopId, deviceId }]
  // The server gave a set, so it knows this device.
  const known = () => troubleOf(tables).then((because) => (because === 'revoked' || because === 'signed_out' ? tables.server.delete('trouble') : undefined))
  const keep = () => tables.server.put({ key: 'origin', ...now, epoch, installation, deviceAddedAt, outs: row?.outs ?? 0, isOut: !!row?.isOut && row.outs !== outs }).then(known)
  if (was === undefined || (was === epoch && (!row || (isSame(row as Till, now) && row.installation === installation && row.deviceAddedAt === deviceAddedAt)))) return keep()
  return tables.bills.toCollection().modify((b) => {
    const isLast = (b.epoch ??= was) === was
    if (isLast) b.installation ??= row?.installation
    if (isLast && row && isSame(row as Till, b)) b.deviceAddedAt ??= row.deviceAddedAt
    if (b.epoch === epoch || isOtherOf(b.installation, installation)) return
    // Both are known, so it is sure. Or nobody had to sign in, and then the server was restored and knows this device from before.
    const isSure = installation !== undefined && b.installation !== undefined && b.deviceAddedAt !== undefined
    if (!isSure && (!isLast || row?.isOut || !isSame(b, now))) return
    if (!isSure) Object.assign(b, { installation, deviceAddedAt })
    Object.assign(b, { epoch, state: b.state === 'settled' || b.state === 'again' ? 'again' : 'waiting', sentAt: null })
    for (const each of ['why', 'sentHere', 'tries', 'isLeft'] as const) delete b[each]
  }).then(keep)
})
