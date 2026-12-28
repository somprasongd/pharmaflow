// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { receiptOf, type Receipt } from './receipt-words'

// What is on a receipt. Every name, price and number is made up.
const line = (more: object = {}) => ({ product: 1, unit: 1, factor: 1, from: 'retail', override: null, overrideBy: null, picked: [], onBox: null, name: 'ของสมมติ', unitName: 'ชิ้น', qty: 1, total: 1000, normal: 1000, discount: null, ...more })
const pay = (method: string, channel: string, amount: number | null, more: object = {}) => ({ method, channel, amount, reference: null, confirmedBy: 7, tendered: null, change: null, ...more })
const cash = (amount: number, tendered: number | null = amount, change = (tendered ?? 0) - amount) => pay('cash', 'เงินสด', amount, { confirmedBy: null, tendered, change })
const shop = { name: 'ร้านสมมติ', legalName: 'นิติบุคคลสมมติ', addressShort: 'ที่อยู่สมมติ', taxAddress: null, phone: null, licenseNo: null, taxId: null, taxBranch: null, vatRegistered: false, vatRate: null }
const sold = { no: 'RX-2569-12-A-000001', soldAt: '2026-12-01T10:15:00+07:00', seller: 1, rulesVersion: 4, shop, discount: null, total: 1000, rounding: 0, payments: [cash(1000)], lines: [line()] }
const bill = (more: object = {}) => ({ no: sold.no, content: { ...sold, ...more } }) as unknown as KeptBill
const read = (more: object = {}, name: string | null = 'คนขายสมมติ') => receiptOf(bill(more), () => name) as Receipt
const sums = (more: object) => read(more).sums.map(({ name, value }) => `${name} ${value}`)

test('BIL-02/S8 the shop is as the bill has it, an empty field has no heading, and the time is Thai', () => {
  const { shop: name, about, facts } = read({ soldAt: '2026-12-31T17:30:00Z', shop: { ...shop, phone: '000-000', licenseNo: 'สมมติ 1/2569' } })
  expect([name, about]).toEqual(['ร้านสมมติ', ['ที่อยู่สมมติ', 'โทร 000-000', 'ใบอนุญาตเลขที่ สมมติ 1/2569']])
  expect(facts).toEqual([['เลขที่', 'RX-2569-12-A-000001'], ['วันที่', expect.stringMatching(/^1 ม\.ค\. 2570.*00:30/)], ['ผู้ขาย', 'คนขายสมมติ']])
  expect(read({ shop: { ...shop, addressShort: ' ', phone: null, licenseNo: null } }).about).toEqual([])
})

test('BIL-02/S9 the lines less the discount are the total, and with what was rounded off that is what was paid', () => {
  const lines = [line({ qty: 2, total: 2000, discount: 90 }), line({ qty: 3, total: 10_000, discount: 10 })]
  const its = { lines, total: 11_900, rounding: -50, payments: [pay('transfer', 'ธนาคารสมมติ', 1850), cash(10_000, 50_000)] }
  expect(read(its).lines).toEqual([{ name: 'ของสมมติ', qty: '2 ชิ้น', price: '10.00', amount: '20.00' }, { name: 'ของสมมติ', qty: '3 ชิ้น', price: null, amount: '100.00' }])
  expect(sums(its)).toEqual(['รวมรายการ 120.00', 'ส่วนลด -1.00', 'ยอดรวม 119.00', 'ปัดเศษ -0.50', 'ยอดที่ชำระ 118.50', 'ธนาคารสมมติ 18.50', 'เงินสด 100.00', 'รับมา 500.00', 'เงินทอน 400.00'])
  expect(sums({ lines: [line()], total: 1000, payments: [pay('card', 'บัตรสมมติ', 1000)] })).toEqual(['ยอดรวม 10.00', 'บัตรสมมติ 10.00'])
  // As this device kept it before there were other ways to pay.
  expect(sums({ lines: [line()], total: 1000, payments: undefined, rounding: undefined, cash: { amount: 1000, tendered: 2000, change: 1000 } })).toEqual(['ยอดรวม 10.00', 'เงินสด 10.00', 'รับมา 20.00', 'เงินทอน 10.00'])
})

test('BIL-02/S10 there is no receipt of what does not add up', () => {
  for (const its of [{ total: 1001 }, { payments: [cash(999)] }, { rounding: -1 }, { lines: [line({ discount: 1 })] }]) expect(read({ lines: [line()], total: 1000, payments: [cash(1000)], ...its })).toBe('sums')
})

test('BIL-02/S11 what nobody knows is said to be unknown, and is never 0', () => {
  const its = read({ soldAt: 'no time', lines: [line({ total: null, name: '', unitName: null, qty: 0 }), line({ discount: 'x' })], total: 1000, rounding: undefined, payments: [pay('card', '', null), { method: 'cash' }] }, null)
  expect([...its.facts.slice(1), ...its.sums.map(({ name, value }) => [name, value])]).toEqual([
    ['วันที่', 'ไม่ทราบ'], ['ผู้ขาย', 'คนเลข 1 ชื่อไม่ทราบ'], ['รวมรายการ', 'ไม่ทราบ'], ['ส่วนลด', 'ไม่ทราบ'], ['ยอดรวม', '10.00'], ['ปัดเศษ', 'ไม่ทราบ'], ['ยอดที่ชำระ', 'ไม่ทราบ'],
    ['ช่องทางไม่ทราบ', 'ไม่ทราบ'], ['เงินสด', 'ไม่ทราบ'], ['รับมา', 'ไม่ทราบ'], ['เงินทอน', 'ไม่ทราบ'],
  ])
  expect(its.lines[0]).toEqual({ name: 'ชื่อสินค้าไม่ทราบ', qty: 'จำนวนไม่ทราบ หน่วยไม่ทราบ', price: 'ไม่ทราบ', amount: 'ไม่ทราบ' })
  expect([read({ seller: null }).facts[2], read({ shop: { ...shop, name: null } }).shop]).toEqual([['ผู้ขาย', 'ไม่ทราบ'], 'ชื่อร้านไม่ทราบ'])
})

test('BIL-02/S12 nothing else that a bill has comes on a receipt', () => {
  const hidden = { taxId: 'hidden-tax', taxBranch: 'hidden-branch', taxAddress: 'hidden-address', legalName: 'hidden-legal' }
  const its = read({ shop: { ...shop, ...hidden }, answers: 'hidden-answers', reason: 'hidden-reason', lines: [line({ cost: 'hidden-cost', overrideBy: 98_765 })], total: 1000, payments: [pay('transfer', 'ธนาคารสมมติ', 1000, { reference: 'hidden-reference', confirmedBy: 98_765 })] })
  expect(JSON.stringify(its)).not.toMatch(/hidden|98.?765|กำกับ/)
})

test('BIL-02/S13 there is none for a shop that is registered for VAT, or when the bill does not say', () => {
  for (const vatRegistered of [true, null, undefined, 'false']) expect(read({ shop: { ...shop, vatRegistered } })).toBe('vat')
  expect(read({ shop: undefined })).toBe('vat')
})
