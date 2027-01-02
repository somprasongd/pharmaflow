// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { nothingAsked } from '@pharmaflow/rules'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import type { Cart } from '@/local/cart'
import { openBills, type OpenBill } from '@/local/open-bill'
import { sealed } from '@/local/prescription'
import { every } from '@/local/sale-pull'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, lot, price, SaleSample, setOf, thing } from '@/samples/sale'
import { click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { TillPage } from './till-page'
import { broughtBack } from './till-words'

/** For the next sale, and once: the page is closed before the store is asked, or after it kept the bill. lost: no answer comes, and the page goes on. */
const crash = vi.hoisted((): { when?: 'before' | 'after' | 'lost' | undefined } => ({}))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const { when } = crash
      crash.when = undefined
      const sold = when === 'before' ? undefined : await its.sell(sale)
      if (when === 'lost') throw new Error('made up')
      return when ? new Promise(() => {}) : sold
    } }
  } }
})

// A page to sell on that is closed and opened again, with the store of the program. Every name, price and number is made up (samples/sale.tsx).
const till = { shopId: 1, deviceId: 1 }
const ids = [1, 2, 3, 4]
const names = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name) => `Demo ${name} (สมมติ)`)
const set = (satang = 4_500, more = {}, of = ids) => ({ ...setOf(of.map((id) => thing(id, names[id - 1]!, {}, [price(satang)])), of.map((id) => lot(id, id))), serverTime: Date.now(), productCount: of.length, lotCount: of.length, ...more })
const server = { says: vi.fn<() => Promise<Response>>() }
const says = (its: object) => server.says.mockImplementation(async () => new Response(JSON.stringify(its)))
beforeEach(() => {
  localStorage.clear()
  crash.when = undefined
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? server.says() : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true })) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 }))) as typeof fetch)
  server.says.mockReset()
  says(set())
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'locks') })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const see = (words: string) => shows(() => expect(text()).toContain(words))
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))!
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const leaves = () => dispatchEvent(new Event('beforeunload', { cancelable: true }))
function database() {
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  return { ...opened, carts: opened.db.table<{ id: string; cart: Cart; names: unknown }>('carts'), bills: () => opened.db.table<KeptBill>('bills').toArray() }
}
/** The browser is opened anew, by this person, and shows the page to sell on. isReady: until something can be paid. */
async function open({ id = 1, isReady = true, bills = openBills() } = {}) {
  const show = await mount(<TillPage {...till} deviceCode="A" bills={bills} person={{ id, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={() => null} />)
  if (isReady) await shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  return { bills, close: () => show(null) }
}
/** What is in the cart now is on the disk. */
const isKept = () => shows(() => expect(leaves()).toBe(true))
const unsold = 'บิลนี้ค้างจากก่อนปิดหน้า ยังไม่ได้ขาย'
const isSold = () => shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
const isOtherwise = () => shows(() => expect(dialog()).toContain('ของในตะกร้ายังไม่ได้ขาย'))

test('OFF-01/S181 the cart is there when the browser is opened again without the net, and is sold with the same keys', async () => {
  const page = await open()
  for (const id of [1, 1, 2]) await scan(codeOf(id))
  await isKept()
  await page.close()
  server.says.mockImplementation(async () => { throw new TypeError('net') })
  await open({ isReady: false })
  await see('ใช่ไหม')
  await click(button('ใช่ เปิดหน้าขาย'))
  expect([total(), text().includes(unsold)]).toEqual(['135.00', true])
  await press('F4')
  await press('Enter')
  await isSold()
  await press('Enter')
  expect([dialog(), total(), text().includes(unsold), (await database().bills()).map((b) => b.content.total)]).toEqual(['', '0.00', false, [13_500]])
})
test('OFF-01/S181 a price that changed while the page was closed is the one of now, and is told before anybody pays', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  says(set(6_000))
  await open()
  await shows(() => expect(total()).toBe('60.00'))
  expect(text()).toContain('ข้อมูลเปลี่ยนระหว่างขาย 1 ข้อ')
  await press('F4')
  expect([dialog().includes('ตรวจก่อนรับเงิน'), dialog().includes('รับเงินสด')]).toEqual([true, false])
})

test('OFF-01/S182 a page that was closed after the bill was kept tells its number and change until somebody saw it, and never has its cart', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await press('F4')
  await click(button('100'))
  crash.when = 'after'
  await press('Enter')
  await until(async () => expect(await database().bills()).toHaveLength(1))
  await page.close()
  const [bill] = await database().bills()
  for (const _ of [1, 2]) {
    const again = await open()
    await isSold()
    for (const words of ['บิลก่อนปิดหน้าขายแล้ว', bill!.no, 'ยอด45.00', 'รับเงินสด100.00', 'เงินทอน55.00', `${names[0]} 1 `]) expect(dialog()).toContain(words)
    expect([total(), text().includes(unsold), leaves()]).toEqual(['0.00', false, true])
    if (_ === 1) await again.close()
  }
  await press('Enter')
  expect(dialog()).toBe('')
  await until(async () => expect(await database().carts.count()).toBe(0))
  await scan(codeOf(2))
  await press('F4')
  await press('Enter')
  await isSold()
  expect(await database().bills()).toHaveLength(2)
  await press('Enter')
  await until(async () => expect(await database().carts.count()).toBe(0))
  await open()
  await act(settled)
  expect(dialog()).toBe('')
})
test('OFF-01/S183 a page that was closed before the bill was kept says that it is not sold, and it is sold once', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await press('F4')
  crash.when = 'before'
  await press('Enter')
  await page.close()
  await open()
  expect([dialog(), total(), text().includes(unsold), await database().bills()]).toEqual(['', '45.00', true, []])
  await press('F4')
  await press('Enter')
  await isSold()
  expect([dialog().includes('บิลก่อนปิดหน้า'), (await database().bills()).length]).toEqual([false, 1])
})

test('OFF-01/S183 a bill of the cart that nobody can read is not called unsold, and is not sold again', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  const { carts, db } = database()
  await db.table('bills').put({ id: (await carts.toArray())[0]!.id })
  await open()
  expect([total(), text().includes(unsold), text().includes('ไม่รู้ว่าขายแล้วหรือยัง')]).toEqual(['45.00', false, true])
  await press('F4')
  await press('Enter')
  await act(settled)
  expect([dialog().includes('ขายแล้วเลขบิล'), await db.table('bills').count()]).toEqual([false, 1])
})

test('OFF-01/S184 somebody else has to take the bill over, and another device or installation neither sees it nor keeps it', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  const { carts, db } = database()
  const [row] = await carts.toArray()
  const other = await open({ id: 2 })
  expect([total(), !!button('รับช่วงบิลนี้มาขายต่อ')]).toEqual(['45.00', true])
  await other.close()
  await carts.clear()
  await db.table('server').where('key').equals('origin').modify({ installation: 'now' })
  // The second is what is left of another device, which should have gone with its data.
  for (const more of [{ installation: 'before' }, { deviceId: 9 }]) {
    await carts.put({ ...row!, ...more })
    says(set(4_500, { installation: 'now' }))
    const next = await open()
    expect([total(), text().includes(unsold)]).toEqual(['0.00', false])
    if ('installation' in more) expect(await carts.count()).toBe(0)
    await next.close()
  }
  await carts.put(row!)
  const store = saleStore(openStore())
  await store.take(set(4_500, { deviceId: 9 }), (await store.asking()) as Asked)
  expect(await carts.count()).toBe(0)
})

test('OFF-01/S185 POS-07/S36 POS-02/S192 nothing of who takes the drug, of what they answered or of who confirmed it is on the disk, and nobody was asked when the cart is back', async () => {
  const { bills } = await open()
  await scan(codeOf(1))
  const its = bills.of(till) as OpenBill
  const secret = 'ข้อความสุขภาพสมมติ'
  const cart = { ...its.cart, receiver: secret, buyer: secret, isForAnother: true, answers: { ...nothingAsked, warfarin: { bleeding: 'yes', headInjury: secret, inr: { is: 'yes', hundredths: 500 } }, allergy: { is: 'told', items: [{ text: secret }] } }, inDate: { by: 1, on: secret, items: [] }, prescription: { patientName: secret, prescriberName: secret, seal: secret, keys: [1] }, note: secret, discount: { how: { satang: 5, reason: secret }, by: 1, okBy: 1, reason: secret }, seen: its.cart.seen.map((s) => ({ ...s, note: secret, topics: { ...s.topics, note: secret }, product: { ...s.product, note: secret }, units: s.units.map((u) => ({ ...u, note: secret, prices: u.prices.map((x) => ({ ...x, note: secret })) })), lots: s.lots.map((x) => ({ ...x, note: secret })) })), lines: its.cart.lines.map((l) => ({ ...l, given: { how: { off: 1, reason: secret }, by: 1, okBy: 1, reason: secret }, picked: [{ lotId: 1, quantity: 1, note: secret }], newLotExpiresOn: secret, reason: secret })) } as unknown as Cart
  bills.keep(till, { cart, names: new Map([...its.names, [99, secret]]) })
  await until(() => expect(bills.wouldGo()).toBe(false))
  const { carts } = database()
  const [row] = await carts.toArray()
  expect(JSON.stringify(row)).not.toContain(secret)
  expect([Object.keys(row!.cart).toSorted(), Object.keys(row!.cart.lines[0]!).toSorted()]).toEqual([['discount', 'id', 'lines', 'seen', 'sellerId', 'version'], ['given', 'newLotExpiresOn', 'picked', 'productId', 'quantity', 'unitId']])
  const next = openBills()
  await next.bringBack(set(), broughtBack)
  expect((next.of(till) as OpenBill).cart).toMatchObject({ receiver: null, buyer: null, isForAnother: null, answers: nothingAsked, inDate: null, prescription: null, lines: [{ quantity: 1 }] })
})

test('OFF-01/S186 two damaged lines and a product that is gone are named, and the rest of the cart is sold on', async () => {
  const page = await open()
  for (const id of ids) await scan(codeOf(id))
  await isKept()
  await page.close()
  await database().carts.toCollection().modify((row) => {
    const { lines, seen } = row.cart as unknown as { lines: object[]; seen: object[] }
    lines[0] = { ...lines[0], quantity: 'x' }
    seen.splice(1, 1)
    Object.assign(row.cart, { discount: { how: { satang: 500 }, by: 1, okBy: 1 } })
  })
  says(set(4_500, {}, [1, 2, 4]))
  const store = saleStore(openStore())
  await store.take(set(4_500, {}, [1, 2, 4]), (await store.asking()) as Asked)
  await open()
  await see(`ของ 3 รายการในบิลที่ค้างไว้กลับมาไม่ได้`)
  for (const name of names.slice(0, 3)) expect(text()).toContain(name)
  expect([total(), text().includes('ส่วนลดท้ายบิลถูกเอาออก')]).toEqual(['45.00', true])
  await press('F4')
  await press('Enter')
  await isSold()
})
test.each([['of another version', { version: 9 }], ['with no lines', { lines: 'x', seen: null }], ['that is none', null]])('OFF-01/S186 a cart %s says what did not come back, and a new bill is sold at once', async (_, wrong) => {
  const page = await open()
  for (const id of [1, 2]) await scan(codeOf(id))
  await isKept()
  await page.close()
  await database().carts.toCollection().modify((row) => { row.cart = (wrong && { ...row.cart, ...wrong }) as Cart })
  await open()
  await see('ของ 2 รายการในบิลที่ค้างไว้กลับมาไม่ได้')
  expect([total(), names.slice(0, 2).every((name) => text().includes(name)), text().includes(unsold)]).toEqual(['0.00', true, false])
  await scan(codeOf(3))
  await press('F4')
  await press('Enter')
  await isSold()
  await until(async () => expect(await database().carts.count()).toBe(1))
})

function madeLocks() {
  const held = new Set<string>()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (name: string, whileHeld: () => Promise<void>) => { held.add(name); await whileHeld() }, query: async () => ({ held: [...held].map((name) => ({ name })) }) } })
  return { closeFirst: () => held.delete([...held].find((name) => name.startsWith('pharmaflow-cart'))!) }
}
test('OFF-01/S187 a second tab has a cart of its own, and one that is closed leaves its cart to the next tab', async () => {
  const { closeFirst } = madeLocks()
  const words = { ...broughtBack, unsold: { kind: 'warn', title: 'x', text: '' }, unsure: { kind: 'warn', title: 'y', text: '' } } as const
  const first = await open()
  await scan(codeOf(1))
  await isKept()
  const { cart, names: its } = first.bills.of(till) as OpenBill
  await first.close()
  const second = openBills()
  await second.bringBack(set(), words)
  expect([second.now(), second.leftOut()]).toEqual([null, null])
  second.keep(till, { cart: { ...cart, id: 'second' }, names: its })
  await until(() => expect(second.wouldGo()).toBe(false))
  const { carts } = database()
  expect(await carts.count()).toBe(2)
  for (const _ of [1, 2]) closeFirst()
  await open()
  expect([total(), text().includes('ยังมีบิลค้างอีก 1 ใบ')]).toEqual(['45.00', true])
  await click(find('[aria-label^="ปิดข้อความ มีบิลค้าง"]'))
  expect(text()).not.toContain('ยังมีบิลค้างอีก')
})
test('OFF-01/S187 without locks the tab that was opened last has the bill, the one before hears it, and it is sold once', async () => {
  const first = await open()
  await scan(codeOf(1))
  await isKept()
  const { cart, names: its } = first.bills.of(till) as OpenBill
  const second = openBills()
  await second.bringBack(set(), broughtBack)
  expect((second.of(till) as OpenBill).cart.id).toBe(cart.id)
  second.keep(till, { cart: { ...cart }, names: its })
  await scan(codeOf(2))
  await see('บิลนี้เปิดอยู่ที่อีกแท็บ')
  expect(leaves()).toBe(false)
  await first.close()
  const page = await open({ bills: second })
  await press('F4')
  await press('Enter')
  await isSold()
  await page.close()
  const third = openBills()
  third.keep(till, { cart, names: its })
  await open({ bills: third })
  await press('F4')
  await press('Enter')
  await shows(() => expect(text()).toContain('ไม่ได้ขายซ้ำ'))
  expect(await database().bills()).toHaveLength(1)
})

test('OFF-01/S188 a cart that cannot be kept is sold all the same, says that it is lost with the page, and only then the browser asks', async () => {
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => {})
  await open()
  await scan(codeOf(1))
  await isKept()
  const real = IDBObjectStore.prototype.put
  let go: (() => void) | undefined
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value) {
    if (this.name === 'carts') throw new DOMException('', 'QuotaExceededError')
    return real.call(this, value)
  })
  await scan(codeOf(1))
  await see('เก็บตะกร้าในเครื่องไม่ได้ ขายต่อได้ แต่อย่าปิดหน้านี้')
  expect([total(), leaves(), text().includes('พื้นที่ของเครื่องนี้เต็ม')]).toEqual(['90.00', false, true])
  put.mockRestore()
  await scan(codeOf(1))
  await isKept()
  expect(text()).not.toContain('เก็บตะกร้าในเครื่องไม่ได้')
  // The store is busy with something else for as long as it likes, and the scan is there at once.
  const { db } = database()
  await db.open()
  const busy = db.backendDB().transaction('carts', 'readwrite').objectStore('carts')
  const turn = () => { busy.count().onsuccess = () => { if (!go) turn() } }
  turn()
  await scan(codeOf(1))
  expect([total(), leaves(), reload.mock.calls.length]).toEqual(['180.00', false, 0])
  go = () => {}
  await isKept()
})

/** It is not written there, as when the disk is full. */
function fails(...how: ('put' | 'delete' | 'getAll')[]) {
  const all = how.map((name) => {
    const real = IDBObjectStore.prototype[name] as (...its: unknown[]) => IDBRequest
    return vi.spyOn(IDBObjectStore.prototype, name).mockImplementation(function (this: IDBObjectStore, ...its: unknown[]) {
      if (this.name === 'carts') throw new DOMException('', 'QuotaExceededError')
      return real.apply(this, its) as never
    })
  })
  return () => { for (const each of all) each.mockRestore() }
}
/** Sells this, and the page is closed before anybody sees it. */
async function sellsUnseen(id: number) {
  const page = await open()
  await scan(codeOf(id))
  await isKept()
  const before = (await database().bills()).length
  await press('F4')
  crash.when = 'after'
  await press('Enter')
  await until(async () => expect(await database().bills()).toHaveLength(before + 1))
  await page.close()
}

test('OFF-01/S182 each of several bills that nobody saw is told, one after the other', async () => {
  const { closeFirst } = madeLocks()
  for (const id of [1, 2]) await sellsUnseen(id)
  for (const _ of [1, 2]) closeFirst()
  const nos = (await database().bills()).map((b) => b.no)
  await open()
  const told = []
  for (const _ of nos) {
    await isSold()
    told.push(nos.find((no) => dialog().includes(no)))
    await pass(1_000)
    await press('Enter')
  }
  expect([told.toSorted(), dialog()]).toEqual([nos.toSorted(), ''])
  await until(async () => expect(await database().carts.count()).toBe(0))
})
test('OFF-01/S182 what was sold in the bill before is told again, and nobody is asked to take money for it, as long as it is in the cart', async () => {
  const page = await open()
  await scan(codeOf(1))
  await press('F4')
  crash.when = 'lost'
  await press('Enter')
  await see('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง')
  await click(button('กลับไปที่บิล'))
  await scan(codeOf(2))
  await press('F4')
  await press('Enter')
  await isOtherwise()
  await until(async () => expect(await database().carts.count()).toBe(2))
  await isKept()
  await page.close()
  const [bill] = await database().bills()
  const next = await open()
  await isOtherwise()
  for (const words of ['อย่าเพิ่งรับเงินของในตะกร้า', bill!.no]) expect(dialog()).toContain(words)
  await pass(1_000)
  await press('Enter')
  const isTold = () => { expect([dialog(), total(), text().includes('ให้กดรับเงินที่บิลนี้')]).toEqual(['', '90.00', false]); for (const words of ['เอาออกก่อนรับเงิน', bill!.no, `${names[0]} `]) expect(text()).toContain(words) }
  isTold()
  await until(async () => expect(await database().carts.count()).toBe(1))
  await next.close()
  const last = await open()
  isTold()
  await click(find(`[aria-label^="เอา ${names[0]}"]`))
  await isKept()
  await last.close()
  await open()
  expect([total(), text().includes(unsold), text().includes('เอาออกก่อนรับเงิน')]).toEqual(['45.00', true, false])
})

test('OFF-01/S189 what waits comes back when nothing can be written, and it is said when it cannot be read', async () => {
  await sellsUnseen(1)
  const [bill] = await database().bills()
  let works = fails('put')
  const page = await open()
  await isSold()
  expect(dialog()).toContain(bill!.no)
  await page.close()
  works()
  works = fails('getAll')
  const next = await open()
  await see('อ่านบิลที่ค้างจากก่อนปิดหน้าไม่ได้')
  for (const words of [bill!.no, '45.00']) expect(text()).toContain(words)
  await next.close()
  works()
  await open()
  await isSold()
})
test('OFF-01/S189 a cart that comes back while nothing can be written is sold on, and is kept once that works', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  const works = fails('put')
  await open()
  expect([total(), text().includes(unsold)]).toEqual(['45.00', true])
  works()
  await scan(codeOf(1))
  await isKept()
  expect((await database().carts.toArray()).map((r) => r.cart.lines[0]!.quantity)).toEqual([2])
})
test.each([[true], [false]])('OFF-01/S189 a cart that somebody threw away does not come back when it cannot be deleted. It can be noted: %s', async (canNote) => {
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => {})
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  // A page of a newer version takes the store. Here it lets go of it as it was.
  await act(async () => { const newer = indexedDB.open('pharmaflow', 1000); newer.onupgradeneeded = () => newer.transaction!.abort(); await settled() })
  await scan(codeOf(1))
  await see('จบการขายที่หน้านี้ไม่ได้')
  await click(button('โหลดหน้าใหม่'))
  if (!canNote) vi.stubGlobal('localStorage', { getItem: () => null, setItem() { throw new DOMException('', 'QuotaExceededError') } })
  await click(button('ทิ้งของในตะกร้าแล้วโหลดใหม่'))
  await shows(() => expect([reload.mock.calls.length, dialog().includes('ทิ้งของในตะกร้าไม่ได้')]).toEqual(canNote ? [1, false] : [0, true]))
  if (!canNote) return
  await page.close()
  await open()
  expect([total(), text().includes(unsold)]).toEqual(['0.00', false])
  await until(async () => expect(await database().carts.count()).toBe(0))
})

const before = { installation: 'before', deviceAddedAt: 1 }
test.each([
  ['another installation', { installation: 'now' }, false, true], ['another installation, before anybody said which day it is', { installation: 'now' }, false, false],
  ['a device that was added again', { deviceAddedAt: 2 }, false, true], ['the same', {}, true, true],
])('OFF-01/S190 a cart that is back with the data of before goes when the next set is of %s', async (_, more, stays, isOpen) => {
  says(set(4_500, before))
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  let resolve!: (its: Response) => void
  server.says.mockReturnValue(new Promise<Response>((done) => { resolve = done }))
  await open({ isReady: false })
  await pass(5_000)
  await see('ใช่ไหม')
  if (isOpen) {
    await click(button('ใช่ เปิดหน้าขาย'))
    expect(total()).toBe('45.00')
  }
  await act(async () => { resolve(new Response(JSON.stringify(set(4_500, { ...before, ...more })))); await settled() })
  if (stays) await act(settled)
  else await see('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
  await shows(async () => expect([total(), text().includes(unsold), await database().carts.count()]).toEqual(stays ? ['45.00', true, 1] : ['0.00', false, 0]))
})
test('OFF-01/S190 what was put in on the page itself goes too, and is not kept as of the new installation', async () => {
  says(set(4_500, before))
  await open()
  await scan(codeOf(1))
  await isKept()
  says(set(4_500, { installation: 'now' }))
  await pass(every)
  await see('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
  await shows(() => expect(total()).toBe('0.00'))
  await until(async () => expect(await database().carts.count()).toBe(0))
  await scan(codeOf(2))
  await isKept()
  expect((await database().carts.toArray()).map((r) => r.cart.lines.map((l) => l.productId))).toEqual([[2]])
})
test('OFF-01/S187 a cart still comes back when somebody signs in as this very device in another tab meanwhile', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  await page.close()
  const bills = openBills()
  const coming = bills.bringBack(set(), broughtBack)
  bills.forget({ gone: null, but: till })
  await coming
  expect(bills.now()).toBe('open')
})

/** 1 was sold in a bill of its own, and is still in the cart with 2. Its number. */
async function halfSold() {
  await scan(codeOf(1))
  await press('F4')
  crash.when = 'lost'
  await press('Enter')
  await see('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง')
  await click(button('กลับไปที่บิล'))
  await scan(codeOf(2))
  await press('F4')
  await press('Enter')
  await isOtherwise()
  await pass(1_000)
  await press('Enter')
  await isKept()
  return (await database().bills())[0]!.no
}
const soldBefore = 'ของบางอย่างในบิลนี้ขายไปแล้ว'
test('OFF-01/S210 what was sold before is told beside the cart until it is out, also after the page to pay on and beside why nothing was sold', async () => {
  const page = await open()
  const no = await halfSold()
  await page.close()
  const { bills } = await open()
  const isTold = (is = true) => expect([text().includes(soldBefore), text().includes(no)]).toEqual([is, is])
  isTold()
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
  await click(button('กลับไปที่บิล'))
  isTold()
  const [cart] = await database().carts.toArray()
  await act(async () => bills.leaveWord(cart!.id, { kind: 'block', title: 'เหตุสมมติ', text: 'สมมติ' }))
  isTold()
  expect(text()).toContain('เหตุสมมติ')
  await scan(codeOf(3))
  isTold()
  await click(find(`[aria-label^="เอา ${names[0]}"]`))
  isTold(false)
})
test('OFF-01/S210 what was sold before is still told when the bill in the store cannot be read, so the cart goes on with another number', async () => {
  const page = await open()
  await halfSold()
  await page.close()
  await open()
  const { carts, db } = database()
  const [row] = await carts.toArray()
  await db.table('bills').put({ id: row!.id, made: 'up' })
  await press('F4')
  await press('Enter')
  await see('บิลนี้เคยเก็บไว้แล้ว แต่อ่านไม่ได้')
  await click(button('กลับไปที่บิล'))
  expect([text().includes(soldBefore), total()]).toEqual([true, '90.00'])
  await isKept()
  expect((await carts.toArray()).map(({ id }) => id === row!.id)).toEqual([false])
})
test('OFF-01/S211 a cart of another installation is not told what the bill of the one before sold', async () => {
  says(set(4_500, before))
  const page = await open()
  await halfSold()
  // Of a page of the new installation that is closed.
  const { carts } = database()
  const [row] = await carts.toArray()
  await carts.put({ ...row!, installation: 'now', id: 'made-up', tab: 'closed', after: undefined, cart: { ...row!.cart, id: 'made-up' } } as never)
  says(set(4_500, { installation: 'now' }))
  await pass(every)
  await see(unsold)
  expect([total(), text().includes(soldBefore)]).toEqual(['90.00', false])
  await isKept()
  await page.close()
  await open()
  expect([total(), text().includes(unsold), text().includes(soldBefore)]).toEqual(['90.00', true, false])
})
test('OFF-01/S217 the page to pay on closes by itself when the data of another installation comes, and nothing was sold', async () => {
  says(set(4_500, before))
  await open()
  await scan(codeOf(1))
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
  says(set(4_500, { installation: 'now' }))
  await pass(every)
  await see('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
  await shows(() => expect([dialog(), total(), text().includes('ไม่รู้ว่าของ')]).toEqual(['', '0.00', false]))
  expect(await database().bills()).toEqual([])
  await scan(codeOf(2))
  await press('F4')
  await press('Enter')
  await isSold()
})

const atPay = 'บิลนี้อยู่ที่หน้ารับเงิน'
test('PAY-01/S30 nothing behind the page to pay on says that the bill is there: not when it opens, while the bill is kept, or after it', async () => {
  await open()
  await scan(codeOf(1))
  await press('F4')
  expect([dialog().includes('รับเงินสด'), text().includes(atPay)]).toEqual([true, false])
  await click(button('กลับไปที่บิล'))
  expect([dialog(), text().includes(atPay)]).toEqual(['', false])
  await press('F4')
  crash.when = 'before'
  await press('Enter')
  expect([dialog().includes('รับเงินสด'), text().includes(atPay)]).toEqual([true, false])
})
test('PAY-01/S30 nor does the page of samples', async () => {
  await mount(<SaleSample count={0} />)
  await scan(codeOf(11))
  await press('F4')
  await see('หน้ารับเงินสมมติ')
  expect(text()).not.toContain(atPay)
})
test.each([[1], [2]])('PAY-01/S31 after a lock while the bill is being kept, %d sees that it is at the payment, and how to go on', async (id) => {
  const page = await open()
  await scan(codeOf(1))
  await press('F4')
  crash.when = 'before'
  await press('Enter')
  await page.close()
  await open({ id, bills: page.bills })
  expect([dialog(), text().includes(atPay)]).toEqual(['', true])
  await click(button('ยังไม่ได้รับเงิน กลับมาขายต่อ'))
  expect(text()).not.toContain(atPay)
})

test('POS-07/S106 a cart comes back without its prescription, and says so until somebody knows, with nothing of who is in it on the disk', async () => {
  const page = await open()
  await scan(codeOf(1))
  await isKept()
  const { cart } = page.bills.of(till) as OpenBill
  const its = await sealed(cart.id, { patientName: 'ผู้ป่วยสมมติ', patientYears: 40, patientMonths: null, patientAddress: null, prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician', prescriberPlace: null, prescriptionNo: null })
  await act(async () => page.bills.keep(till, { cart: { ...cart, prescription: { ...its, keys: [1] } }, names: new Map() }))
  const { carts } = database()
  await shows(async () => expect(await carts.toArray()).toMatchObject([{ hadPrescription: true }]))
  expect(JSON.stringify(await carts.toArray())).not.toMatch(new RegExp(`ผู้ป่วยสมมติ|ผู้สั่งสมมติ|${its.seal}|${its.salt}`))
  await page.close()
  const words = 'ใบสั่งยาที่กรอกไว้หายแล้ว'
  const next = await open()
  await see(words)
  await shows(async () => expect(await carts.toArray()).toMatchObject([{ hadPrescription: true }])) // also for the time after this one
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'รับทราบ' && each.parentElement?.parentElement?.textContent.includes(words))!)
  await shows(async () => { expect(text()).not.toContain(words); expect(await carts.toArray()).toMatchObject([{ hadPrescription: false }]) })
  await next.close()
})
