import { getAddCustomersFromTillUrl } from '@/api/customer'
import { plainText } from '@/ui/answers'
import { thaiTime } from './clock'
import type { Events, One } from './event-give'
import { hasToGo } from './forget'
import { isSameHere, originOf, originTables, type Here } from './origin'
import { isPhone, isWhole, phoneOf } from './phone'
import { isSame, type Till } from './sale-data'
import { isFailed, type Failed, type Store } from './store'

// Keeps each customer that somebody added on this device until the server has them (test/scenarios/CUS-02.md, from S45 on). event-send.ts sends them, and no bill, price or
// shift waits for that. A name that was not sent is nowhere else, as a bill has only the key. Nothing of it goes into a log.

/** typed: the phone as somebody typed it, which is what the server gets. phone: as the server keeps it. by, at: who added it, and when. */
export interface NewCustomer { key: string; name: string; typed: string | null; phone: string | null; by: number | null; at: number }
/** refused, other: the server never takes it like this, so somebody has to do something. sent: it has it, and this is only to find it until the list of the server has it too. */
interface Row extends Here, NewCustomer { state: 'waiting' | 'refused' | 'other' | 'sent'; sentAt?: number }
/** customers: missing for who may not see them. */
export interface StuckCustomers { n: number; customers?: { key: string; name: string; phone: string; mayFix: boolean }[] }

/** How many customers went before the server had them, until somebody was told. Also the event that says so in the same tab. */
export const lostCustomers = 'pharmaflow-customers-lost'

export type WrongCustomer = { name?: string; phone?: string }
/** As clean in internal/modules/customer/customer.go, and with the same words. */
export function cleanCustomer(name: string, phone: string): Pick<NewCustomer, 'name' | 'typed' | 'phone'> | { wrong: WrongCustomer } {
  const [its, typed] = [name, phone].map(plainText).map((text) => (/^[-–— ]*$/.test(text) ? null : text)) as [string | null, string | null]
  const wrong: WrongCustomer = {}
  if (!its || [...its].length > 200 || !/[\p{L}\p{N}]/u.test(its)) wrong.name = 'ใส่ชื่อลูกค้า ไม่เกิน 200 ตัวอักษร'
  else if (isPhone(its)) wrong.name = 'ใส่ชื่อ ไม่ใช่เบอร์ เบอร์อยู่อีกช่อง'
  if (typed && !isWhole(typed)) wrong.phone = 'ใส่เบอร์เป็นตัวเลข 9 ถึง 15 หลัก หรือเว้นว่างถ้าไม่ทราบ'
  return wrong.name || wrong.phone ? { wrong } : { name: its!, typed, phone: typed && phoneOf(typed) }
}

/** Always the same for the same customer. Null: it is damaged, and keeps no other back. */
function textOf({ key, name, typed, by, at }: Row) {
  try { return JSON.stringify({ key, name, phone: typed, staffId: by, at: thaiTime(at) }) } catch { return null }
}
const isStuck = (r: Row) => r.state !== 'sent' && !(r.state === 'waiting' && textOf(r))

export function newCustomerStore({ db, inOne, watch }: Store) {
  const [added, sale, origin] = [db.table<Row, string>('newCustomers'), db.table<Till, string>('sale'), originTables(db)]
  const all = [added, sale, origin.server]
  /** In a transaction. Null: this browser is no device. Not async, as in origin.ts. */
  const whose = () => Promise.all([sale.get('till'), originOf(origin)]).then(([till, from]) => till && { shopId: till.shopId, deviceId: till.deviceId, installation: from?.installation, deviceAddedAt: from?.deviceAddedAt, isOut: from?.isOut })
  const stuckHere = async () => { const is = await whose(); return is && !hasToGo(is) ? (await added.toArray()).filter((r) => isSameHere(r, is) && isStuck(r)) : [] }

  const store = {
    keep: (its: NewCustomer, { shopId, deviceId, installation, deviceAddedAt }: Here) => inOne('rw', [added, sale], async () => {
      if (!isSame((await sale.get('till')) ?? null, { shopId, deviceId })) return { is: 'refused' as const, because: 'other_till' as const }
      await added.add({ ...its, shopId, deviceId, installation, deviceAddedAt, state: 'waiting' })
      return { is: 'saved' as const }
    }),
    /** Those that this device added, for who may see them. Not what the server has another file for. */
    of: (here: Here) => inOne('r', [added], async () => (await added.toArray()).filter((r) => isSameHere(r, here) && !hasToGo(r) && r.state !== 'other' && typeof r.name === 'string' && (r.phone === null || typeof r.phone === 'string'))),
    /** keys: what the list of the server has now. */
    listed: (keys: ReadonlySet<string>) => inOne('rw', [added], () => added.where('state').equals('sent').filter(({ key }) => keys.has(key)).delete(), false),

    /** Takes away what is of another device, and says how many of them the server never got. Not when nobody can read whose browser this is. longest: how long one that was sent stays. */
    async tidy(longest: number) {
      const some = await inOne('r', [added], () => added.count(), false)
      if (!some || isFailed(some)) return
      const gone = await inOne('r', all, async () => {
        const is = await whose()
        // Also when a row is damaged.
        if (!is) return added.toCollection().primaryKeys()
        return (await added.toArray()).flatMap((r) => (!isSameHere(r, is) || (r.state === 'sent' && !(Math.abs(Date.now() - (r.sentAt ?? NaN)) <= longest)) ? [r.key] : []))
      }, false)
      if (isFailed(gone) || !gone.length) return
      const lost = await inOne('rw', [added], async () => {
        const [there, sent] = [await added.where('key').anyOf(gone).primaryKeys(), new Set(await added.where('state').equals('sent').primaryKeys())]
        await added.bulkDelete(there)
        return there.filter((key) => !sent.has(key)).length
      }, false)
      if (lost && !isFailed(lost)) try { localStorage.setItem(lostCustomers, `${lost + (Number(localStorage.getItem(lostCustomers)) || 0)}`); dispatchEvent(new Event(lostCustomers)) } catch { /* Then nobody is told. */ }
    },

    async toSend() {
      return inOne('r', all, async () => {
        const is = await whose()
        // Since the sign-in screen came nobody knows of which server this browser is, until the next set.
        if (!is || is.isOut || hasToGo(is)) return []
        return (await added.where('state').equals('waiting').toArray()).flatMap((r) => { const text = isSameHere(r, is) && textOf(r); return text ? [{ id: r.key, text }] : [] })
      })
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

    stuck: (maySee: boolean) => inOne('r', all, async (): Promise<StuckCustomers> => {
      const its = await stuckHere()
      return { n: its.length, ...(maySee && { customers: its.map(({ key, name, typed, state }) => ({ key, name: `${name}`, phone: typed ?? '', mayFix: state === 'refused' })) }) }
    }),
    /** How many go when this browser leaves the shop account now. */
    unsent: () => inOne('r', all, async () => { const is = await whose(); return is ? (await added.toArray()).filter((r) => isSameHere(r, is) && r.state !== 'sent').length : 0 }),
    /** It goes again, with the same key, as bills may have that. */
    async fix(key: string, name: string, phone: string): Promise<{ wrong: WrongCustomer } | Failed | null> {
      const its = cleanCustomer(name, phone)
      if ('wrong' in its) return its
      const done = await inOne('rw', [added], () => added.where('key').equals(key).filter((r) => r.state === 'refused').modify({ ...its, state: 'waiting' }))
      return isFailed(done) ? done : null
    },
    /** Only because somebody pressed. */
    drop: (key: string) => inOne('rw', [added], () => added.where('key').equals(key).filter(isStuck).delete()),
  } satisfies Events<One> & Record<string, unknown>
  return store
}

export const ofCustomers = { url: getAddCustomersFromTillUrl(), lock: 'pharmaflow-send-customers', of: newCustomerStore }
