// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import { sayInDate, setAnswer, setBillDiscount, setNames, type Around } from '@/local/cart'
import { mostWaiting, type WaitingRow } from '@/local/cart-store'
import { openBills } from '@/local/open-bill'
import { firstKeys, saleKeys } from '@/local/sale-keys'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, lot, people, price, setOf, staffName, thing } from '@/samples/sale'
import { cartOf, shopWith } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { TillPage } from './till-page'
import { broughtBack } from './till-words'

/** For the next sale, and once: the bill is kept, and no answer comes. */
const crash = vi.hoisted(() => ({ isLost: false }))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const { isLost } = crash
      crash.isLost = false
      const sold = await its.sell(sale)
      if (isLost) throw new Error('made up')
      return sold
    } }
  } }
})

// Every name, price and number is made up (samples/sale.tsx).
const till = { shopId: 1, deviceId: 1 }
const ids = [1, 2, 3, 4]
const names = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name) => `Demo ${name} (สมมติ)`)
const set = (satang = 4_500, of = ids) => ({ ...setOf(of.map((id) => thing(id, names[id - 1]!, {}, [price(satang)])), of.map((id) => lot(id, id))), serverTime: Date.now(), productCount: of.length, lotCount: of.length })
const server = { says: vi.fn<() => Promise<Response>>() }
beforeEach(() => {
  localStorage.clear()
  crash.isLost = false
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? server.says() : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true })) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 }))) as typeof fetch)
  server.says.mockReset().mockImplementation(async () => new Response(JSON.stringify(set())))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const search = () => find<HTMLInputElement>('[role=combobox]')
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const see = (words: string) => shows(() => expect(text()).toContain(words))
const button = (name: string, at = 0) => [...document.querySelectorAll('button')].filter((each) => each.textContent.startsWith(name))[at]!
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const said = () => [...document.querySelectorAll('p[role=status]')].map((each) => each.textContent).join()
function database() {
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  return { ...opened, carts: opened.db.table<WaitingRow>('carts'), bills: () => opened.db.table<KeptBill>('bills').toArray() }
}
async function open({ who = 0, isReady = true, bills = openBills() } = {}) {
  const show = await mount(<TillPage {...till} deviceCode="A" bills={bills} person={people[who]!} staffName={staffName} />)
  if (isReady) await shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  return { bills, close: () => show(null) }
}
/** So many wait, on the button that opens them. */
const wait = (n: number) => shows(() => expect(button('ที่พัก').textContent).toBe(`ที่พัก ${n}`))
async function park(id: number, n = 1) {
  await scan(codeOf(id))
  await click(button('พักบิล'))
  await shows(() => expect([total(), said()]).toEqual(['0.00', expect.stringContaining('พักบิลแล้ว')]))
  await wait(n)
}
/** Two presses. at: from the last one that was put aside. */
async function back(at = 0) {
  await click(button('ที่พัก'))
  await click(button('เรียกกลับ', at))
  await shows(() => expect(dialog()).toBe(''))
}
async function pay() {
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  await press('Enter')
}
/** Pays, and nobody hears that it was sold. */
async function loseAnswer() {
  crash.isLost = true
  for (const key of ['F4', 'Enter']) await press(key)
  await see('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง')
  await click(button('กลับไปที่บิล'))
}
function fails(name: 'put' | 'delete') {
  const real = IDBObjectStore.prototype[name] as (...its: unknown[]) => IDBRequest
  const spy = vi.spyOn(IDBObjectStore.prototype, name).mockImplementation(function (this: IDBObjectStore, ...its: unknown[]) {
    if (this.name === 'carts') throw new DOMException('', 'QuotaExceededError')
    return real.apply(this, its) as never
  })
  return () => spy.mockRestore()
}

test('POS-08/S1 POS-08/S2 POS-08/S5 POS-08/S23 POS-08/S24 one press or key puts the bill aside, with what was typed, and the next is scanned and sold at once without the net, with no number left out', async () => {
  await open()
  server.says.mockRejectedValue(new TypeError('net'))
  await scan(codeOf(1))
  await act(async () => find('[data-line] input').focus())
  await choose(find<HTMLInputElement>('[data-line] input'), '3')
  await press('h', { alt: true, code: 'KeyH' })
  await wait(1)
  expect([total(), document.activeElement === find('[role=combobox]'), dialog(), said().includes('พักบิลแล้ว')]).toEqual(['0.00', true, '', true])
  await park(2, 2)
  await scan(codeOf(3))
  await pay()
  await press('h', { alt: true, code: 'KeyH' })
  const rows = [...document.querySelectorAll('[role=dialog] li')].map((li) => li.textContent)
  expect(rows).toEqual([expect.stringMatching(/ไม่มีชื่อ.*Beta.*พักโดย คนขายสมมติ.*45\.00/), expect.stringMatching(/ไม่มีชื่อ.*Alpha.*135\.00/)])
  await press('Escape')
  await back(1)
  expect(total()).toBe('135.00')
  await pay()
  const { bills, carts } = database()
  expect((await bills()).map(({ no, content }) => [Number(no.slice(-4)), content.total]).toSorted()).toEqual([[1, 4_500], [2, 13_500]])
  await until(async () => expect(await carts.count()).toBe(1))
})
test.each([['got another number', async () => {
  await scan(codeOf(2))
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ขาย'))
  await press('Escape')
  await click(button('พักบิล'))
  await wait(1)
}], ['nobody knows the end of, with all of it taken out', async () => {
  await click(find('[aria-label^="เอา "]'))
  expect([total(), said()]).toEqual(['0.00', expect.stringContaining('เริ่มบิลใหม่แล้ว')])
}]])('POS-08/S5 POS-08/S26 after a bill that %s, the next customer with the same goods gets a bill too', async (_, change) => {
  await open()
  await scan(codeOf(1))
  await loseAnswer()
  await change()
  await scan(codeOf(1))
  await pay()
  expect((await database().bills()).map(({ no, content }) => [Number(no.slice(-4)), content.total]).toSorted()).toEqual([[1, 4_500], [2, 4_500]])
})
test('POS-08/S26 that nobody knows whether the bill before was sold stays beside each bill after it, and in none, until one is sold, somebody closes it or it is known', async () => {
  const { bills } = await open()
  const doubt = 'ยังไม่รู้ว่าบิลก่อนขายแล้วหรือยัง'
  const begin = async () => { await scan(codeOf(1)); await loseAnswer(); await click(find('[aria-label^="เอา "]')); await see(doubt) }
  await begin()
  await scan(codeOf(2))
  expect(text()).toMatch(new RegExp(`${doubt}กดรับเงินเมื่อ .* ยอด 45\\.00`))
  await click(button('พักบิล'))
  await wait(1)
  await scan(codeOf(3))
  await back()
  expect([text().includes(doubt), JSON.stringify(await database().carts.toArray()).includes(doubt)]).toEqual([true, false])
  await pay()
  expect(text()).not.toContain(doubt)
  await begin()
  await click(find(`[aria-label="ปิดข้อความ ${doubt}"]`))
  expect(text()).not.toContain(doubt)
  await begin()
  const before = (await database().bills()).find(({ id }) => id === bills.doubts()[0]!.id)!
  await act(async () => bills.tellSold(before, 'again'))
  expect(bills.doubts()).toEqual([])
})
test('POS-08/S2 a quantity that cannot be used stops it, and what waits in the search or was told of a bill does not go to the next one', async () => {
  await open()
  await park(1)
  await scan(codeOf(2))
  await act(async () => find('[data-line] input').focus())
  await choose(find<HTMLInputElement>('[data-line] input'), '0')
  await click(button('พักบิล'))
  await see('ยังไม่ได้พักบิล')
  expect([total(), button('ที่พัก').textContent, text().includes('ไม่ได้เปลี่ยนตะกร้า')]).toEqual(['45.00', 'ที่พัก 1', true])
  await scan('2000000000053')
  await choose(search(), '3*')
  await back()
  expect([search().value, text().includes('ไม่พบ Barcode'), text().includes('ยังไม่ได้พักบิล')]).toEqual(['', false, false])
  await choose(search(), '3*')
  await click(button('พักบิล'))
  await wait(2)
  await scan(codeOf(3))
  expect(total()).toBe('45.00')
})
test.each([[{ quantity: 'Alt+S' }, 'Alt+H'], [{ quantity: 'Alt+H', remove: 'Alt+J' }, 'Alt+L']])('POS-08/S24 keys that were changed before there was one for this still count: %o', (own, free) => {
  const { park: _, lot: __, ...old } = { ...firstKeys, ...own }
  localStorage.setItem('pharmaflow-sale-keys', JSON.stringify({ v: 1, keys: old }))
  expect(saleKeys()).toEqual({ ...old, park: free, lot: free === 'Alt+L' ? 'Alt+O' : 'Alt+L' })
})
test('POS-08/S3 no more than thirty wait, none of them goes for another, and one still comes back in place of the bill on the screen', async () => {
  await open()
  await park(1)
  const { carts } = database()
  const [row] = await carts.toArray()
  await act(async () => { await carts.bulkPut(Array.from({ length: mostWaiting - 1 }, (_, i) => ({ ...row!, id: `more ${i}` }))) })
  await wait(mostWaiting)
  await scan(codeOf(2))
  await click(button('พักบิล'))
  await see(`พักได้ไม่เกิน ${mostWaiting} ใบ`)
  expect([total(), said().includes('พักบิลแล้ว')]).toEqual(['45.00', false])
  await back()
  await wait(mostWaiting)
  expect(text()).toContain(names[0])
})
test('POS-08/S4 POS-08/S14 nothing says that it was put aside or thrown away when that could not be written, and it is still there', async () => {
  await open()
  await park(1)
  await scan(codeOf(2))
  let works = fails('put')
  await click(button('พักบิล'))
  await see('ยังไม่ได้พักบิล')
  expect([total(), said().includes('พักบิลแล้ว'), text().includes('พื้นที่ของเครื่องนี้เต็ม'), button('ที่พัก').textContent]).toEqual(['45.00', false, true, 'ที่พัก 1'])
  works()
  await click(button('พักบิล'))
  await wait(2)
  works = fails('delete')
  await click(button('ที่พัก'))
  await click(button('ทิ้ง'))
  await click(button('ทิ้งเลย'))
  await see('ยังไม่ได้ทิ้งบิล')
  expect(document.querySelectorAll('[role=dialog] li')).toHaveLength(2)
  works()
})
test('POS-08/S7 POS-08/S8 POS-08/S11 all that waited is there when the browser is opened again, one takes the place of another, and what changed is told', async () => {
  const page = await open()
  await park(1)
  await park(2, 2)
  await scan(codeOf(3))
  await until(() => expect(page.bills.wouldGo()).toBe(false))
  await page.close()
  server.says.mockImplementation(async () => new Response(JSON.stringify(set(6_000, [2, 3, 4]))))
  const store = saleStore(openStore())
  await store.take(set(6_000, [2, 3, 4]), (await store.asking()) as Asked)
  await open()
  await wait(2)
  expect([total(), text().includes('บิลนี้ค้างจากก่อนปิดหน้า')]).toEqual(['60.00', true])
  await back()
  expect([text().includes(`${names[1]}`), text().includes('บิลที่พักไว้ ยังไม่ได้ขายคิดราคาใหม่แล้ว ถ้ารับเงินจากลูกค้าไปแล้ว ให้กดรับเงินที่บิลนี้ · การซักประวัติและการยืนยันก่อนหน้านี้ต้องทำใหม่'), text().includes('ข้อมูลเปลี่ยนระหว่างขาย 1 ข้อ'), said().includes('พักไว้แทน')]).toEqual([true, true, true, true])
  await click(button('ที่พัก'))
  expect(dialog()).toContain(names[2])
  await click(button('เรียกกลับ', 1))
  await see('ของในบิลนี้ไม่อยู่ในเครื่องนี้แล้ว')
  expect([dialog().includes(names[0]!), document.querySelectorAll('[role=dialog] li').length]).toEqual([true, 2])
})
test('POS-08/S12 the other bills of a page that was closed wait too, and say that they are not sold, or that nobody knows', async () => {
  const page = await open()
  await scan(codeOf(1))
  await until(() => expect(page.bills.wouldGo()).toBe(false))
  await page.close()
  const { carts, db } = database()
  const [row] = await carts.toArray()
  await carts.bulkPut([1, 2].map((i) => ({ ...row!, id: `old ${i}`, at: i })))
  await db.table('bills').put({ id: 'old 1', shopId: 1, deviceId: 1, series: 'x', seq: 1, no: 'x' })
  await open()
  await see('ยังมีบิลค้างอีก 2 ใบ อยู่กับบิลที่พักไว้')
  await wait(2)
  await back()
  expect(text()).toContain('บิลนี้ค้างจากก่อนปิดหน้า ยังไม่ได้ขาย')
  await back(1)
  expect(text()).toContain('ไม่รู้ว่าขายแล้วหรือยัง')
})
test('POS-08/S13 POS-08/S22 a scan, an Enter that is held or two presses at once neither bring back nor throw away, and what is thrown away is gone', async () => {
  await open()
  await park(1)
  await scan(codeOf(2))
  await click(button('ที่พัก'))
  for (const name of ['เรียกกลับ', 'ทิ้ง', 'ไม่ทิ้ง', 'ทิ้งเลย']) {
    if (name === 'ไม่ทิ้ง') for (const _ of [1, 2, 3]) await click(button(_ === 2 ? 'ไม่ทิ้ง' : 'ทิ้ง'))
    await act(async () => button(name).focus())
    await scan(codeOf(3))
    await press('Enter', { repeat: true })
    expect([document.querySelectorAll('[role=dialog] li').length, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')], name).toEqual([1, true])
  }
  await click(button('ทิ้งเลย'))
  await see('ไม่มีบิลที่พักไว้')
  await press('Escape')
  expect([total(), await database().carts.count()]).toEqual(['45.00', 1])
})
test('POS-08/S13 the second of two presses that throw a bill away does nothing to the one that comes up to its place', async () => {
  await open()
  await park(1)
  await park(2, 2)
  await click(button('ที่พัก'))
  await click(button('ทิ้ง'))
  await click(button('ทิ้งเลย'))
  await shows(() => expect(document.querySelectorAll('[role=dialog] li')).toHaveLength(1))
  await click(button('เรียกกลับ'))
  expect([dialog().includes(names[0]!), total()]).toEqual([true, '0.00'])
  await pass(600)
  await click(button('เรียกกลับ'))
  await shows(() => expect(total()).toBe('45.00'))
})
test('POS-08/S15 POS-08/S16 the lock shows nothing of the bills that wait, and somebody else has to take one over, with its discount', async () => {
  const page = await open({ who: 1 })
  await scan(codeOf(1))
  await click(button('ส่วนลดท้ายบิล'))
  await choose(find<HTMLInputElement>('[role=dialog] input:not([type=radio])'), '5')
  await press('Enter')
  await click(button('พักบิล'))
  await wait(1)
  await scan(codeOf(2))
  await click(button('ที่พัก'))
  await page.close()
  expect(text()).toBe('')
  await open({ who: 2, bills: page.bills })
  expect(dialog()).toBe('')
  await click(button('พักบิล'))
  await wait(2)
  await back(1)
  expect([total(), text().includes('บิลนี้เป็นของ เจ้าของสมมติ')]).toEqual(['40.00', true])
  await click(button('รับช่วงบิลนี้มาขายต่อ'))
  expect(text()).toContain('ต้องรับทราบก่อนรับเงิน')
  await click(button('ที่พัก'))
  expect(dialog()).toContain('พักโดย เภสัชกรสมมติ')
})
test('POS-08/S19 a bill of which nobody knows whether it was sold is not put aside, and none takes its place', async () => {
  await open()
  await park(1)
  await scan(codeOf(2))
  await loseAnswer()
  await click(button('พักบิล'))
  await see('ยังไม่ได้พักบิล')
  await click(button('ที่พัก'))
  await click(button('เรียกกลับ'))
  await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลบนจอขายแล้วหรือยัง'))
  await press('Escape')
  expect([total(), button('ที่พัก').textContent]).toEqual(['45.00', 'ที่พัก 1'])
})

const [hour, start] = [3_600_000, Date.UTC(2026, 5, 15)]
const shop: Around = { ...shopWith(), at: start }
const products = [1, 2].map((id) => ({ ...set().products[0]!, id, units: [1, 2].map((unit) => ({ ...set().products[0]!.units[0]!, id: unit })) }))
const goods = new Map([[1, names[0]!], [2, names[1]!]])
const answered = setAnswer(setNames(cartOf(shop, [[1, 2], [2, 1]]), shop, { receiver: 'ผู้รับยาสมมติ', buyer: null, isForAnother: null }).cart, shop, 'g6pd', { is: 'none' }).cart
const full = { ...sayInDate(setBillDiscount(answered, shop, { satang: 500 }).cart, shop, [{ productId: 1, quantity: 2, held: [] }]).cart, id: 'full' }
const lines = full.lines.map((line, i) => (i ? line : { ...line, given: { how: { price: 9_000 }, by: 2, okBy: 2 }, picked: [{ lotId: 11, quantity: 2 }] }))
const bill = { cart: { ...full, lines }, names: goods }
const none = { cart: { ...full, id: 'none', lines: [], seen: [], discount: null, inDate: null }, names: goods }
const here = { ...till, installation: 'before' }
const sold = (id: string, seq: number, no = `RX-2569-06-A-00000${seq}`) => ({ ...here, id, series: 'A', seq, no, state: 'settled', took: [], content: { no, total: 1, soldAt: '', lines: [{ product: 1 }] } })
const having = (id: string) => ({ ...bill, cart: { ...bill.cart, id } })
/** Another tab, or this one. */
async function tab() {
  const bills = openBills()
  await bills.bringBack({ ...here, products }, broughtBack)
  return { ...bills, put: (its = bill) => { bills.keep(here, its); return bills.move(its, null, 2, start, products, 'page') }, back: (id = 'full') => bills.move(none, id, 2, start, products, 'page'), cart: () => { const its = bills.of(here); return its && 'cart' in its ? its.cart : null } }
}
/** With a set to sell with, as the first tab has it. */
async function two() {
  const store = saleStore(openStore())
  await store.take(set(), (await store.asking()) as Asked)
  return [await tab(), await tab()] as const
}
const isListed = (its: { waiting: () => readonly WaitingRow[] | null }, n = 1) => until(() => expect(its.waiting()).toHaveLength(n))

test('POS-08/S6 POS-08/S9 POS-08/S10 all of the bill comes back, with names and answers that were never on the disk, without what was confirmed, and answers that are too old go', async () => {
  const [one] = await two()
  expect(await one.put()).toBeNull()
  await isListed(one)
  const kept = JSON.stringify(await database().carts.toArray())
  expect(['ผู้รับยาสมมติ', 'receiver', 'answers', 'inDate'].map((word) => kept.includes(word))).toEqual([false, false, false, false])
  expect(one.nameOfWaiting(one.waiting()![0]!)).toBe('ผู้รับยาสมมติ')
  expect(await one.back()).toBeNull()
  expect(one.cart()).toEqual({ ...bill.cart, inDate: null })
  await one.put({ ...bill, cart: one.cart() as typeof bill.cart })
  one.ageWaiting({ ...shop, at: start + 25 * hour })
  await one.back()
  expect(one.cart()).toMatchObject({ lines, receiver: 'ผู้รับยาสมมติ', answers: { g6pd: { is: 'not_asked' } }, areAnswersCleared: true })
})
test('POS-08/S13 POS-08/S17 POS-08/S18 two tabs see the same bills, one of them gets it, what the other changed counts, and what was thrown away in one is out of the memory of both', async () => {
  const [one, other] = await two()
  await one.put()
  await isListed(other)
  expect(await Promise.all([one.back(), other.back()])).toEqual([null, 'taken'])
  expect([one.cart()?.id, other.cart()]).toEqual(['full', null])
  await one.put()
  await other.back()
  expect(other.cart()).toMatchObject({ receiver: null, answers: { g6pd: { is: 'not_asked' } } })
  expect(other.wordOf('full')?.text).toContain('ถ้ารับเงินจากลูกค้าไปแล้ว')
  await other.put({ ...bill, cart: { ...bill.cart, lines: [lines[1]!], seen: bill.cart.seen.slice(1), receiver: 'อีกคนสมมติ' } })
  await one.back()
  expect(one.cart()).toMatchObject({ lines: [{ productId: 2 }], receiver: null })
  await one.put()
  await isListed(one)
  const [row] = one.waiting()!
  expect(one.nameOfWaiting(row!)).toBe('ผู้รับยาสมมติ')
  expect(await other.discard('full')).toBeNull()
  await isListed(one, 0)
  expect([one.nameOfWaiting(row!), await database().carts.count(), await one.back()]).toEqual([null, 0, 'taken'])
})
test('POS-08/S19 POS-08/S20 a bill that is being paid is not put aside, one that was sold does not wait, and what was typed as paid is still told', async () => {
  const [one] = await two()
  one.keep(here, bill)
  let end!: (how: 'back') => void
  const paid = one.pay('full', () => new Promise((done) => { end = done }))
  expect(await one.put()).toBe('busy')
  one.take('full', 2, [{ channel: 1, amount: 100 } as never])
  end('back')
  await paid
  await one.put()
  expect(one.takenOf('full')).toBeNull()
  await one.back()
  expect(one.takenOf('full')?.all).toHaveLength(1)
  const { db } = database()
  await db.table('bills').put(sold('before', 1))
  await one.put()
  await isListed(one)
  await db.table('carts').update('full', { after: 'before' })
  await one.back()
  expect(one.soldBefore('full')?.text).toContain(names[0])
  await one.put()
  await db.table('bills').put(sold('full', 2))
  await isListed(one, 0)
  expect(await one.back()).toBe('taken')
})
test('POS-08/S5 the number for an empty bill is another one each time, and none that went with the device of before', async () => {
  const [one] = await two()
  const numbers = ['page']
  const parkAs = async (on: typeof here, its: typeof bill) => {
    one.keep(on, its)
    expect(await one.move(its, null, 2, start, products, 'page')).toBeNull()
    numbers.push(one.freeId('page'))
  }
  await parkAs(here, having('renumbered'))
  one.keep(here, having(numbers[1]!))
  one.forget({ gone: null, but: { shopId: 1, deviceId: 2 } })
  const next = { ...here, deviceId: 2 }
  await database().db.table('sale').toCollection().modify({ deviceId: 2 })
  await one.bringBack({ ...next, products }, broughtBack)
  await parkAs(next, having('of the page then'))
  one.keep(next, having(numbers[2]!))
  expect([new Set(numbers).size, one.now()]).toEqual([3, 'open'])
})
test.each([['another device', { gone: null, but: { shopId: 1, deviceId: 2 } }], ['no device any more', { gone: till, but: null }], ['another installation', null]])('POS-08/S21 when this browser is %s nothing of the bills that wait is left', async (_, mark) => {
  const [one] = await two()
  await one.put()
  await isListed(one)
  const [row] = one.waiting()!
  const store = saleStore(openStore())
  if (mark) { one.forget(mark); await store.belongTo(mark.but) } else await one.bringBack({ ...till, installation: 'now', products }, broughtBack)
  expect(one.nameOfWaiting(row!)).toBeNull()
  await isListed(one, 0)
  expect(await one.back()).not.toBeNull()
  if (mark) expect(await database().carts.count()).toBe(0)
})
