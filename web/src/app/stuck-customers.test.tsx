// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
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
afterEach(() => { vi.unstubAllGlobals() })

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
  await comes(() => expect(main()).toContain('ไม่มีงานค้าง'))
})
test('CUS-02/S51 whoever may not see customers sees only how many there are', async () => {
  rights = ['sell']
  await mount(<Program />)
  await comes(() => expect(main()).toContain('ลูกค้าที่เพิ่มที่เครื่องนี้ 2 ราย เซิร์ฟเวอร์ไม่รับ'))
  expect([document.body.textContent.includes('ลูกค้าสมมติ'), [...document.querySelectorAll('main button')].map((each) => each.textContent)]).toEqual([false, []])
})
