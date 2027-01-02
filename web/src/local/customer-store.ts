import type { CustomerInList, CustomerInSet } from '@/api/api.gen.schemas'
import { plainText } from '@/ui/answers'
import { hasToGo } from './forget'
import { newKey } from './new-key'
import { cleanCustomer, newCustomerStore, type WrongCustomer } from './new-customer'
import { isSameHere, originOf, originTables, type Here } from './origin'
import { isEnough, isPhone, isTooLong, numbersOf } from './phone'
import { fields, id, is, list, NotRight, orNull, text } from './read'
import { timed } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import type { Failed, Store } from './store'

// Keeps who was in this shop lately, to find them without the server: all of them or nobody (test/scenarios/CUS-02.md, from S24 on). It asks no server. Only who they are:
// what is not named here is never kept, and nothing about health may be (docs/design/06 section 2).

const all = fields<{ shopId: number; deviceId: number; version: string; serverTime: number; customers: CustomerInSet[] | null }>({
  shopId: id, deviceId: id, version: text, serverTime: is<number>(Number.isFinite),
  customers: orNull(list(fields<CustomerInSet>({ key: text, name: text, phone: orNull(is<string>((x) => typeof x === 'string' && /^\d{9,15}$/.test(x))) }))),
})

/** Apart from the customers, as it changes each time that the server says that they are the same. mark: another one each time that something is kept. asOf: by the clock of the server.
 *  got, seen: when the server last said so, and the latest time since, both by the clock of this device: how long it is alone is counted by one clock. */
interface HeadRow extends Here { key: 'head'; mark: number; version: string; asOf: number; got: number; seen: number }
interface ListRow extends Here { key: 'list'; version: string; customers: CustomerInSet[] }

/** So long a device that hears nothing of the server may show them. Whoever takes it away cannot go on with them. */
export const keptFor = 30 * 86_400_000
/** As far as a clock is put right without anybody noticing. */
const slack = 5 * 60_000
/** So often it is kept how late it is. A page that is open knows it better (latest). */
const noteEvery = 5 * 60_000
/** At least between two times that a device asks for them, when it has some: the server looks through the bills of a year each time. */
export const spacing = 15 * 60_000
/** The latest time that this page saw, since the customers with this mark came. */
let latest = { mark: 0, at: 0 }
/** Also when what is kept is no time. */
function isOver({ mark, got, seen }: HeadRow, now: number) {
  const until = Math.max(seen, latest.mark === mark ? latest.at : 0)
  if (!(now - got < keptFor && now >= until - slack)) return true
  latest = { mark, at: Math.max(until, now) }
  return false
}
const isWhole = (head: HeadRow, its: ListRow | undefined): its is ListRow => its?.version === head.version && Array.isArray(its.customers)

/** As on the list of the server (find in internal/modules/customer/customer.go). */
const most = 20
/** As customer.name_key in the database: as the eye reads it, without spaces and case. */
const keyOf = (name: string) => name.normalize('NFKC').toLowerCase().replaceAll(' ', '')

/** mark unread: something is here and cannot be read, so that what comes takes its place. */
export interface AskedCustomers { mark: number | null | 'unread'; version: string | null }
/** As SavedDrugs (drug-store.ts). */
export type SavedCustomers = { is: 'saved' } | { is: 'refused'; because: 'unclear' | 'other_till' } | { is: 'refused'; because: 'wrong'; where: string } | Failed
export type FoundCustomer = CustomerInList
/** searched: asOf is when the server last said that these are the customers, by its clock. Nobody in it: not on this device, and another shop may have a file. no_list: nothing was
 *  searched, so nobody knows, but of who was added on this device. not_come: there are none yet, or not any more (keptFor). unread: they cannot be read. not_enough: as the server refuses it. no_right: say nothing of anybody. */
export type CustomersHere = { is: 'searched'; customers: CustomerInList[]; isMore: boolean; asOf: number } | { is: 'no_list'; because: 'not_come' | 'unread'; added?: CustomerInList[] } | { is: 'not_enough' | 'no_right' }
/** same_phone: nothing is kept yet. Somebody has to say that it is another person, as in a family. */
export type AddedCustomer = { is: 'saved'; key: string } | { is: 'same_phone'; customers: CustomerInList[]; isMore: boolean } | { is: 'wrong'; wrong: WrongCustomer } | { is: 'no_right' } | { is: 'refused'; because: 'other_till' } | Failed

const refused = <Why extends string>(because: Why) => ({ is: 'refused' as const, because })

const inShort = (some: readonly CustomerInSet[]): CustomerInList[] => some.toSorted((a, b) => a.name.localeCompare(b.name, 'th')).slice(0, most).map(({ key, name, phone }) => ({ key, name, phoneEnd: phone?.slice(-4) ?? null }))

export function customerStore(store: Store) {
  const { db, inOne } = store
  const added = newCustomerStore(store)
  const [rows, customers, origin] = [db.table<TillRow, string>('sale'), db.table<HeadRow | ListRow, string>('customers'), originTables(db)]
  const both = async () => (await customers.bulkGet(['head', 'list'])) as [HeadRow | undefined, ListRow | undefined]

  // Whatever waits for the customers never holds what the page sells with meanwhile (POS-04/S24), so the two are read one after the other.

  /** Takes them away once they are too old, of another device or not to be read, whatever page is shown. It never reads the list. Failed: they may still be here. */
  async function tidyList(): Promise<Failed | null> {
    const look = async () => {
      const kept = await inOne('r', [customers], async () => ({ is: 'read' as const, count: await customers.count(), head: (await customers.get('head')) as HeadRow | undefined }), false)
      if (kept.is === 'failed') return kept
      const here = await inOne('r', [rows, origin.server], async () => ({ is: 'read' as const, till: await rows.get('till'), from: await originOf(origin) }), false)
      if (here.is === 'failed') return here
      const [{ count, head }, { till, from }] = [kept, here]
      return { is: 'looked' as const, count, mark: head?.mark, head: till && head && isSameHere(head, { shopId: till.shopId, deviceId: till.deviceId, installation: from?.installation, deviceAddedAt: from?.deviceAddedAt }) ? head : null }
    }
    let its = await look()
    if (its.is === 'failed' && its.because === 'storage') its = await look()
    if (its.is === 'failed' && its.because !== 'storage') return its
    const [now, head] = [Date.now(), its.is === 'failed' ? null : its.head]
    if (its.is === 'looked' && !its.count) return null
    const isGone = !head || isOver(head, now)
    if (!isGone && now - head.seen < noteEvery) return null
    const done = await inOne('rw', [customers], async () => {
      // Others may have come since it looked.
      if (its.is === 'looked' && ((await customers.get('head')) as HeadRow | undefined)?.mark !== its.mark) return null
      await (isGone ? customers.clear() : db.table<HeadRow, string>('customers').update('head', { seen: now }))
      return null
    }, false)
    return isGone ? done : null
  }

  /** set: what is sold from now. rights: of whoever is at this device now. */
  async function find(set: Here, rights: readonly string[], typed: string): Promise<CustomersHere> {
    if (!rights.includes('view-customers')) return { is: 'no_right' }
    if (!isEnough(typed) || isTooLong(typed)) return { is: 'not_enough' }
    await tidyList()
    const { ending, whole } = numbersOf(typed)
    const words = plainText(typed).split(' ').map(keyOf)
    const isIt = ({ name, phone }: CustomerInSet) => {
      if (!isPhone(typed)) { const key = keyOf(name); return words.every((word) => key.includes(word)) }
      return phone !== null && (ending === null ? whole.includes(phone) : phone.endsWith(ending))
    }
    const own = await added.of(set)
    const mine = 'is' in own ? [] : own.filter(isIt)
    const noList = (because: 'not_come' | 'unread'): CustomersHere => ({ is: 'no_list', because, ...(mine.length && { added: inShort(mine) }) })
    const kept = await inOne('r', [customers], async () => ({ is: 'read' as const, both: await both() }), false)
    const sells = await inOne('r', [rows], async () => ({ is: 'read' as const, till: await rows.get('till') }), false)
    if (kept.is === 'failed' || sells.is === 'failed') return noList('unread')
    const [head, its] = kept.both
    // What could not be cleared is still there.
    if (!head || !isSame(sells.till, set) || !isSameHere(head, set) || hasToGo(head) || isOver(head, Date.now())) return noList('not_come')
    if (!isWhole(head, its)) return noList('unread')
    const listed = new Set(its.customers.map(({ key }) => key))
    const found = [...its.customers.filter(isIt), ...mine.filter(({ key }) => !listed.has(key))]
    if (!found.length && 'is' in own) return noList('unread')
    return { is: 'searched', customers: inShort(found), isMore: found.length > most, asOf: head.asOf }
  }

  return {
    find,
    /** The list, and then what was added here. */
    async tidy() { const its = await tidyList(); await added.tidy(keptFor); return its },

    /** Adds one on this device, the same with and without the server, which gets it later. set, rights: as of find. by, at: who adds it, and when. isSure: it is another person than those with this phone. */
    async add(set: Here, rights: readonly string[], { name, phone, by, at, isSure = false }: { name: string; phone: string; by: number | null; at: number; isSure?: boolean }): Promise<AddedCustomer> {
      if (!rights.includes('view-customers')) return { is: 'no_right' }
      const its = cleanCustomer(name, phone)
      if ('wrong' in its) return { is: 'wrong', wrong: its.wrong }
      if (its.typed && !isSure) {
        const there = await find(set, rights, its.typed)
        const same = there.is === 'searched' ? there.customers : there.is === 'no_list' ? (there.added ?? []) : []
        if (same.length) return { is: 'same_phone', customers: same, isMore: there.is === 'searched' && there.isMore }
      }
      const key = newKey()
      const kept = await added.keep({ ...its, key, by, at }, set)
      return kept.is === 'saved' ? { is: 'saved', key } : kept
    },

    /** Before the server is asked. Null: nothing is due. */
    async asking(): Promise<AskedCustomers | Failed | null> {
      const kept = await inOne('r', [customers], async () => ({ is: 'read' as const, both: await both() }), false)
      if (kept.is === 'failed') return kept.because === 'storage' ? { mark: 'unread', version: null } : kept
      const [[head, its], now] = [kept.both, Date.now()]
      if (!head || !isWhole(head, its) || isOver(head, now)) return { mark: head?.mark ?? null, version: null }
      return now - head.got < spacing ? null : { mark: head.mark, version: head.version }
    },

    /** sent: what the server answered, as it came. */
    async take(sent: unknown, asked: AskedCustomers): Promise<SavedCustomers> {
      let its: ReturnType<typeof all>
      try { its = all(timed(sent)) } catch (e) { if (e instanceof NotRight) return { ...refused('wrong'), where: e.where }; throw e }
      const { shopId, deviceId, version, serverTime, customers: found } = its
      if (!found && version !== asked.version) return { ...refused('wrong'), where: '.version' }
      const saved = await inOne('rw', [rows, customers, origin.server], async (): Promise<SavedCustomers> => {
        if (!isSame(await rows.get('till'), its)) return refused('other_till')
        if (asked.mark !== 'unread' && (((await customers.get('head')) as HeadRow | undefined)?.mark ?? null) !== asked.mark) return refused('unclear')
        const [from, now] = [await originOf(origin), Date.now()]
        const here = { shopId, deviceId, installation: from?.installation, deviceAddedAt: from?.deviceAddedAt }
        if (found) await customers.clear()
        if (found) await customers.put({ ...here, key: 'list', version, customers: found })
        await customers.put({ ...here, key: 'head', mark: Math.random(), version, asOf: serverTime, got: now, seen: now })
        return { is: 'saved' }
      })
      if (found && saved.is === 'saved') await added.listed(new Set(found.map(({ key }) => key)))
      return saved
    },
  }
}
