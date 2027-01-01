// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { BillLabels, BillQueueEntry, LabelPrint, PrintedLabel } from '@/api/api.gen.schemas'
import file from '../../../test/cases/printed-labels.json'
import { BillQueue } from '@/features/bills/bill-queue'
import { BillsPage } from '@/features/bills/bills-page'
import { keepSendingLabels } from '@/local/event-send'
import { printStore } from '@/local/label-print'
import { saleStore, type Asked } from '@/local/sale-store'
import { seriesStore, type AskedSeries } from '@/local/series-store'
import { openStore } from '@/local/store'
import { price, setOf, thing } from '@/samples/sale'
import { choose, click, find, mount, press, scan, settled, until } from '@/ui/testing'

// The labels of an old bill, with the store of the program and a server that is made up, as is every name, text and number.
const noon = Date.parse('2026-12-01T12:00:00+07:00')
const { person, labels: [first, second], ...sheet } = file.print
const label = (more: Partial<PrintedLabel> = {}): PrintedLabel => ({ ...(first as PrintedLabel), ...more })
const printed = (more: Partial<LabelPrint> = {}): LabelPrint => ({
  ...sheet, printedAt: '2026-08-01T03:05:00Z', receivedAt: '2026-08-01T03:06:00Z', deviceId: 7, deviceName: 'เครื่องสมมติ', staffName: 'สมมติ สอง', checks: [], person, isPersonHidden: false, isPersonRemoved: false, labels: [label()], now: ['same'], ...more,
})
let its: BillLabels
/** Undefined: the server cannot say what came back. */
let returned: boolean | undefined
let status: number
let asked: string[]
const paper = vi.fn<(text: string) => void>()
const answer = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code })
const opened = () => { const store = openStore(); onTestFinished(() => store.db.close()); return store }
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  ;[its, returned, status, asked] = [{ isVoid: false, returnedLines: [], prints: [printed()] }, false, 200, []]
  paper.mockReset()
  vi.stubGlobal('print', () => { dispatchEvent(new Event('beforeprint')); paper(find('.paper').textContent) })
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/label-prints') { asked.push(path); return answer({ results: ['ok'] }) }
    if (path.includes('/labels')) {
      asked.push(path)
      if (!status) throw new TypeError('net')
      return answer(status === 200 ? its : { code: 'busy', message: 'สมมติว่าไม่ว่าง' }, status)
    }
    if (path.endsWith('/returns')) return returned === undefined ? answer({ code: 'busy', message: 'สมมติว่าไม่ว่าง' }, 503) : answer({ why: null, paidSatang: 0, leftSatang: 0, cashStepSatang: 25, lines: [], returns: returned ? [{ returnId: 1, no: 'RF-สมมติ', at: null, staffId: null, staffName: null, deviceId: 1, deviceName: '', isVoid: false, amountSatang: 0, lines: [], payments: [] }] : [] })
    if (path === '/api/bill-queue') return answer({ entries: queue })
    return answer(path.startsWith('/api/bills/') ? { bill: { billId: 5, no: 'RX-5', soldAt: '2026-08-01T03:00:00Z', receivedAt: null, sellerId: 2, sellerName: 'สมมติ สอง', deviceName: 'เครื่องสมมติ', totalSatang: 0 }, roundingSatang: 0, lines: [], payments: [] } : { bills: [] })
  })
  expect(await saleStore(opened()).take({ ...setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500)])], setOf().lots.slice(0, 1)), productCount: 1, lotCount: 1 }, (await saleStore(opened()).asking()) as Asked)).toEqual({ is: 'saved' })
  const [series, me] = [seriesStore(opened()), { shopId: 1, code: 'A' }]
  expect(await series.take({ shopId: 1, deviceId: 1, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' })
})
afterEach(() => { vi.unstubAllGlobals() })

const text = () => document.body.textContent
const shows = (words: string) => until(() => { expect(text()).toContain(words) })
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.getAttribute('aria-label') ?? each.textContent)
const push = async (name: string) => { const at = buttons().lastIndexOf(name); if (at < 0) throw new Error(`no ${name} in ${text()}`); await click(document.querySelectorAll('button')[at]!); await act(settled) }
const look = 'เปิดดูฉลากที่พิมพ์ไว้'
const again = 'พิมพ์ซ้ำ ยาสมมติ ก'
const name = () => [...document.querySelectorAll('label')].filter((each) => each.textContent.startsWith('ชื่อผู้รับยา')).map((each) => document.getElementById(each.htmlFor) as HTMLInputElement)
async function open(maySell = true, shopId = 1) {
  await mount(<QueryClientProvider client={new QueryClient()}><BillsPage title="บิล" search="?bill=5" onSearch={() => {}} seesCosts={false} mayRefund={false} maySell={maySell} giver={{ staffId: 3, shopId, now: () => noon }} mayManage={false} onQueue={() => {}} /></QueryClientProvider>)
  await shows(look)
  expect(asked).toEqual([])
  await push(look)
}
type Row = { id: string; bill: string; no: string; text: string }
const kept = async () => (await opened().db.table<Row>('printed').toArray()).map(({ text: said, ...row }) => ({ ...row, said: JSON.parse(said) as typeof file.print }))

test('LBL-04/S32 nothing is asked for before somebody presses, and then every label is as it was printed, with who, when and what may be wrong', async () => {
  its.prints = [printed({ labels: [label({ isChecked: true, copies: 1 }), second as PrintedLabel], now: ['same', 'unknown'], checks: ['bill_other', 'made_up'] }), printed({ printedAt: null, staffName: null, isBeforeSale: true, labels: [label({ line: null, dose: 'ขนาดรุ่นก่อนสมมติ' })] })]
  await open(false)
  await shows('ครั้งที่ 1 · 1 ส.ค. 2569 10:05')
  expect(asked).toEqual(['/api/bills/5/labels'])
  const [one, other] = [...document.querySelectorAll('section[aria-label^=พิมพ์ครั้งที่]')].map((each) => each.textContent)
  for (const words of ['คนพิมพ์ สมมติ สอง · เครื่อง เครื่องสมมติ', 'ผู้รับยา สมมติ ผู้รับยา · อายุ 5 ปี 6 เดือน', 'อาจเป็นของรายการในอีกแบบ', '(made_up)', 'ตอนพิมพ์ตรวจแล้วรายการที่ 1', 'คนพิมพ์แก้ช่อง คำเตือน', 'คนพิมพ์เขียนเองทั้งดวงรายการที่ 2 · พิมพ์ซ้ำ']) expect(one).toContain(words)
  for (const [, value] of Object.entries({ ...sheet, ...first }).filter(([key]) => /^(shop|day|pharmacist|drug|generic|strength|quantity|usedFor|dose|frequency|meal|warning)/.test(key))) expect(one).toContain(value)
  for (const words of ['ไม่ทราบเวลาที่พิมพ์ เซิร์ฟเวอร์ได้รับ 1 ส.ค. 2569 10:06', 'พิมพ์ก่อนรับเงิน', 'คนพิมพ์ ไม่ทราบ', 'ขนาดรุ่นก่อนสมมติ', 'ตอนพิมพ์ยังไม่ตรวจไม่รู้ว่าเป็นรายการใดของบิล · 2 ดวง']) expect(other).toContain(words)
  expect(one).not.toContain('เทียบกับฉลาก')
})

test('LBL-04/S32 none is not that none was printed, and without the server it says why and tries again', async () => {
  its.prints = []
  status = 0
  await open()
  await shows('ฉลากเก็บอยู่ที่เซิร์ฟเวอร์ จึงต้องต่อเซิร์ฟเวอร์ให้ได้ก่อน')
  expect(text()).not.toContain('ไม่มีฉลาก')
  status = 200
  await push('ลองใหม่')
  await shows('เซิร์ฟเวอร์ไม่มีฉลากของบิลนี้ แต่อาจเคยพิมพ์')
})

test.each([403, 404])('LBL-04/S32 refused with %i, it says so and not to connect to the server', async (code) => {
  status = code
  await open()
  await shows('สมมติว่าไม่ว่างเปิดฉลากที่พิมพ์ไว้ไม่ได้')
  expect(text()).not.toContain('ต้องต่อเซิร์ฟเวอร์')
})

const bills = (seesPeople: boolean) => <BillsPage title="บิล" search="?bill=5" onSearch={() => {}} seesCosts={false} mayRefund={false} seesPeople={seesPeople} giver={undefined} mayManage={false} onQueue={() => {}} />
const waiting = (seesPeople: boolean) => <BillQueue title="คิว" seesCosts={false} seesPeople={seesPeople} />
test.each([['of a bill', bills], ['from the queue', waiting]])('LBL-04/S33 the name and the age %s go from the screen with the right to see them', async (_, page) => {
  queue = [entry({ billId: 5, no: 'RX-5', kept: [came('other_content')] })]
  const client = new QueryClient()
  const show = await mount(<QueryClientProvider client={client}>{page(true)}</QueryClientProvider>)
  if (page === waiting) {
    await shows('ดูรายการ')
    await click(document.querySelector<HTMLElement>('li button')!)
  }
  await shows(look)
  await push(look)
  await shows('ผู้รับยา สมมติ ผู้รับยา · อายุ 5 ปี 6 เดือน')
  status = 0 // nothing that is asked for now comes
  await show(<QueryClientProvider client={client}>{page(false)}</QueryClientProvider>)
  expect(text()).not.toMatch(/สมมติ ผู้รับยา|5 ปี/)
})

test('LBL-04/S34 a label that is too long is measured again when its letters are here', async () => {
  const fonts = new EventTarget()
  Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
  const high = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1)
  onTestFinished(() => { high.mockRestore(); Reflect.deleteProperty(document, 'fonts') })
  await open()
  await shows('ข้อความยาวเกินดวง')
  high.mockReturnValue(0)
  await act(async () => { fonts.dispatchEvent(new Event('loadingdone')) })
  expect(text()).not.toContain('ข้อความยาวเกินดวง')
})

test('LBL-04/S34 a slow scanner prints nothing, and a person who presses Enter does', async () => {
  await open()
  await shows('ครั้งที่ 1')
  find(`[aria-label="${again}"]`).focus()
  for (const key of [...'2000000000022', 'Enter']) await press(key, { after: 120 })
  await scan('2000000000022')
  await act(settled)
  expect(paper).not.toHaveBeenCalled()
  await press('Enter', { after: 600 })
  await until(() => { expect(paper).toHaveBeenCalledOnce() })
})

test('LBL-04/S33 a name that is hidden, one that was removed and none are three things', async () => {
  its.prints = [printed({ person: null, isPersonHidden: true }), printed({ person: null, isPersonRemoved: true }), printed({ person: null }), printed({ person: { name: null, years: null, months: 3 } })]
  await open(false)
  await shows('ครั้งที่ 4')
  expect([...document.querySelectorAll('section[aria-label^=พิมพ์ครั้งที่] > div > p:last-child')].map((each) => each.textContent)).toEqual(['ชื่อหรืออายุผู้รับยาซ่อนอยู่ เพราะคุณไม่มีสิทธิ์ดู', 'ชื่อและอายุผู้รับยาถูกลบแล้ว', 'ไม่ได้ใส่ชื่อผู้รับยาตอนพิมพ์', 'ไม่ได้ใส่ชื่อผู้รับยาตอนพิมพ์ · อายุ 3 เดือน'])
  expect([buttons().filter((each) => each.startsWith('พิมพ์ซ้ำ')), name()]).toEqual([[], []])
})

test('LBL-04/S34 the same words are printed again, and are kept as another print of that bill, to be sent though the bill is not on this device', async () => {
  await open()
  expect(name()).toEqual([])
  await push(again)
  expect(paper).toHaveBeenCalledOnce()
  for (const words of ['สมมติ ผู้รับยา', '1 ส.ค. 2569', 'สมมติ เภสัชกร', 'ขนาดสมมติ', 'คำเตือนสมมติ']) expect(paper.mock.calls[0]![0]).toContain(words)
  await shows('เปิดหน้าต่างพิมพ์ให้แล้ว')
  const [row, ...others] = await kept()
  expect(others).toEqual([])
  expect(row).toMatchObject({ bill: sheet.billEventId, no: 'RX-5' })
  const { epoch, setAt, at, printId, ...said } = row!.said
  expect(said).toEqual({ ...Object.fromEntries(Object.entries(sheet).filter(([key]) => !['epoch', 'setAt', 'at', 'printId'].includes(key))), staffId: 3, person, labels: [{ ...first, copies: 1, isReprint: true }] })
  expect([typeof epoch, typeof setAt, Date.parse(at), printId]).toEqual(['string', 'string', noon, row!.id])
  expect(await printStore(opened()).toSend()).toEqual([{ id: row!.id, text: JSON.stringify(row!.said) }])
  expect(asked).toHaveLength(1)
})

test('LBL-04/S34 without a name somebody is told, and types one or leaves it to write by hand', async () => {
  its.prints = [printed({ person: null, isPersonRemoved: true })]
  await open()
  await shows('ไม่มีชื่อบนฉลากนี้')
  await push(again)
  expect(paper.mock.calls[0]![0]).not.toContain('ชื่อผู้รับยา ')
  for (const typed of ['12345678', 'ก'.repeat(101)]) {
    await choose(name()[0]!, typed)
    await push(again)
  }
  expect(paper).toHaveBeenCalledOnce()
  await choose(name()[0]!, ' สมมติ ใส่ใหม่ ')
  await push(again)
  expect(paper.mock.calls[1]![0]).toContain('ชื่อผู้รับยา สมมติ ใส่ใหม่')
  expect((await kept()).map(({ said }) => said.person).toSorted((a, b) => Number(!!a) - Number(!!b))).toEqual([null, { name: 'สมมติ ใส่ใหม่', years: null, months: null }])
})

test('LBL-04/S34 an age without a name stays with the label', async () => {
  its.prints = [printed({ person: { name: null, years: 5, months: null } })]
  await open()
  await push(again)
  expect((await kept()).map(({ said }) => said.person)).toEqual([{ name: null, years: 5, months: null }])
})

test('LBL-04/S34 a label of no line can only be seen, one that cannot be kept is printed all the same, and a browser that refuses printed nothing', async () => {
  its.prints = [printed({ labels: [label({ line: null, drug: 'ยาสมมติ ค' }), label()], now: ['unknown', 'same'] })]
  await open(true, 2) // this browser is a till of another shop
  expect(buttons().filter((each) => each.startsWith('พิมพ์ซ้ำ'))).toEqual([again])
  expect(text()).toContain('พิมพ์ซ้ำจากบิลนี้ไม่ได้')
  await push(again)
  await shows('การพิมพ์ซ้ำครั้งนี้จะไม่อยู่กับบิล')
  expect([...document.querySelectorAll('[aria-label^=ฉลาก]')].map((each) => each.textContent.includes('จะไม่อยู่กับบิล'))).toEqual([false, true]) // next to what was pressed
  expect([paper.mock.calls.length, await kept()]).toEqual([1, []])
  await mount(null)
  asked = []
  await open()
  vi.stubGlobal('print', () => {})
  await push(again)
  await shows('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')
  await until(async () => { expect(await kept()).toEqual([]) })
})

test('LBL-04/S39 LBL-04/S34 once the name is another one there is no label to print until somebody presses again, and one that changed before the page to print on opened is neither printed nor kept', async () => {
  its.prints = [printed({ person: null })]
  await open()
  await choose(name()[0]!, 'สมมติ หนึ่ง')
  await push(again)
  expect(find('.paper').textContent).toContain('สมมติ หนึ่ง')
  for (const typed of ['สมมติ สอง', 'สมมติ หนึ่ง']) {
    await choose(name()[0]!, typed)
    expect(find('.paper').textContent).toContain('ยังไม่ใช่ฉลาก')
  }
  await click(document.querySelector<HTMLElement>(`button[aria-label="${again}"]`)!)
  await choose(name()[0]!, 'สมมติ สาม')
  await shows('ยังไม่ได้พิมพ์ เพราะแก้ชื่อระหว่างเตรียมพิมพ์')
  await until(async () => { expect(await kept()).toHaveLength(1) })
  expect([paper.mock.calls.length, find('.paper').textContent.includes('ยังไม่ใช่ฉลาก')]).toEqual([1, true])
})

const sent = () => asked.filter((path) => path === '/api/label-prints').length
test('LBL-04/S41 LBL-04/S34 while this device sends, what a browser refused to print never goes', async () => {
  onTestFinished(keepSendingLabels())
  await open()
  vi.stubGlobal('print', () => {})
  await push(again)
  await shows('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')
  await until(async () => { expect(await kept()).toEqual([]) })
  expect(sent()).toBe(0)
  vi.stubGlobal('print', () => { dispatchEvent(new Event('beforeprint')) })
  await push(again)
  await until(() => { expect(sent()).toBe(1) })
})

test.each<[string, Partial<BillLabels>, string]>([
  ['LBL-04/S35 the bill was cancelled', { isVoid: true }, 'บิลนี้ถูกยกเลิกแล้ว'], ['LBL-04/S35 something of the line came back', { returnedLines: [1] }, 'รายการนี้มีของคืนแล้ว'],
  ['LBL-04/S36 it says something else now', { prints: [printed({ now: ['changed'] })] }, 'ฉลากที่ร้านใช้ตอนนี้ข้อความไม่เหมือนดวงนี้'], ['LBL-04/S36 the shop chose another', { prints: [printed({ now: ['not_chosen'] })] }, 'ตอนนี้ร้านเลือกฉลากอื่นให้ยานี้'],
  ['LBL-04/S36 the shop has to choose again', { prints: [printed({ now: ['to_choose'] })] }, 'ข้อมูลยาหรือฉลากที่ร้านใช้เปลี่ยนไป ร้านต้องเลือกฉลากของยานี้ใหม่'],
  ['LBL-04/S36 it is not used any more', { prints: [printed({ now: ['gone'] })] }, 'ฉลากต้นทางของดวงนี้ไม่ใช้กับยานี้แล้ว'], ['LBL-04/S36 nobody can tell', { prints: [printed({ now: ['unknown'] })] }, 'เทียบกับฉลากที่ร้านใช้ตอนนี้ไม่ได้'],
])('%s: it warns and prints the same', async (_, more, words) => {
  its = { ...its, returnedLines: [2], ...more }
  await open()
  await shows(words)
  expect(['บิลนี้ถูกยกเลิกแล้ว', 'รายการนี้มีของคืนแล้ว', 'ฉลากที่ร้านใช้ตอนนี้ข้อความ', 'ตอนนี้ร้านเลือก', 'ต้องเลือกฉลาก', 'ฉลากต้นทาง', 'เทียบกับฉลาก'].filter((each) => text().includes(each))).toHaveLength(1)
  await push(again)
  expect(paper.mock.calls[0]![0]).toContain('ขนาดสมมติ')
})

const entry = (more: Partial<BillQueueEntry>): BillQueueEntry => ({ ref: 'a.0.1', since: '2026-12-01T03:00:00Z', lastClosing: null, billId: null, no: null, soldAt: null, receivedAt: '2026-12-01T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', sellerId: null, sellerName: null, series: null, totalSatang: null, serverTotalSatang: null, reasonCounts: [], reasons: [], lines: [], lineCount: 0, kept: [], ...more })
let queue: BillQueueEntry[]
const came = (why: string) => ({ why, receivedAt: '2026-12-01T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', series: null, seq: null, bytes: 9, isReadable: false, no: null, soldAt: null, sellerId: null, sellerName: null, totalSatang: null })
test.each<[string, Partial<BillQueueEntry>, string[]]>([
  ['that nobody could read', { kept: [came('unreadable')] }, ['/api/bill-queue/labels?ref=a.0.1']], ['that came as two things', { billId: 5, no: 'RX-5', kept: [came('other_content')] }, ['/api/bills/5/labels']], ['of a return', { kept: [came('return_unreadable')] }, []],
])('LBL-04/S37 the labels from the queue, of a bill %s', async (_, more, want) => {
  ;[queue, its.prints] = [[entry(more)], [printed({ person: null, isPersonHidden: true, checks: ['bill_other'], now: ['unknown'] })]]
  await mount(<QueryClientProvider client={new QueryClient()}><BillQueue title="คิว" seesCosts={false} /></QueryClientProvider>)
  await shows('ดูรายการ')
  await click(document.querySelector<HTMLElement>('main li button, li button')!)
  await act(settled)
  expect(buttons().includes(look)).toBe(want.length > 0)
  if (want.length) {
    await push(look)
    await shows('อาจเป็นของรายการในอีกแบบ')
    expect(buttons().filter((each) => each.startsWith('พิมพ์ซ้ำ'))).toEqual([])
  }
  expect(asked).toEqual(want)
})

test('LBL-04/S35 when something came back since, the labels are asked for anew', async () => {
  returned = undefined
  await open()
  await shows('ครั้งที่ 1')
  ;[returned, its.returnedLines] = [true, [1]]
  await push('ลองใหม่')
  await shows('RF-สมมติ')
  await push(look)
  await shows('รายการนี้มีของคืนแล้ว')
  expect(asked).toHaveLength(2)
})
