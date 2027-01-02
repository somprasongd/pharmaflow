import { getAddCustomersFromTillUrl } from '@/api/customer'
import { plainText } from '@/ui/answers'
import { thaiTime } from './clock'
import type { Events, One } from './event-give'
import { hasToGo } from './forget'
import { isSameHere, originOf, originTables, type Here } from './origin'
import { isPhone, isWhole, phoneOf } from './phone'
import type { Till } from './sale-data'
import { isFailed, type Failed, type Store } from './store'

// Keeps each customer that somebody added on this device until the server has them (test/scenarios/CUS-02.md, from S45 on). event-send.ts sends them, and no bill, price or
// shift waits for that. A name that was not sent is nowhere else, as a bill has only the key. Nothing of it goes into a log.

/** typed: the phone as somebody typed it, which is what the server gets. phone: as the server keeps it. by, at: who added it, and when. */
export interface NewCustomer { key: string; name: string; typed: string | null; phone: string | null; by: number | null; at: number }
/** refused, other: the server never takes it like this, so somebody has to do something. sent: it has it, and this is only to find it until the list of the server has it too. */
interface Row extends Here, NewCustomer { state: 'waiting' | 'refused' | 'other' | 'sent'; sentAt?: number }
/** So long one that the server did not get may wait before somebody is told: a shop may be closed for two days. */
const soonEnough = 3 * 86_400_000
/** n: null when nobody can read it. late: how many others wait for longer than that, missing for none. customers: missing for who may not see them. */
export interface StuckCustomers { n: number | null; late?: number; customers?: { key: string; name: string; phone: string; mayFix: boolean }[] }

/** How many customers went before the server had them, until somebody was told. Also the event that says so in the same tab. */
export const lostCustomers = 'pharmaflow-customers-lost'

/** What the server takes for damaged: it cannot be read, or not be sent as it is. */
const damaged = /[\p{Cc}\p{Cs}\uFFFD]/u
export type WrongCustomer = { name?: string; phone?: string }
/** As clean in internal/modules/customer/customer.go, and with the same words. */
export function cleanCustomer(name: string, phone: string): Pick<NewCustomer, 'name' | 'typed' | 'phone'> | { wrong: WrongCustomer } {
  const [its, typed] = [name, phone].map(plainText).map((text) => (/^[-–— ]*$/.test(text) ? null : text)) as [string | null, string | null]
  const wrong: WrongCustomer = {}
  if (!its || [...its].length > 200 || !/[\p{L}\p{N}]/u.test(its) || damaged.test(its)) wrong.name = 'ใส่ชื่อลูกค้า ไม่เกิน 200 ตัวอักษร'
  else if (isPhone(its)) wrong.name = 'ใส่ชื่อ ไม่ใช่เบอร์ เบอร์อยู่อีกช่อง'
  if (typed && (!isWhole(typed) || [...typed].length > 100 || damaged.test(typed))) wrong.phone = 'ใส่เบอร์เป็นตัวเลข 9 ถึง 15 หลัก หรือเว้นว่างถ้าไม่ทราบ'
  return wrong.name || wrong.phone ? { wrong } : { name: its!, typed, phone: typed && phoneOf(typed) }
}

/** Always the same for the same customer. Null: it is damaged, and keeps no other back. */
function textOf({ key, name, typed, by, at }: Row) {
  try { return JSON.stringify({ key, name, phone: typed, staffId: by, at: thaiTime(at) }) } catch { return null }
}
const isStuck = (r: Row) => r.state !== 'sent' && !(r.state === 'waiting' && textOf(r))

export function newCustomerStore({ db, inOne, watch }: Store) {
  const [added, sale, origin] = [db.table<Row, string>('newCustomers'), db.table<Till, string>('sale'), originTables(db)]
  // No transaction has the rows together with another table: whoever waits for the rows would keep every price, bill and shift waiting too (S58).
  /** is: missing when this browser is no device. */
  const whose = (isWorthRoom = true) => inOne('r', [sale, origin.server], () => Promise.all([sale.get('till'), originOf(origin)]).then(([till, from]) => ({ is: till && { shopId: till.shopId, deviceId: till.deviceId, installation: from?.installation, deviceAddedAt: from?.deviceAddedAt, isOut: from?.isOut } })), isWorthRoom)
  /** The rows of the device that this is after they were read, so none of the one before. isSure: also nothing says that it has to go or that it is another one by now. */
  async function ofNow(isSure: (is: Here & { isOut?: boolean | undefined }) => boolean, read: () => PromiseLike<Row[]> = () => added.toArray()): Promise<Row[] | Failed> {
    // A browser that has no store at all has never kept one.
    if (typeof indexedDB === 'undefined') return []
    const rows = await inOne('r', [added], async () => read())
    if (isFailed(rows) || !rows.length) return rows
    const now = await whose()
    if (isFailed(now)) return now
    const { is } = now
    return is && isSure(is) ? rows.filter((r) => isSameHere(r, is)) : []
  }

  const store = {
    whose,
    /** Whether some wait here until a set says of which server this browser is. */
    async isHeld() { const rows = await ofNow((is) => !!is.isOut && !hasToGo(is), () => added.where('state').equals('waiting').toArray()); return !isFailed(rows) && rows.length > 0 },
    async keep(its: NewCustomer, { shopId, deviceId, installation, deviceAddedAt }: Here) {
      const here = { shopId, deviceId, installation, deviceAddedAt }
      const [other, before] = [{ is: 'refused' as const, because: 'other_till' as const }, await whose()]
      if (isFailed(before)) return before
      if (!before.is || !isSameHere(before.is, here)) return other
      const done = await inOne('rw', [added], () => added.add({ ...its, ...here, state: 'waiting' }))
      if (isFailed(done)) return done
      // It may have become another one meanwhile, and have thrown away what was here before this came.
      const after = await whose()
      if (isFailed(after) || (after.is && isSameHere(after.is, here))) return { is: 'saved' as const }
      await store.drop(its.key, true)
      return other
    },
    /** Those that this device added, for who may see them. Not what the server has another file for. */
    of: (here: Here) => inOne('r', [added], async () => (await added.toArray()).filter((r) => isSameHere(r, here) && !hasToGo(r) && r.state !== 'other' && typeof r.name === 'string' && (r.phone === null || typeof r.phone === 'string'))),
    /** keys: what the list of the server has now. */
    listed: (keys: ReadonlySet<string>) => inOne('rw', [added], () => added.where('state').equals('sent').filter(({ key }) => keys.has(key)).delete(), false),

    /** Takes away what is of another device, and says how many of them the server never got. Not when nobody can read whose browser this is. longest: how long one that was sent stays. */
    async tidy(longest: number) {
      const keys = await inOne('r', [added], () => added.toCollection().primaryKeys(), false)
      if (isFailed(keys) || !keys.length) return
      const rows = await inOne('r', [added], () => added.toArray(), false)
      // After both: what the next device adds is not among them.
      const now = await whose(false)
      if (isFailed(now) || (now.is && isFailed(rows))) return
      const { is } = now
      // Without a device all go, also when a row is damaged.
      const gone = !is || isFailed(rows) ? keys : rows.flatMap((r) => (!isSameHere(r, is) || (r.state === 'sent' && !(Math.abs(Date.now() - (r.sentAt ?? NaN)) <= longest)) ? [r.key] : []))
      if (!gone.length) return
      const lost = await inOne('rw', [added], async () => {
        const [there, sent] = [await added.where('key').anyOf(gone).primaryKeys(), new Set(await added.where('state').equals('sent').primaryKeys())]
        await added.bulkDelete(there)
        return there.filter((key) => !sent.has(key)).length
      }, false)
      if (lost && !isFailed(lost)) try { localStorage.setItem(lostCustomers, `${lost + (Number(localStorage.getItem(lostCustomers)) || 0)}`); dispatchEvent(new Event(lostCustomers)) } catch { /* Then nobody is told. */ }
    },

    async toSend() {
      // Since the sign-in screen came nobody knows of which server this browser is, until the next set.
      const rows = await ofNow((is) => !is.isOut && !hasToGo(is), () => added.where('state').equals('waiting').toArray())
      return isFailed(rows) ? rows : rows.flatMap((r) => { const text = textOf(r); return text ? [{ id: r.key, text }] : [] })
    },
    body: (texts) => ({ customers: texts }),
    answered: (sent, results) => inOne('rw', [added], async () => {
      const left: string[] = []
      for (const [i, { id, text }] of sent.entries()) {
        const is = results[i]
        if (is !== 'ok' && is !== 'other' && is !== 'refused') left.push(id)
        // What somebody changed since was not what the server answered.
        else await added.where('key').equals(id).filter((r) => r.state === 'waiting' && textOf(r) === text).modify((r) => { r.state = is === 'ok' ? 'sent' : is; r.sentAt = Date.now() })
      }
      return left
    }),
    watchEvents: (tell) => watch(['newCustomers', 'sale', 'server'], tell),

    async stuck(maySee: boolean): Promise<StuckCustomers> {
      const rows = await ofNow((is) => !hasToGo(is))
      if (isFailed(rows)) return { n: null }
      const its = rows.filter(isStuck)
      const late = rows.filter((r) => r.state === 'waiting' && !isStuck(r) && Date.now() - r.at > soonEnough).length
      return { n: its.length, ...(late > 0 && { late }), ...(maySee && { customers: its.map(({ key, name, typed, state }) => ({ key, name: `${name}`, phone: typed ?? '', mayFix: state === 'refused' })) }) }
    },
    /** How many go when this browser leaves the shop account now. */
    async unsent() { const rows = await ofNow(() => true); return isFailed(rows) ? null : rows.filter((r) => r.state !== 'sent').length },
    /** It goes again, with the same key, as bills may have that. gone: another tab changed it or threw it away first. */
    async fix(key: string, name: string, phone: string): Promise<{ wrong: WrongCustomer } | { is: 'gone' } | Failed | null> {
      const its = cleanCustomer(name, phone)
      if ('wrong' in its) return its
      const done = await inOne('rw', [added], () => added.where('key').equals(key).filter((r) => r.state === 'refused').modify({ ...its, state: 'waiting' }))
      return isFailed(done) ? done : done ? null : { is: 'gone' }
    },
    /** Only because somebody pressed, or as it was never to be kept: then whatever it is. */
    drop: (key: string, isAny = false) => inOne('rw', [added], () => added.where('key').equals(key).filter((r) => isAny || isStuck(r)).delete()),
  } satisfies Events<One> & Record<string, unknown>
  return store
}

export const ofCustomers = { url: getAddCustomersFromTillUrl(), lock: 'pharmaflow-send-customers', of: newCustomerStore }
