import type { SaleSet, Till } from './sale-data'
import { contentOf, isBill, laterOf, lotsOf, nextNumber, numberOf, readNumber, soldFrom, type AroundSale, type KeptBill, type LastNumber } from './bill'
import { isWhole } from './cart'
import type { CheckedCart } from './cart-check'
import { isTime } from './clock'
import { isSame, type TillRow } from './sale-store'
import type { Failed, Store } from './store'

// Finishes a sale on this device, without the server (test/scenarios/OFF-01.md, from S90 on). Sending is in issue 358. Nothing here
// goes into a log: it says what somebody bought.

/** may_not_pay: the cart was not ready. number_unknown: ask the server for the last one first (learn). lots_changed: another bill or a
 *  new set was first, so check the cart again. unreadable: it was finished before, and what was kept of it is damaged. */
type Because = 'may_not_pay' | 'money_short' | 'bill_wrong' | 'lots_changed' | 'number_unknown' | 'other_till' | 'unreadable'
/** Only sold is a sale: with anything else take no money, print nothing and keep the cart. isAgain: this event was finished before, and
 *  bill is the one from then, whatever the cart has now. */
export type Sold = { is: 'sold'; bill: KeptBill; isAgain: boolean } | { is: 'refused'; because: Because } | Failed
/** set and around: what the page sold from, and what checked was made with. tendered: what the buyer gave, in satang. */
export interface Sale { set: Pick<SaleSet, 'shopId' | 'deviceId' | 'shop'>; around: AroundSale; checked: CheckedCart; tendered: number }

const longest = 30 * 86_400_000
const isEvent = (id: string) => /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const refused = <Why extends string>(because: Why) => ({ is: 'refused' as const, because })

export function billStore({ db, inOne }: Store) {
  const [rows, lots, bills] = [db.table<TillRow, string>('sale'), db.table<SaleSet['lots'][number], number>('lots'), db.table<KeptBill, string>('bills')]

  return {
    /** The number, the bill and what it takes of the lots, or nothing. */
    sell: ({ set, around, checked, tendered }: Sale) => inOne('rw', [rows, lots, bills], async (): Promise<Sold> => {
      const { id } = checked.bill
      // Before all else: what it took may be why the cart is not ready any more.
      const before = await bills.get(id)
      if (before) return !isBill(before) ? refused('unreadable') : isSame(before, set) ? { is: 'sold', bill: before, isAgain: true } : refused('other_till')
      const till = await rows.get('till')
      if (!till || !isSame(till, set)) return refused('other_till')
      if (!till.last) return refused('number_unknown')
      const total = checked.checked.priced?.totalSatang
      if (!checked.mayPay || !isWhole(total, 0)) return refused('may_not_pay')
      if (!isWhole(tendered, total)) return refused('money_short')
      if (!isEvent(id) || !isTime(around.at)) return refused('bill_wrong')

      const its = lotsOf(checked, around)
      const sold = await soldFrom(bills, set.shopId)
      const here = await lots.bulkGet(its?.took.map((t) => t.lotId) ?? [])
      if (!its || its.took.some(({ lotId, quantity }, i) => (here[i]?.sellable ?? 0) - (sold.get(lotId) ?? 0) < quantity)) return refused('lots_changed')

      const last = nextNumber(till.last, around.at)
      const no = numberOf(last)
      const bill: KeptBill = { id, shopId: set.shopId, deviceId: set.deviceId, seq: last.seq, no, state: 'waiting', content: contentOf(checked, around, set.shop, no, tendered, its.picks), took: its.took, sentAt: null }
      await bills.add(bill)
      await rows.put({ ...till, last }) // whoever watches the set hears this, and reads the lots again
      return { is: 'sold', bill, isAgain: false }
    }),

    /** said: the last that the server has of this device. no is null only when it never had one. What was given here since counts too. */
    learn: (who: Till & { code: string }, said: { seq: number; no: string | null }) => inOne('rw', [rows, bills], async (): Promise<{ is: 'known' } | { is: 'refused'; because: 'wrong' | 'other_till' } | Failed> => {
      const its = said.no === null ? { code: who.code, period: '', n: 0 } : readNumber(said.no)
      if (!its || !/^[A-Z]+$/.test(who.code) || its.code !== who.code || !isWhole(said.seq, 0) || (said.no === null && said.seq > 0)) return refused('wrong')
      const till = await rows.get('till')
      if (!till || !isSame(till, who)) return refused('other_till')
      const mine = (await bills.toArray()).flatMap((b): LastNumber[] => {
        const read = isSame(b, who) && isWhole(b.seq, 1) && typeof b.no === 'string' ? readNumber(b.no) : null
        return read?.code === who.code ? [{ ...read, seq: b.seq }] : []
      })
      await rows.put({ ...till, last: [...mine, ...(till.last ? [till.last] : [])].reduce(laterOf, { ...its, seq: said.seq }) })
      return { is: 'known' }
    }),
    /** Whenever somebody signed this browser in, also as the same device: another one may have been it since. Then learn again. */
    signedIn: () => inOne('rw', [rows], async () => { await rows.where('key').equals('till').modify((till) => { delete till.last }) }),

    /** Of this till, in their order. unreadable: the ids of those that nobody can read, of any till. They stay. */
    list: (who: Till) => inOne('r', [bills], async () => {
      const all: unknown[] = await bills.toArray()
      const unreadable = all.flatMap((b) => (isBill(b) ? [] : [(b as { id: string }).id]))
      return { bills: all.filter(isBill).filter((b) => isSame(b, who)).toSorted((a, b) => a.seq - b.seq), unreadable }
    }),

    /** sent: the server has it. waiting: it has to be sent again, as after the server was restored. Bills that were sent more than 30 days
     *  before at go now, and no others ever do. */
    mark: (id: string, state: 'waiting' | 'sent' | 'stuck', at: number) => inOne('rw', [bills], async () => {
      await bills.where('id').equals(id).modify((bill) => {
        if (state !== 'sent' || bill.state !== 'settled') Object.assign(bill, { state, sentAt: state === 'sent' ? at : null })
      })
      await bills.where('state').equals('settled').filter(({ sentAt }) => isWhole(sentAt, 0) && at - sentAt > longest).delete()
    }),
  }
}
