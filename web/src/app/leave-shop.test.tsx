// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { key, checks } from '../../../test/cases/sealed-pin.json'
import type { Me } from '@/api/api.gen.schemas'
import { addPharmacistPost, cancelPharmacistPost, changeMyPin, changePharmacistPost, listPharmacistPosts, setPin } from '@/api/org'
import { billStore } from '@/local/bill-store'
import { noBuckets, sampleBuckets } from '@/local/bucket-sample'
import { saleClock } from '@/local/clock'
import { drugSet } from '@/local/drug-sample'
import { again } from '@/local/forget'
import { keepSaleData, type Held } from '@/local/sale-pull'
import { lostCustomers } from '@/local/new-customer'
import { lostLabels, saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { unlockStore } from '@/local/unlock-store'
import { TillSample } from '@/samples/sale'
import { choose, click, find, mount, press, settled, until } from '@/ui/testing'
import { Gate } from './gate'

// Who works here, the shops and what they sell are made up. This browser is device 1 of shop 1, and has all that it sells with.
const { shopId, deviceId } = file.set
type Reply = { status: number; body?: unknown } | 'no answer'
const refuse = (code: string, status = 401): Reply => ({ status, body: { code, message: 'สมมติ' } })
const me = (more: Partial<Me> = {}): Reply => ({ status: 200, body: { id: 1, name: 'สมมติ หนึ่ง', roles: [], rights: ['sell'], shopId, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...more } })
const [signedOut, revoked, locked] = [refuse('signed_out'), refuse('device_revoked'), refuse('locked')]
const drugsUrl = '/api/sale-set/drugs'
const picturesUrl = '/api/files/product_picture/'
let [replies, sent] = [{} as Record<string, Reply>, [] as string[]]
/** What answers only when the test says so. */
let holds: Record<string, Promise<void>> = {}
const eventsUrl = '/api/device/events'
/** What the server was told of the screen, one list for each request. */
let screens: string[][] = []

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  ;[replies, sent, holds] = [{ '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [] } }, [drugsUrl]: signedOut }, [], {}]
  screens = []
  vi.stubGlobal('fetch', async (asked: string, options?: RequestInit) => {
    const path = asked.replace(/&clock=.*/, '') // another one each time
    sent.push(path)
    if (path === eventsUrl) screens.push((JSON.parse(options!.body as string) as { events: string[] }).events)
    await holds[path]
    if (path.startsWith(picturesUrl)) return new Response('made up', { headers: { 'Content-Type': 'image/jpeg', Date: new Date().toUTCString() } })
    const reply = replies[path] ?? 'no answer'
    if (reply === 'no answer') throw new TypeError('net')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  await fill()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const opened = () => { const its = openStore(); onTestFinished(() => its.db.close()); return its }
async function fill(more = {}) {
  const store = saleStore(opened())
  expect(await store.take({ ...file.set, ...more }, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  expect(await store.drugs.take(drugSet({ shopId, deviceId, ...more }), { mark: null, version: null })).toEqual({ is: 'saved' })
  saleClock().hear(Date.parse(file.set.serverTime))
}
/** How much of it is there: products, drugs and the time. */
async function left() {
  const { db } = opened()
  await db.open()
  return [await db.table('products').count(), await db.table('drugs').count(), localStorage.getItem('pharmaflow-sale-clock') ? 1 : 0]
}
const [whole, none] = [[file.set.products.length, 1, 1], [0, 0, 0]]
const isCleared = () => until(async () => { await act(async () => {}); expect(await left()).toEqual(none) })
const stays = async () => { await act(settled); expect([await left(), localStorage.getItem('pharmaflow-sale-forget')]).toEqual([whole, null]) }
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
const button = (name: string) => until(async () => { await act(async () => {}); const its = [...document.querySelectorAll('button')].filter((each) => each.textContent === name).at(-1); if (!its) throw new Error(`no button ${name} in ${document.body.textContent}`); return its })
const push = async (name: string) => click(await button(name))
const shows = (words: string) => until(async () => { await act(async () => {}); expect(document.body.textContent).toContain(words) })
const open = async (first: Reply) => { replies['/api/me'] = first; return mount(<Gate>{(who) => <h1>งานของ {who.name}</h1>}</Gate>) }
const account = async () => { await choose(await until(() => find<HTMLInputElement>('input[autocomplete=off]:not([type=password])')), 'made-up-owner'); await choose(find<HTMLInputElement>('input[type=password]'), 'made up words') }
async function leave(reply: Reply, then: Reply) {
  await push('ออกจากบัญชีร้าน')
  await account()
  ;[replies['/api/device/sign-out'], replies['/api/me']] = [reply, then]
  await push('ออกจากบัญชี')
}

test('OFF-01/S129 whoever leaves the shop account clears what this device sells with', async () => {
  await open(locked)
  await leave({ status: 204 }, signedOut)
  await isCleared()
  expect(sent).not.toContain(drugsUrl) // The server said it already.
})

test.each([[signedOut, true], [locked, false]])('OFF-01/S132 without an answer to that, what the server says next counts (%#)', async (then, isGone) => {
  await open(locked)
  await leave('no answer', then)
  if (isGone) return isCleared()
  await stays()
  replies['/api/me'] = signedOut // The session is over later on.
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await stays()
})
/** Sends that they leave, and closes the page before the answer comes. */
async function leaveAndClose() {
  holds['/api/device/sign-out'] = new Promise(() => {})
  const show = await open(locked)
  await leave({ status: 204 }, locked)
  await until(() => expect(sent).toContain('/api/device/sign-out'))
  await show(null)
}
test('OFF-01/S132 also when the page was closed before the answer came, and the server was not done with it at first', async () => {
  await leaveAndClose()
  await open(locked)
  await shows('ใครใช้เครื่องนี้')
  await stays()
  replies['/api/me'] = signedOut
  await pass(30_000)
  await isCleared()
})
test('OFF-01/S132 whoever is still signed in long after that stays, also when the session is over later', async () => {
  await leaveAndClose()
  await open(locked)
  await shows('ใครใช้เครื่องนี้')
  vi.setSystemTime(Date.now() + 30_000)
  await pass(30_000)
  await until(() => expect(localStorage.getItem('pharmaflow-leaving')).toBeNull())
  replies['/api/me'] = signedOut
  await pass(30_000)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await stays()
})
test('OFF-01/S132 only the server of the shop says that they left', async () => {
  await open(locked)
  await leave('no answer', { status: 401, body: { error: 'made up, of something in between' } })
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await stays()
  replies['/api/me'] = signedOut
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await isCleared()
})
test('OFF-01/S132 who is not let go stays, also when the session is over later', async () => {
  await open(locked)
  await leave(refuse('wrong_login', 403), locked)
  await until(() => expect(sent).toContain('/api/device/sign-out'))
  await act(settled)
  replies['/api/me'] = signedOut
  await pass(30_000)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await stays()
})
test('OFF-01/S132 also when the page was loaded again meanwhile', async () => {
  const show = await open(locked)
  await leave('no answer', 'no answer')
  await shows('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  await stays()
  await show(null)
  await open(signedOut)
  await isCleared()
})

const askedFor = () => sent.filter((path) => path.startsWith(picturesUrl))
test('OFF-01/S406 OFF-01/S411 OFF-01/S412 pictures come once somebody who may sell has the screen, for nobody else, and go with the shop account', async () => {
  const buckets = sampleBuckets()
  onTestFinished(noBuckets)
  const store = saleStore(opened())
  expect(await store.take({ ...file.set, products: file.set.products.map((p, i) => ({ ...p, pictureId: 70 + i })) }, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  const ids = file.set.products.map((_, i) => 70 + i)
  await open(locked)
  await act(settled)
  expect(askedFor()).toEqual([])
  // Whoever has the screen now may not sell.
  replies['/api/me'] = me({ rights: [] })
  await act(async () => { dispatchEvent(new Event('online')) })
  await shows('งานของ สมมติ หนึ่ง')
  await act(settled)
  expect(askedFor()).toEqual([])
  replies['/api/me'] = me()
  await act(async () => { dispatchEvent(new Event('online')) })
  await until(async () => { await act(async () => {}); expect(await buckets.ids()).toEqual(ids) })
  expect(askedFor().toSorted()).toEqual(ids.map((id) => `${picturesUrl}${id}`))
  replies['/api/me'] = locked
  await act(async () => { dispatchEvent(new Event('online')) })
  await leave({ status: 204 }, signedOut)
  await until(async () => { await act(async () => {}); expect(await buckets.keys()).toEqual([]) })
})
test('OFF-01/S130 a device that was revoked hears it on the sign-in screen, which asks each minute until it knows', async () => {
  replies[drugsUrl] = 'no answer'
  await open(signedOut)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  // It asks as soon as that screen is there, and on a slow machine that comes later than the words: not to be counted as the one after a minute.
  await until(() => expect(sent).toContain(drugsUrl))
  for (const reply of ['no answer', refuse('busy', 503), signedOut] as Reply[]) {
    replies[drugsUrl] = reply
    const { length } = sent.filter((each) => each === drugsUrl)
    await pass(again)
    await until(() => expect(sent.filter((each) => each === drugsUrl)).toHaveLength(length + 1))
    await stays()
  }
  replies[drugsUrl] = revoked
  await pass(again)
  await isCleared()
  sent = []
  await pass(again)
  await act(settled)
  expect(sent).toEqual([])
})
test.each(['visible', 'hidden'] as const)('OFF-01/S130 a device that is revoked while its screen is locked (%s) hears it by itself, and only asks', async (visibility) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visibility)
  await open(locked)
  await shows('ใครใช้เครื่องนี้')
  await act(settled)
  sent = []
  for (let n = 1; n <= 3; n++) {
    await pass(30_000)
    await until(() => expect(sent).toHaveLength(n))
  }
  expect(new Set(sent)).toEqual(new Set(['/api/me'])) // nothing that counts as using the device
  await shows('ใครใช้เครื่องนี้')
  await stays()
  replies['/api/me'] = signedOut // Also when the session is only over.
  await pass(30_000)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await stays()
  replies[drugsUrl] = revoked
  await pass(again)
  await isCleared()
})
test('OFF-01/S130 a device that has nothing to sell with yet is not asked about', async () => {
  const store = saleStore(opened())
  await store.belongTo({ shopId, deviceId: 99 })
  expect(await store.whose()).toEqual({ till: { key: 'till', shopId, deviceId: 99 }, isEmpty: true })
  await open(signedOut)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  for (let n = 0; n < 3; n++) { await pass(again); await act(settled) }
  expect(sent).not.toContain(drugsUrl)
})
test('OFF-01/S130 that the old device was revoked comes when this browser is another one: what that one has stays', async () => {
  let say!: () => void
  holds[drugsUrl] = new Promise((done) => { say = done })
  replies[drugsUrl] = revoked
  await open(signedOut)
  await until(() => expect(sent).toContain(drugsUrl))
  const store = saleStore(opened())
  await store.belongTo({ shopId, deviceId: 99 })
  await fill({ deviceId: 99 })
  say()
  await stays()
})

const shops = [1, 2].map((id) => ({ id, name: `สาขา ${id}`, devices: [1, 8].map((each) => ({ id: each, code: `${each}`, name: `เครื่อง ${each}`, inUse: false })) }))
test.each([['the same device', '1', '1', false], ['another device', '1', '8', true], ['a new device', '1', 'new', true], ['another shop', '2', '1', true]])('OFF-01/S131 who signs in as %s', async (_, shop, device, isGone) => {
  await open(signedOut)
  await account()
  replies['/api/device/sign-in'] = { status: 200, body: shops }
  await push('ต่อไป')
  await button('เข้าใช้')
  await choose(find<HTMLSelectElement>('select'), shop)
  await choose(document.querySelectorAll('select')[1]!, device)
  if (device === 'new') await choose([...document.querySelectorAll('input')].at(-1)!, 'เครื่องสมมติ')
  ;[replies['/api/device/sign-in'], replies['/api/me']] = [{ status: 204 }, locked]
  await push('เข้าใช้')
  await shows('ใครใช้เครื่องนี้')
  await (isGone ? isCleared() : stays())
})

test.each([['the session is over', signedOut, 'ทำครั้งเดียวต่อเครื่อง'], ['the screen is locked', locked, 'ใครใช้เครื่องนี้'], ['somebody else is there', me({ id: 2, name: 'สมมติ สอง' }), 'งานของ สมมติ สอง'], ['no answer comes', 'no answer', 'งานของ สมมติ หนึ่ง'], ['the server is wrong', refuse('internal', 500), 'งานของ สมมติ หนึ่ง']] as [string, Reply, string][])('OFF-01/S133 nothing is cleared when %s', async (_, reply, words) => {
  await open(me())
  await shows('งานของ สมมติ หนึ่ง')
  replies['/api/me'] = reply
  const { length } = sent
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await until(() => expect(sent.length).toBeGreaterThan(length))
  await shows(words)
  await stays()
})

test('OFF-01/S134 what could not be cleared is given in no tab, and is cleared by itself, on any page and after loading again', async () => {
  const told: Held[] = []
  const other = opened()
  onTestFinished(keepSaleData({ store: saleStore(other), shopId, tell: (held) => told.push(held) }))
  await until(() => expect(told.at(-1)?.set).toBeTruthy())
  const broken = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  const show = await open(locked)
  await leave({ status: 204 }, locked)
  const mark = await until(() => { const its = localStorage.getItem('pharmaflow-sale-forget'); expect(its).not.toBeNull(); return its })
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-sale-forget', newValue: mark })) // as a browser tells another tab
  expect(told.at(-1)!.set).toBeNull()
  await act(settled)
  expect((await left())[0]).toBe(whole[0])
  await show(null)
  const { calls: { length } } = broken.mock
  await open(me())
  await until(() => expect(broken.mock.calls.length).toBeGreaterThan(length))
  await act(settled)
  broken.mockRestore()
  await pass(again)
  await isCleared()
  await until(() => expect(localStorage.getItem('pharmaflow-sale-forget')).toBeNull())
  expect(told.at(-1)!.set).toBeNull()
})

test('OFF-01/S137 the page to sell on is of the shop that this browser signed in to, whatever its address says', async () => {
  history.replaceState(null, '', '/samples.html?till=2')
  replies['/api/me'] = me()
  await mount(<StrictMode><TillSample /></StrictMode>)
  await shows('วันนี้วันที่') // from what is kept of shop 1, without an answer of the server
  replies['/api/me'] = me({ shopId: 2, shop: 'สาขาสมมติ' })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await shows('ข้อมูลขายในเครื่องนี้เป็นของสาขาอื่น')
})

/** Bills of this device that wait, and what the sender asks for before it sends. */
async function bills(...seqs: number[]) {
  const { db } = opened()
  const { epoch } = file.set
  await db.table('series').put({ key: `${shopId} ${deviceId}`, series: 'A', of: 'made-up', epoch })
  await db.table('bills').bulkAdd(seqs.map((seq) => { const no = `RX-2569-12-A-${String(seq).padStart(6, '0')}`; return { id: `made-up-${seq}`, shopId, deviceId, series: 'A', seq, no, epoch, state: 'waiting', content: { no, total: 0, lines: [{}] }, took: [], sentAt: null } }))
  return db
}
const url = (seq: number) => `/api/bills?event=made-up-${seq}&seq=${seq}&series=A`
test('OFF-01/S144 OFF-01/S149 a bill goes on any page, also while the screen is locked, and not once somebody has to sign in', async () => {
  replies[url(1)] = { status: 200, body: { result: 'recorded', billId: 1, checks: 0 } }
  const db = await bills(1)
  await open(locked)
  await until(async () => expect(await db.table('bills').get('made-up-1')).toMatchObject({ state: 'sent' }))
  replies['/api/me'] = signedOut
  await pass(30_000)
  await shows('ทำครั้งเดียวต่อเครื่อง')
  await until(async () => expect(await db.table('server').get('origin')).toMatchObject({ epoch: file.set.epoch, isOut: true }))
  await bills(2)
  await act(settled)
  expect(sent.filter((path) => path.startsWith('/api/bills'))).toEqual([url(1)])
})
test('OFF-01/S156 the sign-in screen of a device that was revoked says how many bills are still in this browser, and does not say that they will go', async () => {
  const db = await bills(1, 2)
  replies[url(1)] = replies[drugsUrl] = revoked
  await open(revoked)
  await shows('มีบิล 2 ใบที่ยังไม่ถึงเซิร์ฟเวอร์')
  for (const words of ['อย่าล้างข้อมูลของเบราว์เซอร์ และแจ้งเจ้าของร้าน', 'ถ้าถูกเพิกถอนแล้ว บิลจะไม่ถูกส่ง']) await shows(words)
  expect(document.body.textContent).not.toContain('ส่งเอง')
  await isCleared()
  await shows('มีบิล 2 ใบที่ยังไม่ถึงเซิร์ฟเวอร์')
  await db.table('bills').clear()
  await until(async () => { await act(settled); expect(document.body.textContent).not.toContain('มีบิล') })
})
test('OFF-01/S149 whoever signs in on a page that was left open stops the bills that another tab sends, before the server is asked', async () => {
  await open(signedOut)
  await account()
  const { db } = opened()
  await until(async () => expect(await db.table('server').get('origin')).toMatchObject({ isOut: true }))
  const store = saleStore(opened()) // another tab signed in, and has its set
  expect(await store.take(file.set, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  expect(await db.table('server').get('origin')).toMatchObject({ isOut: false })
  replies['/api/device/sign-in'] = 'no answer'
  await push('ต่อไป')
  await until(() => expect(sent).toContain('/api/device/sign-in'))
  expect(await db.table('server').get('origin')).toMatchObject({ isOut: true })
})

const [setUrl, changesUrl, seriesUrl] = ['/api/sale-set', '/api/sale-set/changes', '/api/bill-series']
const asks = () => sent.filter((path) => path === setUrl).length
/** The server after a restore, and what it says of a bill that is sent again. */
async function restored() {
  const db = await bills(1, 2)
  await db.table('numbers').put({ shopId, deviceId, series: 'A', seq: 2, period: '2569-12', n: 2 })
  replies[changesUrl] = refuse('validation', 422)
  replies[setUrl] = { status: 200, body: { ...file.set, epoch: 'restored' } }
  replies[seriesUrl] = { status: 200, body: { shopId, deviceId, series: 'A', isLast: true } }
  replies[url(1)] = replies[url(2)] = { status: 200, body: { result: 'recorded', billId: 1, checks: 0 } }
  return db
}
const isSent = (db: Awaited<ReturnType<typeof bills>>) => until(async () => { await act(async () => {}); expect(await db.table('bills').toArray()).toMatchObject([{ state: 'sent', epoch: 'restored' }, { state: 'sent', epoch: 'restored' }]) })
const openAgain = async (who: Reply) => { replies['/api/me'] = who; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }) }
test('OFF-01/S164 after somebody signed in the bills go once a person who may sell unlocked it, whatever page is shown', async () => {
  const db = await restored()
  await open(signedOut)
  await until(async () => expect(await db.table('server').get('origin')).toMatchObject({ isOut: true }))
  for (const who of [locked, me({ rights: ['view-cost'] })]) {
    await openAgain(who)
    await pass(60_000)
    await act(settled)
    expect([asks(), sent.includes(seriesUrl)]).toEqual([0, false])
  }
  await openAgain(me())
  await shows('งานของ สมมติ หนึ่ง')
  await pass(15_000)
  await isSent(db)
  await pass(60_000)
  await act(settled)
  expect([asks(), sent.filter((path) => path.startsWith('/api/bills'))]).toEqual([1, [url(1), url(2)]]) // and then it is quiet
})
test('OFF-01/S220 a screen that somebody unlocked gets what unlocks it without the server, and a locked one asks for nothing', async () => {
  await restored()
  await open(locked)
  await pass(60_000)
  await act(settled)
  expect(sent).not.toContain('/api/device/offline')
  await openAgain(me())
  await shows('งานของ สมมติ หนึ่ง')
  dispatchEvent(new Event('online')) // it did not come in a test before this one
  await until(() => expect(sent).toContain('/api/device/offline'))
})
const change = () => act(async () => { await changeMyPin({ pin: '804026', newPin: '913057' }).catch(() => null) })
test('OFF-01/S220 SYS-03/S118 whoever unlocks with the server has no wrong tries here any more, and a new PIN is asked for at once', async () => {
  const db = await restored()
  const [name, offline, now] = ['สมมติ หนึ่ง', '/api/device/offline', Date.now()]
  const { salt, value } = checks[0]!
  const answer = (pinCheck: object | null): Reply => ({ status: 200, body: { deviceId, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * 86_400_000).toISOString(), key, people: [{ id: 1, name, idleSeconds: 600, roles: [{ role: 'assistant', validUntil: null }], rights: [], pinCheck }] } })
  const isAsked = async (times: number) => { await until(async () => { await act(async () => {}); expect(sent.filter((path) => path === offline).length).toBeGreaterThanOrEqual(times) }); await act(settled); expect(sent.filter((path) => path === offline)).toHaveLength(times) }
  Object.assign(replies, { [offline]: answer(null), '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [{ id: 1, name }] } } })
  await open(me())
  dispatchEvent(new Event('online')) // it did not come in a test before this one
  await isAsked(1)
  await openAgain(locked)
  await until(async () => { await act(async () => {}); expect(await db.table('unlock').count()).toBe(1) })
  await db.table('unlock').put({ key: 'person 1', shopId, deviceId, staffId: 1, tries: 4, clock: now })
  await push(`ส${name}`) // with the letter of the picture
  Object.assign(replies, { [offline]: answer({ salt, value }), '/api/device/unlock': { status: 204 }, '/api/me': me() })
  for (const digit of '804026') await press(digit)
  await shows(`งานของ ${name}`)
  await isAsked(2)
  expect((await db.table('unlock').toArray()).map((row) => row.key)).toEqual(['set'])
  replies['/api/me/pin'] = refuse('wrong_pin', 422)
  await change()
  await isAsked(2)
  replies['/api/me/pin'] = { status: 204 }
  await change()
  await isAsked(3)
  replies['/api/me/pin'] = 'no answer' // so it may be another one now
  await change()
  await isAsked(4)
  replies['/api/staff/1/pin'] = { status: 204 }
  await act(async () => { await setPin(1, { code: '12345678', newPin: '913057' }) })
  await isAsked(5)
  // SYS-03/S118 who is in charge of the shop comes with it
  const [post, posts] = [{ staffId: 1, type: 'in_charge', replacesStaffId: null, startsOn: '2026-12-24', endsOn: null, notifiedOn: null, noticeRef: null } as const, '/api/pharmacist-posts']
  Object.assign(replies, { [posts]: { status: 204 }, [`${posts}/1/change`]: 'no answer', [`${posts}/1/cancel`]: refuse('replaced', 409) })
  await act(async () => { await addPharmacistPost(post) })
  await isAsked(6)
  await act(async () => { await changePharmacistPost(1, { reason: 'สมมติ', details: post }).catch(() => null) })
  await isAsked(7)
  await act(async () => { await cancelPharmacistPost(1, { reason: 'สมมติ' }); await listPharmacistPosts() })
  await isAsked(7)
})
/** What happened here without the server, with a made-up seal in each. */
async function events(...seqs: number[]) {
  const db = await bills()
  await db.table('events').bulkAdd(seqs.map((seq) => ({ id: `made-up-${seq}`, shopId, deviceId, series: 'A', seq, staffId: seq, at: 'made-up', text: `sealed ${seq}` })))
  return db
}
const seals = async (db: Awaited<ReturnType<typeof events>>) => (await db.table('events').toArray()).map(({ seq, text }: { seq: number; text?: string }) => [seq, text])
test('OFF-01/S232 OFF-01/S235 OFF-01/S236 what happened without the server goes from the locked screen, and those that it does not keep stay without holding up the others', async () => {
  const db = await events(4, 2, 1, 3)
  replies[eventsUrl] = { status: 200, body: { results: ['not_kept', 'not_kept', 'enter_pin', 'later'] } }
  await open(locked)
  await until(async () => { await act(async () => {}); expect(await seals(db)).toEqual([[1, 'sealed 1'], [2, 'sealed 2']]) })
  await act(settled)
  expect(screens).toEqual([['sealed 1', 'sealed 2', 'sealed 3', 'sealed 4']])
  expect(await unlockStore(opened()).unsent()).toEqual({ waiting: 2, notKept: 2, lost: [], goOnline: [3] })
})
test('OFF-01/S240 a device that the server says was revoked has no seal any more', async () => {
  const db = await events(1, 2)
  replies[eventsUrl] = revoked
  await open(locked)
  await until(async () => { await act(async () => {}); expect(await seals(db)).toEqual([[1, undefined], [2, undefined]]) })
})
test.each([[{ status: 200, body: { results: ['ok', 'cannot_check'] } }, []], ['no answer', [[1, undefined], [2, undefined]]]] as [Reply, unknown[]][])('OFF-01/S241 whoever leaves the shop account sends them first, and leaves also when that does not work (%#)', async (reply, rest) => {
  const db = await events(1, 2)
  await open(locked)
  await until(() => expect(screens).toHaveLength(1))
  replies[eventsUrl] = reply
  await leave({ status: 204 }, signedOut)
  await isCleared()
  await until(async () => expect(await seals(db)).toEqual(rest))
  const both = ['sealed 1', 'sealed 2']
  expect([screens, sent.lastIndexOf(eventsUrl) < sent.indexOf('/api/device/sign-out')]).toEqual([[both, both], true])
})
const reasons = [{ event: 'made-up', gates: [6], code: null, text: 'เหตุผลสมมติ' }]
const box = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const boxIs = (check: () => void) => until(async () => { await act(async () => {}); check() })
test('BIL-01/S277 BIL-01/S278 the box to leave the shop account tries the bills once more, and tells only of those that are left', async () => {
  const db = await bills(1, 2)
  await db.table('bills').update('made-up-2', { reasons })
  await open(locked)
  const tried = (seq: number) => sent.filter((path) => path === url(seq)).length
  await until(() => expect(tried(1)).toBeGreaterThan(0))
  await act(settled)
  const before = tried(1)
  replies[url(1)] = { status: 200, body: { result: 'recorded', billId: 1, checks: 0 } }
  await push('ออกจากบัญชีร้าน')
  await boxIs(() => { expect(box()).toContain('มีบิล 1 ใบที่ยังไม่ถึงเซิร์ฟเวอร์'); expect(box()).not.toContain('กำลังลองส่ง') })
  expect(tried(1)).toBe(before + 1)
  expect(box()).toContain('เหตุผลของเภสัชกรในบิล 1 ใบจะหายไป')
  await db.table('bills').update('made-up-2', { reasons: undefined })
  await boxIs(() => expect(box()).not.toContain('เหตุผลของเภสัชกร'))
  expect(box()).toContain('บิลยังอยู่ในเบราว์เซอร์นี้')
  await db.table('bills').update('made-up-2', { state: 'sent' })
  await boxIs(() => expect(box()).not.toContain('มีบิล'))
})
test('POS-07/S102 the box to leave the shop account says of how many bills the prescription goes', async () => {
  const db = await bills(1)
  await db.table('bills').update('made-up-1', { prescription: { patientName: 'ผู้ป่วยสมมติ' } })
  await open(locked)
  await push('ออกจากบัญชีร้าน')
  await boxIs(() => expect(box()).toContain('ใบสั่งยาในบิล 1 ใบจะหายไป'))
  expect(box()).not.toContain('ผู้ป่วยสมมติ')
})
test('BIL-01/S279 without an answer whoever leaves does not wait for the bills, and only the reasons go', async () => {
  const db = await bills(1)
  await db.table('bills').update('made-up-1', { reasons })
  holds[url(1)] = new Promise(() => {})
  await open(locked)
  await leave({ status: 204 }, signedOut)
  await isCleared()
  expect(await db.table('bills').get('made-up-1')).toMatchObject({ state: 'waiting', seq: 1 })
  expect(await db.table('bills').get('made-up-1')).not.toHaveProperty('reasons')
})
test('BIL-01/S278 a browser whose bills cannot be read does not say that there are none', async () => {
  await open(locked)
  const real = IDBObjectStore.prototype.count
  const broken = vi.spyOn(IDBObjectStore.prototype, 'count').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'bills') throw new DOMException('', 'UnknownError'); return real.apply(this, its) })
  onTestFinished(() => broken.mockRestore())
  await push('ออกจากบัญชีร้าน')
  await boxIs(() => expect(box()).toContain('ไม่ทราบว่ามีบิลที่ยังไม่ถึงเซิร์ฟเวอร์หรือไม่'))
})
test('OFF-01/S164 it finds out by itself that the server was restored, when nobody had to sign in, and asks nothing without bills', async () => {
  const db = await restored()
  await db.table('bills').toCollection().modify({ state: 'sent', sentAt: 1 })
  const clock = vi.spyOn(performance, 'now')
  clock.mockReturnValue(performance.timeOrigin + 10 * 60_000) // it was asked long ago
  await open(me())
  await pass(15_000)
  await until(() => expect(asks()).toBe(1))
  await isSent(db)
  expect(sent.filter((path) => path.startsWith('/api/bills'))).toEqual([url(1), url(2)])
  await db.table('bills').clear()
  clock.mockReturnValue(performance.timeOrigin + 20 * 60_000)
  await pass(60_000)
  await act(settled)
  expect(asks()).toBe(1)
})
test('CUS-02/S64 a customer that waits goes after somebody signed in, without a bill and without the page to sell on, and with nobody who waits nothing is asked', async () => {
  const db = await restored()
  await db.table('bills').clear()
  const customersUrl = '/api/customers/from-till'
  replies[customersUrl] = { status: 200, body: { results: ['ok'] } }
  await open(signedOut)
  await until(async () => expect(await db.table('server').get('origin')).toMatchObject({ isOut: true }))
  await openAgain(me())
  await shows('งานของ สมมติ หนึ่ง')
  await pass(30_000)
  await act(settled)
  expect([asks(), sent.includes(customersUrl)]).toEqual([0, false])
  await db.table('newCustomers').add({ key: 'made-up', shopId, deviceId, name: 'ลูกค้าสมมติ', typed: null, phone: null, by: 1, at: Date.now(), state: 'waiting' })
  await pass(15_000)
  await until(async () => { await act(async () => {}); expect(await db.table('newCustomers').get('made-up')).toMatchObject({ state: 'sent' }) })
  await pass(60_000)
  await act(settled)
  expect([asks(), sent.includes(seriesUrl), sent.filter((path) => path === customersUrl).length]).toEqual([1, false, 1])
})
test('PAY-03/S59 what happened to a shift goes by itself, whatever page is shown, also when no bill is here', async () => {
  const db = await restored()
  await db.table('bills').clear()
  await db.table('series').toCollection().modify({ epoch: 'before' })
  const row = { ...file.set, id: 'made-up', shiftId: 'made-up', series: 'A', seq: 1, nth: 1, at: 1, staffId: 1, kind: 'open', amountSatang: null, text: 'made up' }
  await db.table('shifts').add(row)
  await open(me())
  await pass(15_000)
  await until(async () => { await act(async () => {}); expect(sent).toContain('/api/shift-events') })
})
test('OFF-01/S164 the page to sell on asks by itself, and nobody else does then', async () => {
  await restored()
  history.replaceState(null, '', '/samples.html?till=1')
  replies['/api/me'] = me()
  await mount(<StrictMode><TillSample /></StrictMode>)
  await until(async () => { await act(async () => {}); expect(asks()).toBeGreaterThan(0) })
  await act(settled)
  const before = asks()
  await pass(60_000)
  await act(settled)
  expect(asks()).toBe(before)
})
test('OFF-01/S160 the sign-in screen says how many another installation did not get, until somebody knows, and not how they would go', async () => {
  const db = await bills(1, 2, 3)
  await db.table('bills').toCollection().modify({ epoch: 'before', installation: 'before', deviceAddedAt: 1 })
  await db.table('bills').update('made-up-3', { state: 'sent' })
  await open(signedOut)
  await shows('มีบิล 2 ใบที่ยังไม่ถึงเซิร์ฟเวอร์')
  for (const words of ['อย่าล้างข้อมูลของเบราว์เซอร์', '2 ใบเป็นของระบบที่ติดตั้งไว้เดิม']) await shows(words)
  expect(document.body.textContent).not.toContain('ให้เจ้าของเข้าใช้เบราว์เซอร์นี้เป็นเครื่องนั้น')
  await billStore(opened()).seeLeft()
  await until(async () => { await act(settled); expect(document.body.textContent).not.toContain('มีบิล') })
})
test('PAY-03/S154 the sign-in screen says that returns are among what is left, and that nobody pays before the outcome is known', async () => {
  const { db } = opened()
  await db.table('server').put({ key: 'origin', epoch: 'e', outs: 0, isOut: true, installation: 'now' })
  await db.table('shifts').bulkAdd([1, 2, 3].map((seq) => ({ id: `made-up-${seq}`, seq, installation: 'now', ...(seq < 3 && { kind: 'return', back: { billId: 1, asks: {}, unused: '' } }) })))
  await open(signedOut)
  await shows('มีรายการของรอบขาย 3 รายการที่ยังไม่ถึงเซิร์ฟเวอร์')
  await shows('ในนี้เป็นใบคืนสินค้า 2 ใบที่ยังไม่รู้ผล ห้ามจ่ายเงินคืนจนกว่าจะรู้ผล')
  await act(async () => { await db.table('shifts').bulkDelete(['made-up-1', 'made-up-2']) })
  await until(async () => { await act(settled); expect(document.body.textContent).not.toContain('ใบคืน') })
})
test('PAY-03/S73 the sign-in screen says how much of what happened to the shifts is still in this browser, apart from the bills', async () => {
  const { db } = opened()
  await db.table('server').put({ key: 'origin', epoch: 'e', outs: 0, isOut: true, installation: 'now' })
  await db.table('shifts').bulkAdd([1, 2].map((seq) => ({ id: `made-up-${seq}`, seq, installation: seq === 1 ? 'before' : 'now' })))
  await open(signedOut)
  await shows('มีรายการของรอบขาย 2 รายการที่ยังไม่ถึงเซิร์ฟเวอร์')
  await shows('1 รายการเป็นของระบบที่ติดตั้งไว้เดิม')
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'รับทราบ')!)
  await shows('มีรายการของรอบขาย 1 รายการที่ยังไม่ถึงเซิร์ฟเวอร์')
  expect(document.body.textContent).not.toContain('มีบิล')
})

test('LBL-04/S42 labels that went before the server had them are told by the number of their bills until somebody knows', async () => {
  const { db } = opened()
  await db.table('printed').bulkAdd([['one', 'made-up-1', { text: 'ผู้รับลับสมมติ' }], ['two', 'made-up-1', { text: '{}' }], ['three', 'made-up-2', { isSent: true }], ['four', 'made-up-3', {}]].map(([id, bill, more]) => ({ id, bill, spots: [], ...(more as object) })))
  replies[drugsUrl] = revoked
  await open(revoked)
  await shows('ฉลากที่พิมพ์แล้วของบิล 1 ใบไม่ได้ไปอยู่กับบิลในระบบ')
  expect([await db.table('printed').count(), document.body.textContent.includes('ผู้รับลับ')]).toEqual([0, false])
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'รับทราบ')!)
  expect([document.body.textContent.includes('ฉลากที่พิมพ์แล้ว'), localStorage.getItem(lostLabels)]).toEqual([false, null])
})
test.each([['leaves the shop account', true], ['is revoked', false]])('LBL-04/S50 the sign-in screen that is open already says so at once when this browser %s', async (_, isLeft) => {
  await opened().db.table('printed').add({ id: 'one', bill: 'made-up-1', spots: [], text: '{}' })
  let say!: () => void
  ;[holds[drugsUrl], replies[drugsUrl]] = [new Promise((done) => { say = done }), revoked]
  await open(isLeft ? locked : signedOut)
  await (isLeft ? leave({ status: 204 }, signedOut) : until(() => expect(sent).toContain(drugsUrl)).then(() => act(settled)).then(say))
  await shows('ฉลากที่พิมพ์แล้วของบิล 1 ใบไม่ได้ไปอยู่กับบิลในระบบ')
})

const customersUrl = '/api/customers/from-till'
const addCustomers = async (...names: string[]) => { for (const name of names) expect(await saleStore(opened()).customers.add({ shopId, deviceId }, ['view-customers'], { name, phone: '', by: 1, at: Date.now() })).toMatchObject({ is: 'saved' }) }
test.each(['has no answer', 'cannot be read'])('CUS-02/S48 CUS-02/S49 a customer that was added here goes from the locked screen, and one that %s keeps no bill and no shift back', async (how) => {
  const db = await bills(1)
  await db.table('shifts').add({ ...file.set, id: 'made-up', shiftId: 'made-up', series: 'A', seq: 1, nth: 1, at: 1, staffId: 1, kind: 'open', amountSatang: null, text: 'made up' })
  await addCustomers('ลูกค้าสมมติ ก')
  replies[url(1)] = { status: 200, body: { result: 'recorded', billId: 1, checks: 0 } }
  holds[customersUrl] = new Promise(() => {})
  const { getAll } = IDBObjectStore.prototype
  if (how === 'cannot be read') vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'newCustomers') throw new DOMException('', 'UnknownError'); return getAll.apply(this, its) })
  await open(locked)
  await until(async () => { await act(async () => {}); expect([(await db.table('bills').get('made-up-1') as { state: string }).state, sent.includes('/api/shift-events'), sent.includes(customersUrl)]).toEqual(['sent', true, true]) })
  expect(await db.table('newCustomers').count()).toBe(1)
})
test('CUS-02/S52 the box to leave the shop account says how many added customers go, and the sign-in screen how many did, never who, until somebody knows', async () => {
  const db = await bills(1)
  await addCustomers('ลูกค้าลับสมมติ', 'คนลับสมมติ')
  await open(locked)
  await push('ออกจากบัญชีร้าน')
  await boxIs(() => expect(box()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 2 รายยังไม่ถึงเซิร์ฟเวอร์'))
  await push('ไม่ทำ')
  await leave({ status: 204 }, signedOut)
  await shows('ลูกค้าที่เพิ่มที่เครื่องนี้ 2 รายหายไปก่อนถึงเซิร์ฟเวอร์')
  expect([await db.table('newCustomers').count(), await db.table('bills').count(), document.body.textContent.includes('ลับสมมติ')]).toEqual([0, 1, false])
  await push('รับทราบ')
  expect([document.body.textContent.includes('หายไปก่อนถึง'), localStorage.getItem(lostCustomers)]).toEqual([false, null])
})
test('CUS-02/S59 the box to leave the shop account says so when nobody can read how many added customers go', async () => {
  await addCustomers('ลูกค้าสมมติ ก')
  const { getAll } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'newCustomers') throw new DOMException('', 'UnknownError'); return getAll.apply(this, its) })
  await open(locked)
  await push('ออกจากบัญชีร้าน')
  await boxIs(() => expect(box()).toContain('ไม่ทราบว่ามีลูกค้าที่เพิ่มที่เครื่องนี้และยังไม่ถึงเซิร์ฟเวอร์กี่ราย'))
})
