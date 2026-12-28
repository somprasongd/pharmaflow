import type { KeptBill } from '@/local/bill'
import { isWhole } from '@/local/cart'
import { formatDateTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { UNKNOWN } from '@/ui/unknown'
import { moneyOf, waysOf } from './pay-words'

// What a receipt says (test/scenarios/BIL-02.md), all of it as the bill has it. Each field is named here, so that nothing else in a bill gets on
// paper by itself: who confirmed the money, the reference of a bank, the tax number and why a gate was passed stay out.

/** price: of one unit. Null: the amount is not of so many whole satang each. */
export interface ReceiptLine { name: string; qty: string; price: string | null; amount: string }
export interface Receipt {
  shop: string; about: string[]
  facts: [name: string, value: string][]
  lines: ReceiptLine[]
  /** isMain: what the buyer looks for. */
  sums: { name: string; value: string; isMain?: true }[]
}
/** Why there is no receipt. vat: of a shop that is registered for VAT, or nobody knows whether it is: that needs a tax invoice (BIL-06). sums: what is kept does not add up. */
export type NoReceipt = 'vat' | 'sums'

/** What is kept on a device may be anything. */
const amount = (x: unknown) => (isWhole(x, 0) ? x : null)
const words = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null)
const baht = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))
const less = (satang: number | null) => (satang === null ? UNKNOWN : `-${bahtOf(satang)}`)
/** null as soon as one is not known. */
const sum = (all: readonly (number | null)[]) => all.reduce<number | null>((n, each) => (n === null || each === null ? null : n + each), 0)

export function receiptOf(bill: KeptBill, staffName: (id: number) => string | null): Receipt | NoReceipt {
  const { shop, lines, total, soldAt, seller } = bill.content as Partial<KeptBill['content']> & Pick<KeptBill['content'], 'lines' | 'total'>
  if (shop?.vatRegistered !== false) return 'vat'
  const [{ others, hasCash, rounding }, given] = [waysOf(bill), moneyOf(bill)]
  const [tendered, change] = [amount(given.tendered), amount(given.change)]
  const goods = sum(lines.map((l) => amount(l.total)))
  // No discount is null too, so only something that is no amount is not known.
  const off = sum(lines.map((l) => ((l.discount ?? null) === null ? 0 : amount(l.discount))))
  const inCash = !hasCash ? 0 : tendered === null || change === null ? null : amount(tendered - change)
  const paid = sum([...others.map((each) => each.amount), inCash])
  const due = rounding === null ? null : total + rounding
  if ((goods !== null && off !== null && goods - off !== total) || (paid !== null && due !== null && paid !== due)) return 'sums'
  const about: [name: string, value: unknown][] = [['', shop.addressShort], ['โทร ', shop.phone], ['ใบอนุญาตเลขที่ ', shop.licenseNo]]
  return {
    shop: words(shop.name) ?? `ชื่อร้าน${UNKNOWN}`,
    about: about.flatMap(([name, value]) => { const its = words(value); return its ? [name + its] : [] }),
    facts: [['เลขที่', bill.no], ['วันที่', formatDateTime(words(soldAt))], ['ผู้ขาย', isWhole(seller, 1) ? words(staffName(seller)) ?? `คนเลข ${seller} ชื่อ${UNKNOWN}` : UNKNOWN]],
    lines: lines.map((l) => {
      const [its, qty] = [amount(l.total), isWhole(l.qty, 1) ? l.qty : null]
      return {
        name: words(l.name) ?? `ชื่อสินค้า${UNKNOWN}`, qty: `${qty?.toLocaleString('en-US') ?? `จำนวน${UNKNOWN}`} ${words(l.unitName) ?? `หน่วย${UNKNOWN}`}`,
        price: its === null || qty === null ? UNKNOWN : its % qty ? null : bahtOf(its / qty), amount: baht(its),
      }
    }),
    sums: [
      ...(off === 0 ? [] : [{ name: 'รวมรายการ', value: baht(goods) }, { name: 'ส่วนลด', value: less(off) }]),
      { name: 'ยอดรวม', value: bahtOf(total), isMain: true },
      ...(rounding === 0 ? [] : [{ name: 'ปัดเศษ', value: less(rounding && -rounding) }, { name: 'ยอดที่ชำระ', value: baht(due) }]),
      ...others.map((each) => ({ name: each.channel, value: baht(each.amount) })),
      ...(hasCash ? [{ name: 'เงินสด', value: baht(inCash) }, { name: 'รับมา', value: baht(tendered) }, { name: 'เงินทอน', value: baht(change) }] : []),
    ],
  }
}
