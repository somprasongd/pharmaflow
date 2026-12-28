// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { newKey } from '@/local/new-key'
import { openBills } from '@/local/open-bill'
import type { ShiftRow, What } from '@/local/shift'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { codeOf, price, setOf, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { TillPage } from './till-page'
import { timeOf } from './till-words'

// The dialog over the page to sell on, with the store of the program and no server but for the data to sell with. Every name, price and number is made up. One costs 45.00.
const [code, till] = [codeOf(1), { shopId: 1, deviceId: 1 }]
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  const set = { ...setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500)])], setOf().lots.slice(0, 1)), serverTime: Date.now(), productCount: 1, lotCount: 1 }
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? new Response(JSON.stringify(set)) : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true })) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 }))) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const says = (words: string) => shows(() => expect(dialog()).toContain(words))
const line = () => find('[data-slot=till-status]')
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name))!
const field = (name: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(name)); return document.getElementById(its!.htmlFor) as HTMLInputElement }
const radio = async (name: string) => { await click([...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')].find((each) => each.textContent === name)!); await pass(300) }
const own = { mayMoveCash: true, seesExpected: true }
async function selling(rights = {}) {
  const bills = openBills()
  const page = (its = {}) => <TillPage {...till} deviceCode="A" bills={bills} person={{ id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={(id) => (id === 1 ? 'คนสมมติ' : null)} {...its} />
  const show = await mount(page(rights))
  await shows(() => expect(line().querySelector('button')).not.toBeNull())
  const { db, ...rest } = openStore()
  onTestFinished(() => db.close())
  await until(async () => expect(await db.table('numbers').count()).toBe(1))
  const store = shiftStore({ db, ...rest })
  /** From another tab. */
  const adds = async (what: What, shiftId: string | null) => expect(await store.add({ till, id: newKey(), shiftId, staffId: 2, at: Date.now(), what })).toMatchObject({ is: 'added' })
  const does = (what: What, shiftId: string | null) => act(() => adds(what, shiftId))
  const rows = async () => (await db.table<ShiftRow, string>('shifts').toArray()).toSorted((a, b) => a.seq - b.seq)
  return { db, adds, does, rows, sees: (its = {}) => show(page(its)), lock: () => show(null) }
}
const sent = (row: ShiftRow | undefined) => JSON.parse(row!.text) as Record<string, unknown>
const see = async () => { await click(line().querySelector('button')!); await says('กลับไปขายต่อ'); await pass(300) }
/** A shift with so much in it at first is open, and so is the dialog. */
async function opened(rights = {}, amountSatang: number | null = 50_000) {
  const page = await selling(rights)
  await page.does({ kind: 'open', amountSatang }, null)
  await see()
  await says('เปิดโดย')
  return { ...page, shiftId: (await page.rows())[0]!.shiftId }
}
const count = async (typed: string) => { await choose(field('เงินที่นับได้'), typed); field('เงินที่นับได้').focus(); await press('Enter') }

test.each([['', null, 'ไม่ทราบ'], ['0', 0, '0.00'], ['1,250.50', 125_050, '1,250.50']])('PAY-03/S61 PAY-03/S67 with "%s" typed a person opens the shift, and nothing typed is never 0', async (typed, satang, words) => {
  const { rows } = await selling()
  await see()
  expect(document.activeElement).toBe(field('เงินทอนในลิ้นชัก'))
  await choose(field('เงินทอนในลิ้นชัก'), typed)
  await press('Enter')
  await press('Enter', { after: 20 })
  await press('Enter', { repeat: true })
  await says('เปิดรอบแล้ว')
  await says(`เงินเริ่มต้น${words}`)
  const all = await rows()
  expect([all.length, sent(all[0])]).toMatchObject([1, { kind: 'open', amountSatang: satang, staffId: 1 }])
  expect(sent(all[0])).not.toHaveProperty('isByProgram')
})
test('PAY-03/S67 two presses that open the dialog open no shift, and what could not be kept is told, stays typed, and is there once after the next press', async () => {
  const { rows } = await selling()
  await click(line().querySelector('button')!)
  await says('กลับไปขายต่อ')
  await act(async () => { field('เงินทอนในลิ้นชัก').form!.requestSubmit() })
  await act(settled)
  expect([await rows(), dialog().includes('เปิดรอบแล้ว')]).toEqual([[], false])
  await pass(300)
  await choose(field('เงินทอนในลิ้นชัก'), '500')
  const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  await press('Enter')
  await says('ยังไม่ได้บันทึก')
  broken.mockRestore()
  expect([field('เงินทอนในลิ้นชัก').value, await rows()]).toEqual(['500', []])
  await press('Enter')
  await says('เปิดรอบแล้ว')
  await click(button('กลับไปขายต่อ'))
  await see()
  expect((await rows()).length).toBe(1)
})
test('PAY-03/S62 PAY-03/S66 PAY-03/S69 cash goes out with a reason, also more than there should be, is listed, and closing or a lock keeps nothing', async () => {
  const { rows, lock, sees } = await opened(own)
  const at = (await rows())[0]!.at
  for (const words of [`เปิดเมื่อ${timeOf(at)}`, 'เปิดโดยคนเลข 2 ชื่อไม่ทราบ', 'เงินเริ่มต้น500.00', 'เงินที่ควรมี500.00']) expect(dialog()).toContain(words)
  await radio('เงินออก')
  await choose(field('เงินออก'), '0')
  await click(button('บันทึกเงินออก'))
  for (const words of ['ต้องมากกว่า 0', 'เลือกหรือพิมพ์เหตุผล']) expect(dialog()).toContain(words)
  expect(document.querySelectorAll('[aria-label=เหตุผลที่ใช้บ่อย] button')).toHaveLength(4)
  await choose(field('เงินออก'), '600')
  await click(button('นำฝากธนาคาร'))
  expect(field('เหตุผล').value).toBe('นำฝากธนาคาร')
  await radio('เงินเข้า')
  expect([field('เงินเข้า').value, field('เหตุผล').value]).toEqual(['', ''])
  await choose(field('เงินเข้า'), '700')
  await click(button('กลับไปขายต่อ'))
  await see()
  await radio('เงินออก')
  await choose(field('เงินออก'), '600')
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  await lock()
  await sees(own)
  await shows(() => expect(line().querySelector('button')).not.toBeNull())
  await see()
  expect([field('เงินที่นับได้').value, (await rows()).length]).toEqual(['', 1])
  await radio('เงินออก')
  await choose(field('เงินออก'), '600')
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  field('เหตุผล').focus()
  for (const _ of [1, 2]) await press('Enter') // the first goes on to the button
  await says('บันทึกเงินออกแล้ว')
  await says('เงินที่ควรมี-100.00')
  expect(dialog()).toContain('ออก 600.00 · เหตุผลสมมติ · คนสมมติ')
  expect(sent((await rows())[1])).toMatchObject({ kind: 'cash_out', amountSatang: 60_000, reason: 'เหตุผลสมมติ', staffId: 1 })
})
test('PAY-03/S63 notes and coins are counted one kind after the other, and a kind that was left empty is not sent as 0', async () => {
  const { rows } = await opened(own)
  await click(button('นับธนบัตรและเหรียญ'))
  await click(button('บันทึกการนับ'))
  expect(dialog()).toContain('ใส่จำนวนที่นับได้')
  for (const [typed, words] of [['1.5', 'ต้องเป็นเลขเต็ม'], ['ก', 'ต้องเป็นเลขเต็ม'], ['12345678', 'มากเกินไป']] as const) { await choose(field('100 บาท'), typed); expect(dialog()).toContain(words) }
  await choose(field('100 บาท'), '4')
  field('100 บาท').focus()
  await press('Enter')
  for (let n = 0; n < 11; n++) await press('Enter', { repeat: true })
  expect([document.activeElement, (await rows()).length]).toEqual([field('50 บาท'), 1])
  await choose(field('50 บาท'), '0')
  await choose(field('25 สตางค์'), '3')
  expect(dialog()).toContain('รวม 400.75 บาท ไม่รวมช่องที่ว่าง')
  await click(button('บันทึกการนับ'))
  await says('ขาด 99.25 บาท')
  expect(sent((await rows())[1])).toMatchObject({ amountSatang: 40_075, pieces: [{ valueSatang: 10_000, qty: 4 }, { valueSatang: 5_000, qty: 0 }, { valueSatang: 25, qty: 3 }] })
})
test('PAY-03/S64 PAY-03/S71 whoever may see it hears after each count whether that is right, and that nobody can tell before the first one', async () => {
  await opened(own, null)
  expect(dialog()).toContain('เงินที่ควรมีไม่ทราบ ยังไม่รู้เงินเริ่มต้น')
  for (const [typed, words] of [['500', 'เทียบไม่ได้'], ['500', 'ตรงกับเงินที่ควรมี'], ['500.25', 'เกิน 0.25'], ['0', 'ขาด 500.00']] as const) {
    await count(typed)
    await says(words)
    await says('เงินเริ่มต้น500.00 (คิดจากการนับ)')
    await click(button('ทำรายการอื่น'))
    await pass(300)
  }
})
test('PAY-03/S65 who may not see it is told the same after each count, and what was shown goes with the right', async () => {
  const { sees } = await opened({}, null)
  expect(document.querySelectorAll('[role=dialog] [role=radio]')).toHaveLength(0)
  const told: string[] = []
  for (const typed of ['500', '500', '499', '501']) {
    await count(typed)
    await says('บันทึกการนับแล้ว')
    await says('เงินเริ่มต้นไม่แสดง')
    told.push(dialog().replace(`${typed}.00`, ''))
    await click(button('ทำรายการอื่น'))
    await pass(300)
  }
  expect([new Set(told).size, told[0]!.includes('เงินที่ควรมีไม่แสดง'), /ขาด|เกิน|ตรงกับ/.test(told[0]!)]).toEqual([1, true, false])
  await sees(own)
  await count('400')
  await says('ขาด 100.00')
  await sees({})
  await says('เงินที่ควรมีไม่แสดง')
  for (const words of ['ขาด', '500.00']) expect(dialog()).not.toContain(words)
})
test('PAY-03/S68 what another tab does changes how much there should be and leaves what is typed, and another shift is told, with nothing kept in it', async () => {
  const { adds, does, rows, shiftId } = await opened(own)
  await choose(field('เงินที่นับได้'), '700')
  await does({ kind: 'cash_in', amountSatang: 20_000, reason: 'สมมติ' }, shiftId)
  await says('เงินที่ควรมี700.00')
  expect([field('เงินที่นับได้').value, dialog().includes('รอบขายเปลี่ยนไปแล้ว')]).toEqual(['700', false])
  await does({ kind: 'close', amountSatang: 0 }, shiftId)
  await does({ kind: 'open', amountSatang: 100 }, null)
  await says('รอบขายเปลี่ยนไปแล้ว')
  await says('เงินเริ่มต้น1.00')
  expect(field('เงินที่นับได้').value).toBe('')
  // Now the press comes before the page shows that there is another one.
  const now = (await rows()).at(-1)!.shiftId
  await choose(field('เงินที่นับได้'), '1')
  await pass(300)
  await act(async () => {
    await adds({ kind: 'close', amountSatang: 0 }, now)
    await adds({ kind: 'open', amountSatang: 200 }, null)
    field('เงินที่นับได้').form!.requestSubmit()
  })
  await says('รอบขายเปลี่ยนไปแล้ว')
  await says('เงินเริ่มต้น2.00')
  expect((await rows()).filter((r) => r.kind === 'count')).toEqual([])
})
test('PAY-03/S70 a shift that cannot be read is told, and whoever is here begins a new one', async () => {
  const { db, rows, shiftId } = await opened()
  await act(async () => { await db.table('shifts').toCollection().modify({ at: null }) })
  await says('อ่านรอบขายในเครื่องนี้ไม่ได้ ขายต่อได้')
  expect(dialog()).toContain('คนสมมติ เป็นคนเริ่ม')
  await pass(300)
  await click(button('เริ่มรอบใหม่'))
  await says('เปิดรอบแล้ว')
  await shows(() => expect(line().textContent).toContain('รอบขาย ยังไม่นับเงิน'))
  const all = await rows()
  expect([all.length, all[0]!.shiftId === shiftId, all[1]!.staffId]).toEqual([2, true, 1])
})
test('PAY-03/S74 a scan over the dialog is no amount and presses nothing, wherever the focus is, and the dialog says that it is not in the bill', async () => {
  const { rows } = await opened(own)
  await choose(field('เงินที่นับได้'), '50')
  for (const at of [field('เงินที่นับได้'), button('บันทึกการนับ'), find('[role=dialog] [role=radio][tabindex="0"]')]) { at.focus(); await scan(code) }
  await act(settled)
  expect([field('เงินที่นับได้').value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), (await rows()).length]).toEqual(['50', true, 1])
  // As slow as a person.
  for (const slow of [code, '20000004', '01234565', '00000505', '0012345678905']) {
    field('เงินที่นับได้').focus()
    for (let n = 1; n <= slow.length; n++) await choose(field('เงินที่นับได้'), slow.slice(0, n))
    await press('Enter', { after: 100 })
    expect(dialog()).toMatch(/อ่านจำนวนเงินไม่ได้|มากเกินไป/)
  }
  await click(button('นับธนบัตรและเหรียญ'))
  await choose(field('100 บาท'), '00012345')
  await click(button('บันทึกการนับ'))
  expect([dialog().includes('มากเกินไป'), (await rows()).length]).toEqual([true, 1])
  await click(button('ใส่ยอดรวมแทน'))
  await count('0500')
  await says('ตรงกับเงินที่ควรมี')
})
test('PAY-03/S76 a store that cannot be read for a while is no damaged shift: what is typed stays, and a new try shows it again', async () => {
  const { db } = await opened(own)
  await choose(field('เงินที่นับได้'), '700')
  const real = IDBTransaction.prototype.objectStore
  const breaks = () => vi.spyOn(IDBTransaction.prototype, 'objectStore').mockImplementation(function (this: IDBTransaction, name) { if (this.mode === 'readonly' && name === 'shifts') throw new DOMException('', 'UnknownError'); return real.call(this, name) })
  const [failed, wrong] = ['อ่านรอบขายไม่ได้ตอนนี้', /เริ่มรอบใหม่|รอบขายเปลี่ยนไปแล้ว/]
  let broken = breaks()
  await act(async () => { await db.table('server').put({ key: 'made-up' }) })
  await says(failed)
  expect([field('เงินที่นับได้').value, wrong.test(dialog()), button('บันทึกการนับ').textContent]).toEqual(['700', false, 'บันทึกการนับ'])
  broken.mockRestore()
  await click(button('ลองใหม่'))
  await shows(() => expect(dialog()).not.toContain(failed))
  expect(field('เงินที่นับได้').value).toBe('700')
  // And when it opens like that.
  await click(button('กลับไปขายต่อ'))
  broken = breaks()
  await see()
  await says(failed)
  expect([wrong.test(dialog()), document.querySelector('[role=dialog] [type=submit]')]).toEqual([false, null])
  broken.mockRestore()
  await click(button('ลองใหม่'))
  await says('เงินที่ควรมี500.00')
  expect([dialog().includes(failed), wrong.test(dialog())]).toEqual([false, false])
})
test('PAY-03/S77 a dialog that comes late does not come over the page to pay on, nor after the sale', async () => {
  const { db } = await selling(own)
  await scan(code)
  let isFree = false
  const table = db.backendDB().transaction('shifts', 'readwrite').objectStore('shifts')
  const hold = () => { if (!isFree) table.get('x').onsuccess = hold }
  hold()
  await click(line().querySelector('button')!)
  await press('F4')
  await says('เงินทอน')
  const at = document.activeElement
  isFree = true
  await act(settled)
  expect([document.querySelectorAll('[role=dialog]').length, document.activeElement === at, dialog().includes('รอบขาย')]).toEqual([1, true, false])
  await press('Escape')
  await act(settled)
  expect(dialog()).toBe('')
})
