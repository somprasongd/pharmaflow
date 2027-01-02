// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { saleStore } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { choose, click, find, mount, until } from '@/ui/testing'
import { Program } from './program'

// Every customer here is made up.
let [rights, sent] = [[] as string[], [] as { key: string; name: string; phone: string | null }[]]
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
beforeEach(async () => {
  history.replaceState(null, '', '/tasks')
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  ;[rights, sent] = [['sell', 'view-customers'], []]
  // The server takes everybody but those whose name has a 9 in it, and has somebody else with the key of who has an 8.
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit = {}) => {
    if (path === '/api/me') return answer(200, { id: 1, name: 'สมมติ หนึ่ง', roles: [], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (path === '/api/pending') return answer(200, [])
    if (path !== '/api/customers/from-till') return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    const all = (JSON.parse(body as string) as { customers: string[] }).customers.map((each) => JSON.parse(each) as (typeof sent)[number])
    sent.push(...all)
    return answer(200, { results: all.map(({ name }) => (name.includes('9') ? 'refused' : name.includes('8') ? 'other' : 'ok')) })
  })
  const [opened, here] = [openStore(), { shopId: 1, deviceId: 7 }]
  const store = saleStore(opened)
  await store.belongTo(here)
  for (const name of ['ลูกค้าสมมติ 9', 'ลูกค้าสมมติ 8', 'ลูกค้าสมมติ 1']) expect(await store.customers.add(here, rights, { name, phone: '', by: 1, at: Date.now() })).toMatchObject({ is: 'saved' })
  opened.db.close()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const comes = (check: () => void) => until(async () => { await act(async () => {}); check() })
const main = () => find('main').textContent
const push = async (name: string) => { await comes(() => expect(button(name)).toBeDefined()); await click(button(name)!) }
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const mark = () => find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent
const field = (label: string) => find<HTMLInputElement>(`[id="${[...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(label))?.htmlFor}"]`)

test('CUS-02/S50 those that the server never takes wait among the work until somebody changes them or throws them away', async () => {
  await mount(<Program />)
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 2 ราย เซิร์ฟเวอร์ไม่รับ'))
  await comes(() => expect([main().includes('1 เรื่อง'), mark().includes('1'), main().includes('ลูกค้าสมมติ 1'), main().includes('ไม่มีงานค้าง'), button('แก้ ลูกค้าสมมติ 8')]).toEqual([true, true, false, false, undefined]))
  await push('แก้ ลูกค้าสมมติ 9')
  await choose(field('เบอร์'), '12')
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(find('[role=dialog]').textContent).toContain('ใส่เบอร์เป็นตัวเลข 9 ถึง 15 หลัก'))
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ 2')
  await choose(field('เบอร์'), '0800000002')
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 1 ราย'))
  await comes(() => expect(sent.at(-1)).toMatchObject({ key: sent.find(({ name }) => name.endsWith('9'))!.key, name: 'ลูกค้าสมมติ 2', phone: '0800000002' }))
  await push('ทิ้ง ลูกค้าสมมติ 8')
  await push('ทิ้งรายนี้')
  await comes(() => expect([main().includes('ไม่มีงานค้าง'), document.activeElement?.closest('main')]).toEqual([true, find('main')]))
})
test('CUS-02/S62 a phone of somebody else is kept only with one more press', async () => {
  await mount(<Program />)
  await push('แก้ ลูกค้าสมมติ 9')
  const [opened, here] = [openStore(), { shopId: 1, deviceId: 7 }]
  await saleStore(opened).customers.add(here, rights, { name: 'ลูกค้าสมมติ 3', phone: '0800000003', by: 1, at: Date.now() })
  opened.db.close()
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ 2')
  await choose(field('เบอร์'), '0800000003')
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(find('[role=dialog]').textContent).toMatch(/มีคนใช้เบอร์นี้แล้ว 1 ราย.*ลูกค้าสมมติ 3/))
  expect(sent.some(({ name }) => name.endsWith('2'))).toBe(false)
  await click(button('บันทึกแล้วส่งใหม่')!) // too soon to have read it
  await act(async () => new Promise((done) => setTimeout(done, 650)))
  expect(document.querySelector('[role=dialog]')).toBeTruthy()
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(sent.at(-1)).toMatchObject({ name: 'ลูกค้าสมมติ 2', phone: '0800000003' }))
})
test('CUS-02/S78 a phone of a file that was merged is said to be of that one', async () => {
  await mount(<Program />)
  await push('แก้ ลูกค้าสมมติ 9')
  const opened = openStore()
  const own = { key: 'made-up-4', name: 'ลูกค้าสมมติ 4', phone: '0800000004', files: [{ key: 'made-up-5', name: 'ชื่อเก่าสมมติ', phone: '0800000005' }] }
  expect(await saleStore(opened).customers.take({ shopId: 1, deviceId: 7, version: 'v1', serverTime: new Date().toISOString(), customers: [own] }, { mark: null, version: null })).toEqual({ is: 'saved' })
  opened.db.close()
  for (const [phone, isOld] of [['0800000005', true], ['0800000004', false]] as const) {
    await choose(field('เบอร์'), phone)
    await push('บันทึกแล้วส่งใหม่')
    await comes(() => expect(find('[role=dialog]').textContent).toContain('มีคนใช้เบอร์นี้แล้ว 1 ราย'))
    expect([find('[role=dialog]').textContent.includes('ลูกค้าสมมติ 4'), find('[role=dialog]').textContent.includes('พบจากแฟ้ม “ชื่อเก่าสมมติ”')]).toEqual([true, isOld])
  }
})
test('CUS-02/S63 those that the server did not get for days are among the work, without a name, also when there is nothing else', async () => {
  rights = ['sell']
  await changed(async (rows) => { await rows.toCollection().delete(); await rows.add({ key: 'made-up', shopId: 1, deviceId: 7, name: 'ลูกค้าสมมติ 7', typed: null, phone: null, by: 1, at: Date.now() - 4 * 86_400_000, state: 'waiting' } as never) })
  vi.stubGlobal('fetch', ((was) => async (path: string, its?: RequestInit) => (path === '/api/customers/from-till' ? answer(503, {}) : was(path, its)))(fetch))
  await mount(<Program />)
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 1 รายส่งไม่ถึงเซิร์ฟเวอร์เกิน 3 วันแล้ว'))
  await comes(() => expect([mark().includes('1'), main().includes('ไม่มีงานค้าง'), main().includes('ไม่รับ'), document.body.textContent.includes('ลูกค้าสมมติ')]).toEqual([true, false, false, false]))
})
test('CUS-02/S75 without a list it says that the new phone was compared with nobody, and the focus stays in the box', async () => {
  await mount(<Program />)
  await push('แก้ ลูกค้าสมมติ 9')
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ 2')
  await choose(field('เบอร์'), '0800000002')
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(find('[role=dialog]').textContent).toContain('ยังไม่ได้เทียบเบอร์กับลูกค้าคนอื่น'))
  await comes(() => expect([button('บันทึกแล้วส่งใหม่'), find('[role=dialog]').contains(document.activeElement)]).toEqual([undefined, true]))
  await click([...document.querySelectorAll('button')].findLast((each) => each.textContent === 'ปิด')!)
  await comes(() => expect([document.querySelector('[role=dialog]'), document.activeElement?.closest('main')]).toEqual([null, find('main')]))
})
test('CUS-02/S76 a page that stays open counts those that wait for too long by itself', async () => {
  await changed(async (rows) => { await rows.toCollection().delete(); await rows.add({ key: 'made-up', shopId: 1, deviceId: 7, name: 'ลูกค้าสมมติ 7', typed: null, phone: null, by: 1, at: Date.now() - 3 * 86_400_000 + 300_000, state: 'waiting' } as never) })
  vi.stubGlobal('fetch', ((was) => async (path: string, its?: RequestInit) => (path === '/api/customers/from-till' ? answer(503, {}) : was(path, its)))(fetch))
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  await mount(<Program />)
  await comes(() => expect(main()).toContain('ไม่มีงานค้าง'))
  for (let i = 0; i < 2; i++) await act(async () => { await vi.advanceTimersByTimeAsync(300_000); dispatchEvent(new Event('keydown')) }) // or the screen locks itself
  await comes(() => expect(main()).toContain('1 รายส่งไม่ถึงเซิร์ฟเวอร์เกิน 3 วันแล้ว'))
})
test('CUS-02/S51 whoever may not see customers sees only how many there are', async () => {
  rights = ['sell']
  await mount(<Program />)
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 2 ราย เซิร์ฟเวอร์ไม่รับ'))
  expect([document.body.textContent.includes('ลูกค้าสมมติ'), [...document.querySelectorAll('main button')].map((each) => each.textContent)]).toEqual([false, []])
})
const unread = () => { const { getAll } = IDBObjectStore.prototype; vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'newCustomers') throw new DOMException('', 'UnknownError'); return getAll.apply(this, its) }) }
const changed = async (change: (rows: ReturnType<typeof rowsOf>) => PromiseLike<unknown>) => { const opened = openStore(); await change(rowsOf(opened)); opened.db.close() }
const rowsOf = ({ db }: ReturnType<typeof openStore>) => db.table<{ name: string; state: string }>('newCustomers')
test.each([['แก้ ลูกค้าสมมติ 9', 'answers'], ['ทิ้ง ลูกค้าสมมติ 8', 'answers'], ['แก้ ลูกค้าสมมติ 9', 'cannot be read'], ['ทิ้ง ลูกค้าสมมติ 8', 'never answers']])('CUS-02/S57 the right goes while “%s” is open and the store %s: no name and no box is left', async (name, store) => {
  await mount(<Program />)
  await push(name)
  await comes(() => expect(find('[role=dialog]').textContent).toContain('ไม่ทำ'))
  rights = ['sell']
  if (store === 'cannot be read') unread()
  let free = undefined as (() => void) | undefined
  const holder = openStore()
  const isHeld = store === 'never answers' && holder.db.transaction('rw', 'newCustomers', () => Dexie.waitFor(new Promise<void>((done) => { free = done }), 60_000))
  await act(async () => { dispatchEvent(new Event('online')); dispatchEvent(new Event('focus')) })
  await comes(() => expect([document.querySelector('[role=dialog]'), document.body.textContent.includes('ลูกค้าสมมติ'), button('บันทึกแล้วส่งใหม่'), button('ทิ้งรายนี้')]).toEqual([null, false, undefined, undefined]))
  free?.()
  await isHeld
  holder.db.close()
})
test('CUS-02/S57 what somebody typed stays when the queue is read again, also when another tab was first, and then it says that nothing was kept', async () => {
  await mount(<Program />)
  await push('แก้ ลูกค้าสมมติ 9')
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ 3')
  await changed((rows) => rows.filter(({ state }) => state === 'other').delete())
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 1 ราย'))
  expect(field('ชื่อ').value).toBe('ลูกค้าสมมติ 3')
  await changed((rows) => rows.filter(({ state }) => state === 'refused').delete())
  await comes(() => expect(main()).toContain('ไม่มีงานค้าง'))
  await push('บันทึกแล้วส่งใหม่')
  await comes(() => expect(find('[role=dialog]').textContent).toContain('ที่ทำตรงนี้ไม่ได้เก็บ'))
  expect(field('ชื่อ').value).toBe('ลูกค้าสมมติ 3')
  await push('ไม่ทำ')
  await comes(() => expect([document.querySelector('[role=dialog]'), document.activeElement?.closest('main')]).toEqual([null, find('main')]))
})
test('CUS-02/S59 nobody can read who waits here: the work says that it is not known, and not that there is none', async () => {
  unread()
  await mount(<Program />)
  await comes(() => expect([main().includes('ไม่ทราบว่ามีลูกค้าที่เพิ่มที่เครื่องนี้และยังไม่ถึงเซิร์ฟเวอร์กี่ราย'), main().includes('ไม่มีงานค้าง')]).toEqual([true, false]))
})
