import { inOrder, isBill, readNumber, type KeptBill } from './bill'
import { isSameHere, type Here } from './origin'
import type { Store } from './store'

// The receipts of the bills that are still on this device (test/scenarios/BIL-02.md): which one is the last, whether one may have gone out before,
// and on what paper.

/** unread: it is there and nobody can read it, or the store does not answer. */
export type Found = { is: 'found'; bill: KeptBill } | { is: 'none' } | { is: 'unread' }
const byNumber = '[shopId+deviceId+no]'
/** The last one first. Whoever gets another series gets a later one, and within one the numbers go up. */
const lastFirst = (a: string, b: string) => inOrder(seriesOf(b), seriesOf(a)) || (a < b ? 1 : -1)
const seriesOf = (no: string) => ({ series: readNumber(no)?.series ?? '', seq: 0 })

export function receiptStore({ db, inOne }: Store) {
  const bills = db.table<KeptBill, string>('bills')
  return {
    /** The bill that this device sold last. One that cannot be read is not passed over: the one before it would look like the last. */
    last: async (who: Here): Promise<Found> => {
      const found = await inOne('r', [bills], async (): Promise<Found> => {
        // Only the numbers of all of them, as there may be thousands of bills.
        const keys = (await bills.where(byNumber).between([who.shopId, who.deviceId], [who.shopId, who.deviceId, []]).keys()) as unknown as [number, number, string][]
        for (const no of keys.map(([, , each]) => each).toSorted(lastFirst)) {
          const bill = await bills.where(byNumber).equals([who.shopId, who.deviceId, no]).first()
          if (!isBill(bill)) return { is: 'unread' }
          if (isSameHere(bill, who)) return { is: 'found', bill }
        }
        return { is: 'none' }
      })
      return found.is === 'failed' ? { is: 'unread' } : found
    },
    /** As it is kept now, with whether a receipt may have gone out. */
    find: async (id: string): Promise<Found> => {
      const found = await inOne('r', [bills], async () => { const bill = await bills.get(id); return { is: 'found' as const, bill } })
      return found.is === 'found' && isBill(found.bill) ? { is: 'found', bill: found.bill } : { is: 'unread' }
    },
    /** Before anything is printed: whether this is the first receipt of the bill. It is kept that there was one, and what nobody can keep or tell is no first one. */
    isFirst: async (id: string) => {
      const said = await inOne('rw', [bills], async () => {
        const bill = await bills.get(id)
        const isFirst = isBill(bill) && bill.hasReceipt === undefined
        if (isFirst) await bills.update(id, { hasReceipt: true })
        return { is: 'said' as const, isFirst }
      })
      return said.is === 'said' && said.isFirst
    },
  }
}

export const papers = ['80', '58', 'a4'] as const
export type PaperSize = (typeof papers)[number]
const place = 'pharmaflow-receipt-paper'
/** Of this device, as each has its own printer. */
export function keptPaper(): PaperSize {
  try { const kept = localStorage.getItem(place); return papers.find((each) => each === kept) ?? '80' } catch { return '80' }
}
export function keepPaper(size: PaperSize) {
  try { localStorage.setItem(place, size) } catch { /* Then somebody chooses it again the next time. */ }
}
