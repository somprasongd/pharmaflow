// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { thaiDay } from '@/local/clock'
import { openBills } from '@/local/open-bill'
import type { ShiftRow } from '@/local/shift'
import { openStore } from '@/local/store'
import { unlockStore } from '@/local/unlock-store'
import { codeOf, drug, goods, lot, people, setOf, staffName } from '@/samples/sale'
import { choose as type, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { ourDay, TillPage } from './till-page'
import { TillStatus } from './till-status'

// The page to sell on and the store as they are, with a server that is made up. So is every name, price and number.
const till = { shopId: 1, deviceId: 1 }
const pins = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../test/cases/sealed-pin.json'), 'utf8')) as { key: string; checks: { salt: string; value: string; fits: boolean }[] }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
/** 1 may give money back, 2 may not, and 3 is a pharmacist who may. */
const may = [[1, ['refund']], [2, []], [3, ['refund', 'dispense-controlled']]] as const
let set: ReturnType<typeof setOf>
let isAway: boolean
beforeEach(() => {
  localStorage.clear()
  isAway = true
  const lots = [...setOf().lots, lot(101, 10), lot(102, 10, { expiresOn: '2099-06-30' }), lot(103, 10, { expiresOn: '2099-06-30' })]
  set = { ...setOf([...goods, drug], lots), serverTime: Date.now() }
  set.settings.cashRounding = 25
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? Response.json({ ...set, productCount: set.products.length, lotCount: set.lots.length }) : url === '/api/bill-series' ? Response.json({ ...till, series: 'A', isLast: true }) : url === '/api/me' && !isAway ? Response.json({}) : new Response('', { status: 503 }))) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)?.textContent ?? ''
const text = () => document.body.textContent
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const says = (...words: string[]) => shows(() => { for (const each of words) expect(dialog()).toContain(each) })
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name))
const field = (name: string) => find<HTMLInputElement>(`#${[...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(name))!.htmlFor}`)
const choose = (name: string) => click([...document.querySelectorAll<HTMLElement>('[role=radio]')].findLast((each) => each.textContent === name)!)
let presses = 0
const go = async (name: string) => { await shows(() => expect(button(name)).toBeDefined()); await pass(700); presses++; await click(button(name)!) }

async function open({ who = 1, ...its }: { who?: number; salesScope?: 'all' | 'own' | undefined; mayRefund?: boolean; onBills?: (id?: number) => void } = {}) {
  presses = 0
  const more = { salesScope: 'all' as const, ...its }
  const [bills, day] = [openBills(), ourDay()]
  day.tell(true)
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  const unlock = unlockStore(opened)
  const { salt, value } = pins.checks.find((c) => c.fits)!
  const all = may.map(([id, rights]) => ({ id, name: `คนสมมติ ${id}`, roles: [{ role: 'assistant', validUntil: null }], rights: rights.map((right) => ({ right, validUntil: null })), idleSeconds: 120, pinCheck: { salt, value }, salesScope: more.salesScope }))
  await unlock.askAnew()
  const page = <TillPage {...till} deviceCode="A" person={people[who - 1]!} staff={[{ id: who, mayDispense: who === 3, mayOverrideSafety: false, mayExceedDiscount: false }]} mayRefund={who !== 2} staffName={staffName} bills={bills} day={day} {...more} />
  const show = await mount(page)
  await shows(async () => { expect(await opened.db.table('numbers').count()).toBe(1); expect(button('บิลของเครื่องนี้')).toBeDefined(); expect(text()).not.toContain('ชุดเลขบิล') })
  await unlock.askAnew()
  expect(await unlock.take({ deviceId: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), key: pins.key, people: all }, (await unlock.asking()) as Parameters<typeof unlock.take>[1])).toBe('kept')
  const [kept, rows] = [opened.db.table<KeptBill, string>('bills'), opened.db.table<ShiftRow, string>('shifts')]
  return { opened, kept, rows, returns: () => rows.filter((r) => r.kind === 'return').toArray(), hide: () => show(null) }
}
type Page = Awaited<ReturnType<typeof open>>
async function sell(id = 1, unit: 1 | 2 = 1) {
  await scan(codeOf(id, unit))
  await press('F4')
  await press('Enter')
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  await pass(300)
  await click(button('เริ่มบิลใหม่')!)
  await shows(() => expect(document.querySelector('[role=dialog]')).toBeNull())
}
/** So many bills as one that was sold, with later numbers. */
async function many({ kept }: Page, count: number) {
  const all = await kept.toArray()
  const first = all[0]
  await kept.bulkAdd(Array.from({ length: count }, (_, i) => { const no = first!.no.replace(/\d+$/, String(all.length + 1 + i).padStart(6, '0')); return { ...first!, id: uuid(i), seq: first!.seq + 100 + i, no, content: { ...first!.content, no } } }))
}
const line = () => find('[data-slot=till-status]').textContent
const rowsShown = () => [...find('ul[aria-label="บิลของเครื่องนี้"]').children].map((each) => each.textContent)
/** The last bill, with what it says of its lines. */
async function change({ kept }: Page, more: Partial<KeptBill['content']['lines'][number]>) {
  const [its] = await kept.toArray()
  await kept.update(its!.id, { content: { ...its!.content, lines: its!.content.lines.map((l) => ({ ...l, ...more })) } })
}
const toBill = async () => { await go('บิลของเครื่องนี้'); await go('RX-'); await says('ยอดบิล') }

test('BIL-03/S111 BIL-03/S112 the bills of this device are one press away from an empty bill, the last one first, and say nothing of the goods', async () => {
  const page = await open()
  await sell()
  await sell()
  await many(page, 2)
  await go('บิลของเครื่องนี้')
  await shows(() => expect(rowsShown()).toHaveLength(4))
  expect(rowsShown().map((each) => /-(\d{6})/.exec(each)![1])).toEqual(['000004', '000003', '000002', '000001'])
  expect(rowsShown()[0]).toMatch(/ · 1 รายการ45\.00$/)
  expect(dialog()).not.toContain('Demo')
  await click(find('[aria-label="ปิด"]'))
  await scan(codeOf(1))
  expect(button('บิลของเครื่องนี้')).toBeUndefined()
})

test('BIL-03/S112 the list, the bill and the dialog to give goods back go with the page when the screen is locked', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('คืนสินค้า')
  await says('เหตุผลที่คืน')
  await page.hide()
  expect(text()).toBe('')
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

test('BIL-03/S112 nothing is given back when the screen is locked after the press and before it is kept', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  const first = fetch
  let fail: (() => void) | undefined
  vi.stubGlobal('fetch', (async (url: string) => { if (url !== '/api/me') return first(url); await new Promise<void>((done) => { fail = done }); return new Response('', { status: 503 }) }) as typeof fetch)
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await shows(() => expect(fail).toBeDefined())
  await page.hide()
  fail?.()
  await settled()
  expect(await page.returns()).toEqual([])
})

test('BIL-03/S113 a bill is found by its last digits, in Thai ones too, and no more than 50 are shown at once', async () => {
  const page = await open()
  await go('บิลของเครื่องนี้')
  await says('เครื่องนี้ยังไม่มีบิล · บิลอื่นต้องต่อเซิร์ฟเวอร์ แล้วคืนที่หน้าบิล')
  await click(find('[aria-label="ปิด"]'))
  await sell()
  await many(page, 60)
  await page.kept.add({ id: uuid(999), state: 'odd' } as unknown as KeptBill)
  await go('บิลของเครื่องนี้')
  await says('แสดง 50 ใบล่าสุดจาก 61 ใบ', 'มีบิล 1 ใบที่อ่านไม่ได้')
  expect(rowsShown()).toHaveLength(50)
  await type(field('เลขท้ายบิล'), '๐๑')
  expect(rowsShown().map((each) => /-(\d{6})/.exec(each)![1])).toEqual(['000001'])
  await type(field('เลขท้ายบิล'), '99')
  await says('ไม่พบเลขนี้ในบิลที่เครื่องนี้เก็บไว้ · บิลอื่นต้องต่อเซิร์ฟเวอร์ แล้วคืนที่หน้าบิล')
  expect(dialog()).not.toContain('คุณ')
})

test.each([['own', false, false], ['own', true, false], [undefined, false, true]] as const)('BIL-03/S126 BIL-03/S128 who sees %s bills, with a server %s, gets only those that they sold, and is told so', async (salesScope, isThere, isUnknown) => {
  const page = await open({ salesScope })
  await sell()
  await many(page, 2)
  await page.kept.where('id').anyOf([uuid(0), uuid(1)]).modify((b) => { b.content.seller = 3 })
  isAway = !isThere
  await go('บิลของเครื่องนี้')
  await shows(() => expect(rowsShown()).toHaveLength(1))
  await says('เฉพาะบิลที่คุณขาย')
  expect(dialog().includes('ต่อเซิร์ฟเวอร์ให้ได้ก่อน')).toBe(isUnknown)
  await type(field('เลขท้ายบิล'), '02')
  await says('ไม่พบเลขนี้ในบิลที่คุณขายและเครื่องนี้เก็บไว้')
})

test('BIL-03/S114 whoever may not give money back sees the bill and who can, and no button for it', async () => {
  const page = await open({ who: 2 })
  await sell()
  await toBill()
  await says('Demo Alpha (สมมติ) · 1 แผง', 'ให้คนที่มีสิทธิ์คืนเงินทำ')
  expect([button('คืนสินค้า'), button('ยกเลิกทั้งบิล')]).toEqual([undefined, undefined])
  expect(await page.returns()).toEqual([])
})

test('BIL-03/S115 with a server that answers it is done on the page of bills, at this very bill', async () => {
  const onBills = vi.fn<(id?: number) => void>()
  const page = await open({ onBills })
  await sell()
  isAway = false
  await toBill()
  await says('บิลนี้ยังส่งไม่ถึงเซิร์ฟเวอร์', 'รอให้ส่งถึงก่อน')
  expect(button('ไปหน้าบิล')).toBeUndefined()
  await page.kept.toCollection().modify({ serverId: 77 })
  await says('ต่อเซิร์ฟเวอร์ได้ คืนที่หน้าบิล')
  expect([button('คืนสินค้า'), button('ยกเลิกทั้งบิล')]).toEqual([undefined, undefined])
  await go('ไปหน้าบิล')
  expect(onBills.mock.calls).toEqual([[77]])
})

test('BIL-03/S115 what this device does not know is told, and nothing can be given back', async () => {
  const page = await open()
  await sell()
  await page.kept.toCollection().modify({ why: 'other' })
  await toBill()
  await says('คืนบิลนี้ที่เครื่องนี้ไม่ได้', 'เครื่องนี้ไม่รู้ว่าบิลนี้เหลือคืนได้เท่าไร')
  expect(button('ยกเลิกทั้งบิล')).toBeUndefined()
})

test('BIL-03/S116 BIL-03/S117 BIL-03/S123 the whole bill is cancelled with five presses, and it is told what to give and that the return waits', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('ยกเลิกบิล คืนเงิน 45.00')
  expect(presses).toBe(5)
  await says('คืนแล้ว ให้เงินลูกค้า 45.00 บาท', 'เงินสด 45.00 บาท', 'ใบคืนรอส่ง', 'เลขใบคืนจะออกตอนนั้น', 'อาจส่งเข้าคิวให้คนตรวจ')
  const [its, ...rest] = await page.returns()
  expect(rest).toEqual([])
  expect(JSON.parse(its!.text)).toMatchObject({ reason: 'ลูกค้าเปลี่ยนใจ', staffId: 1, isVoid: true, amountSatang: 4500, lines: [{ line: 1, lotId: 1, qty: 1, condition: 'unchecked' }], payments: [{ method: 'cash', amountSatang: 4500 }] })
  await go('จ่ายแล้ว')
  await says('คืนที่เครื่องนี้แล้ว', 'คืนเงิน 45.00 บาท · ยกเลิกทั้งบิล · รอส่ง', 'คืนครบแล้ว')
  await says(`กดคืนโดย ${staffName(1)}`, 'เครื่องนี้ไม่ได้จดว่าให้เงินลูกค้าแล้วหรือยัง ถ้าไม่แน่ใจให้ถามคนที่กดคืนก่อน')
  expect([button('ยกเลิกทั้งบิล'), button('คืนสินค้า')]).toEqual([undefined, undefined])
  await click(find('[aria-label="กลับไปรายการบิล"]'))
  await shows(() => expect(rowsShown()[0]).toContain('คืนที่เครื่องนี้แล้ว 45.00 บาท'))

  await pass(10_000)
  await shows(() => expect(line()).toMatch(/รอส่ง (1 บิล และ )?ใบคืน 1 ใบ/))
  await act(async () => { await page.rows.update(its!.id, { sentTo: 'demo', isKept: true }); await settled() })
  await shows(() => expect(line()).not.toContain('ใบคืน'))
  await go('RX-')
  await says('คืนเงิน 45.00 บาท · ยกเลิกทั้งบิล · เซิร์ฟเวอร์เก็บไว้ในคิวตรวจบิล รอคนตรวจ')
})

test('BIL-03/S116 BIL-03/S121 BIL-03/S122 a part comes back with five presses and its quantity, then the rest of what they paid', async () => {
  const page = await open()
  await sell(1, 2)
  await toBill()
  await go('คืนสินค้า')
  await says('ยอดสินค้าจะเปลี่ยนเมื่อใบคืนถึงเซิร์ฟเวอร์')
  await click(button('ใส่เป็นหน่วยฐาน')!)
  await type(field('จำนวนที่คืน'), '3')
  await choose('ขายต่อได้')
  await says('กลับล็อตเดิมเมื่อใบคืนถึงเซิร์ฟเวอร์', 'ตามที่จ่ายมา: เงินสด 120.00')
  await go('หยิบหรือคิดเงินผิด')
  await go('คืนสินค้า คืนเงิน 120.00')
  await says('ให้เงินลูกค้า 120.00 บาท')
  expect(presses).toBe(5)
  await go('จ่ายแล้ว')
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('ยกเลิกบิล คืนเงิน 280.00')
  await says('ให้เงินลูกค้า 280.00 บาท')
  expect((await page.returns()).map((r) => [r.gave!.lines[0]!.qty, r.gave!.isVoid]).toSorted()).toEqual([[3, false], [7, true]])
})

test('PAY-08/S69 while the server is away the time stands with the shift on a narrow page, as what waits takes the line, and nowhere twice', async () => {
  const show = await mount(null)
  const wordsOf = async (more: Partial<Parameters<typeof TillStatus>[0]>) => {
    await show(<TillStatus away={{ kind: 'warn', title: 'เน็ตหลุด', text: '' }} isAsked waiting={0} returns={1} shift={{ is: 'open', shift: { id: 'a', openedAt: 0, staffId: 1, isByProgram: false, floatSatang: null } }} cutoff="ใกล้ถึงเวลาปิดยอด 18:00" at={0} {...more} />)
    return [...find('[data-slot=till-status]').querySelectorAll('[class="sm:hidden"], [class="max-sm:hidden"]')].map((each) => [each.className, each.textContent])
  }
  expect(await wordsOf({})).toEqual([['max-sm:hidden', 'ใกล้ถึงเวลาปิดยอด 18:00 · '], ['sm:hidden', 'รอบขาย ปิดยอด 18:00'], ['max-sm:hidden', 'รอบขาย ยังไม่นับเงิน']])
  for (const more of [{ away: undefined }, { returns: 0 }, { cutoff: null }, { cutoff: 'ถึงเวลาปิดยอดแล้ว 18:00' }]) expect(await wordsOf(more)).toEqual([])
})
test('PAY-08/S67 PAY-08/S69 BIL-03/S114 the line says the time and the returns, and a dialog that is open when the shift is cut gives back in the next one', async () => {
  let now = Date.parse(`${thaiDay(Date.now())}T17:50:00+07:00`)
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  Object.assign(set.settings, { cutoffs: { mode: 'cut', times: [{ minute: 18 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: now - 86_400_000 }] } })
  set.serverTime = now
  const page = await open()
  await sell(1, 2)
  await toBill()
  const some = async () => {
    await go('คืนสินค้า')
    if (button('ใส่เป็นหน่วยฐาน')) await click(button('ใส่เป็นหน่วยฐาน')!) // less than a box is in pieces already
    await type(field('จำนวนที่คืน'), '3')
    await go('ลูกค้าเปลี่ยนใจ')
  }
  await some()
  await go('คืนสินค้า คืนเงิน 120.00')
  await go('จ่ายแล้ว')
  await says('คืนที่เครื่องนี้แล้ว')
  await pass(15_000)
  await shows(() => expect(line()).toMatch(/^.*ใกล้ถึงเวลาปิดยอด 18:00 · .*ใบคืน 1 ใบ/))
  await some()
  now += 600_000
  await pass(15_000)
  const kinds = async () => (await page.rows.toArray()).toSorted((a, b) => a.seq - b.seq).map((r) => [r.kind, r.shiftId])
  await shows(async () => expect((await kinds()).map(([kind]) => kind)).toEqual(['open', 'return', 'cut']))
  expect([field('จำนวนที่คืน').value, field('เหตุผลที่คืน').value]).toEqual(['3', 'ลูกค้าเปลี่ยนใจ'])
  await go('คืนสินค้า คืนเงิน 120.00')
  await says('คืนแล้ว ให้เงินลูกค้า 120.00 บาท')
  expect(dialog()).not.toContain('ตัดยอด')
  const [first, before, cut, after] = await kinds()
  expect([before, after]).toEqual([['return', first![1]], ['return', cut![1]]])
  await go('จ่ายแล้ว')
  await shows(() => expect(dialog().match(/กดคืนโดย/g)).toHaveLength(2))
  expect(dialog().match(/เงินสดนี้เป็นของรอบขายที่ตัดยอดไปแล้ว/g)).toHaveLength(1)
  expect(dialog()).not.toContain('แจ้งคนที่นับเงิน')
})

test('BIL-03/S114 BIL-03/S117 a page that went before anybody was told shows the return when it is opened again', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ให้เงินลูกค้า 45.00 บาท')
  await page.hide()
  await open()
  await go('บิลของเครื่องนี้')
  await shows(() => expect(rowsShown()[0]).toContain('คืนที่เครื่องนี้แล้ว 45.00 บาท'))
  await go('RX-')
  await says('คืนที่เครื่องนี้แล้ว', 'คืนเงิน 45.00 บาท · ยกเลิกทั้งบิล · รอส่ง', 'คืนครบแล้ว')
  expect([button('ยกเลิกทั้งบิล'), button('คืนสินค้า')]).toEqual([undefined, undefined])
})

test('BIL-03/S118 what this device refuses is not a return, and says why', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  isAway = false
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ยังไม่ได้คืน ห้ามจ่ายเงิน', 'ต่อเซิร์ฟเวอร์ได้แล้ว ปิดหน้าต่างนี้ แล้วคืนที่หน้าบิล')
  isAway = true
  await page.opened.db.table('unlock').clear()
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ยังไม่ได้คืน ห้ามจ่ายเงิน', 'ให้คนที่มีสิทธิ์คืนเงินใส่ PIN')
  expect(await page.returns()).toEqual([])
})

test('BIL-03/S118 after something else came back meanwhile the new amount is told, and only the next press gives it', async () => {
  const page = await open()
  await sell()
  await page.kept.toCollection().modify(({ content }) => { content.total = 4000; content.payments![0]!.amount = 4000; Object.assign(content.lines[0]!, { qty: 3, total: 4000, picked: null }) })
  await toBill()
  await go('คืนสินค้า')
  await type(field('จำนวนที่คืน'), '1')
  await go('ลูกค้าเปลี่ยนใจ')
  const [[bill], [first]] = [await page.kept.toArray(), (await page.rows.toArray()).filter((r) => r.kind === 'open')]
  await page.rows.add({ ...first!, id: uuid(1), seq: 90, kind: 'return', amountSatang: 1350, text: '{"payments":[{"method":"cash","channel":null,"amountSatang":1350}]}', gave: { bill: bill!.id, no: bill!.no, amountSatang: 1350, isVoid: false, lines: [{ line: 1, lotId: null, qty: 1, condition: 'unchecked' }] } })
  await go('คืนสินค้า คืนเงิน 13.50')
  await says('ยอดคืนเปลี่ยนเป็น 13.25 บาท ยังไม่ได้คืน ห้ามจ่ายเงิน')
  expect(await page.returns()).toHaveLength(1)
  await act(async () => { await settled() }) // a press is too early just after the bill changed
  await go('คืนสินค้า คืนเงิน 13.25')
  await says('ให้เงินลูกค้า 13.25 บาท')
  expect(await page.returns()).toHaveLength(2)
})

test('BIL-03/S118 that no money is to be given stays until somebody closes it, and nothing opens over the next bill', async () => {
  const page = await open()
  await sell()
  await many(page, 1)
  await go('บิลของเครื่องนี้')
  await shows(() => expect(rowsShown()).toHaveLength(2))
  await click([...document.querySelectorAll('button')].find((each) => each.textContent.includes('-000002'))!)
  await says('ยอดบิล')
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  await page.kept.toCollection().modify((b) => { if (b.id === uuid(0)) b.why = 'other' })
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ยังไม่ได้คืน ห้ามจ่ายเงิน', 'เครื่องนี้ไม่รู้ว่าบิลนี้เหลือคืนได้เท่าไร')
  await act(async () => { await settled() })
  await says('ห้ามจ่ายเงิน')
  await click(button('ไม่ทำ')!)
  await says('คืนบิลนี้ที่เครื่องนี้ไม่ได้')
  await click(find('[aria-label="กลับไปรายการบิล"]'))
  await shows(() => expect(rowsShown()).toHaveLength(2))
  await click([...document.querySelectorAll('button')].find((each) => each.textContent.includes('-000001'))!)
  await shows(() => expect(button('ยกเลิกทั้งบิล')).toBeDefined())
  expect([dialog().includes('ยอดบิล'), document.querySelectorAll('[role=dialog]').length]).toEqual([true, 1])
})

test('BIL-03/S119 what could not be kept is not a return, and the next press makes one', async () => {
  const page = await open()
  await sell()
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await go('ลูกค้าเปลี่ยนใจ')
  const real = IDBObjectStore.prototype.add
  const full = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value) { if (this.name === 'shifts') throw new DOMException('full', 'QuotaExceededError'); return real.call(this, value) })
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ยังไม่ได้ส่ง ห้ามจ่ายเงิน')
  full.mockRestore()
  expect(await page.returns()).toEqual([])
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ให้เงินลูกค้า 45.00 บาท')
  expect(await page.returns()).toHaveLength(1)
})

test('BIL-03/S120 BIL-03/S121 lots are told apart by the day on the box, and a drug is sold again only when a pharmacist gives it back', async () => {
  const page = await open()
  await sell()
  const drugs = { product: 10, name: 'Demo Drug A (สมมติ)', qty: 4, total: 4500, discount: 0, picked: [{ lot: 101, qty: 1 }, { lot: 102, qty: 3 }] }
  await change(page, drugs)
  await toBill()
  await go('คืนสินค้า')
  await says('ดูวันหมดอายุบนกล่องที่ลูกค้านำมา', 'หมดอายุ 31 ม.ค. 2642', 'หมดอายุ 30 มิ.ย. 2642')
  await type(field('จำนวนที่คืน'), '2')
  expect([...document.querySelectorAll('[role=radio]')].map((each) => each.textContent)).toEqual(['ยังไม่ตรวจ', 'ขายต่อไม่ได้'])
  await go('ลูกค้าเปลี่ยนใจ')
  await go('คืนสินค้า คืนเงิน 22.50')
  await says('ให้เงินลูกค้า 22.50 บาท')
  expect((await page.returns())[0]!.gave!.lines).toMatchObject([{ line: 1, lotId: 102, qty: 2 }])
})

test('BIL-03/S121 a pharmacist may say that a drug can be sold again', async () => {
  const page = await open({ who: 3 })
  await sell()
  await change(page, { product: 10, picked: [{ lot: 101, qty: 1 }] })
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await choose('ขายต่อได้')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('ยกเลิกบิล คืนเงิน 45.00')
  await says('ให้เงินลูกค้า 45.00 บาท')
  expect(JSON.parse((await page.returns())[0]!.text)).toMatchObject({ lines: [{ lotId: 101, condition: 'sellable' }] })
})

test('BIL-03/S121 a whole bill that can be sold again takes only what can be, and the rest has to be looked at', async () => {
  const page = await open()
  await sell()
  const [bill] = await page.kept.toArray()
  const [one] = bill!.content.lines
  await page.kept.update(bill!.id, { content: { ...bill!.content, total: 9000, payments: [{ ...bill!.content.payments![0]!, amount: 9000 }], lines: [one!, { ...one!, product: 10, name: 'Demo Drug A (สมมติ)', picked: [{ lot: 101, qty: 1 }] }] } })
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await choose('ขายต่อได้')
  await says('ของที่เครื่องนี้ให้ขายต่อไม่ได้เข้าที่กักสินค้าเป็น “ยังไม่ตรวจ”')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('ยกเลิกบิล คืนเงิน 90.00')
  await says('ให้เงินลูกค้า 90.00 บาท')
  expect((await page.returns())[0]!.gave!.lines).toMatchObject([{ line: 1, condition: 'sellable' }, { line: 2, lotId: 101, condition: 'unchecked' }])
})

test('BIL-03/S120 lots with the same day are one, that nobody knows, and it is sent so', async () => {
  const page = await open()
  await sell()
  await change(page, { product: 10, qty: 4, picked: [{ lot: 102, qty: 1 }, { lot: 103, qty: 3 }] })
  await toBill()
  await go('คืนสินค้า')
  await says('ไม่ทราบล็อต', 'คืนได้อีก 4 แผง')
  expect(dialog()).not.toContain('ดูที่กล่อง')
  await type(field('จำนวนที่คืน'), '4')
  await go('ลูกค้าเปลี่ยนใจ')
  await go('คืนสินค้า คืนเงิน 45.00')
  await says('ให้เงินลูกค้า 45.00 บาท')
  expect(JSON.parse((await page.returns())[0]!.text)).toMatchObject({ lines: [{ line: 1, lotId: null, qty: 4 }] })
})

test('BIL-03/S122 BIL-03/S125 when nobody knows how it went back before, somebody chooses, and nothing to give says why', async () => {
  const page = await open()
  await sell()
  await change(page, { qty: 3 })
  const [bill] = await page.kept.toArray()
  const [first] = (await page.rows.toArray()).filter((r) => r.kind === 'open')
  const gave = { bill: bill!.id, no: bill!.no, amountSatang: 2000, isVoid: false, lines: [{ line: 1, lotId: null, qty: 1, condition: 'unchecked' as const }] }
  await page.rows.add({ ...first!, id: uuid(1), seq: 90, kind: 'return', amountSatang: 2000, text: '{', gave })
  await toBill()
  await go('คืนสินค้า')
  await says('คืนได้อีก 2 แผง')
  await type(field('จำนวนที่คืน'), '1')
  await says('ไม่ทราบว่าควรคืนทางใด เลือกวิธี')
  await click(button('ไม่ทำ')!)
  await page.rows.update(uuid(1), { gave: { ...gave, amountSatang: 4500 }, amountSatang: 4500 })
  await click(find('[aria-label="กลับไปรายการบิล"]'))
  await go('RX-')
  await go('คืนสินค้า')
  await type(field('จำนวนที่คืน'), '1')
  await says('ไม่มีเงินต้องคืน · คืนเงินไปแล้ว 45.00 จากที่จ่ายมา 45.00 บาท')
})

test('BIL-03/S124 a scan over the list goes into no bill and presses nothing, and that is told', async () => {
  const page = await open()
  await sell()
  await go('บิลของเครื่องนี้')
  await shows(() => expect(rowsShown()).toHaveLength(1))
  await scan(codeOf(1))
  await says('ยังไม่ได้ใส่สินค้าที่ยิง', 'ของที่ยิงขณะดูบิล')
  expect(rowsShown()).toHaveLength(1)
  await click(find('[aria-label="ปิด"]'))
  await toBill()
  await go('ยกเลิกทั้งบิล')
  await scan(codeOf(1))
  await says('เหตุผลที่ยกเลิก', 'ยังไม่ได้ใส่สินค้าที่ยิง')
  await click(button('ไม่ทำ')!)
  await click(find('[aria-label="ปิด"]'))
  expect(button('บิลของเครื่องนี้')).toBeDefined()
  expect(await page.returns()).toEqual([])
})
