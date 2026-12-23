import Dexie, { type Table } from 'dexie'

export type Product = { id: number; code: string; name: string; generic: string; strength: string; unit: string; price: number; indication: string; usage: string; warning: string; needsRx?: boolean }
export type Staff = { id: number; name: string; salt: string; hint: number }
export type Lot = { id: number; productId: number; lotNo: string; exp: string; qty: number }
export type Line = { productId: number; lotId: number; qty: number; price: number }
export type Bill = {
  id: string; billNo: string; total: number; pay: 'cash' | 'transfer'; soldAt: string; lines: Line[]
  status: 'pending' | 'acked' | 'failed'
  epoch?: string // the server database that confirmed it
  error?: string
  approval?: { staffId: number; sealed: string }
}
export type Device = { deviceId: string; code: string; helperPort: number; helperToken: string }

declare const __PF_NEXT__: boolean
class ShopDB extends Dexie {
  kv!: Table<{ k: string; v: any }, string>
  products!: Table<Product, number>
  lots!: Table<Lot, number>
  bills!: Table<Bill, string>
  constructor() {
    super('pharmaflow-spike')
    this.version(1).stores({ kv: 'k', products: 'id', lots: 'id,productId', bills: 'id,&billNo,status,soldAt' })
    // The next version changes the stored bills, as a real update may. Only for test/update.mjs.
    if (__PF_NEXT__) this.version(2).stores({ bills: 'id,&billNo,status,soldAt,[status+soldAt]' }).upgrade((tx) => tx.table('bills').toCollection().modify({ note: '' }))
  }
}
export const db = new ShopDB()
export const getKV = async <T>(k: string) => (await db.kv.get(k))?.v as T | undefined

export class SellError extends Error {}

/** Bill number, local stock and the queue entry are written together: all of them or none. */
export async function sell(cart: Map<number, number>, pay: Bill['pay'], approve?: (b: Bill) => Promise<Bill['approval']>): Promise<Bill> {
  return db.transaction('rw', db.kv, db.products, db.lots, db.bills, async () => {
    const dev = await getKV<Device>('device')
    if (!dev) throw new SellError('เครื่องนี้ยังไม่ได้ลงทะเบียน ต้องต่อเซิร์ฟเวอร์ครั้งแรกก่อน')
    const lines: Line[] = [], rx = new Set<number>()
    for (const [productId, want] of cart) {
      const p = (await db.products.get(productId))!
      if (p.needsRx) rx.add(productId)
      let need = want
      const lots = (await db.lots.where({ productId }).toArray()).sort((a, b) => a.exp.localeCompare(b.exp)) // earliest expiry first
      for (const l of lots) {
        const n = Math.min(need, l.qty)
        if (n <= 0) continue
        lines.push({ productId, lotId: l.id, qty: n, price: p.price })
        await db.lots.update(l.id, { qty: l.qty - n })
        need -= n
      }
      if (need > 0) throw new SellError(`${p.name} เหลือไม่พอ`)
    }
    if (!lines.length) throw new SellError('ยังไม่มีสินค้า')
    const seq = ((await getKV<number>('seq')) ?? 0) + 1
    await db.kv.put({ k: 'seq', v: seq })
    const bill: Bill = {
      id: crypto.randomUUID(), billNo: `${dev.code}-${String(seq).padStart(6, '0')}`, pay, lines,
      total: lines.reduce((s, l) => s + l.qty * l.price, 0), soldAt: new Date().toISOString(), status: 'pending',
    }
    if ([...cart.keys()].some((id) => rx.has(id))) {
      if (!approve) throw new SellError('ต้องมีเภสัชกรอนุมัติ')
      bill.approval = await Dexie.waitFor(approve(bill))
    }
    await db.bills.add(bill)
    return bill
  })
}
