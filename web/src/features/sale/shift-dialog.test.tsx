// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { newKey } from '@/local/new-key'
import { openBills } from '@/local/open-bill'
import { returnStore } from '@/local/return-store'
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
  expect([...document.querySelectorAll('[role=dialog] [role=radio]')].map((each) => each.textContent)).toEqual(['นับเงิน', 'ปิดรอบ'])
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

/** Somebody counts so much to close the shift, and goes on to the sums. */
async function counted(typed: string) {
  await radio('ปิดรอบ')
  await choose(field('เงินที่นับได้'), typed)
  await click(button('นับเสร็จแล้ว'))
  await pass(300)
}
const closes = async () => { await click(button('ปิดรอบ')); await says('ปิดรอบแล้ว') }
const last = async (rows: () => Promise<ShiftRow[]>) => sent((await rows()).at(-1))
test('PAY-03/S78 PAY-03/S79 the count ends before the sums come, stays typed when somebody goes back to it, and cash that is off needs a reason', async () => {
  const { rows } = await opened(own)
  await radio('ปิดรอบ')
  expect([dialog().includes('เงินที่ควรมีแสดงหลังนับเสร็จ'), dialog().match(/500\.00/g)]).toEqual([true, ['500.00']]) // the float
  await click(button('นับเสร็จแล้ว'))
  expect(dialog()).toContain('ใส่จำนวนที่นับได้')
  await click(button('นับธนบัตรและเหรียญ'))
  await choose(field('100 บาท'), '4')
  await click(button('นับเสร็จแล้ว'))
  // A press that was meant for the button before.
  await click(button('ปิดรอบ'))
  for (const words of ['เงินที่นับได้400.00', 'เงินสดสุทธิของรอบ0.00', 'เงินที่ควรมี500.00', 'ขาด 100.00']) expect(dialog()).toContain(words)
  expect([document.activeElement!.contains(field('เหตุผล')), (await rows()).length]).toEqual([true, 1])
  await click(button('กลับไปนับใหม่'))
  expect([field('100 บาท').value, dialog().includes('แสดงหลังนับเสร็จ')]).toEqual(['4', true])
  await choose(field('50 บาท'), '1')
  await pass(300)
  await click(button('นับเสร็จแล้ว'))
  await pass(300)
  await click(button('ปิดรอบ'))
  expect([dialog().includes('เลือกหรือพิมพ์เหตุผล'), (await rows()).length, document.querySelectorAll('[aria-label=เหตุผลที่ใช้บ่อย] button').length]).toEqual([true, 1, 4])
  await click(button('ทอนเงินผิด'))
  await closes()
  expect(dialog()).toContain('ขาด 50.00')
  expect(await last(rows)).toMatchObject({ kind: 'close', amountSatang: 45_000, pieces: [{ valueSatang: 10_000, qty: 4 }, { valueSatang: 5_000, qty: 1 }], reason: 'ทอนเงินผิด', removedSatang: null, shownExpectedSatang: 50_000, shownCashSatang: 0, staffId: 1 })
  await shows(() => expect(line().textContent).toContain('ยังไม่เปิดรอบขาย'))
})
test.each([['no float', null, 'ยังไม่รู้เงินเริ่มต้น', '0.00', 0], ['a gap', 50_000, 'ข้อมูลของรอบในเครื่องนี้ไม่ครบ', 'ไม่ทราบ', null]] as const)('PAY-03/S78 PAY-03/S80 with %s the sum is not known, never right and never 0, and nobody is asked why', async (_, float, why, net, shown) => {
  const { db, rows } = await opened(own, float)
  if (float) await act(async () => { await db.table('shifts').toCollection().modify({ has: 3 }) })
  await counted('0')
  for (const words of [`เงินที่ควรมีไม่ทราบ ${why}`, `เงินสดสุทธิของรอบ${net}`, 'เทียบไม่ได้']) await says(words)
  expect(/ตรงกับ|ขาด|เกิน|เหตุผลที่/.test(dialog())).toBe(false)
  await closes()
  expect(await last(rows)).toMatchObject({ amountSatang: 0, reason: null, shownExpectedSatang: null, shownCashSatang: shown })
})
test('PAY-03/S81 whoever may not see the sums reads the same whether the cash is right, off or not known, may add a note, and the server hears that nothing was shown', async () => {
  const { does, rows, sees } = await opened({}, null)
  const told: string[] = []
  const clean = (typed: string) => dialog().replaceAll(`${typed}.00`, '').replace(/เปิดเมื่อ.*?เปิดโดย/, '').replace(/รายการของรอบ \d+ รายการ/, '')
  for (const [float, typed] of [[null, '500'], [50_000, '500'], [50_000, '499'], [50_000, '501']] as const) {
    if (told.length) {
      await click(button('กลับไปขายต่อ'))
      await does({ kind: 'open', amountSatang: null }, null)
      // It comes of a count, so it is not shown either.
      if (float) await does({ kind: 'count', amountSatang: float }, (await rows()).at(-1)!.shiftId)
      await see()
    }
    await counted(typed)
    told.push(clean(typed).replace('เงินเริ่มต้นไม่ทราบ', 'เงินเริ่มต้นไม่แสดง'))
    if (typed === '501') await choose(field('หมายเหตุ'), 'หมายเหตุสมมติ')
    await closes()
    await says('ยังไม่เปิดรอบขาย')
    told.push(clean(typed))
    expect(await last(rows)).toMatchObject({ kind: 'close', reason: typed === '501' ? 'หมายเหตุสมมติ' : null, shownExpectedSatang: null, shownCashSatang: null })
  }
  expect([new Set(told).size, /ขาด|เกิน|ตรง|สุทธิ/.test(told.join(''))]).toEqual([2, false])
  // The right goes while the sums are there.
  await sees(own)
  await does({ kind: 'open', amountSatang: 70_000 }, null)
  await says('เปิดโดย')
  await click(button('ทำรายการอื่น'))
  await pass(300)
  await counted('600')
  await says('ขาด 100.00')
  await sees({})
  expect(/ขาด|สุทธิ|เงินที่ควรมี700/.test(dialog())).toBe(false)
  await pass(300)
  await closes()
  expect(await last(rows)).toMatchObject({ amountSatang: 60_000, reason: null, shownExpectedSatang: null, shownCashSatang: null })
})
test.each([['', null, 'ไม่ใส่ก็ปิดได้'], ['0', 0, 'เหลือในลิ้นชัก 500.00'], ['120.25', 12_025, 'เหลือในลิ้นชัก 379.75']])('PAY-03/S82 with "%s" taken out of the drawer the server hears just that', async (typed, satang, words) => {
  const { rows } = await opened(own)
  await counted('500')
  expect([dialog().includes('ตรงกับเงินที่ควรมี'), dialog().includes('เหตุผลที่')]).toEqual([true, false])
  for (const [bad, why] of [['500.01', 'มากกว่าที่นับได้ 500.00'], ['ก', 'อ่านจำนวนเงินไม่ได้'], ['00000050', 'มากเกินไป']] as const) {
    await choose(field('นำเงินออก'), bad)
    await click(button('ปิดรอบ'))
    expect([dialog().includes(why), (await rows()).length]).toEqual([true, 1])
  }
  await choose(field('นำเงินออก'), typed)
  expect(dialog()).toContain(words)
  await closes()
  expect(await last(rows)).toMatchObject({ amountSatang: 50_000, removedSatang: satang })
})
test.each([['may see the sums', own], ['may not', {}]])('PAY-03/S144 a return that nobody knows about is told in the shift, before it is closed and when none is open, without its sum (%s)', async (_, rights) => {
  const { does, shiftId } = await opened(rights)
  const asks = { reason: 'สมมติ', isVoid: false, amountSatang: 1234, lines: [], payments: [{ method: 'cash' as const, channel: null, amountSatang: 1234 }] }
  const its = openStore()
  onTestFinished(() => its.db.close())
  const returns = returnStore(its)
  await act(async () => { expect(await returns.giveBack({ till, id: newKey(), billId: 5, billNo: 'RX-สมมติ-5', staffId: 1, at: Date.now(), asks })).toEqual({ is: 'unknown', because: 'no_answer' }) })
  const words = 'มีการคืนของ 1 ครั้งที่ยังไม่รู้ผล'
  await says(words)
  await radio('ปิดรอบ')
  await count('500')
  await says('กลับไปนับใหม่')
  expect([dialog().includes(words), dialog().includes('ปิดรอบได้'), dialog().includes('12.34')]).toEqual([true, true, false])
  await does({ kind: 'close', amountSatang: 50_000 }, shiftId)
  await says('ยังไม่เปิดรอบขาย')
  expect([dialog().includes(words), dialog().includes('ปิดรอบได้')]).toEqual([true, false])
})
test('PAY-03/S83 PAY-03/S86 what waits to be sent or paid is told and stops nothing, and the next bill opens a shift that has nothing of the one before', async () => {
  const { rows } = await selling(own)
  const sells = async (isEmpty = true) => { if (isEmpty) await scan(code); await press('F4'); await says('เงินทอน'); await press('Enter'); await says('ขายแล้ว'); await press('Escape'); await shows(() => expect(dialog()).toBe('')) }
  await sells()
  await scan(code)
  await see()
  await counted('45')
  for (const words of ['รอส่งเซิร์ฟเวอร์: บิล 1 ใบ · รายการของรอบ 1 รายการ', 'ยังไม่ได้รับเงิน: ในตะกร้า 1 รายการ', 'เงินสดสุทธิของรอบ45.00']) await says(words)
  await closes()
  await click(button('กลับไปขายต่อ'))
  await sells(false)
  await shows(() => expect(line().textContent).toContain('รอบขาย ยังไม่นับเงิน'))
  expect((await rows()).map((r) => r.kind)).toEqual(['open', 'close', 'open'])
  await see()
  await counted('45')
  await says('เงินสดสุทธิของรอบ45.00')
})
/** Of another device that this browser was, so that it is not in the shift. */
const bill = (seq: number, why: string) => ({ id: `${seq}`, shopId: 1, deviceId: 99, epoch: 'demo', series: 'A', seq, no: `RX-2569-12-A-00000${seq}`, state: 'stuck', why, content: { no: `RX-2569-12-A-00000${seq}`, total: 0, lines: [{}] }, took: [], sentAt: null })
test('PAY-03/S83 bills that were put aside, that did not get through, or that nobody can count now are told, never as none, and the shift closes', async () => {
  const { db, does, rows } = await selling(own)
  await does({ kind: 'open', amountSatang: 0 }, null)
  await scan(code)
  await click(button('พักบิล'))
  await shows(() => expect(button('ที่พัก').textContent).toBe('ที่พัก 1'))
  // The server has the second one.
  await act(() => db.table('bills').bulkAdd([bill(8, 'not_kept'), bill(9, 'kept')]))
  await see()
  await counted('0')
  for (const words of ['ยังไม่ได้รับเงิน: บิลที่พักไว้ 1 ใบ', 'ส่งไม่สำเร็จ ต้องให้คนดู: บิล 1 ใบ', 'รอส่งเซิร์ฟเวอร์: รายการของรอบ 1 รายการ']) await says(words)
  const all = IDBObjectStore.prototype.count
  vi.spyOn(IDBObjectStore.prototype, 'count').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'bills') throw new DOMException('', 'UnknownError'); return all.apply(this, its) })
  await act(() => db.table('bills').update('9', { isSeen: true }))
  await says('รอส่งเซิร์ฟเวอร์: ไม่ทราบว่ามีบิลกี่ใบ · รายการของรอบ 1 รายการ')
  await pass(300)
  await closes()
  expect(await last(rows)).toMatchObject({ kind: 'close' })
})
test.each([['may see the sums', own], ['may not', {}]])('PAY-03/S84 what comes in after the count is told before the shift is closed, with all that is typed (%s)', async (_, rights) => {
  const { adds, does, rows, shiftId } = await opened(rights)
  await counted('500')
  await choose(field('นำเงินออก'), '100')
  await does({ kind: 'cash_in', amountSatang: 20_000, reason: 'สมมติ' }, shiftId)
  await says('มีรายการใหม่หลังนับเงิน')
  if (rights === own) await says('ขาด 200.00')
  else expect(/ขาด|เกิน|ควรมี7/.test(dialog())).toBe(false)
  await pass(300)
  // And one more just before the press.
  await act(async () => { await adds({ kind: 'cash_out', amountSatang: 20_000, reason: 'สมมติ' }, shiftId); field('นำเงินออก').form!.requestSubmit() })
  await act(settled)
  expect([dialog().includes('ยังไม่ได้ปิดรอบ'), field('นำเงินออก').value, (await rows()).length]).toEqual([true, '100', 3])
  await pass(300)
  await closes()
  expect(await last(rows)).toMatchObject({ kind: 'close', amountSatang: 50_000, removedSatang: 10_000, shownExpectedSatang: rights === own ? 50_000 : null })
})
test.each([['may see the sums', own], ['may not', {}]])('PAY-03/S153 cash that went back to a customer has a line of its own at the end of the shift, for whoever may see the sums (%s)', async (_, rights) => {
  const { db } = await opened(rights)
  const other = openStore()
  onTestFinished(() => other.db.close())
  await counted('500')
  expect(dialog()).not.toContain('คืนเงินสดให้ลูกค้า')
  await act(async () => {
    const is = await returnStore(other).giveBack({ till, id: newKey(), billId: 5, billNo: 'RX-สมมติ-5', staffId: 2, at: Date.now(), asks: { reason: 'สมมติ', amountSatang: 12_500, isVoid: false, lines: [{ line: 1, lotId: 1, qty: 1, condition: 'unchecked' }], payments: [{ method: 'cash', channel: null, amountSatang: 12_500 }] } })
    expect(is).toMatchObject({ is: 'unknown' })
    await db.table<ShiftRow, string>('shifts').filter((r) => r.kind === 'return').modify((r) => { r.back!.no = 'RF-สมมติ-1'; r.sentTo = 'made-up' })
  })
  await says('อาจขาย คืนเงินลูกค้า หรือมีเงินเข้า–ออก')
  if (rights === own) await says('เงินสดสุทธิของรอบ-125.00คืนเงินสดให้ลูกค้า (หักแล้ว)125.00')
  else expect(dialog()).not.toMatch(/คืนเงินสดให้ลูกค้า|125\.00/)
  // Its row is gone, and nobody knows how much went back.
  await act(async () => { await db.table<ShiftRow, string>('shifts').filter((r) => r.kind === 'return').delete() })
  if (rights === own) await says('คืนเงินสดให้ลูกค้า (หักแล้ว)ไม่ทราบ')
  else { await act(settled); expect(dialog()).not.toContain('คืนเงินสดให้ลูกค้า') }
})
test('PAY-03/S85 PAY-03/S86 a second press, a lock just after the first and another tab close it once, and the page that comes then says that none is open', async () => {
  const { rows, lock, sees, does } = await opened(own)
  await counted('500')
  const form = field('นำเงินออก').form!
  await act(async () => { form.requestSubmit(); form.requestSubmit() })
  await lock()
  await until(async () => expect(await rows()).toHaveLength(2))
  await sees(own)
  await shows(() => expect(line().textContent).toContain('ยังไม่เปิดรอบขาย'))
  await does({ kind: 'open', amountSatang: 100 }, null)
  await see()
  await counted('1')
  await does({ kind: 'close', amountSatang: 0 }, (await rows()).at(-1)!.shiftId)
  await says('รอบขายเปลี่ยนไปแล้ว')
  expect((await rows()).map((r) => r.kind)).toEqual(['open', 'close', 'open', 'close'])
})
test('PAY-03/S87 a shift that cannot be read any more is not closed, also from its sums', async () => {
  const { db, rows } = await opened(own)
  await counted('500')
  await act(async () => { await db.table('shifts').toCollection().modify({ at: null }) })
  await says('อ่านรอบขายในเครื่องนี้ไม่ได้')
  expect([dialog().includes('ปิดรอบ'), button('เริ่มรอบใหม่') !== undefined, (await rows()).length]).toEqual([false, true, 1])
})
test('PAY-03/S89 no scanner closes a shift or becomes money, however slow and wherever the focus is', async () => {
  const { rows } = await opened(own)
  await radio('ปิดรอบ')
  await choose(field('เงินที่นับได้'), '500')
  for (const at of ['field', 'button'] as const) { (at === 'field' ? field('เงินที่นับได้') : button('นับเสร็จแล้ว')).focus(); await scan(code) }
  expect([field('เงินที่นับได้').value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual(['500', true])
  await pass(300)
  await click(button('นับเสร็จแล้ว'))
  await pass(300)
  await choose(field('นำเงินออก'), '100')
  for (const name of ['ปิดรอบ', 'กลับไปนับใหม่']) for (const after of [5, 100]) {
    button(name).focus()
    for (const digit of code) await press(digit, { after })
    if (name === 'ปิดรอบ') await press('Enter', { after })
  }
  field('นำเงินออก').focus()
  await scan(code)
  await act(settled)
  expect([field('นำเงินออก').value, (await rows()).length]).toEqual(['100', 1])
  // As slow as a person, in the field: its Enter only goes on to the button.
  field('นำเงินออก').focus()
  await choose(field('นำเงินออก'), code)
  await press('Enter', { after: 100 })
  await click(button('ปิดรอบ'))
  expect([dialog().includes('มากเกินไป') || dialog().includes('อ่านจำนวนเงินไม่ได้'), (await rows()).length]).toEqual([true, 1])
})

/** The shop closes its shifts at 18:00, or also later, and it is 17:40. comes: it gets later. */
async function atSix(mode: 'cut' | 'remind', rights = own, hours = [18]) {
  let now = Date.parse('2026-12-01T17:40:00+07:00')
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const its = setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500)])], setOf().lots.slice(0, 1))
  const cutoffs = { mode, times: hours.map((hour) => ({ minute: hour * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: now - 86_400_000 })) }
  const real = fetch
  vi.stubGlobal('fetch', (async (url: string, how: RequestInit) => (url === '/api/sale-set' ? new Response(JSON.stringify({ ...its, settings: { ...its.settings, cutoffs }, serverTime: now, productCount: 1, lotCount: 1 })) : real(url, how))) as typeof fetch)
  const page = await selling(rights)
  const passes = (time: string) => { now = Date.parse(`2026-12-01T${time}:00+07:00`) }
  return { ...page, passes, comes: async (time: string) => { passes(time); await pass(15_000); await act(settled) } }
}
const status = () => line().querySelector('p')!.textContent
test('PAY-08/S50 PAY-08/S62 the line says that the time is near, moves nothing, and at the time the shift is cut while the cart stays and is paid', async () => {
  const { comes, does, rows, db } = await atSix('cut')
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  await comes('17:44')
  await shows(() => expect(line().textContent).toContain('รอบขาย เปิด'))
  expect(status()).not.toContain('ปิดยอด')
  await scan(code)
  const [height, focused, buttons] = [line().className, document.activeElement, document.querySelectorAll('button').length]
  await comes('17:45')
  await shows(() => expect(status().startsWith('ใกล้ถึงเวลาปิดยอด 18:00 · ')).toBe(true))
  expect([line().className, document.activeElement === focused, document.querySelectorAll('button').length, dialog(), find('[role=status]').textContent.startsWith('ใกล้ถึงเวลาปิดยอด 18:00')]).toEqual([height, true, buttons, '', true])
  await press('F4')
  await says('รับเงิน')
  await comes('18:00')
  await shows(async () => expect((await rows()).map((r) => r.kind)).toEqual(['open', 'cut']))
  await shows(() => expect(line().textContent).toContain('รอบขาย ยังไม่นับเงิน'))
  expect([dialog().includes('รับเงิน'), status().includes('ปิดยอด')]).toEqual([true, false])
  await press('Enter')
  await shows(async () => expect((await db.table<{ seq: number }>('bills').toArray()).map((b) => b.seq)).toEqual([3]))
})
test('PAY-08/S63 a shop that is only told goes on in the same shift, and the line says so until somebody closes it', async () => {
  const { comes, does, rows } = await atSix('remind')
  await comes('17:46')
  expect(status()).not.toContain('ปิดยอด') // no shift is open
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  await shows(() => expect(status()).toContain('ใกล้ถึงเวลาปิดยอด 18:00'))
  await comes('18:00')
  await shows(() => expect(status()).toContain(`ถึงเวลาปิดยอดแล้ว ${timeOf(Date.parse('2026-12-01T18:00:00+07:00'))}`))
  const { shiftId } = (await rows())[0]!
  await does({ kind: 'cash_in', amountSatang: 100, reason: 'สมมติ' }, shiftId)
  await comes('18:20')
  expect(status()).toContain('ถึงเวลาปิดยอดแล้ว')
  await does({ kind: 'close', amountSatang: 0 }, shiftId)
  await shows(() => expect(status()).not.toContain('ปิดยอด'))
  expect((await rows()).map((r) => r.kind)).toEqual(['open', 'cash_in', 'close'])
})
test('PAY-08/S64 PAY-08/S65 PAY-08/S59 a cut over the dialog says that it was the time and that the cash typed is not kept, which shift waits for a count, and nobody opened the next one', async () => {
  const { comes, does, rows } = await atSix('cut')
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  await see()
  await radio('เงินเข้า')
  await choose(field('เงินเข้า'), '500')
  expect(dialog()).not.toContain('รอนับเงิน')
  await comes('18:00')
  await says('ถึงเวลาปิดยอดแล้ว โปรแกรมตัดยอดและเปิดรอบใหม่ให้')
  const [began, cut] = [timeOf(Date.parse('2026-12-01T17:40:00+07:00')), timeOf(Date.parse('2026-12-01T18:00:00+07:00'))]
  for (const words of ['ยังไม่ได้บันทึก', 'รอนับเงิน 1 รอบ', `ตัดยอด ${cut} · เปิดเมื่อ ${began}`, `เปิดโดยเปิดต่อจากการตัดยอด ${cut}`, 'เงินเริ่มต้นไม่ทราบ', 'เงินที่ควรมีไม่ทราบ']) expect(dialog()).toContain(words)
  expect([dialog().includes('อีกแท็บ'), field('เงินที่นับได้').value, (await rows()).length]).toEqual([false, '', 2])
})
test.each([['นับเงิน', false], ['ปิดรอบ', true]])('PAY-08/S65 PAY-08/S48 what somebody counted (%s) stays at the cut, for the whole drawer, and is kept only with the new sums before them', async (way, isClosing) => {
  const { comes, does, rows } = await atSix('cut')
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  await see()
  await radio(way)
  await click(button('นับธนบัตรและเหรียญ'))
  await choose(field('100 บาท'), '4')
  if (isClosing) {
    await click(button('นับเสร็จแล้ว'))
    await says('ขาด 100.00 บาท')
    await choose(field('เหตุผลที่เงินไม่ตรง'), 'เหตุผลสมมติ')
    await choose(field('นำเงินออก'), '30')
  }
  await comes('18:00')
  await says('ถึงเวลาปิดยอดแล้ว โปรแกรมตัดยอดและเปิดรอบใหม่ให้')
  for (const words of ['ยังไม่ได้บันทึก', 'ยังอยู่', 'รอนับเงิน 1 รอบ']) expect(dialog()).toContain(words)
  expect([radios()[0], radios().length, field('100 บาท').value, (await rows()).length]).toEqual(['นับเงินทั้งลิ้นชัก', 3, '4', 2])
  await does({ kind: 'cash_in', amountSatang: 1_000, reason: 'สมมติ' }, (await rows())[1]!.shiftId)
  await says('เข้า 10.00')
  await pass(300)
  await click(button('นับเสร็จแล้ว'))
  await says('มีรายการใหม่หลังนับเงิน')
  await says('ขาด 110.00 บาท จากที่ควรมี 510.00')
  if (isClosing) expect([field('เหตุผลที่เงินไม่ตรง').value, field('นำเงินออก').value]).toEqual(['เหตุผลสมมติ', '30'])
  else await choose(field('เหตุผลที่เงินไม่ตรง'), 'เหตุผลสมมติ')
  await pass(300)
  await click(button(isClosing ? 'ปิดรอบ' : 'บันทึกการนับ'))
  await says(isClosing ? 'ปิดรอบแล้ว' : 'บันทึกการนับแล้ว')
  expect(sent((await rows()).at(-1))).toMatchObject({ kind: 'settle', amountSatang: 40_000, isClosing, reason: 'เหตุผลสมมติ' })
})
test('PAY-08/S48 PAY-08/S65 a count that somebody keeps just as the time comes is not kept, and stays typed for the whole drawer', async () => {
  const { passes, does, rows } = await atSix('cut')
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  await see()
  await choose(field('เงินที่นับได้'), '500')
  passes('18:00')
  await click(button('บันทึกการนับ'))
  await says('จึงต้องนับเงินทั้งลิ้นชักให้ทั้งสองรอบ')
  expect([(await rows()).map((r) => r.kind), field('เงินที่นับได้').value, radios()[0]]).toEqual([['open', 'cut'], '500', 'นับเงินทั้งลิ้นชัก'])
})

/** 500.00 at first, a cut, and 100.00 more after it. */
async function cutOnce(rights = own, hours?: number[]) {
  const page = await atSix('cut', rights, hours)
  await page.does({ kind: 'open', amountSatang: 50_000 }, null)
  await page.comes('18:00')
  await shows(async () => expect((await page.rows()).length).toBe(2))
  const { shiftId } = (await page.rows())[1]!
  await page.does({ kind: 'cash_in', amountSatang: 10_000, reason: 'สมมติ' }, shiftId)
  await see()
  await says('รอนับเงิน 1 รอบ')
  return { ...page, shiftId }
}
const radios = () => [...document.querySelectorAll('[role=dialog] [role=radio]')].map((each) => each.textContent)
test('PAY-08/S91 PAY-08/S92 PAY-08/S94 PAY-08/S104 while a shift waits there is one way to count, for all of the drawer, with the sums before it is kept, and the shift goes on', async () => {
  const { rows } = await cutOnce()
  expect(radios()).toEqual(['นับเงินทั้งลิ้นชัก', 'เงินเข้า', 'เงินออก'])
  for (const words of ['ตัดยอด', 'นับหรือปิดรอบนี้แยกไม่ได้']) expect(dialog()).toContain(words)
  await count('590')
  await press('Enter')
  await says('กลับไปนับใหม่')
  for (const words of ['เงินที่ควรมีตอนตัดยอด500.00', 'เงินสดสุทธิหลังตัดยอด100.00', 'เงินที่ควรมีทั้งลิ้นชัก600.00', 'ขาด 10.00 บาท']) expect(dialog()).toContain(words)
  await pass(300)
  await click(button('บันทึกการนับ'))
  await says('เลือกหรือพิมพ์เหตุผล')
  await click(button('ทอนเงินผิด'))
  await choose(field('นำเงินออก'), '40')
  await click(button('บันทึกการนับ'))
  await says('บันทึกการนับแล้ว')
  await says('ออก 40.00 · นำออกตอนนับเงินทั้งลิ้นชัก')
  for (const words of ['ขาด 10.00 บาท', 'เหลือในลิ้นชัก 550.00', 'เงินเริ่มต้น490.00 (คิดจากการนับ)', 'เงินที่ควรมี550.00']) expect(dialog()).toContain(words)
  expect(dialog()).not.toContain('รอนับเงิน')
  const all = await rows()
  expect([all.length, sent(all[3])]).toMatchObject([4, { kind: 'settle', shiftId: all[1]!.shiftId, settles: [all[0]!.shiftId], amountSatang: 59_000, isClosing: false, removedSatang: 4_000, reason: 'ทอนเงินผิด' }])
  await click(button('ทำรายการอื่น'))
  expect(radios()).toEqual(['นับเงิน', 'เงินเข้า', 'เงินออก', 'ปิดรอบ'])
})
test('PAY-08/S93 PAY-08/S95 PAY-08/S104 whoever may not see the sums reads the same whether the cash is right or not, and may close the shop with it', async () => {
  const { rows } = await cutOnce({ mayMoveCash: false, seesExpected: false })
  const told: string[] = []
  for (const typed of ['600', '590']) {
    await count(typed)
    await press('Enter')
    await says('กลับไปนับใหม่')
    told.push(dialog().replaceAll(`${typed}.00`, 'x'))
    await click(button('กลับไปนับใหม่'))
    await pass(300)
  }
  expect(told[0]).toBe(told[1])
  await count('590')
  await press('Enter')
  await says('กลับไปนับใหม่')
  await radio('ปิดร้านแล้ว')
  told.push(dialog())
  await click(button('ปิดรอบ'))
  await says('ปิดรอบแล้ว')
  await says('ยังไม่เปิดรอบขาย')
  told.push(dialog())
  for (const words of told) for (const secret of ['ขาด', 'เกิน', 'ตรงกับ', '500.00', 'ตอนตัดยอด', 'หลังตัดยอด', 'เทียบไม่ได้']) expect(words).not.toContain(secret)
  expect([dialog().includes('รอนับเงิน'), sent((await rows())[3])]).toMatchObject([false, { kind: 'settle', isClosing: true, reason: null }])
})
const other = { mayMoveCash: true, seesExpected: false }
test.each([['settle', own], ['settle', other], ['close', own], ['close', other]] as const)('PAY-08/S71 while somebody counts for %s (%o) a return of a shift before turns out to be given: that is told, what they typed stays, and nothing is kept yet', async (kind, rights) => {
  const { db, does, rows, comes } = await atSix('cut', rights, [18, 19])
  await does({ kind: 'open', amountSatang: 50_000 }, null)
  const its = openStore()
  onTestFinished(() => its.db.close())
  const asks = { reason: 'สมมติ', isVoid: false, amountSatang: 1234, lines: [], payments: [{ method: 'cash' as const, channel: null, amountSatang: 1234 }] }
  await act(async () => { expect(await returnStore(its).giveBack({ till, id: newKey(), billId: 5, billNo: 'RX-สมมติ-5', staffId: 1, at: Date.now(), asks })).toMatchObject({ is: 'unknown' }) })
  await comes('18:00')
  await shows(async () => expect((await rows()).length).toBe(3))
  await does({ kind: 'settle', amountSatang: 50_000, isClosing: false }, (await rows())[2]!.shiftId)
  if (kind === 'settle') { await does({ kind: 'cash_in', amountSatang: 100, reason: 'สมมติ' }, (await rows())[2]!.shiftId); await comes('19:00'); await shows(async () => expect((await rows()).length).toBe(6)) }
  const before = (await rows()).length
  await see()
  await says('ที่ยังไม่รู้ผล')
  if (kind === 'close') await radio('ปิดรอบ')
  await choose(field('เงินที่นับได้'), '501')
  await act(async () => { await db.table<ShiftRow, string>('shifts').filter((r) => r.kind === 'return').modify((r) => { r.back!.no = 'RF-สมมติ-1'; r.sentTo = 'made-up' }) })
  await shows(() => expect(dialog()).not.toContain('ที่ยังไม่รู้ผล'))
  await click(button('นับเสร็จแล้ว'))
  await says('มีรายการใหม่หลังนับเงิน')
  expect([dialog().includes('12.34'), dialog().includes('จากที่ควรมี'), (await rows()).length]).toEqual([kind === 'settle' && rights.seesExpected, rights.seesExpected, before])
})
test('PAY-08/S73 what somebody counted is not what the next shift begins with, when another tab closed the shop', async () => {
  const { does, shiftId } = await cutOnce(other)
  await choose(field('เงินที่นับได้'), '600')
  await does({ kind: 'settle', amountSatang: 60_000, isClosing: true, removedSatang: 55_000 }, shiftId)
  await says('รอบขายเปลี่ยนไปแล้ว ยังไม่ได้บันทึก')
  expect([field('เงินทอนในลิ้นชัก').value, dialog().includes('ที่พิมพ์ไว้ยังอยู่')]).toEqual(['', false])
})
test('PAY-08/S99 PAY-08/S100 PAY-08/S101 what somebody typed for the whole drawer stays when more comes in, at the next cut and when another tab counted, and none of it is kept unseen', async () => {
  const { does, rows, comes, shiftId } = await cutOnce(own, [18, 19])
  await click(button('นับธนบัตรและเหรียญ'))
  await choose(field('100 บาท'), '6')
  await does({ kind: 'cash_in', amountSatang: 5_000, reason: 'สมมติ' }, shiftId)
  await says('เข้า 50.00')
  await click(button('นับเสร็จแล้ว'))
  await says('มีรายการใหม่หลังนับเงิน ยังไม่ได้บันทึกการนับ')
  await says('ขาด 50.00 บาท จากที่ควรมี 650.00')
  await choose(field('เหตุผลที่เงินไม่ตรง'), 'เหตุผลสมมติ')
  await choose(field('นำเงินออก'), '30')
  await comes('19:00')
  await says('ที่พิมพ์ไว้ยังอยู่')
  await says('รอนับเงิน 2 รอบ')
  expect([field('100 บาท').value, (await rows()).length]).toEqual(['6', 5])
  await pass(300)
  await click(button('นับเสร็จแล้ว'))
  await says('มีรายการใหม่หลังนับเงิน ยังไม่ได้บันทึกการนับ')
  expect([field('เหตุผลที่เงินไม่ตรง').value, field('นำเงินออก').value]).toEqual(['เหตุผลสมมติ', '30'])
  const { shiftId: next } = (await rows())[4]!
  await does({ kind: 'settle', amountSatang: 65_000, isClosing: false }, next)
  await shows(() => expect(radios()).toContain('ปิดรอบ'))
  await says('อีกแท็บนับหรือปิดรอบไปแล้ว')
  expect([field('100 บาท').value, dialog().includes('รอนับเงิน'), (await rows()).length]).toEqual(['6', false, 6])
})
