// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import pins from '../../../test/cases/sealed-pin.json'
import type { KeptBill } from '@/local/bill'
import { openStore } from '@/local/store'
import { codeOf, lot, setOf, thing } from '@/samples/sale'
import { click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { lastUse } from './between-tabs'
import { navigate } from './location'
import { Program } from './program'

// The whole program and its own stores, with a server that is made up, as is everybody in it.
const [till, code, day] = [{ shopId: 1, deviceId: 1 }, codeOf(1), 86_400_000]
const { salt, value, pin } = pins.checks.find((c) => c.fits)!
const wrong = pins.checks.find((c) => !c.fits && c.pin)!.pin
const names: Record<number, string> = { 1: 'สมมติ หนึ่ง', 2: 'สมมติ สอง', 3: 'สมมติ สาม' }
const rightsOf = (id: number) => (id === 3 ? ['receive-goods'] : ['sell', 'receive-goods'])
const person = (id: number) => ({ id, name: names[id], idleSeconds: 600, roles: [{ role: 'assistant', validUntil: null }], rights: rightsOf(id).map((right) => ({ right, validUntil: null })), pinCheck: { salt, value } })
/** session: whom it thinks to be here. as: in whose name each request was done. */
let server: { isUp: boolean; session: number | null; asked: { path: string; as: number | null }[]; bills: string[]; events: { kind: string; staffId?: number }[]; says: string; people: object[]; slow?: Promise<void>; slowPin?: Promise<void>; slowLock?: Promise<void>; noLock?: boolean }
const refuse = (its: string, status = 401, message = 'สมมติ') => ({ status, body: { code: its, message } })
function answer(path: string, body: unknown): { status: number; body?: unknown } {
  const { session } = server
  if (path === '/api/me') return session ? { status: 200, body: { id: session, name: names[session], roles: ['assistant'], rights: rightsOf(session), shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light' } } : refuse('locked')
  if (path === '/api/device/lock') { if (server.noLock) return refuse('internal', 500); server.session = null; return session ? { status: 204 } : refuse('locked') }
  if (path === '/api/device/unlock') { const its = body as { staffId: number; pin: string }; if (its.pin !== pin) return refuse('wrong_pin', 403, 'PIN ไม่ถูกต้อง'); server.session = its.staffId; return { status: 204 } }
  if (path === '/api/device') return { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [1, 2, 3].map((id) => ({ id, name: names[id] })) } }
  if (path === '/api/device/offline') return session ? { status: 200, body: { deviceId: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * day).toISOString(), key: pins.key, people: server.people } } : refuse('locked')
  if (path === '/api/device/events') { const { events } = body as { events: string[] }; server.events.push(...events.map((e) => JSON.parse(e) as { kind: string })); return { status: 200, body: { results: events.map(() => server.says) } } }
  if (path === '/api/sale-set') return { status: 200, body: { ...setOf([thing(1, 'Demo Alpha (สมมติ)')], [lot(1, 1)]), ...till, serverTime: Date.now(), productCount: 1, lotCount: 1 } }
  if (path === '/api/bill-series') return { status: 200, body: { ...till, series: 'A', isLast: true } }
  if (path.startsWith('/api/bills?')) { server.bills.push(path); return { status: 200, body: { result: 'recorded', billId: 1, checks: 0 } } }
  return path.startsWith('/api/sale-set') ? { status: 422, body: {} } : session ? { status: 200, body: [] } : refuse('locked')
}
beforeEach(() => {
  history.replaceState(null, '', '/sale')
  localStorage.clear()
  sessionStorage.clear()
  server = { isUp: true, session: 1, asked: [], bills: [], events: [], says: 'ok', people: [person(1), person(2), person(3)] }
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (!server.isUp) throw new TypeError('net')
    server.asked.push({ path, as: server.session })
    if (path === '/api/device/unlock') await server.slowPin
    if (path === '/api/device/lock') await server.slowLock
    const { status, body } = answer(path, typeof options?.body === 'string' ? JSON.parse(options.body) : undefined)
    if (path === '/api/me') await server.slow
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const text = () => document.body.textContent
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const see = (words: string) => shows(() => expect(text()).toContain(words))
const button = (name: string) => { const its = [...document.querySelectorAll('button')].find((b) => b.textContent.endsWith(name) || b.getAttribute('aria-label') === name); if (!its) throw new Error(`no ${name} in ${text()}`); return its }
const push = async (name: string) => { await shows(() => { button(name) }); await click(button(name)) }
const db = () => { const its = openStore(); onTestFinished(() => its.db.close()); return its.db }
const program = () => <StrictMode><Program /></StrictMode>
const cart = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const sells = () => shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
const isList = (...ids: number[]) => shows(() => expect([1, 2, 3].filter((id) => [...document.querySelectorAll('main li button')].some((b) => b.textContent.endsWith(names[id]!)))).toEqual(ids))
const enter = async (its = pin) => { for (const digit of its) await press(digit); await pass(200) }
const choose = async (id: number, its?: string) => { await push(names[id]!); await enter(its) }
const lock = async (id = 1) => { await push(`บัญชีของ ${names[id]!}`); await push('Lock จอ') }
const net = async (isUp: boolean) => { server.isUp = isUp; await act(async () => { dispatchEvent(new Event(isUp ? 'online' : 'offline')) }); await pass(10_000); await act(settled) }
const owed = 'pharmaflow-lock-owed'
const hears = (key: string, newValue: string | null) => act(async () => { if (newValue) localStorage.setItem(key, newValue); else localStorage.removeItem(key); dispatchEvent(new StorageEvent('storage', { key, newValue })) })
/** The first person sells with the server, and this device has all that it needs without it. */
async function online() {
  const show = await mount(program())
  await sells()
  dispatchEvent(new Event('online')) // it may not have come in a test before this one
  await shows(async () => expect((await db().table('unlock').toArray()).map((r: { key: string }) => r.key)).toContain('set'))
  return show
}
/** As online, and then the server is away and the screen is locked. */
async function away() {
  const show = await online()
  await scan(code)
  await net(false)
  await lock()
  return show
}
/** And then the second person has it. */
async function offline() {
  const show = await away()
  await choose(2)
  await sells()
  return show
}

test('OFF-01/S265 OFF-01/S247 OFF-01/S249 OFF-01/S251 OFF-01/S252 the second person unlocks without the server and sells, and goes on when it is back, never in the name of the first', async () => {
  await away()
  await isList(1, 2, 3)
  expect(text()).not.toContain('กำลังล็อก')
  await choose(2)
  await sells()
  expect([cart(), localStorage.getItem(owed) !== null]).toEqual(['45.00', true])
  await push('รับช่วงบิลนี้มาขายต่อ') // the bill is of the first one until then
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  await press('Enter')
  expect((await db().table<KeptBill>('bills').toArray()).map(({ content }) => (content as { seller: number }).seller)).toEqual([2])
  // The server still thinks that the first one is here, until the lock gets there.
  await scan(code)
  server.asked = []
  await net(true)
  await shows(() => expect([server.bills.length, server.events.map(({ kind, staffId }) => [kind, staffId]), server.session]).toEqual([1, [['lock', undefined], ['unlock', 2]], null]))
  await act(async () => { await fetch('/api/settings') })
  for (let i = 0; i < 4; i++) { await press('a'); await pass(31_000) }
  const ofDevice = /^\/api\/(me$|bills\?|shift-events$|bill-series|sale-set|device$|device\/(lock|events)$)/
  expect(server.asked.filter(({ path }) => !ofDevice.test(path))).toEqual([])
  expect([cart(), text().includes('ใครใช้เครื่องนี้'), !!button(`บัญชีของ ${names[2]!}`)]).toEqual(['45.00', false, true])
})
test.each(['is used', 'is locked'])('BIL-01/S168 the list of bills waits for the PIN with the server, and a bill of the device goes while the screen %s', async (how) => {
  await offline()
  await push('รับช่วงบิลนี้มาขายต่อ')
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  await press('Enter')
  if (how === 'is locked') await lock(2)
  else await act(async () => navigate('/sale/bills?bill=1'))
  server.asked = []
  await net(true)
  await shows(() => expect(server.bills).toHaveLength(1))
  if (how === 'is locked') return
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  // However it is asked, and whatever else goes to that address.
  const answers = await act(() => Promise.all([fetch('/api/bills'), fetch('/api/bills?no=1', { method: 'get' }), fetch(new Request(new URL('/api/bills', location.href))), fetch('/api/bills/1')]))
  expect([answers.map(({ status }) => status), server.asked.filter(({ path }) => path.startsWith('/api/bills')).length]).toEqual([[401, 401, 401, 401], 1])
})

test.each([['locks by itself', async () => pass(600_000)], ['is opened anew', async (show: Awaited<ReturnType<typeof online>>) => { await show(null); await show(program()) }]])('OFF-01/S247 a page that %s without the server gives the list, and the bill that was open', async (_, locks) => {
  const show = await online()
  await scan(code)
  await until(async () => expect(await db().table('carts').count()).toBe(1))
  localStorage.setItem(lastUse, '0') // the clock on the wall does not go on here
  await net(false)
  await locks(show)
  await isList(1, 2, 3)
  await choose(1)
  await shows(() => { if (text().includes('ใช่ เปิดหน้าขาย')) button('ใช่ เปิดหน้าขาย').click(); expect(cart()).toBe('45.00') })
})
const nobody = () => db().table('unlock').where('key').equals('set').modify((row: { set: { people: object[] } }) => { row.set.people = [] })
test.each([
  ['no data', async () => { await db().table('unlock').clear() }, 'ไม่มีข้อมูลสำหรับปลดล็อกเอง'],
  ['too old', async () => { await db().table('unlock').where('key').equals('set').modify((row: { gone: number }) => { row.gone = 7 * day }) }, 'ครบอายุแล้ว · ดูว่าวันและเวลาของเครื่องนี้ถูก'],
  ['nobody', async () => nobody(), 'ไม่มีใครปลดล็อกเครื่องนี้เองได้'],
] as const)('OFF-01/S248 with %s the locked screen says why, and has no list', async (_, spoil, words) => {
  await away()
  await spoil()
  await see(words)
  expect([document.querySelectorAll('main li').length, text().includes('ลองล็อกอีกครั้ง')]).toEqual([0, true])
})
test('OFF-01/S248 OFF-01/S260 a screen that was locked before the server was away says why nobody can use it', async () => {
  await online()
  await lock()
  await isList(1, 2, 3)
  await db().table('unlock').clear()
  await net(false)
  await see('ไม่มีข้อมูลสำหรับปลดล็อกเอง')
  expect([document.querySelectorAll('main li').length, text().includes('ออกจากบัญชีร้าน')]).toEqual([0, false])
})
test('OFF-01/S249 a lock that is tried once more before the first one ended is one lock, and is kept', async () => {
  await online()
  await nobody()
  let end!: (lost: Error) => void
  const { fetch: real } = globalThis
  vi.stubGlobal('fetch', (path: string, options?: RequestInit) => (path === '/api/device/lock' ? new Promise((_, lost) => { end = lost }) : real(path, options)))
  await lock()
  await pass(2_000)
  await push('ลองล็อกอีกครั้ง')
  end(new TypeError('net'))
  // Only the answer to the lock is missing here, so the event goes to the server at once.
  await shows(async () => { await pass(100); expect(server.events.map(({ kind }) => kind)).toEqual(['lock']) })
  await pass(20_000)
  expect(server.events).toHaveLength(1)
})
test('OFF-01/S249 a server that says nothing at all holds nobody up', async () => {
  await online()
  const { fetch: real } = globalThis
  vi.stubGlobal('fetch', (path: string, options?: RequestInit) => (path === '/api/device/lock' ? new Promise(() => {}) : real(path, options)))
  await lock()
  await pass(2_000)
  await isList(1, 2, 3)
  await choose(2)
  await sells()
})
test('OFF-01/S250 a PIN that got no answer is looked at here, and is not entered twice', async () => {
  await online()
  await lock()
  await isList(1, 2, 3)
  await push(names[2]!)
  server.isUp = false
  await enter()
  await sells()
  expect([!!button(`บัญชีของ ${names[2]!}`), localStorage.getItem(owed) !== null]).toEqual([true, true])
})
test.each([['its person was closed, after 40 seconds', 30_000], ['nobody was heard of, after longer than the lock time', 630_000]])('OFF-01/S253 a server that is back and has locked, as %s: the list, and the cart stays', async (_, long) => {
  await online()
  await scan(code)
  await net(false)
  for (let left = long; left > 0; left -= 30_000) { await press('Shift'); localStorage.setItem(lastUse, `${Date.now()}`); await pass(30_000) }
  expect(cart()).toBe('45.00')
  server.session = null
  await net(true)
  await isList(1, 2, 3)
  await choose(1)
  await sells()
  expect([cart(), server.session]).toEqual(['45.00', 1])
})
test('OFF-01/S253 a net that is away for a moment takes nobody from the screen', async () => {
  await online()
  await scan(code)
  for (const isUp of [false, true, false, true]) await net(isUp)
  expect([cart(), !!button(`บัญชีของ ${names[1]!}`)]).toEqual(['45.00', true])
})
test('OFF-01/S254 OFF-01/S259 OFF-01/S260 a page that needs the server says so, and opens with the PIN once it is back, with the cart as it was', async () => {
  await offline()
  await push(`บัญชีของ ${names[2]!}`)
  await see('เปลี่ยน PIN และตั้งค่าได้เมื่อใส่ PIN กับเซิร์ฟเวอร์')
  await press('Escape')
  await act(async () => navigate('/stock/suppliers'))
  await see('ซึ่งตอนนี้ติดต่อไม่ได้')
  expect(find('a[href="/stock/suppliers"]').title).toContain('ต้องใช้เซิร์ฟเวอร์')
  expect(document.querySelector('[role=img][aria-label^=ใส่แล้ว]')).toBeNull()
  server.session = 1 // it did not hear of the lock
  await net(true)
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  await enter(wrong)
  await see('PIN ไม่ถูกต้อง')
  await enter()
  await shows(() => expect(server.asked.some(({ path, as }) => path.startsWith('/api/suppliers') && as === 2)).toBe(true))
  expect(server.asked.filter(({ path, as }) => path.startsWith('/api/suppliers') && as !== 2)).toEqual([])
  await act(async () => navigate('/sale'))
  await sells()
  expect(cart()).toBe('45.00')
})
test('OFF-01/S268 money that was typed before the screen was locked without the server is told to whoever goes on', async () => {
  await online()
  await scan(code)
  await net(false)
  await press('F4')
  await shows(() => { find('[role=dialog]') })
  await pass(500)
  await press('1', { alt: true, code: 'Digit1' })
  await shows(() => { find('[data-paid][aria-label="พร้อมเพย์"]') })
  localStorage.setItem(lastUse, '0')
  await pass(660_000)
  const words = 'เงินที่ลูกค้าโอนหรือรูดแล้ว อย่ารับซ้ำ'
  await choose(2)
  await see(words)
  expect(text()).not.toContain('พร้อมเพย์ 45.00')
  await lock(2)
  await choose(1)
  await see(words)
  expect(text()).toContain('พร้อมเพย์ 45.00')
})
test('OFF-01/S254 a PIN never goes before the lock, and the page of pending work opens with it at once', async () => {
  await offline()
  await act(async () => navigate('/tasks'))
  let end!: () => void
  server.noLock = true
  server.slowLock = new Promise<void>((done) => { end = done })
  await net(true)
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  await enter()
  end()
  await act(settled)
  expect(server.asked.some(({ path }) => path === '/api/device/lock')).toBe(true)
  expect(server.asked.some(({ path }) => path === '/api/device/unlock')).toBe(false)
  server.noLock = false
  await net(true)
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  await enter()
  await shows(async () => { await pass(100); expect(text()).toContain('ไม่มีงานค้าง') })
})
test('OFF-01/S259 OFF-01/S260 who may not sell is told what can be done, and the list offers nothing that needs the server', async () => {
  await online()
  await net(false)
  await push(`บัญชีของ ${names[1]!}`)
  await see('เปลี่ยน PIN และตั้งค่าได้เมื่อต่อเซิร์ฟเวอร์ได้')
  await push('Lock จอ')
  await isList(1, 2, 3)
  await see('ออกจากบัญชีร้านได้เมื่อต่อเซิร์ฟเวอร์ได้')
  await push(names[3]!)
  await see('ตั้ง PIN หรือใช้รหัสจากเจ้าของได้เมื่อต่อเซิร์ฟเวอร์ได้')
  expect([...document.querySelectorAll('button')].some((b) => /ออกจากบัญชี|รหัสจากเจ้าของ|ตั้ง PIN/.test(b.textContent))).toBe(false)
  await enter()
  await see('คุณไม่มีสิทธิ์ขาย')
  await push('สลับคน')
  await isList(1, 2, 3)
})
test('OFF-01/S255 a net that comes and goes takes away neither who was chosen nor the digits', async () => {
  await away()
  await push(names[2]!)
  for (const digit of pin.slice(0, 3)) await press(digit)
  for (const isUp of [true, false, true, false]) { await net(isUp); expect(document.querySelector('[aria-label="ใส่แล้ว 3 หลัก"]')).toBeTruthy() }
  await enter(pin.slice(3))
  await sells()
})
/** The first person has the server, and the page is opened anew without it. Nobody locked. */
async function anew() {
  const show = await online()
  await net(false)
  await show(null)
  await show(program())
  await isList(1, 2, 3)
}
test.each([[3, 'before the last digit'], [5, 'and then comes the last digit']])('OFF-01/S266 whoever chose their name and entered %s digits keeps the screen when the server is back with the first one, %s', async (some) => {
  await anew()
  await push(names[2]!)
  for (const digit of pin.slice(0, some)) await press(digit)
  server.asked = []
  await net(true)
  expect([!!document.querySelector(`[aria-label="ใส่แล้ว ${some} หลัก"]`), server.session]).toEqual([true, null])
  await enter(pin.slice(some))
  await shows(() => { button(`บัญชีของ ${names[2]!}`) })
  expect(server.asked.filter(({ path, as }) => as === 1 && !/^\/api\/(me|device\/lock|device|bills\?.*)$/.test(path))).toEqual([])
})
test('OFF-01/S266 the last digit before the lock is there: it is still the second person', async () => {
  await anew()
  await push(names[2]!)
  for (const digit of pin.slice(0, 5)) await press(digit)
  server.isUp = true // and the page does not know yet
  await enter(pin.slice(5))
  await shows(() => { button(`บัญชีของ ${names[2]!}`) })
  await pass(20_000)
  expect([!!button(`บัญชีของ ${names[2]!}`), server.session]).toEqual([true, null])
})
test('OFF-01/S266 nobody chose a name: it goes on for whoever the server still has', async () => {
  await anew()
  await net(true)
  await shows(() => { button(`บัญชีของ ${names[1]!}`) })
})
test.each([[1, 'nobody'], [0, 'another person without the server']])('OFF-01/S267 a screen that is locked while the server looks at a PIN stays locked (%s), and is for %s', async (isAlone) => {
  await offline()
  await act(async () => navigate('/stock/suppliers'))
  await net(true)
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  let come!: () => void
  server.slowPin = new Promise<void>((done) => { come = done })
  await enter()
  await lock(2)
  await pass(2_000)
  await isList(1, 2, 3)
  if (!isAlone) await choose(1)
  come()
  await pass(20_000)
  expect(server.session).toBeNull()
  await act(settled)
  await pass(100)
  if (isAlone) await isList(1, 2, 3)
  else await shows(() => { button(`บัญชีของ ${names[1]!}`) })
})
test('OFF-01/S256 a wrong PIN says how many are left, and then how long to wait', async () => {
  await away()
  await choose(2, wrong)
  await see('ใส่ได้อีก 4 ครั้งก่อนพัก')
  for (const left of [3, 2, 1]) { await enter(wrong); await see(`ใส่ได้อีก ${left} ครั้งก่อนพัก`) }
  await enter(wrong)
  await see('พักไว้ก่อน')
  expect(text()).toMatch(/ลองใหม่ได้ในอีก [45]:\d\d นาที/)
  await enter()
  expect(document.querySelector('[role=combobox]')).toBeNull()
})
test('OFF-01/S257 whose PIN has to be entered with the server leaves the screen, the cart stays, and the others go on', async () => {
  await offline()
  server.says = 'enter_pin'
  await net(true)
  await see(`${names[2]!} ใช้จอนี้ต่อไม่ได้`)
  await see('ต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน')
  expect(text()).not.toMatch(/ผิด|ไม่ถูกต้อง|ไม่ผ่าน/)
  await net(false)
  await isList(1, 3)
  await choose(1)
  await sells()
  expect(cart()).toBe('45.00')
})
test.each([['right', { rights: [] }, 'คุณไม่มีสิทธิ์ขาย'], ['role', { roles: [] }, 'วันนี้ไม่มีบทบาทที่ใช้เครื่องนี้ได้แล้ว']])('OFF-01/S258 a %s that is over is over on the open screen too', async (_, change, words) => {
  await offline()
  await db().table('unlock').where('key').equals('set').modify((row: { set: { people: { id: number }[] } }) => { row.set.people = row.set.people.map((p) => (p.id === 2 ? { ...p, ...change } : p)) })
  await pass(30_000)
  await see(words)
})
test('OFF-01/S261 what another tab does with the screen counts here too', async () => {
  await offline()
  // It sends the lock while an answer from before that is on its way here, which still says that the first one is there.
  let come!: () => void
  Object.assign(server, { isUp: true, slow: new Promise<void>((done) => { come = done }) })
  await act(async () => { dispatchEvent(new Event('offline')) }) // it asks
  server.isUp = false
  await hears(owed, null)
  come()
  await act(settled)
  expect([!!document.querySelector('[role=combobox]'), !!button(`บัญชีของ ${names[2]!}`)]).toEqual([true, true])
  await hears(owed, 'another') // somebody unlocks there without the server
  await pass(2_000)
  await isList(1, 2, 3)
  await choose(2)
  await sells()
  server.isUp = true
  server.session = 3
  await hears(owed, null)
  await hears('pharmaflow-who-changed', '1')
  await shows(() => { button(`บัญชีของ ${names[3]!}`) })
})
test('OFF-01/S263 a page that was opened without the server sends what waits once it is back, and nobody presses anything', async () => {
  const show = await offline()
  await show(null)
  await show(program())
  await isList(1, 2, 3)
  await pass(120_000) // by now it waits long between two tries
  server.isUp = true // and the browser, whose own net was there all the time, says nothing
  await pass(10_000)
  await shows(() => expect(server.events.map(({ kind }) => kind)).toEqual(['lock', 'unlock']))
  await see('เครื่อง หน้าร้าน')
})
