// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IDBFactory } from 'fake-indexeddb'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { BillDetails, BillLine, BillReturnable, BillReturnRequest, BillReturns } from '@/api/api.gen.schemas'
import file from '../../../test/cases/return-cash.json'
import { BillsPage } from '@/features/bills/bills-page'
import { asPaid, comesTo, inCoins, qtyIn, qtyWords, stuckOf } from '@/features/bills/return-money'
import { newKey } from '@/local/new-key'
import { returnStore } from '@/local/return-store'
import { saleStore, type Asked } from '@/local/sale-store'
import { seriesStore, type AskedSeries } from '@/local/series-store'
import type { ShiftRow } from '@/local/shift'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { price, setOf, thing } from '@/samples/sale'
import { choose, click, mount, pass, press, scan, settled, until } from '@/ui/testing'

// Goods of a bill come back on the page of bills, with the store of the program and a server that is made up, as is every name and number.
const till = { shopId: 1, deviceId: 1 }
const noon = Date.parse('2026-12-01T10:15:00+07:00')
type Lot = BillReturnable['lots'][number]
const lot = (lotId: number, soldQty: number, more: Partial<Lot> = {}): Lot => ({ lotId, lotNo: `L-${lotId}`, expiresOn: '2099-12-31', isExpired: false, soldQty, returnedQty: 0, leftQty: soldQty, ...more })
const never = (soldQty: number) => lot(0, soldQty, { lotNo: null, expiresOn: null })
const over = (qty: number) => ({ ...never(qty), isExpired: true, expiresOn: '2026-01-31' })
const can = (line: number, qtyBase: number, netSatang: number, lots: Lot[], more: Partial<BillReturnable> = {}): BillReturnable => ({ line, why: null, qtyBase, netSatang, lacksQty: 0, lots, ...more })
const sold = (line: number, qty: number, qtyBase: number, more: Partial<BillLine> = {}): BillLine => ({ line, name: `สินค้าสมมติ ${line}`, unitName: 'แผง', qty, qtyBase, setPriceSatang: null, totalSatang: 100, discountSatang: 0, lots: [], ...more })
const pay = (method: string | null, amountSatang: number | null, channel: string | null = null) => ({ method, channel, amountSatang, tenderedSatang: null, changeSatang: null, confirmerId: null, confirmerName: null })
const of = (paidSatang: number, lines: BillReturnable[], more: Partial<BillReturns> = {}): BillReturns => ({ why: null, paidSatang, leftSatang: paidSatang, cashStepSatang: 25, lines, returns: [], ...more })
const before = (amountSatang: number, method: 'cash' | 'transfer' = 'cash', channel: string | null = null): BillReturns['returns'][number] => ({ returnId: 1, no: 'RF-สมมติ-0', at: '2026-12-01T01:00:00Z', staffId: 2, staffName: 'สมมติ สอง', deviceId: 1, deviceName: 'เครื่องสมมติ', isVoid: false, amountSatang, reason: 'เหตุสมมติ', lines: [{ line: 1, lotId: 1, qty: 15, condition: 'unchecked', amountSatang }], payments: [{ method, channel, amountSatang }] })

let details: Pick<BillDetails, 'lines' | 'payments' | 'costs' | 'costParts'>
let back: BillReturns | null
let asked: { key: string; body: BillReturnRequest }[]
/** Null: nothing answers. */
let says: (body: BillReturnRequest) => Response | null
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const refuse = (code: string, more = {}, status = 409) => answer({ code, message: `ข้อความสมมติ ${code}`, ...more }, status)
const recorded = ({ amountSatang }: BillReturnRequest) => answer({ returnId: 9, no: 'RF-สมมติ-9', amountSatang, at: '2026-12-01T03:15:00Z' })
const opened = () => { const its = openStore(); onTestFinished(() => its.db.close()); return its }
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  details = { lines: [sold(1, 1, 10)], payments: [pay('cash', 2000)] }
  ;[back, asked, says] = [of(2000, [can(1, 10, 2000, [lot(1, 10)])]), [], recorded]
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      asked.push({ key: (options.headers as Record<string, string>)['Idempotency-Key']!, body: JSON.parse(options.body as string) as BillReturnRequest })
      const its = says(asked.at(-1)!.body)
      if (!its) throw new TypeError('net')
      return its
    }
    if (path.endsWith('/returns')) return back ? answer(back) : answer({ code: 'busy', message: 'เซิร์ฟเวอร์สมมติว่าไม่ว่าง' }, 503)
    const billId = Number(path.split('/').at(-1))
    return billId ? answer({ bill: { billId, no: `RX-${billId}`, soldAt: '2026-12-01T01:00:00Z', receivedAt: null, sellerId: 2, sellerName: 'สมมติ สอง', deviceName: 'เครื่องสมมติ', totalSatang: 2000 }, roundingSatang: 0, ...details }) : answer({ bills: [] })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  const [sale, series, me] = [saleStore(opened()), seriesStore(opened()), { shopId: 1, code: 'A' }]
  expect(await sale.take({ ...setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500)])], setOf().lots.slice(0, 1)), productCount: 1, lotCount: 1 }, (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  expect(await series.take({ ...till, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const shows = (words: string) => until(async () => { await pass(1); expect(text()).toContain(words) })
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.textContent)
/** The buttons that begin a return. */
const begins = () => buttons().filter((each) => /คืนสินค้า|ยกเลิก/.test(each))
const button = (name: string) => { const its = [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name)); if (!its) throw new Error(`no ${name} in ${text()}`); return its }
const push = async (name: string) => { await pass(700); await click(button(name)) }
const field = (name: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(name)); if (!its) throw new Error(`no ${name} in ${text()}`); return document.getElementById(its.htmlFor) as HTMLInputElement }
const radios = () => [...document.querySelectorAll<HTMLElement>('[role=radio]')].map((each) => `${each.textContent}${each.getAttribute('aria-checked') === 'true' ? '*' : ''}`)
const radio = async (name: string) => click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!)

function Page({ mayRefund, at }: { mayRefund: boolean; at: string }) {
  const [search, setSearch] = useState(at)
  return <BillsPage title="บิล" search={search} onSearch={setSearch} seesCosts={false} mayRefund={mayRefund} giver={{ staffId: 1, shopId: 1, now: () => noon }} mayManage={false} onQueue={() => {}} />
}
async function open({ mayRefund = true, at = '?bill=5' } = {}) {
  const show = await mount(<QueryClientProvider client={new QueryClient()}><Page mayRefund={mayRefund} at={at} /></QueryClientProvider>)
  if (at) await shows('การคืนสินค้า')
  await act(settled)
  return () => show(null)
}
/** Up to the press that asks for the money. */
async function begin(what = 'คืนสินค้า') { await push(what); await click(button('ลูกค้าเปลี่ยนใจ')) }
const untold = async () => { const is = await returnStore(opened()).untold(); if ('is' in is) throw new Error(is.error); return is.map((r) => r.outcome.is) }

test('BIL-03/S67 a return that a device made alone, of nobody that anybody knows', async () => {
  back = of(2000, [can(1, 10, 2000, [lot(1, 10, { returnedQty: 5, leftQty: 5 })])], { returns: [{ ...before(1000), staffId: null, staffName: null, lines: [{ line: 1, lotId: 1, qty: 5, condition: 'unchecked', amountSatang: null }] }] })
  await open()
  await shows('ไม่ทราบคนคืน · คืนเงิน 10.00')
  expect(text()).not.toContain('ไม่ทราบเวลาที่คืน')
})

test('BIL-03/S67 a return of which nobody knows when, how or how much', async () => {
  back = of(2000, [can(1, 10, 2000, [lot(1, 10)])], { why: 'bill_amount_unknown', paidSatang: null, leftSatang: null, returns: [{ ...before(1000), at: null, receivedAt: '2026-12-02T01:00:00Z', amountSatang: null, payments: [{ method: null, channel: null, amountSatang: null }] }] })
  await open()
  await shows('ไม่ทราบเวลาที่คืน (เซิร์ฟเวอร์ได้รับ 2 ธ.ค. 2569 08:00')
  for (const words of ['คืนเงินไปแล้ว ไม่ทราบ', 'คืนเงิน ไม่ทราบ (วิธีไม่ทราบ ไม่ทราบ)']) expect(text()).toContain(words)
  expect(begins()).toEqual([])
})

test.each<[string, object, string[]]>([
  ['nobody knows it', { reason: undefined, isReasonUnknown: true }, ['เหตุผล: ไม่ทราบ']], ['this person may not see it', { reason: undefined }, []], ['typed', {}, ['เหตุผล: เหตุสมมติ']],
])('BIL-03/S87 the reason of a return: %s', async (_, more, want) => {
  back = of(2000, [can(1, 10, 2000, [lot(1, 10, { returnedQty: 5, leftQty: 5 })])], { returns: [{ ...before(1000), ...more }] })
  await open()
  await shows('RF-สมมติ-0')
  expect([...document.querySelectorAll('li span')].flatMap(({ textContent }) => (textContent?.startsWith('เหตุผล') ? [textContent] : []))).toEqual(want)
})

test('BIL-03/S40 whoever sees the bill sees what came back, only who may give money back can begin, and without an answer nobody can', async () => {
  back = of(2000, [can(1, 10, 2000, [lot(1, 10, { returnedQty: 5, leftQty: 5 })])], { returns: [{ ...before(1000), lines: [{ line: 1, lotId: 1, qty: 5, condition: 'unchecked', amountSatang: 1000 }] }] })
  const close = await open({ mayRefund: false })
  for (const words of ['คืนเงินไปแล้ว 10.00', 'RF-สมมติ-0', 'สมมติ สอง', 'เงินสด 10.00', 'สินค้าสมมติ 1 5 หน่วยฐาน · Lot L-1', 'ยังไม่ตรวจ']) expect(text()).toContain(words)
  expect(begins()).toEqual([])
  await close()
  back = null
  await open()
  await shows('ไม่ทราบว่าบิลนี้เคยคืนหรือยัง')
  expect(begins()).toEqual([])
  back = of(2000, [can(1, 10, 2000, [lot(1, 10)])])
  await click(button('ลองใหม่'))
  await shows('ยังไม่เคยคืน')
  expect(buttons().slice(-2)).toEqual(['ยกเลิกทั้งบิล', 'คืนสินค้า'])
})
test('BIL-03/S41 BIL-03/S50 one thing left from one lot is chosen already: a reason and one press, and money is given only when it is returned', async () => {
  await open()
  await begin()
  expect([field('จำนวนที่คืน (แผง)').value, radios()[0], text().includes('ไปที่กักสินค้า'), text().includes('ให้เงินลูกค้า')]).toEqual(['1', 'ยังไม่ตรวจ*', true, false])
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 20.00 บาท')
  expect(text()).toContain('เงินสด 20.00 บาท · เลขใบคืน RF-สมมติ-9')
  expect(asked).toMatchObject([{ body: { reason: 'ลูกค้าเปลี่ยนใจ', amountSatang: 2000, isVoid: false, staffId: 1, lines: [{ line: 1, lotId: 1, qty: 10, condition: 'unchecked' }], payments: [{ method: 'cash', channel: null, amountSatang: 2000 }] } }])
  await click(button('จ่ายแล้ว'))
  await until(async () => { await act(settled); expect(await untold()).toEqual([]) })
  expect(text()).not.toContain('คืนแล้ว')
})
test('BIL-03/S42 BIL-03/S43 BIL-03/S44 BIL-03/S45 a lot is never guessed, what cannot come back says why, and quantities say how many base units they are', async () => {
  details = { lines: [sold(1, 3, 30), sold(2, 1, 1), sold(3, 1, 1), sold(4, 2, 2)], payments: [pay('cash', 9000)] }
  back = of(9000, [can(1, 30, 6000, [lot(1, 5, { isExpired: true, expiresOn: '2026-01-31' }), lot(2, 20, { expiresOn: null }), never(5)], { lacksQty: 5 }), can(2, 1, 1000, [never(1)], { lacksQty: 1 }), can(3, 1, 1000, [], { why: 'line_not_in_stock' }), can(4, 2, 1000, [lot(4, 2, { returnedQty: 2, leftQty: 0 })])], { returns: [before(1000)] })
  await open()
  await begin()
  for (const words of ['ดูเลข Lot บนกล่องที่ลูกค้านำมา แล้วใส่จำนวนที่ Lot นั้น ถ้าไม่ตรงกับ Lot ใด ใส่ที่ไม่ทราบล็อต', 'ไม่เคยตัดสต็อก', 'คืนครบแล้ว', 'หมดอายุ ไม่ทราบ ดูที่กล่อง']) expect(text()).toContain(words)
  // The lot with less than one strip is counted in base units.
  expect([field('จำนวนที่คืน (หน่วยฐาน)').value, field('จำนวนที่คืน (แผง)').value]).toEqual(['', ''])
  await push('คืนสินค้า')
  await shows('ใส่จำนวนของที่ลูกค้านำมาคืน')
  for (const typed of ['0', '1.5', '3', '0000000000017']) { await choose(field('จำนวนที่คืน (แผง)'), typed); expect(text()).toContain('ไม่เกิน 2 แผง'); await push('คืนสินค้า') }
  await choose(field('จำนวนที่คืน (แผง)'), '2')
  expect(text()).toContain('คืน 2 แผง (20 หน่วยฐาน)')
  expect(radios()).toEqual(['ยังไม่ตรวจ*', 'ขายต่อได้', 'ขายต่อไม่ได้'])
  await radio('ขายต่อได้')
  expect(text()).toContain('ต้องให้เภสัชกรของสาขาตรวจและกดคืนเอง')
  await choose(field('จำนวนที่คืน (หน่วยฐาน)'), '5')
  expect(radios()).toEqual(['ยังไม่ตรวจ*', 'ขายต่อไม่ได้', 'ยังไม่ตรวจ', 'ขายต่อได้*', 'ขายต่อไม่ได้'])
  await push('คืนสินค้า คืนเงิน 50.00')
  await shows('คืนแล้ว')
  expect(asked.map(({ body }) => body.lines)).toEqual([[{ line: 1, lotId: 1, qty: 5, condition: 'unchecked' }, { line: 1, lotId: 2, qty: 20, condition: 'sellable' }]])
})
test.each([
  ['จึงคิดเงินคืนไม่ได้', { ...of(0, []), why: 'bill_amount_unknown', paidSatang: null, leftSatang: null }],
  ['สินค้าสมมติ 1: ไม่เคยตัดสต็อก จึงคืนในโปรแกรมไม่ได้', of(2000, [can(1, 10, 2000, [], { why: 'line_not_in_stock' })])],
  ['คืนครบทั้งบิลแล้ว', of(2000, [can(1, 10, 2000, [lot(1, 10, { returnedQty: 10, leftQty: 0 })])], { returns: [before(2000)] })],
])('BIL-03/S43 of a bill that cannot come back it says %s, and nobody can begin', async (words, its) => {
  back = its
  await open()
  expect([text().includes(words), text().includes('ให้รับของเข้าก่อน'), begins()]).toEqual([true, false, []])
})
test('BIL-03/S46 BIL-03/S56 no reason, a dash or a barcode is refused, and no Enter gives money back', async () => {
  await open()
  await push('คืนสินค้า')
  await push('คืนสินค้า คืนเงิน')
  for (const typed of ['', ' - ', '0000000000017', 'จจจจจจจจจจจๅึ']) { await choose(field('เหตุผลที่คืน'), typed); expect(text()).toContain('พิมพ์เหตุผลเป็นคำ'); await push('คืนสินค้า คืนเงิน') }
  expect(text()).toContain('ห้ามใส่ชื่อหรืออาการของลูกค้า เพราะบันทึกแล้วลบไม่ได้')
  await choose(field('เหตุผลที่คืน'), 'เหตุสมมติ')
  for (const its of [field('เหตุผลที่คืน'), field('จำนวนที่คืน'), field('คืนเงินเป็น'), document.querySelector<HTMLElement>('[role=radio]')!]) { await pass(700); its.focus(); await press('Enter') }
  await pass(700)
  button('คืนสินค้า คืนเงิน').focus()
  await scan()
  for (const key of '000001') await press(key, { after: 100 }) // one that is slow
  await press('Enter', { after: 100 })
  await act(settled)
  expect(asked).toEqual([])
  await press('Enter', { after: 700 }) // and a person
  await shows('คืนแล้ว')
  expect(asked).toHaveLength(1)
})
test('BIL-03/S47 what comes back is what the server reckons: rounded down, the last one gets the rest, never more than was paid', () => {
  // The numbers of internal/modules/sale/returns_test.go and test/scenarios/BIL-03.md.
  const three = (a: number, b: number, c: number) => of(4300, [can(1, 4, 1301, [lot(1, 4, { returnedQty: a })]), can(2, 3, 2931, [lot(2, 3, { returnedQty: b })]), can(3, 2, 2, [lot(3, 2, { returnedQty: c })])])
  let [refunded, at] = [0, [0, 0, 0] as [number, number, number]]
  const got = [[1, 1], [2, 2], [3, 1], [1, 3], [2, 1], [3, 1]].map(([line, qty]) => {
    const satang = comesTo({ ...three(...at), returns: [before(refunded)] }, [{ line: line!, qty: qty! }])!
    at[line! - 1]! += qty!
    refunded += satang
    return satang
  })
  // floor(1301÷4) + floor(2931×2÷3) + 1 + the rest of each
  expect([got, refunded]).toEqual([[325, 1954, 1, 976, 977, 67], 4300])
  expect(comesTo(of(5900, [can(1, 6, 5900, [lot(1, 2), lot(2, 4)]), can(2, 5, 4930, [never(5)], { lacksQty: 5 })]), [{ line: 1, qty: 1 }])).toBe(983)
  expect(comesTo(of(100, [can(1, 2, 300, [lot(1, 2)]), can(2, 1, 0, [lot(2, 1)])]), [{ line: 1, qty: 1 }])).toBe(100)
  expect(comesTo(of(9e15, [can(1, 7, 9e15, [lot(1, 7)]), can(2, 1, 0, [lot(2, 1)])]), [{ line: 1, qty: 6 }])).toBe(Number(54_000_000_000_000_000n / 7n))
  expect([comesTo({ ...of(0, []), paidSatang: null }, []), qtyIn('๒', 10, 20), qtyIn('', 1, 5), qtyIn('3', 10, 20), qtyWords(15, { name: 'แผง', per: 10 })]).toEqual([null, 20, null, undefined, '1 แผง กับ 5 หน่วยฐาน (15 หน่วยฐาน)'])
})
test.each(file.cases)('BIL-03/S57 BIL-03/S58 BIL-03/S59 as on the server: $name', ({ paid, step, lines, returns }) => {
  const [came, given] = [lines.map(() => 0), [] as number[]]
  for (const { line, qty, other, amount, cash } of returns) {
    const data = of(paid, lines.map(([net, all], i) => can(i + 1, all!, net!, [lot(i + 1, all!, { returnedQty: came[i]! })])), { cashStepSatang: step, returns: given.map((satang) => before(satang)) })
    const satang = comesTo(data, [{ line, qty }])!
    const { up, payments } = inCoins([{ method: 'transfer', channel: null, amountSatang: other }, { method: 'cash', channel: null, amountSatang: satang - other }], data)
    expect([satang, satang - other + up, payments.map((each) => each.amountSatang)]).toEqual([amount, cash, [other, cash]])
    came[line - 1]! += qty
    given.push(satang + up)
  }
  if (returns.length > 1) expect(given.reduce((sum, each) => sum + each)).toBe(paid)
})
test('BIL-03/S62 BIL-03/S63 the cash that is given is shown before the press, with what it was raised by, goes by the way, and goes out of the shift', async () => {
  details = { lines: [sold(1, 3, 3)], payments: [pay('cash', 4000)] }
  back = of(4000, [can(1, 3, 4000, [lot(1, 3)])])
  const shifts = shiftStore(opened())
  expect(await shifts.add({ till, id: newKey(), shiftId: null, staffId: 1, at: noon, what: { kind: 'open', amountSatang: 0 } })).toMatchObject({ is: 'added' })
  await open()
  await begin()
  await choose(field('จำนวนที่คืน'), '1')
  for (const words of ['ต้องคืนเงินลูกค้า 13.50 บาท', 'ปัดเงินสดขึ้น 0.17 บาท', 'ตามที่จ่ายมา: เงินสด 13.50']) expect(text()).toContain(words)
  await choose(field('คืนเงินเป็น'), 'transfer')
  expect([text().includes('ต้องคืนเงินลูกค้า 13.33 บาท'), text().includes('ปัดเงินสดขึ้น')]).toEqual([true, false])
  await choose(field('คืนเงินเป็น'), 'cash')
  await push('คืนสินค้า คืนเงิน 13.50')
  await shows('คืนแล้ว ให้เงินลูกค้า 13.50 บาท')
  expect(text()).toContain('เงินสด 13.50 บาท')
  expect(asked).toMatchObject([{ body: { amountSatang: 1350, payments: [{ method: 'cash', amountSatang: 1350 }] } }])
  expect(await shifts.view(true)).toMatchObject({ returnedSatang: 1350, netSatang: -1350 })
})
test('BIL-03/S61 when the shop changed its step meanwhile, the new amount is shown and asked for only with another press', async () => {
  details = { lines: [sold(1, 3, 3)], payments: [pay('cash', 4000)] }
  back = of(4000, [can(1, 3, 4000, [lot(1, 3)])])
  await open()
  await begin()
  await choose(field('จำนวนที่คืน'), '1')
  back = { ...back, cashStepSatang: 100 }
  says = () => refuse('amount_changed', { amountSatang: 1333 })
  await push('คืนสินค้า คืนเงิน 13.50')
  await shows('ยอดคืนเปลี่ยนเป็น 14.00 บาท ยังไม่ได้คืน ห้ามจ่ายเงิน')
  expect(text()).toContain('ปัดเงินสดขึ้น 0.67 บาท')
  says = recorded
  await push('คืนสินค้า คืนเงิน 14.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 14.00 บาท')
  expect([new Set(asked.map(({ key }) => key)).size, asked.map(({ body }) => body.amountSatang)]).toEqual([2, [1350, 1400]])
})
test('BIL-03/S48 the money goes back the ways it came, less what went back before, or in one other way, and somebody chooses when the bill does not say', async () => {
  const ways = [pay('cash', 500), pay('transfer', 1500, 'ธนาคารสมมติ')]
  expect(asPaid(ways, [before(400)], 800)).toEqual([{ method: 'cash', channel: null, amountSatang: 100 }, { method: 'transfer', channel: 'ธนาคารสมมติ', amountSatang: 700 }])
  expect([asPaid([pay(null, 500)], [], 100), asPaid([pay('cash', null)], [], 100), asPaid([pay(null, null)], [], 0)]).toEqual([null, null, []])
  // As a bill of a till says it, and a return in one way does not.
  const [bank, cash, other] = [pay('transfer', 10_000, 'ธนาคารสมมติ'), pay('cash', 10_000, 'เงินสด'), pay('transfer', 10_000, 'อีกธนาคารสมมติ')]
  const back1 = [{ method: 'cash', channel: 'เงินสด', amountSatang: 10_000 }]
  expect(asPaid([bank, cash], [before(10_000, 'transfer')], 10_000)).toEqual(back1)
  expect(asPaid([bank, cash], [before(15_000, 'transfer')], 5_000)).toEqual([{ ...back1[0], amountSatang: 5_000 }])
  expect(asPaid([bank, other, cash], [before(20_000, 'transfer')], 10_000)).toEqual(back1)
  expect([asPaid([bank, other, cash], [before(5_000, 'transfer')], 10_000), asPaid([bank, cash], [{ ...before(100), payments: [{ method: 'card', channel: null, amountSatang: 100 }] }], 100)]).toEqual([null, null])
  details.payments = ways
  const close = await open()
  await begin()
  expect((document.getElementById(field('คืนเงินเป็น').id) as unknown as HTMLSelectElement).options[0]!.text).toBe('ตามที่จ่ายมา: เงินสด 5.00 + ธนาคารสมมติ 15.00')
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('เงินสด 5.00 บาท และ วิธีอื่นที่ไม่ใช่เงินสด 15.00 บาท')
  await click(button('จ่ายแล้ว'))
  await act(settled)
  await close()
  details.payments = [pay(null, null)]
  await open()
  await begin()
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('เลือกวิธีคืนเงิน')
  await choose(field('คืนเงินเป็น'), 'promptpay')
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว')
  expect(asked.map(({ body }) => body.payments.map((each) => [each.method, each.amountSatang]))).toEqual([[['cash', 500], ['transfer', 1500]], [['promptpay', 2000]]])
})
test('BIL-03/S42 the one lot that is left is not chosen when the line was sold from more, or some of it has none', async () => {
  for (const line of [can(1, 20, 2000, [lot(1, 10, { returnedQty: 10, leftQty: 0 }), lot(2, 10)]), can(1, 20, 2000, [lot(1, 10), never(10)], { lacksQty: 10 })]) {
    details.lines = [sold(1, 2, 20)]
    back = of(2000, [line])
    const close = await open()
    await push('คืนสินค้า')
    expect(field('จำนวนที่คืน (แผง)').value).toBe('')
    await close()
  }
})
test('BIL-03/S96 what came back without a lot is in the money, and nobody is told to receive the goods of it', async () => {
  details.lines = [sold(1, 2, 2), sold(2, 3, 3)]
  const soap = can(1, 2, 2000, [lot(1, 2)])
  const waits = (returnedNoLotQty: number, more: Partial<BillReturnable> = {}) => can(2, 3, 1000, returnedNoLotQty < 3 ? [never(3 - returnedNoLotQty)] : [], { lacksQty: 3 - returnedNoLotQty, returnedNoLotQty, ...more })
  back = of(3000, [soap, waits(3)], { returns: [before(1000)] })
  await open()
  await push('คืนสินค้า')
  expect([text().includes('คืนครบแล้ว'), text().includes('รับของเข้าก่อน')]).toEqual([true, false])
  const parts = [{ line: 1, qty: 1 }]
  // Rounded down after all that came back: 666 of the 2 before, and 1000 of the 3.
  expect([comesTo(back, parts), comesTo(back, [{ line: 1, qty: 2 }]), comesTo(of(3000, [soap, waits(2)], { returns: [before(666)] }), parts)]).toEqual([1000, 2000, 1000])
  expect([waits(2), waits(3), waits(0), waits(1, { why: 'line_not_in_stock', lacksQty: 0 }), waits(3, { why: 'line_not_in_stock', lacksQty: 0 }), waits(3, { why: 'line_not_in_stock', lacksQty: 0, qtyBase: null })].map(stuckOf)).toEqual([0, 0, 0, 2, 0, Infinity])
})
test('BIL-03/S96 the one lot that is left is chosen when what had no lot is back already, and nobody has to look for its number', async () => {
  details.lines = [sold(1, 2, 2)]
  back = of(2000, [can(1, 2, 2000, [lot(1, 1)], { returnedNoLotQty: 1 })], { returns: [before(1000)] })
  await open()
  await push('คืนสินค้า')
  expect([field('จำนวนที่คืน (แผง)').value, text().includes('ดูเลข Lot บนกล่อง')]).toEqual(['1', false])
})
test('BIL-03/S96 a bill can be cancelled when what waits for goods is back already', async () => {
  details.lines = [sold(1, 1, 1), sold(2, 3, 3)]
  back = of(3000, [can(1, 1, 2000, [lot(1, 1)]), can(2, 3, 1000, [], { returnedNoLotQty: 3 })], { returns: [before(1000)] })
  const close = await open()
  await push('ยกเลิกทั้งบิล')
  expect([text().includes('ยกเลิกทั้งบิลยังไม่ได้'), text().includes('ต้องคืนเงินลูกค้า 20.00 บาท')]).toEqual([false, true])
  await close()
  back = of(3000, [can(1, 1, 2000, [lot(1, 1, { returnedQty: 1, leftQty: 0 })]), back.lines[1]!], { returns: [before(3000)] })
  await open()
  expect(text()).toContain('คืนครบทั้งบิลแล้ว')
})
test('BIL-03/S43 BIL-03/S48 two lines of one product are told apart, and what cost nothing comes back without a way to pay, also after one was chosen', async () => {
  details = { lines: [sold(1, 1, 10, { name: 'ของสมมติ', totalSatang: 2000 }), sold(2, 1, 10, { name: 'ของสมมติ', totalSatang: 0 })], payments: [pay('cash', 2000)] }
  back = of(2000, [can(1, 10, 2000, [lot(1, 10)]), can(2, 10, 0, [lot(1, 10)])])
  await open()
  await begin()
  const [first, second] = [...document.querySelectorAll<HTMLInputElement>('[role=dialog] section[aria-label^="ของสมมติ (รายการที่"] input[inputmode=numeric]')]
  expect([text().includes('ของสมมติ (รายการที่ 1: 1 แผง ยอด 20.00)'), text().includes('ของสมมติ (รายการที่ 2: 1 แผง ยอด 0.00)')]).toEqual([true, true])
  await choose(first!, '1')
  await choose(field('คืนเงินเป็น'), 'promptpay')
  await choose(first!, '')
  await choose(second!, '1')
  expect([text().includes('ไม่มีเงินต้องคืน'), text().includes('คืนเงินเป็น')]).toEqual([true, false])
  await push('คืนสินค้า คืนเงิน 0.00')
  await shows('คืนสินค้าแล้ว ไม่มีเงินต้องคืน')
  expect(asked.map(({ body }) => [body.amountSatang, body.payments])).toEqual([[0, []]])
})
test('BIL-03/S49 BIL-03/S51 an amount that changed or another refusal gives nothing, says so, keeps what was chosen, and the next press asks with another key', async () => {
  await open()
  await begin()
  says = () => refuse('returned_too_many', { line: 1 })
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('ยังไม่ได้คืน ห้ามจ่ายเงิน')
  expect(text()).toContain('ข้อความสมมติ returned_too_many')
  says = () => refuse('amount_changed', { amountSatang: 1500 })
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('ยอดคืนเปลี่ยนเป็น 15.00 บาท ยังไม่ได้คืน ห้ามจ่ายเงิน')
  await click(button('คืนสินค้า คืนเงิน 15.00')) // it was meant for the amount of before
  await act(settled)
  expect([asked.length, field('เหตุผลที่คืน').value, field('จำนวนที่คืน').value]).toEqual([2, 'ลูกค้าเปลี่ยนใจ', '1'])
  says = recorded
  await push('คืนสินค้า คืนเงิน 15.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 15.00 บาท')
  expect([new Set(asked.map(({ key }) => key)).size, asked.map(({ body }) => body.amountSatang)]).toEqual([3, [2000, 2000, 1500]])
})
test('BIL-03/S50 BIL-03/S52 BIL-03/S53 without an answer nobody pays, the bill cannot be returned again, the page tells it later, and whoever comes back is asked whether it was paid', async () => {
  const close = await open()
  await begin()
  says = () => null
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('ห้ามจ่ายเงินจนกว่าจะรู้ผล')
  await push('ถามอีกครั้ง')
  await act(settled)
  expect([asked.length, new Set(asked.map(({ key }) => key)).size]).toEqual([2, 1])
  await push('ปิด')
  expect([text().includes('ห้ามจ่ายเงินจนกว่าจะรู้ผล'), buttons().includes('คืนสินค้า')]).toEqual([true, false])
  await close()
  back = null
  await open({ at: '' })
  await shows('ห้ามจ่ายเงินจนกว่าจะรู้ผล')
  says = recorded
  await act(async () => { await returnStore(opened()).give([{ id: asked[0]!.key }], new AbortController().signal) }) // as the program does by itself
  await shows('คืนแล้ว จ่ายเงินลูกค้า 20.00 บาทไปแล้วหรือยัง')
  expect(text()).not.toContain('ให้เงินลูกค้า')
  await push('เปิดบิล')
  await shows('ไม่ทราบว่าบิลนี้เคยคืนหรือยัง')
  expect(text()).toContain('จ่ายเงินลูกค้า 20.00 บาทไปแล้วหรือยัง')
  await click(button('จ่ายแล้ว'))
  await until(async () => { await act(settled); expect([await untold(), text().includes('แล้วหรือยัง')]).toEqual([[], false]) })
})
test('BIL-03/S52 BIL-03/S53 the answer that comes while the dialog is open is shown there, and is gone when another tab said that it was paid', async () => {
  await open()
  await begin()
  says = () => null
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('ห้ามจ่ายเงินจนกว่าจะรู้ผล')
  says = recorded
  const other = returnStore(opened())
  await act(async () => { await other.give([{ id: asked[0]!.key }], new AbortController().signal) })
  await shows('คืนแล้ว ให้เงินลูกค้า 20.00 บาท')
  await act(async () => { await other.see(asked[0]!.key) })
  await until(async () => { await act(settled); expect(text()).not.toContain('ให้เงินลูกค้า') })
})
test('BIL-03/S100 a return of the bill that waits for people is told first, and whoever looked presses again', async () => {
  const { db } = opened()
  await returnStore(opened()).giveBack({ till, id: newKey(), billId: 9, billNo: 'RX-9', staffId: 1, at: noon, asks: { reason: 'สมมติ', amountSatang: 0, isVoid: false, lines: [], payments: [] } })
  await db.table<ShiftRow, string>('shifts').toCollection().modify((r) => { delete r.back; Object.assign(r, { sentTo: r.epoch, isKept: true, gave: { bill: 'x', no: 'RX-5', amountSatang: 0, isVoid: false, lines: [] } }) })
  await open()
  await begin()
  asked = []
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('รอคนตรวจในคิวตรวจบิล')
  expect(asked).toEqual([])
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 20.00 บาท')
})
test('BIL-03/S52 when another tab told it before this one heard anything, nobody pays again, and it is not said that nothing was sent', async () => {
  await open()
  await begin()
  const other = returnStore(opened())
  let fail: (() => void) | undefined
  says = () => null
  const { fetch } = globalThis
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => { if (options?.method === 'POST' && !fail) await new Promise<void>((done) => { fail = done }); return fetch(path, options) })
  await push('คืนสินค้า คืนเงิน 20.00')
  await until(async () => { await act(settled); expect(fail).toBeDefined() })
  const is = await other.untold()
  const id = 'is' in is ? '' : is[0]!.id
  says = recorded
  await act(async () => { await other.give([{ id }], new AbortController().signal); await other.see(id) })
  says = () => null
  await act(async () => fail!())
  await shows('ห้ามจ่ายซ้ำ')
  expect([text().includes('ยังไม่ได้ส่ง'), buttons().some((each) => /^คืนสินค้า คืนเงิน|ถามอีกครั้ง/.test(each))]).toEqual([false, false])
})
test('BIL-03/S53 while this device cannot read what came of returns, it says so and nobody can begin', async () => {
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  await open()
  await shows('จึงยังคืนสินค้าไม่ได้')
  expect(begins()).toEqual([])
})
test('BIL-03/S52 what this device could not keep was never sent, and is still there for another try', async () => {
  await open()
  await begin()
  const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('ยังไม่ได้ส่ง ห้ามจ่ายเงิน')
  broken.mockRestore()
  expect([asked, field('เหตุผลที่คืน').value]).toEqual([[], 'ลูกค้าเปลี่ยนใจ'])
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 20.00 บาท')
})
test('BIL-03/S54 cash of a shift that was closed meanwhile is said to be of that one', async () => {
  const shifts = shiftStore(opened())
  const does = async (kind: 'open' | 'close', shiftId: string | null) => expect(await shifts.add({ till, id: newKey(), shiftId, staffId: 1, at: noon, what: kind === 'open' ? { kind, amountSatang: 0 } : { kind, amountSatang: 0, pieces: null, reason: null, removedSatang: null, shownExpectedSatang: null, shownCashSatang: null } })).toMatchObject({ is: 'added' })
  await does('open', null)
  const close = await open()
  await begin()
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว')
  expect(text()).not.toContain('รอบขายที่ปิดไปแล้ว')
  await close()
  const view = await shifts.view(true)
  if ('is' in view || view.seen.is !== 'open') throw new Error('no shift')
  expect(view).toMatchObject({ returnedSatang: 2000, netSatang: -2000 })
  await does('close', view.seen.shift.id)
  await open()
  await shows('เงินสดนี้เป็นของรอบขายที่ปิดไปแล้ว แจ้งคนที่นับเงินรอบนั้น')
  // As the device leaves it when it is cut and not closed (shift-cut.ts).
  await opened().db.table<ShiftRow, string>('shifts').filter((r) => r.kind === 'close').modify({ kind: 'cut', shiftId: newKey(), nth: 2, amountSatang: null, cut: { shiftId: view.seen.shift.id, at: noon } })
  await shows('เงินสดนี้เป็นของรอบขายที่ตัดยอดไปแล้ว ไม่ใช่ของรอบที่เปิดอยู่ แจ้งคนที่นับเงิน')
})
test('BIL-03/S55 BIL-03/S56 the whole bill is cancelled with one press that says the amount, and an expired lot never goes back to be sold', async () => {
  details = { lines: [sold(1, 3, 30), sold(2, 1, 1)], payments: [pay('cash', 5000)] }
  back = of(5000, [can(1, 30, 4000, [lot(1, 10, { isExpired: true }), lot(2, 20, { returnedQty: 15, leftQty: 5 })]), can(2, 1, 3000, [lot(3, 1)])], { returns: [before(2000)] })
  await open()
  await begin('ยกเลิกทั้งบิล')
  for (const words of ['สินค้าสมมติ 1 1 แผง (10 หน่วยฐาน) · Lot L-1', 'สินค้าสมมติ 1 5 หน่วยฐาน · Lot L-2', 'สินค้าสมมติ 2 1 แผง · Lot L-3']) expect(text()).toContain(words)
  await radio('ขายต่อได้')
  expect(text()).toContain('ล็อตที่หมดอายุแล้วไปที่กักสินค้า')
  await pass(700)
  field('เหตุผลที่ยกเลิก').focus()
  await press('Enter')
  expect(asked).toEqual([])
  await push('ยกเลิกบิล คืนเงิน 30.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 30.00 บาท')
  expect(asked.map(({ body }) => [body.isVoid, body.amountSatang, body.lines.map((each) => [each.lotId, each.qty, each.condition])])).toEqual([[true, 3000, [[1, 10, 'unchecked'], [2, 5, 'sellable'], [3, 1, 'sellable']]]])
})
test('BIL-03/S55 a bill with goods that were never in stock cannot be cancelled, and says which', async () => {
  details.lines = [sold(1, 1, 10), sold(2, 1, 1), sold(3, 1, 1)]
  back = of(3000, [can(1, 10, 1000, [lot(1, 10)]), can(2, 1, 1000, [], { why: 'line_not_in_stock' }), can(3, 1, 1000, [never(1)], { lacksQty: 1 })])
  await open()
  await push('ยกเลิกทั้งบิล')
  for (const words of ['ยกเลิกทั้งบิลยังไม่ได้', 'สินค้าสมมติ 2: ไม่เคยตัดสต็อก']) expect(text()).toContain(words)
  expect(text()).not.toContain('สินค้าสมมติ 3:')
  expect(buttons().some((each) => each.startsWith('ยกเลิกบิล'))).toBe(false)
})
test('BUY-04/S8 BIL-03/S132 what never had a lot is chosen like a lot, and is moved to the quarantine only after it came in', async () => {
  details.lines = [sold(1, 3, 3)]
  back = of(3000, [can(1, 3, 3000, [never(3)], { lacksQty: 3 })])
  await open()
  await begin()
  expect([text().includes('ไม่ทราบล็อต'), text().includes('รับของเข้า'), text().includes('บนกล่องที่ลูกค้านำมา')]).toEqual([true, false, false])
  await choose(field('จำนวนที่คืน (แผง)'), '2')
  expect([text().includes('แยกไว้ ห้ามขายจนกว่าจะมีคนตรวจ เมื่อรับของนี้เข้าแล้ว ให้ย้ายจำนวนนี้ไปที่กัก'), text().includes('ไปที่กักสินค้า')]).toEqual([true, false])
  await radio('ขายต่อไม่ได้')
  expect(text()).toContain('แยกไว้ ห้ามขาย เมื่อรับของนี้เข้าแล้ว ให้ย้ายจำนวนนี้ไปที่กัก')
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว')
  expect(asked.map(({ body }) => body.lines)).toEqual([[{ line: 1, lotId: 0, qty: 2, condition: 'unsellable' }]])
})
const costs = () => [...document.querySelectorAll('[role=dialog] tbody tr')].map((row) => [...row.querySelectorAll('td')].at(-1)?.textContent.replace('ทุนทั้งบรรทัด', ''))
test('BUY-04/S30 after a return the costs on the page are those of after it', async () => {
  details = { ...details, costs: [null], costParts: [{ laterQty: 0, returnedQty: 0 }] }
  await open()
  expect(costs()).toEqual(['ไม่ทราบ'])
  says = (body) => { details = { ...details, costs: ['0'], costParts: [{ laterQty: 0, returnedQty: 10 }] }; return recorded(body) }
  await begin()
  await push('คืนสินค้า คืนเงิน 20.00')
  await shows('คืนแล้ว ให้เงินลูกค้า 20.00 บาท')
  await until(async () => { await pass(1); expect(costs()).toEqual(['0.00ไม่รวม 10 หน่วยฐานที่คืนก่อนรับเข้า']) })
})

test('BUY-04/S71 it warns that the lot that the seller named is kept apart, and stops nothing', async () => {
  for (const isHeld of [true, false]) for (const what of ['คืนสินค้า', 'ยกเลิกทั้งบิล']) {
    back = of(2000, [can(1, 10, 2000, [{ ...never(10), isHeld }], { lacksQty: 10 })])
    const close = await open()
    await begin(what)
    if (what === 'คืนสินค้า') await choose(field('จำนวนที่คืน (แผง)'), '1')
    expect([text().includes('ล็อตที่คนขายบอกมีของถูกกักหรือรอทำลายอยู่'), text().includes('ขายต่อได้')]).toEqual([isHeld, true])
    await close()
  }
})
test('BIL-03/S130 what the seller said is over cannot be sold again, alone or with all of the bill, and it says the day', async () => {
  back = of(2000, [can(1, 10, 2000, [over(10)], { lacksQty: 10 })])
  const close = await open()
  await begin()
  await choose(field('จำนวนที่คืน (แผง)'), '1')
  expect(text()).toContain('ไม่ทราบล็อต หมดอายุ 31 ม.ค. 2569 ตามที่คนขายบอก (หมดอายุแล้ว)')
  expect([text().includes('ของนี้หมดอายุแล้ว จึงขายต่อไม่ได้'), text().includes('ขายต่อได้')]).toEqual([true, false])
  await close()
  const again = await open()
  await begin('ยกเลิกทั้งบิล')
  expect(text()).not.toContain('ขายต่อได้')
  await again()
  back = of(2000, [can(1, 10, 2000, [lot(1, 4), over(6)], { lacksQty: 6 })])
  await open()
  await begin('ยกเลิกทั้งบิล')
  await radio('ขายต่อได้')
  expect([text().includes('ของหมดอายุที่ไม่ทราบล็อต แยกไว้ ห้ามขาย'), text().includes('วางขายได้ทันที')]).toEqual([true, false])
  await push('ยกเลิกบิล คืนเงิน 20.00')
  await shows('คืนแล้ว')
  expect(asked.map(({ body }) => body.lines.map((each) => [each.lotId, each.condition]))).toEqual([[[1, 'sellable'], [0, 'unchecked']]])
})
test('BUY-04/S10 BUY-04/S11 a bill with goods of a lot and of none is cancelled at once, and it says where each goes', async () => {
  details = { lines: [sold(1, 5, 5)], payments: [pay('cash', 5000)] }
  back = of(5000, [can(1, 5, 5000, [lot(1, 2), never(3)], { lacksQty: 3 })])
  const close = await open()
  await begin('ยกเลิกทั้งบิล')
  for (const words of ['สินค้าสมมติ 1 3 แผง · ไม่ทราบล็อต', 'ไปที่กักสินค้า ขายไม่ได้จนกว่าจะมีคนตรวจ · ของที่ไม่ทราบล็อต แยกไว้']) expect(text()).toContain(words)
  await push('ยกเลิกบิล คืนเงิน 50.00')
  await shows('คืนแล้ว')
  expect(asked.map(({ body }) => [body.isVoid, body.lines.map((each) => [each.lotId, each.qty])])).toEqual([[true, [[1, 2], [0, 3]]]])
  await close()
  back = of(5000, [can(1, 5, 5000, [lot(1, 2)], { returnedNoLotQty: 3 })], { returns: [{ ...before(3000), lines: [{ line: 1, lotId: 0, qty: 3, condition: 'unchecked', amountSatang: 3000 }] }] })
  await open()
  expect(text()).toContain('3 แผง · ไม่ทราบล็อต · ยังไม่ตรวจ')
})
