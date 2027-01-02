// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { Dexie } from 'dexie'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import api from '../../../api/openapi.yaml?raw'
import labels from '../../../test/cases/printed-labels.json'
import pins from '../../../test/cases/sealed-pin.json'
import type { KeptBill } from '@/local/bill'
import { noBuckets, sampleBuckets } from '@/local/bucket-sample'
import { drugSet, made } from '@/local/drug-sample'
import { withPrints, type Print } from '@/local/label-print'
import { saleStore } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, drug, lot, setOf, thing } from '@/samples/sale'
import { regulated } from '@/samples/sale-gates'
import { choose as fill, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { lastUse } from './between-tabs'
import { navigate } from './location'
import { Program } from './program'
import css from './styles.css?raw'

// The whole program and its own stores, with a server that is made up, as is everybody in it.
const [till, code, day] = [{ shopId: 1, deviceId: 1 }, codeOf(1), 86_400_000]
const { salt, value, pin } = pins.checks.find((c) => c.fits)!
const wrong = pins.checks.find((c) => !c.fits && c.pin)!.pin
const names: Record<number, string> = { 1: 'สมมติ หนึ่ง', 2: 'สมมติ สอง', 3: 'สมมติ สาม' }
const rightsOf = (id: number) => (id === 3 ? ['receive-goods'] : ['sell', 'receive-goods'])
const person = (id: number) => ({ id, name: names[id], idleSeconds: 600, roles: [{ role: 'assistant', validUntil: null }], rights: rightsOf(id).map((right) => ({ right, validUntil: null })), pinCheck: { salt, value } })
const general = { ...thing(11, 'Demo Drug B (สมมติ)'), product: { ...drug.product, legalClass: 'general' as const } }
/** sellsDrugs: with a general drug too, and with what drugs are checked with. session: whom it thinks to be here. as: in whose name each request was done. */
let server: { isUp: boolean; session: number | null; asked: { path: string; as: number | null }[]; bills: string[]; events: { eventId: string; kind: string; staffId?: number }[]; says: string; people: object[]; slow?: Promise<void>; slowPin?: Promise<void>; slowLock?: Promise<void>; noLock?: boolean; posts?: object[]; sellsDrugs?: boolean; hasPicture?: boolean; takes?: boolean }
const refuse = (its: string, status = 401, message = 'สมมติ') => ({ status, body: { code: its, message } })
function answer(path: string, body: unknown): { status: number; body?: unknown } {
  const { session } = server
  if (path === '/api/me') return session ? { status: 200, body: { id: session, name: names[session], roles: ['assistant'], rights: [...rightsOf(session), ...(server.sellsDrugs && session === 2 ? ['dispense-controlled'] : [])], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light' } } : refuse('locked')
  if (path === '/api/device/lock') { if (server.noLock) return refuse('internal', 500); server.session = null; return session ? { status: 204 } : refuse('locked') }
  if (path === '/api/device/unlock') { const its = body as { staffId: number; pin: string }; if (its.pin !== pin) return refuse('wrong_pin', 403, 'PIN ไม่ถูกต้อง'); server.session = its.staffId; return { status: 204 } }
  if (path === '/api/device') return { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [1, 2, 3].map((id) => ({ id, name: names[id] })) } }
  if (path === '/api/device/offline') return session ? { status: 200, body: { deviceId: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * day).toISOString(), key: pins.key, people: server.people, ...(server.posts && { posts: server.posts }) } } : refuse('locked')
  if (path === '/api/device/events') { const { events } = body as { events: string[] }; for (const e of events.map((text) => JSON.parse(text) as (typeof server.events)[number])) if (!server.events.some(({ eventId }) => eventId === e.eventId)) server.events.push(e); return { status: 200, body: { results: events.map(() => server.says) } } }
  if (path === '/api/shift-events') return { status: 200, body: { results: (body as { events: string[] }).events.map(() => 'ok') } }
  if (server.sellsDrugs && path === '/api/sale-set') return { status: 200, body: { ...setOf([thing(1, 'Demo Alpha (สมมติ)'), drug, general], [lot(1, 1), lot(10, 10), lot(11, 11)]), ...till, serverTime: Date.now(), productCount: 3, lotCount: 3 } }
  if (server.sellsDrugs && path.startsWith('/api/sale-set/drugs')) return { status: 200, body: drugSet({ ...till, data: { ...drugSet().data!, allergyTopics: [], ingredients: [made(1), ...Object.entries(regulated).map(([id, nameEn]) => made(Number(id), { nameEn }))], products: [1, 10, 11].map((id) => ({ id, ingredientsKnown: id === 1 ? 'none' : 'complete', ingredientIds: id === 1 ? [] : [1], area: id === 1 ? null : 'systemic', isChecked: true })) } }) }
  if (server.hasPicture && path === '/api/sale-set') return { status: 200, body: { ...setOf([{ ...thing(1, 'Demo Alpha (สมมติ)'), pictureId: 70 }], [lot(1, 1)]), ...till, serverTime: Date.now(), productCount: 1, lotCount: 1 } }
  if (path === '/api/sale-set') return { status: 200, body: { ...(server.posts ? setOf([thing(1, 'Demo Alpha (สมมติ)'), drug], [lot(1, 1), lot(10, 10)]) : setOf([thing(1, 'Demo Alpha (สมมติ)', { labelKey: null })], [lot(1, 1)])), ...till, serverTime: Date.now(), productCount: server.posts ? 2 : 1, lotCount: server.posts ? 2 : 1, ...(server.takes && { settings: { ...setOf().settings, takesPrescriptions: true } }) } }
  if (path === '/api/label-prints') return { status: 200, body: { results: (body as { prints: string[] }).prints.map(() => 'ok') } }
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
test('CUS-02/S35 whoever unlocked without the server still has the customers and the labels come, once it is back', async () => {
  await offline()
  server.asked = []
  await net(true)
  for (let i = 0; i < 3; i++) { await press('a'); await pass(31_000) }
  await shows(() => expect(server.asked.map(({ path }) => path.split('?')[0])).toEqual(expect.arrayContaining(['/api/sale-set/labels', '/api/sale-set/customers'])))
})
test('CUS-02/S48 whoever unlocked without the server still has the customers go that were added here, once it is back', async () => {
  await offline()
  expect(await saleStore(openStore()).customers.add(till, ['view-customers'], { name: 'ลูกค้าสมมติ', phone: '', by: 2, at: Date.now() })).toMatchObject({ is: 'saved' })
  server.noLock = true // the server thinks that the first one is still here
  await net(true)
  await shows(() => expect(server.asked.map(({ path }) => path)).toContain('/api/customers/from-till'))
  expect(button(`บัญชีของ ${names[2]!}`)).toBeTruthy()
})
test('LBL-04/S60 whoever unlocked without the server still has the labels go that were printed, once it is back', async () => {
  await offline()
  await push('รับช่วงบิลนี้มาขายต่อ')
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  const [bill] = await db().table<KeptBill>('bills').toArray()
  const { isBeforeSale, labels: all, staffId, shopName, shopAddress, shopPhone, day: printedOn, pharmacist, person: taker } = labels.print
  await withPrints(async (prints) => {
    const ids = await prints.keep(till, { bill: bill!.id, at: Date.now(), isBeforeSale, sheet: { staffId, epoch: 'a', setAt: new Date().toISOString(), shopName, shopAddress, shopPhone, day: printedOn, pharmacist, person: taker }, labels: all as unknown as Print['labels'] })
    await prints.release(ids as string[])
  })
  const isSent = async () => (await db().table<{ isSent?: true }>('printed').toArray()).map((row) => !!row.isSent)
  expect(await isSent()).toEqual([false])
  server.noLock = true // the server thinks that the first one is still here
  await net(true)
  await shows(async () => expect(await isSent()).toEqual([true]))
  expect([server.session, !!button(`บัญชีของ ${names[2]!}`), text().includes('ต้องใส่ PIN กับเซิร์ฟเวอร์')]).toEqual([1, true, false])
})
/** All that this program asks for by its own code, and not by a press on a page: what src/local asks for, and elsewhere what the server takes from a device whoever is there. */
function asked() {
  const all = new Map(api.split(/^ {2}(?=\/api\/)/m).slice(1).flatMap((part) => part.split(/^ {4}(?=(?:get|post|put|patch|delete):$)/m).slice(1).map((its) => {
    const word = (field: string) => new RegExp(`^ {6}${field}: (\\S+)$`, 'm').exec(its)![1]!
    return [word('operationId'), { path: part.split(':', 1)[0]!, method: its.split(':', 1)[0]!.toUpperCase(), right: word('x-permission') }] as const
  })))
  const files = Object.entries(import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.*', '!/src/api/**'], { query: '?raw', import: 'default', eager: true })).map(([file, its]) => ({ isLocal: file.startsWith('/src/local/'), its }))
  expect(files.filter(({ isLocal, its }) => isLocal && /['"`]\/api\//.test(its))).toEqual([]) // it would not be seen here
  const found = files.flatMap(({ isLocal, its }) => [...its.matchAll(/^import \{([^}]+)\} from '@\/api\/(?!api\.gen)/gm)].flatMap(([, some]) => some!.split(',').map((each) => each.trim().replace(/^get([A-Z]\w*)Url$/, (_, op: string) => op[0]!.toLowerCase() + op.slice(1)))).filter((op) => op && (isLocal || all.get(op)?.right === 'device')))
  return [...new Set(found)].toSorted().map((op) => ({ op, ...all.get(op)! }))
}
test('LBL-04/S61 all that this device sends by itself goes while nobody gave the server a PIN, and nothing in the name of a person', async () => {
  await offline()
  server.noLock = true
  await net(true)
  const held: string[] = []
  for (const { op, path, method } of asked()) {
    const its = await act(() => fetch(path.replaceAll(/\{\w+\}/g, '1'), { method, ...(method !== 'GET' && { body: '{"events":[],"prints":[]}' }) }))
    if (its.status === 401 && (await its.text()).includes('ต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน')) held.push(op)
  }
  // One that is new comes here only when somebody presses for it, or when it is done in the name of who unlocked. Anything else has to be in ofDevice (gate.tsx).
  expect(held).toEqual(['copyCentralItems', 'findCentralItems', 'getFile', 'getOfflineUnlock', 'issuePinCode', 'liftPinPause', 'listProductPrices', 'returnGoods', 'setPin', 'setProductPrice', 'signOutDevice'])
})
test('POS-07/S104 who is in a prescription is in what is sent with the bill, and in nothing else that this device sends by itself, shows, keeps apart or logs', async () => {
  server.takes = true
  await offline()
  await push('รับช่วงบิลนี้มาขายต่อ')
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  await press('Enter')
  const said = ['ผู้ป่วยสมมติ', 'ที่อยู่สมมติ', 'ผู้สั่งสมมติ', 'ที่ทำงานสมมติ', 'สมมติ/1234567', '0a'.repeat(32)]
  const [patientName, patientAddress, prescriberName, prescriberPlace, prescriptionNo, random] = said
  const has = (its: string) => said.some((each) => its.includes(each))
  const row = (await db().table<KeptBill>('bills').toArray())[0]!
  await db().table('bills').put({ ...row, content: { ...row.content, prescribed: { lines: [1], seal: '0b'.repeat(32) } }, prescription: { lines: [1], patientName, patientYears: 40, patientMonths: null, patientAddress, prescriberName, prescriberProfession: 'physician', prescriberPlace, prescriptionNo, salt: random } })
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name))
  const asks = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => { for (const spy of [...logs, asks]) spy.mockRestore() })
  await push('บิลของเครื่องนี้')
  await shows(() => expect(document.querySelector('[aria-label=บิลของเครื่องนี้] button')?.textContent).toContain(row.no))
  await click(find('[aria-label=บิลของเครื่องนี้] button'))
  await see('ยอดบิล')
  expect(has(document.documentElement.outerHTML)).toBe(false)
  server.noLock = true
  await net(true)
  await shows(() => expect(server.bills).toHaveLength(1))
  for (let i = 0; i < 3; i++) { await press('a'); await pass(31_000) }
  await act(settled)
  const sent = await Promise.all(asks.mock.calls.map(async ([path, options]) => [String(path), options?.body instanceof Blob ? await options.body.text() : String(options?.body)] as const))
  expect(sent.filter(([path, body]) => has(path) || has(decodeURIComponent(path)) || has(body)).map(([path]) => path.split('?')[0])).toEqual(['/api/bills'])
  expect([has(JSON.stringify(logs.map((spy) => spy.mock.calls))), has(JSON.stringify({ ...localStorage })), has(document.documentElement.outerHTML)]).toEqual([false, false, false])
  for (const { name } of db().tables) expect(has(JSON.stringify(await db().table(name).toArray())), name).toBe(false)
})
const isPicture = (path: unknown) => String(path).startsWith('/api/files/')
test('OFF-01/S412 whoever unlocked without the server loads no picture, also when it is back', async () => {
  sampleBuckets()
  onTestFinished(noBuckets)
  server.hasPicture = true
  await offline()
  expect(server.asked.filter(({ path }) => isPicture(path)).length).toBeGreaterThan(0) // by the first one. The server has none, so it would be asked for again.
  // Before the program itself holds back what may not go to the server then.
  const asks = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => { asks.mockRestore() })
  await net(true)
  await shows(() => expect(server.events).toHaveLength(2))
  await pass(700_000)
  await act(settled)
  expect([asks.mock.calls.filter(([path]) => isPicture(path)).length, !!button(`บัญชีของ ${names[2]!}`)]).toEqual([0, true])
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
test.each([['had locked before', 401, 1], ['answers with an error', 500, 1], ['takes it', 204, 1]])('OFF-01/S301 OFF-01/S309 a lock that gets to a server that %s (%i) is kept %i times and sent', async (_, status, times) => {
  await online()
  const { fetch: real } = globalThis
  // Just before, or the page would hear of it first.
  if (status === 401) vi.stubGlobal('fetch', (path: string, options?: RequestInit) => { if (path === '/api/device/lock') server.session = null; return real(path, options) })
  server.noLock = status === 500
  await lock()
  await shows(async () => { await pass(100); expect(server.events.map(({ kind }) => kind)).toEqual(Array(times).fill('lock')) })
  await pass(20_000)
  await act(settled)
  expect([server.events.length, await db().table('events').count()]).toEqual([times, 0])
})
const told = () => server.events.map(({ kind, staffId }) => [kind, staffId])
const heard = (...all: [string, number?][]) => shows(async () => { await pass(100); expect(told()).toEqual(all.map(([kind, id]) => [kind, id])) })
test('OFF-01/S307 OFF-01/S309 who unlocks with the server is kept after the lock and before their first bill, without a PIN', async () => {
  await online()
  await lock()
  await isList(1, 2, 3)
  await choose(2, wrong)
  await see('PIN ไม่ถูกต้อง')
  await enter()
  await sells()
  await scan(code)
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  await heard(['lock'], ['opened', 2])
  const all = server.events as unknown as { seq: number }[]
  // The shift that opens by itself has the third place.
  expect([all.map(({ seq }) => seq), (await db().table<KeptBill>('bills').toArray()).map(({ seq }) => seq), Object.keys(all[1]!).toSorted()]).toEqual([[1, 2], [4], ['at', 'eventId', 'kind', 'seq', 'series', 'staffId']])
})
test('OFF-01/S307 so is who enters the PIN on a page that needs the server', async () => {
  await offline()
  await act(async () => navigate('/tasks'))
  await net(true)
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  await enter()
  await heard(['lock'], ['unlock', 2], ['opened', 2])
})
test('OFF-01/S310 the screen opens for who unlocked with the server also when this browser cannot keep it, and nothing is kept after that', async () => {
  await online()
  await lock()
  await heard(['lock'])
  let free!: () => void
  const busy = new Promise<void>((done) => { free = done })
  const its = db()
  const holds = its.transaction('rw', 'events', () => Dexie.waitFor(busy))
  await push(names[2]!)
  await enter()
  expect(document.querySelector(`[aria-label="บัญชีของ ${names[2]!}"]`)).toBeNull()
  await pass(1_000)
  await shows(() => { button(`บัญชีของ ${names[2]!}`) })
  free()
  await holds
  await act(settled)
  await pass(20_000)
  expect([told(), await its.table('events').count()]).toEqual([[['lock', undefined]], 0])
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
test.each([['right', pin, [['lock', undefined], ['unlock', 2], ['unlock', 2]]], ['wrong', wrong, [['lock', undefined], ['unlock', 2]]]])('OFF-01/S302 OFF-01/S308 when no answer comes to a PIN that is %s, whoever sells goes on, and only one that this device takes is kept as a new unlock', async (_, typed, kept) => {
  await offline()
  await net(true)
  await act(async () => navigate('/tasks'))
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  const { fetch: real } = globalThis
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => { const said = await real(path, options); if (path === '/api/device/unlock') throw new TypeError('net'); return said })
  await enter(typed)
  const looks = () => shows(async () => { await pass(100); expect(server.events.map(({ kind, staffId }) => [kind, staffId])).toEqual(kept) })
  await looks()
  await act(settled)
  await looks()
  expect(server.asked.filter(({ path }) => path === '/api/device/unlock')).toHaveLength(1)
  expect(server.session).toBeNull() // the lock went after it
  await act(async () => navigate('/sale'))
  await sells()
  expect(cart()).toBe('45.00')
})
test.each([['here', () => lock(2)], ['in another tab', () => hears(owed, 'theirs')]])('OFF-01/S305 a lock %s while this device looks at a PIN whose answer never came covers the screen at once, and no unlock is kept after it', async (_, locks) => {
  await offline()
  await net(true)
  const { fetch: real } = globalThis
  let isLost = false
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => { const said = await real(path, options); if (path === '/api/device/unlock') { isLost = true; throw new TypeError('net') } return said })
  let look!: () => void
  const slow = new Promise<void>((done) => { look = done })
  const { digest } = crypto.subtle
  const hash = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...its) => { await slow; return digest.apply(crypto.subtle, its) })
  onTestFinished(() => hash.mockRestore())
  await act(async () => navigate('/tasks'))
  await see('ใส่ PIN เพื่อเปิดหน้านี้')
  await enter()
  await shows(() => expect([isLost, hash.mock.calls.length]).toEqual([true, 1]))
  await locks()
  await shows(() => expect(document.querySelector('[role=combobox]') ?? document.querySelector('[aria-label="บัญชีของ สมมติ สอง"]')).toBeNull())
  look()
  await act(settled)
  await pass(20_000)
  await act(settled)
  const kinds = [...server.events.map(({ kind }) => kind), ...((await db().table('events').toArray()) as { text: string }[]).map(({ text: its }) => (JSON.parse(its) as { kind: string }).kind)]
  expect(kinds.filter((kind) => kind === 'unlock')).toHaveLength(1)
  expect(kinds.slice(0, 2)).toEqual(['lock', 'unlock'])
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

/** The second person owns the shop, so they may confirm any discount. */
const owner = (more: object = {}) => ({ ...person(2), roles: [{ role: 'owner', validUntil: null }], rights: [{ right: 'exceed-discount-limit', validUntil: null }, { right: 'sell', validUntil: null }], ...more })
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const given = `ใส่ PIN ของ ${names[2]!}`
const isAsked = () => [...document.querySelectorAll('button')].some((b) => b.textContent === given)
/** An assistant takes 35.00 off, which is more than they may. */
async function discounted() {
  await scan(code)
  await click(find('[aria-label^="แก้ราคาหรือส่วนลด Demo Alpha"]'))
  await fill(find<HTMLInputElement>('[role=dialog] input'), '10')
  await push('ใช้ราคานี้')
}
const change = (by: (row: { set: { people: object[]; expiresAt: string } }) => void) => db().table('unlock').where('key').equals('set').modify(by)
const looks = async () => { await click(find('[data-does=checks]')); await pass(750) }
async function pays() {
  await pass(750)
  await click([...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('ไปรับเงิน 10.00'))!)
  await see('รับเงินสด')
  await press('Enter')
  await see('เริ่มบิลใหม่')
}
const sold = async () => (await db().table<KeptBill>('bills').toArray()).map(({ content }) => content as { seller: number; total: number; checked?: object; approvals?: { staff: number; event: string; gates: number[] }[] })

test.each([['with', true], ['without', false]])('POS-02/S146 %s the server the owner confirms with a PIN what the assistant took off, and the screen and the bill stay with the assistant', async (_, isUp) => {
  server.people = [person(1), owner(), person(3)]
  await online()
  if (!isUp) await net(false)
  await discounted()
  await looks()
  await push(given)
  await enter()
  await shows(() => { expect(panel()).not.toContain('PIN 6 หลัก'); expect(isAsked()).toBe(false) })
  await pays()
  const [bill] = await sold()
  expect(bill).toMatchObject({ seller: 1, total: 1_000, approvals: [{ staff: 2, gates: [15] }] })
  if (!isUp) await net(true)
  await shows(() => { expect(server.bills).toHaveLength(1); expect(new Set(server.events.filter(({ kind }) => kind === 'approve').map(({ staffId }) => staffId))).toEqual(new Set([2])) })
  expect(!!button(`บัญชีของ ${names[1]!}`)).toBe(true)
})
test('POS-02/S146 a bill within the ceiling asks for nobody and has nothing of it', async () => {
  server.people = [person(1), owner()]
  await online()
  await scan(code)
  await press('F4')
  await see('รับเงินสด')
  await press('Enter')
  await see('เริ่มบิลใหม่')
  expect((await sold()).map(({ approvals }) => approvals ?? [])).toEqual([[]])
})
test('POS-02/S147 the names follow the data of this device while the bill is open, and without them the panel says why and lets them sell', async () => {
  server.people = [person(1), owner()]
  await online()
  await discounted()
  await looks()
  expect(isAsked()).toBe(true)
  await change((row) => { row.set.people = [person(1), owner({ rights: [{ right: 'exceed-discount-limit', validUntil: '2020-01-01' }] })] })
  await pass(30_000)
  await push('ดูผลใหม่')
  await shows(() => expect(isAsked()).toBe(false))
  await change((row) => { row.set.people = [person(1), owner({ pinCheck: null })] })
  await pass(30_000)
  await see(`ยังให้ใครใส่ PIN ยืนยันส่วนลดที่เครื่องนี้ไม่ได้ · ${names[2]!}: `)
  await change((row) => { row.set.people = [person(1), owner()]; row.set.expiresAt = '2020-01-01T00:00:00Z' })
  await pass(30_000)
  await shows(() => { expect(panel()).toContain('ยังให้ใครใส่ PIN ยืนยันส่วนลดที่เครื่องนี้ไม่ได้'); expect(panel()).not.toContain(names[2]) })
  await pays()
  expect((await sold())[0]).toMatchObject({ seller: 1, total: 1_000 })
})
test('POS-02/S148 a PIN that is wrong, or that this device cannot look at any more, confirms nothing and says what to do', async () => {
  server.people = [person(1), owner()]
  await online()
  await discounted()
  await looks()
  await push(given)
  await enter(wrong)
  await see('PIN ไม่ถูกต้อง')
  await net(false) // so nothing brings another series
  await Promise.all(['series', 'numbers'].map((table) => db().table(table).clear()))
  await enter()
  await see('ยังไม่ได้ยืนยัน · เครื่องนี้ยังไม่มีชุดเลขบิล จึงเก็บการยืนยันไม่ได้')
  await db().table('unlock').put({ shopId: 1, deviceId: 1, key: 'online 2', online: 2 })
  await see('ยังไม่ได้ยืนยัน เพราะคนนี้ยืนยันบิลนี้ไม่ได้แล้ว')
  expect(await db().table('events').count()).toBe(0)
})
test.each([['the same person', 1], ['somebody else', 3]])('POS-02/S149 a PIN that turns out to be right after the screen was locked does nothing to the bill of %s', async (_, next) => {
  server.people = [person(1), owner(), { ...person(3), rights: person(1).rights }]
  await online()
  await net(false)
  await discounted()
  await looks()
  await push(given)
  let come!: () => void
  const [slow, real] = [new Promise<void>((done) => { come = done }), crypto.subtle.digest.bind(crypto.subtle)]
  const looksAtPin = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...its) => { await slow; return real(...its) })
  onTestFinished(() => looksAtPin.mockRestore())
  await enter()
  await see('กำลังตรวจ…')
  await lock()
  await choose(next)
  await sells()
  come()
  await shows(async () => expect((await db().table<{ text: string }>('events').toArray()).filter(({ text: its }) => its.includes('"approve"'))).toHaveLength(1))
  await act(settled)
  if (next !== 1) await push('รับช่วงบิลนี้มาขายต่อ')
  await looks()
  if (next !== 1) { await push('รับทราบ 1 ข้อที่เปลี่ยน'); await pass(750) }
  expect(isAsked()).toBe(true) // so nobody confirmed it
  await pays()
  expect((await sold()).map(({ seller, approvals }) => [seller, approvals])).toEqual([[next, []]])
})
test('POS-02/S152 when nobody can confirm any more the panel names who could, and says why and what to do', async () => {
  server.people = [person(1), owner()]
  await online()
  await discounted()
  await looks()
  await push(given)
  await change((row) => { row.set.people = [person(1), owner({ rights: [] })] })
  await pass(30_000)
  await see('ยังไม่ได้ยืนยัน เพราะคนนี้ยืนยันบิลนี้ไม่ได้แล้ว')
  const why = 'วันนี้ไม่มีคนที่มีสิทธิ์ให้ส่วนลดเกินเพดานในข้อมูลของเครื่องนี้ · ให้เจ้าของดู'
  expect([panel().includes('ไม่ทราบ'), panel().includes(why)]).toEqual([false, true])
  await push('ดูผลใหม่')
  await see(why)
})
test('POS-02/S152 who can confirm stays when this device cannot read it for once, and not when the data is too old', async () => {
  server.people = [person(1), owner()]
  await online()
  await discounted()
  await looks()
  await push(given)
  await enter()
  await shows(() => { expect(panel()).toContain('มีคนยืนยันข้อนี้ของบิลนี้แล้ว') })
  await act(settled)
  const broken = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  onTestFinished(() => broken.mockRestore())
  await pass(30_000)
  await act(settled)
  expect(broken).toHaveBeenCalled()
  expect([panel().includes('มีคนยืนยันข้อนี้ของบิลนี้แล้ว'), panel().includes('ผลเปลี่ยนไปแล้ว')]).toEqual([true, false])
  broken.mockRestore()
  await change((row) => { row.set.expiresAt = '2020-01-01T00:00:00Z' })
  await pass(30_000)
  await push('ดูผลใหม่')
  await see('ข้อมูลสำหรับตรวจ PIN ในเครื่องนี้ครบอายุแล้ว')
  expect(panel()).not.toContain('มีคนยืนยันข้อนี้ของบิลนี้แล้ว')
})

/** The second person may hand over drugs, and is in charge of this shop. The first only sells. */
const pharmacist = (more: object = {}) => ({ ...person(2), rights: ['dispense-controlled', 'sell'].map((right) => ({ right, validUntil: null })), ...more })
const inCharge = { staffId: 2, type: 'in_charge', startsOn: '2020-01-01', endsOn: null, notifiedOn: null }
const [only, since2] = ['ขายได้เฉพาะสินค้าที่ไม่ต้องมีเภสัชกร', `${names[2]!} ลงเวรตั้งแต่ `]
const bar = () => find('[data-slot=duty-bar] [role=status]').textContent
const says = (words: string) => shows(() => expect(bar()).toContain(words))
const isOn = () => shows(() => expect([bar().includes(since2), panel()]).toEqual([true, '']))
const withPharmacist = () => { server.people = [person(1), pharmacist(), person(3)]; server.posts = [inCharge]; return online() }
const altW = () => press('w', { alt: true, code: 'KeyW' })
/** By the keyboard alone: with one who can go on duty the pad is there at once. */
async function goesOnDuty(its = pin) { await says(only); await altW(); await pass(750); await enter(its) }
const duties = async () => (await db().table('unlock').toArray()).filter((r: { duty?: boolean }) => r.duty) as { staffId: number; since: number; seen: number }[]
/** What the server heard, but for the lock itself. */
const heardDuty = (...kinds: string[]) => shows(async () => { await pass(100); expect(server.events.map(({ kind }) => kind).filter((kind) => !/lock|opened/.test(kind))).toEqual(kinds) })

test('SYS-04/S31 SYS-04/S33 SYS-04/S35 SYS-04/S36 a pharmacist goes on duty by the keyboard, and stays so without the server, after the lock, with another seller and when the page is opened anew', async () => {
  const show = await withPharmacist()
  await goesOnDuty(wrong)
  await see('PIN ไม่ถูกต้อง')
  await enter()
  await isOn()
  await scan(code)
  await push('พักบิล')
  await shows(() => expect([cart(), bar().includes(since2)]).toEqual(['0.00', true]))
  expect([panel(), bar().includes(only), document.activeElement?.getAttribute('role')]).toEqual(['', false, 'combobox'])
  const [first] = await duties()
  await net(false)
  await lock()
  await choose(2)
  await sells()
  await says(since2)
  await show(null)
  await show(program())
  await choose(1)
  await push('ใช่ เปิดหน้าขาย') // no server says which day it is
  await sells()
  await says(since2)
  expect(await duties()).toEqual([first])
  await heardDuty('duty')
  // Another tab says that they left.
  await db().table('unlock').delete('duty 2')
  await shows(() => { expect(bar()).toBe(only) })
})
test('SYS-04/S36 no digit of the PIN goes into the search, also when the window did not get the focus yet', async () => {
  await withPharmacist()
  await says(only)
  const frames = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 0)
  onTestFinished(() => frames.mockRestore())
  const search = find<HTMLInputElement>('[role=combobox]')
  search.focus()
  await altW()
  expect([!!panel(), document.activeElement === search]).toEqual([true, false])
  await pass(750)
  await enter()
  await isOn()
  expect(search.value).toBe('')
})
/** Nothing on the page behind takes a digit, however it comes, nor the caret. */
async function hidesPin() {
  await shows(() => expect(panel()).toContain('ใส่ PIN เพื่อลงเวร'))
  await pass(750)
  const search = find<HTMLInputElement>('[role=combobox]')
  await act(async () => { search.focus() })
  const typed = new InputEvent('beforeinput', { data: '2', bubbles: true, cancelable: true })
  search.dispatchEvent(typed)
  expect([typed.defaultPrevented, document.activeElement === search]).toEqual([true, false])
  await enter()
  await isOn()
  expect(find<HTMLInputElement>('[role=combobox]').value).toBe('')
}
test.each([
  ['the button right after a bill is put aside', async () => act(async () => { button('พักบิล').click(); button('ลงเวร').click(); await settled() })],
  ['the key right after that of a bill to put aside', async () => { find('[role=combobox]').focus(); for (const [i, key] of ['h', 'w'].entries()) await press(key, { alt: true, code: `Key${key.toUpperCase()}`, after: 0, at: 1e6 + i * 100 }) }],
  ['two presses, the second beside it', async () => { await click(button('ลงเวร')); await act(async () => { for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) find('[data-slot=dialog-overlay]').dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })) }) }],
])('SYS-04/S36 no digit of the PIN goes into the search after %s', async (_, opens) => {
  await withPharmacist()
  await says(only)
  await scan(code)
  await opens()
  await hidesPin()
})
test('SYS-04/S36 the key to go on duty says what to do while something else is open', async () => {
  await withPharmacist()
  await scan(code)
  await click(find('[data-does=price]'))
  await altW()
  await see('ปิดหน้าต่างที่เปิดอยู่ก่อน แล้วกดอีกครั้ง')
  expect(panel()).not.toContain('ใส่ PIN')
})
const isToldOver = () => [...document.querySelectorAll('[role=dialog]')].at(-1)!.textContent.includes('ยังเปิดหน้าต่างลงเวรไม่ได้')
test.each<[string, opens: () => Promise<unknown>, back: () => Promise<unknown>]>([
  ['the page to pay on', () => press('F4'), () => press('Escape')],
  ['a price', () => click(find('[data-does=price]')), () => push('กลับไปหน้าต่างเดิม')],
])('SYS-04/S46 a PIN typed after the key to go on duty goes nowhere in %s, and then all is as it was', async (_, opens, back) => {
  await withPharmacist()
  await scan(code)
  await opens()
  await pass(750)
  const field = find<HTMLInputElement>('[role=dialog] input')
  await act(async () => { field.focus() })
  // Somebody is about to add to it.
  await fill(field, '5')
  await act(async () => { field.setSelectionRange(1, 1) })
  const before = field.value
  // At once, before the dialog takes the focus itself, and the key once more.
  for (const [i, key] of ['w', ...pin, 'Enter', 'w'].entries()) await press(key, { after: i ? 60 : 300, ...(key === 'w' && { alt: true, code: 'KeyW' }) })
  expect([isToldOver(), document.querySelectorAll('[role=dialog]').length, field.value, await sold()]).toEqual([true, 2, before, []])
  await back()
  await pass(50)
  expect([isToldOver(), document.querySelectorAll('[role=dialog]').length, document.activeElement === field, field.value, field.selectionStart, field.selectionEnd]).toEqual([false, 1, true, before, 1, 1])
})
test('SYS-04/S46 over a sale that is done, Enter begins a new bill after it', async () => {
  await withPharmacist()
  await scan(code)
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  const at = document.activeElement
  await pass(750)
  await altW()
  expect(isToldOver()).toBe(true)
  await press('Escape')
  await pass(50)
  expect([isToldOver(), document.activeElement === at]).toEqual([false, true])
  await press('Enter')
  await shows(() => expect([panel(), text().includes('ยิง Barcode หรือพิมพ์ชื่อสินค้าได้เลย')]).toEqual(['', true]))
})
test('SYS-04/S46 over the menu it says why too', async () => {
  await withPharmacist()
  await push('เปิด Menu')
  await altW()
  expect(isToldOver()).toBe(true)
  await push('กลับไปหน้าต่างเดิม')
  await pass(50)
  expect([isToldOver(), document.querySelectorAll('[role=dialog]').length]).toEqual([false, 1])
})
test('SYS-04/S46 the PIN is not for the pad of another person either', async () => {
  await withPharmacist()
  await scan(codeOf(10))
  await looks()
  await push(given)
  await pass(750)
  await altW()
  await enter()
  expect([isToldOver(), await duties()]).toEqual([true, []])
  await press('Escape')
  await pass(50)
  expect(find('[role=dialog] [role=img]').getAttribute('aria-label')).toBe('ใส่แล้ว 0 หลัก')
})
test('SYS-04/S46 SYS-04/S47 over the keys it says why too, but not while a key is set', async () => {
  await withPharmacist()
  await scan(code)
  await press('k', { alt: true, code: 'KeyK' })
  await altW()
  expect(isToldOver()).toBe(true)
  await push('กลับไปหน้าต่างเดิม')
  await pass(50)
  const its = [...document.querySelectorAll<HTMLElement>('[role=dialog] button')].find((b) => b.getAttribute('aria-label')?.startsWith('พักบิล'))!
  await act(async () => { its.focus() })
  await click(its)
  await altW()
  expect([isToldOver(), panel().includes('ยังไม่ได้เปลี่ยน: Alt+W ใช้กับ')]).toEqual([false, true])
})
const onPage = () => [...document.body.children].filter((its) => getComputedStyle(its).display !== 'none').map((its) => its.className)
test('SYS-04/S44 SYS-04/S45 on A4 paper there is the sign and nothing of the screen, in the light scheme', async () => {
  const style = document.head.appendChild(document.createElement('style'))
  const { device } = (window as unknown as { happyDOM: { settings: { device: { mediaType: string } } } }).happyDOM.settings
  onTestFinished(() => { style.remove(); device.mediaType = 'screen' })
  /** The rules once more: happy-dom keeps what it made of them for the other kind. */
  const onto = (type: string) => { device.mediaType = type; style.textContent = css.slice(css.indexOf('@page paper')) }
  await withPharmacist()
  await altW()
  await see('พิมพ์ป้าย')
  onto('screen')
  expect(onPage()).not.toContain('paper')
  onto('print')
  expect(onPage()).toEqual(['paper'])
  // happy-dom reads no Canvas or CanvasText, which are dark on light in this scheme.
  expect(getComputedStyle(find('.paper')).colorScheme).toBe('light')
  expect(style.textContent).toMatch(/^@page paper \{\s+size: A4;/)
})
test('SYS-04/S37 whoever leaves is asked once and for no PIN, and the bill stays', async () => {
  await withPharmacist()
  await scan(code)
  await goesOnDuty()
  await isOn()
  await altW()
  await pass(750)
  await push(`ออกเวร ${names[2]!}`)
  await pass(750)
  expect([panel().includes('PIN'), (await duties()).length]).toEqual([false, 1])
  await push(`ให้ ${names[2]!} ออกเวร`)
  // Nobody is left, so it stays open to say so (S41). One press ends that.
  await see('ให้ปิดชั้นยาและติดป้าย')
  await pass(750)
  await push('กลับไปขายต่อ')
  await shows(() => expect([bar(), panel(), cart()]).toEqual([only, '', '45.00']))
  expect(await duties()).toEqual([])
  await heardDuty('duty', 'off_duty')
})
test('SYS-04/S52 whoever cannot leave as this device has no numbers hears that in words about leaving, and stays on duty', async () => {
  await withPharmacist()
  await goesOnDuty()
  await isOn()
  await net(false)
  await db().table('series').where('key').notEqual('store').delete()
  await altW()
  await pass(750)
  await push(`ออกเวร ${names[2]!}`)
  await pass(750)
  await push(`ให้ ${names[2]!} ออกเวร`)
  await see('จึงเก็บการออกเวรไม่ได้')
  expect([text().includes('เก็บการยืนยัน'), (await duties()).length]).toEqual([false, 1])
})
const waits = () => ['ไม่มีเภสัชกรลงเวร', 'รอคนอนุญาต', 'มีคนยืนยันข้อนี้ของบิลนี้แล้ว'].map((words) => panel().includes(words))
test('SYS-04/S34 SYS-04/S72 one PIN on the panel puts the pharmacist on duty and confirms the bill', async () => {
  await withPharmacist()
  await scan(codeOf(10))
  await looks()
  expect(waits()).toEqual([true, true, false])
  await push(given)
  await pass(750)
  await enter()
  await says(since2)
  await shows(() => expect(waits()).toEqual([false, false, true]))
  await until(async () => expect((await duties()).map(({ staffId }) => staffId)).toEqual([2]))
  expect(isAsked()).toBe(false)
  await heardDuty('duty_approve')
})
test('SYS-04/S73 whoever goes back before the PIN is looked at is not on duty when it turns out to be right, and has confirmed nothing', async () => {
  await withPharmacist()
  await scan(codeOf(10))
  await looks()
  await push(given)
  await pass(750)
  let come!: () => void
  const [slow, real] = [new Promise<void>((done) => { come = done }), crypto.subtle.digest.bind(crypto.subtle)]
  const looksAtPin = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...its) => { await slow; return real(...its) })
  onTestFinished(() => looksAtPin.mockRestore())
  await enter()
  await see('กำลังตรวจ…')
  await push('ย้อนกลับ')
  come()
  await pass(1000)
  await act(settled)
  expect([await duties(), bar()]).toEqual([[], only])
  expect(panel()).toContain('รอคนอนุญาต 1 ข้อ')
  // The next one is the first that is kept: had the one before been, this would be an 'approve' after it.
  await push(given)
  await pass(750)
  await enter()
  await says(since2)
  await heardDuty('duty_approve')
})
test('SYS-04/S33 when this device cannot keep the duty it says so, and nobody is on duty', async () => {
  await withPharmacist()
  const { put: real } = IDBObjectStore.prototype
  const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, row: { duty?: boolean }, key?: IDBValidKey) { if (row.duty) throw new DOMException('', 'QuotaExceededError'); return key === undefined ? real.call(this, row) : real.call(this, row, key) })
  onTestFinished(() => broken.mockRestore())
  await goesOnDuty()
  await see(`${names[2]!} ยังไม่ได้ลงเวร`)
  await shows(() => expect(bar()).toBe(only))
  expect([panel().includes('เต็ม'), await duties()]).toEqual([true, []])
  await push('ปิด')
  await scan(codeOf(10))
  await looks()
  await push(given)
  await pass(750)
  await enter()
  // Also on the panel, which is over the page.
  await shows(() => { expect(panel()).toContain(`${names[2]!} ยังไม่ได้ลงเวร`); expect(bar()).toBe(only) })
  expect(await duties()).toEqual([])
  broken.mockRestore()
  await push('ปิด')
  await goesOnDuty()
  await isOn()
  expect(text()).not.toContain('ยังไม่ได้ลงเวร')
})
const listIs = (posts: unknown) => db().table('unlock').where('key').equals('set').modify((row: { set: { posts: unknown } }) => { row.set.posts = posts })
test('SYS-04/S30 SYS-04/S39 a new list counts at once, and whoever is not in it any more says why and can still leave', async () => {
  await withPharmacist()
  await goesOnDuty()
  await isOn()
  await listIs([{ ...inCharge, type: 'substitute', endsOn: '2020-01-02' }])
  await says('แต่ยังไม่นับ: วันนี้ไม่มีชื่อในรายการ')
  expect(bar()).toContain(only)
  await listIs(null)
  await says('แต่ยังไม่นับ: ไม่ทราบว่าใครมีหน้าที่')
  await listIs([inCharge])
  await shows(() => { expect(bar()).not.toContain('ยังไม่นับ') })
  await change((row) => { row.set.people = [person(1), pharmacist({ rights: [{ right: 'dispense-controlled', validUntil: '2020-01-01' }, { right: 'sell', validUntil: null }] })] })
  await says('แต่ยังไม่นับ: วันนี้ไม่มีสิทธิ์')
  await altW()
  await pass(750)
  await push(`ออกเวร ${names[2]!}`)
  await pass(750)
  await push(`ให้ ${names[2]!} ออกเวร`)
  await shows(() => expect(bar()).toBe(only))
})
test('SYS-04/S38 after midnight the bar asks whether they are still there, and stops no sale, until they give a PIN', async () => {
  await withPharmacist()
  await goesOnDuty()
  await isOn()
  await db().table('unlock').where('key').equals('duty 2').modify((row: { since: number; seen: number }) => { row.since -= day; row.seen -= day })
  await says(`${names[2]!} ยังอยู่หรือไม่`)
  expect(bar()).not.toContain(only)
  const { since } = (await duties())[0]!
  await altW()
  await pass(750)
  await push('ยังอยู่ ใส่ PIN')
  await pass(750)
  await enter()
  await shows(() => { expect(bar()).not.toContain('ยังอยู่หรือไม่'); expect(bar()).toContain(since2) })
  expect(await duties()).toMatchObject([{ since }])
})
test('SYS-04/S40 without a pharmacist on duty goods that need none are sold with the same two presses', async () => {
  await withPharmacist()
  await says(only)
  await scan(code)
  for (const key of ['F4', 'Enter']) await press(key)
  await see('เริ่มบิลใหม่')
  expect((await sold()).map(({ seller, total }) => [seller, total])).toEqual([[1, 4_500]])
})

/** With data of drugs on this device, and without the server when isUp is false. */
async function sellsDrugs(isUp: boolean) {
  server.sellsDrugs = true
  await withPharmacist()
  await shows(async () => expect(await db().table('drugs').count()).toBeGreaterThan(0))
  if (!isUp) await net(false)
}
/** The one press to pay. */
const paysOnce = async () => { await click(button('ไปรับเงิน')); await act(settled) }
const takesCash = async () => { expect(panel()).toContain('รับเงินสด'); await pass(750); await press('Enter'); await see('เริ่มบิลใหม่') }
test.each([true, false])('POS-07/S27 a general drug goes to the payment with one press and nobody on duty, with the server: %s', async (isUp) => {
  await sellsDrugs(isUp)
  await says(only)
  await scan(codeOf(11))
  expect(text()).not.toContain('ยังไม่เปิดให้ขาย')
  await paysOnce()
  await takesCash()
  expect((await sold()).map(({ seller, approvals }) => [seller, approvals])).toEqual([[1, []]])
})
test.each([true, false])('POS-07/S27 of a dangerous drug the assistant needs one PIN of the pharmacist and then pays, with the server: %s', async (isUp) => {
  await sellsDrugs(isUp)
  await scan(codeOf(10))
  await paysOnce()
  expect([panel().includes('ไม่มีเภสัชกรลงเวร'), panel().includes('รับเงินสด')]).toEqual([true, false])
  await pass(750)
  await push(given)
  await pass(750)
  await enter()
  await shows(() => expect(panel()).toContain('มีคนยืนยันข้อนี้ของบิลนี้แล้ว'))
  await pass(750)
  await click(button('ไปรับเงิน 45.00'))
  await act(settled)
  await takesCash()
  const [bill] = await sold()
  expect([bill!.seller, bill!.approvals!.map(({ staff, gates }) => [staff, gates])]).toEqual([1, [[2, [4]]]])
  expect(bill!.checked, 'BIL-01/S199 BIL-01/S200').toEqual({ lines: [{ gates: [5, 6, 7, 8, 25, 26], known: 1 }], asked: 'none' })
  expect(JSON.stringify(bill)).not.toMatch(/reason|answers|allerg/i)
})
test.each([true, false])('POS-07/S27 a pharmacist on duty who sells a dangerous drug pays with one press, with the server: %s', async (isUp) => {
  await sellsDrugs(isUp)
  await goesOnDuty()
  await isOn()
  await lock()
  await choose(2)
  await sells()
  await scan(codeOf(10))
  await paysOnce()
  await takesCash()
  expect((await sold()).map(({ seller, approvals }) => [seller, approvals])).toEqual([[2, []]])
})
