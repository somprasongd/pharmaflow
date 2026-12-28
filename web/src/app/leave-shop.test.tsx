// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import type { Me } from '@/api/api.gen.schemas'
import { saleClock } from '@/local/clock'
import { drugSet } from '@/local/drug-sample'
import { again } from '@/local/forget'
import { keepSaleData, type Held } from '@/local/sale-pull'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { TillSample } from '@/samples/sale'
import { choose, click, find, mount, settled, until } from '@/ui/testing'
import { Gate } from './gate'

// Who works here, the shops and what they sell are made up. This browser is device 1 of shop 1, and has all that it sells with.
const { shopId, deviceId } = file.set
type Reply = { status: number; body?: unknown } | 'no answer'
const refuse = (code: string, status = 401): Reply => ({ status, body: { code, message: 'สมมติ' } })
const me = (more: Partial<Me> = {}): Reply => ({ status: 200, body: { id: 1, name: 'สมมติ หนึ่ง', roles: [], rights: ['sell'], shopId, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...more } })
const [signedOut, revoked, locked] = [refuse('signed_out'), refuse('device_revoked'), refuse('locked')]
const drugsUrl = '/api/sale-set/drugs'
let [replies, sent] = [{} as Record<string, Reply>, [] as string[]]
/** What answers only when the test says so. */
let holds: Record<string, Promise<void>> = {}

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  ;[replies, sent, holds] = [{ '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [] } }, [drugsUrl]: signedOut }, [], {}]
  vi.stubGlobal('fetch', async (path: string) => {
    sent.push(path)
    await holds[path]
    const reply = replies[path] ?? 'no answer'
    if (reply === 'no answer') throw new TypeError('net')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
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
test('OFF-01/S132 also when the page was loaded again meanwhile', async () => {
  const show = await open(locked)
  await leave('no answer', 'no answer')
  await shows('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  await stays()
  await show(null)
  await open(signedOut)
  await isCleared()
})

test('OFF-01/S130 a device that was revoked hears it on the sign-in screen, which asks each minute until it knows', async () => {
  replies[drugsUrl] = 'no answer'
  await open(signedOut)
  await shows('ทำครั้งเดียวต่อเครื่อง')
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
