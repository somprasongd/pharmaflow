// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { QueryClient } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillQueueClosed, BillQueueEntry, SalesScope } from '@/api/api.gen.schemas'
import { choose, click, find, mount, settled, until } from '@/ui/testing'
import { Program } from './program'

// The whole program with a server that is made up, as is everybody and everything in it.
const typed = 'เหตุผลสมมติที่พิมพ์'
const closing = (id: number, more: Partial<BillQueueClosed> = {}): BillQueueClosed => ({ id, at: '2026-12-02T03:00:00Z', by: 'สมมติ สอง', isByParty: false, reason: `${typed} ${id}`, billId: id, no: `A1-${id}`, whys: ['total_other'], ...more })
const entry = (id: number): BillQueueEntry => ({
  ref: `made-up ${id}`, since: `2026-12-01T03:00:0${id}Z`, lastClosing: null, billId: id, no: `A1-${id}`, soldAt: '2026-12-01T03:00:00Z', receivedAt: '2026-12-01T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ',
  sellerId: 2, sellerName: 'สมมติ สอง', series: null, totalSatang: 10000, serverTotalSatang: 10000, reasonCounts: [{ why: 'total_other', lines: 0, isOfBill: true }], reasons: [], lines: [], lineCount: 0, kept: [],
})
const may = ['refund', 'view-sales-report', 'view-cost']

let rights: string[]
let scope: SalesScope | undefined
let asked: string[]
let pages: BillQueueClosed[][]
let total: number | undefined
/** What refuses or fails: a status and its code. */
let fails: [number, string] | undefined
let isLocked: boolean
/** Who the server says is here. */
let who: number
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  ;[rights, scope, asked, pages, total, fails, isLocked, who] = [may, 'all', [], [[closing(2), closing(1)]], undefined, undefined, false, 1]
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/me') return isLocked ? answer(401, { code: 'locked', message: 'จอล็อก' }) : answer(200, { id: who, name: 'สมมติ หนึ่ง', roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights, salesScope: scope })
    if (!/^\/api\/(bill-queue|bills|owner-list)/.test(path)) return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    asked.push(path)
    if (path.startsWith('/api/bill-queue/closed')) {
      if (fails) return answer(fails[0], { code: fails[1], message: 'ไม่ได้' })
      const at = Number(new URL(path, 'http://made-up').searchParams.get('page') ?? 0)
      return answer(200, { closings: pages[at], ...(at + 1 < pages.length && { next: `${at + 1}` }) })
    }
    if (path.startsWith('/api/bill-queue/close')) return answer(200, { at: '2026-12-02T03:00:00Z', by: null, isByParty: false })
    if (path.startsWith('/api/bill-queue')) return fails ? answer(fails[0], { code: fails[1], message: 'ไม่ได้' }) : answer(200, { entries: [entry(1), entry(2)], total, ...(total && { next: 'x' }) })
    if (/^\/api\/bills\/\d/.test(path)) return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    return answer(200, path.startsWith('/api/owner-list') ? { items: [], people: [], from: '2026-12-23', to: '2026-12-29' } : { bills: [] })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const settle = () => act(settled)
const main = () => find('main').textContent
const page = () => document.body.textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string) => { await until(() => expect(button(name)).toBeDefined()); await click(button(name)!); await settle() }
const closedAsks = () => asked.filter((path) => path.startsWith('/api/bill-queue/closed'))
const rows = () => [...document.querySelectorAll('[role=region][aria-label="รายการที่ปิดแล้ว"] tbody tr')].map((row) => [...row.querySelectorAll('th, td > span:last-child')].map((each) => each.textContent))
const look = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await settle() }
async function open(path = '/sale/bill-queue') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}

test('BIL-01/S330 BIL-01/S331 BIL-01/S332 BIL-01/S333 the tab says who closed what and why, and what is not known is not told as no', async () => {
  pages = [[closing(5, { by: null, isByParty: null, billId: null, no: null, whys: ['unreadable'] }), closing(4, { isByParty: true, whys: ['history_unchecked', 'made_up_why', 'below_cost'] }), closing(3, { billId: null, no: 'A1-9', whys: ['return_failed'] }), closing(2)]]
  await open()
  expect(closedAsks()).toEqual([])
  await push('ปิดแล้ว')
  const all = rows().map((row) => row.join(' | '))
  const says = [
    ['บิล ไม่ทราบเลข ยังไม่เป็นบิล', 'ไม่ทราบไม่ทราบว่าคนปิดมีส่วนในบิลหรือไม่', `${typed} 5`, 'อ่านของที่เครื่องส่งมาไม่ได้', 'ไม่มีบิลให้เปิด'],
    ['บิล A1-4', 'สมมติ สองปิดโดยคู่กรณี', `${typed} 4`, 'made_up_why', 'เปิดบิล'],
    ['ใบคืนของบิล A1-9 เก็บไว้ดู ไม่ใช่บิล', 'โปรแกรมบันทึกใบคืนไม่สำเร็จ', 'ไม่มีบิลให้เปิด'],
    ['บิล A1-2', 'สมมติ สองคนปิดไม่มีส่วนในบิล', `${typed} 2`, 'เปิดบิล'],
  ]
  expect(all).toHaveLength(4)
  for (const [i, words] of says.entries()) for (const text of words) expect(all[i]).toContain(text)
  expect(button('ปิดรายการนี้')).toBeUndefined()
})

test('BIL-01/S332 BIL-01/S335 a filter asks the server, and going back from a bill finds the tab as it was', async () => {
  await open()
  await push('ปิดแล้ว')
  await choose(find<HTMLInputElement>('main select'), 'unknown')
  await settle()
  expect([closedAsks().at(-1), location.search]).toEqual(['/api/bill-queue/closed?party=unknown', '?view=closed&party=unknown'])
  await push('เปิดบิล A1-2')
  expect(location.pathname + location.search).toBe('/sale/bills?bill=2')
  await act(async () => history.back())
  await until(() => expect(location.pathname).toBe('/sale/bill-queue'))
  await settle()
  expect([rows().length, closedAsks().at(-1), find<HTMLSelectElement>('main select').value, location.href.includes(encodeURIComponent(typed))]).toEqual([2, '/api/bill-queue/closed?party=unknown', 'unknown', false])
})

test.each<[string, string[], SalesScope]>([['no costs', ['refund', 'view-sales-report'], 'all'], ['no report', ['refund', 'view-cost'], 'all'], ['only own bills', may, 'own']])('BIL-01/S335 with %s there is no tab and no question, also with the address', async (_, its, whose) => {
  ;[rights, scope] = [its, whose]
  await open('/sale/bill-queue?view=closed')
  expect([button('ปิดแล้ว'), closedAsks(), main().includes('A1-1')]).toEqual([undefined, [], true])
})

test.each<[string, () => Promise<unknown>]>([
  ['another tab is opened', () => push('รอตรวจ')],
  ['the screen is locked', async () => { isLocked = true; await look() }],
  ['somebody else is here, and the server has no answer for them', async () => { [who, fails] = [2, [503, 'busy']]; await look() }],
  ['the right is gone', async () => { rights = ['refund', 'view-sales-report']; await look() }],
  ['the server refuses', async () => { fails = [403, 'forbidden']; await push('ดูเพิ่ม') }],
  ['the server says that they see only their own', async () => { fails = [403, 'own_bills_only']; await push('ดูเพิ่ม') }],
])('BIL-01/S336 what somebody typed goes when %s', async (_, happens) => {
  pages = [[closing(2)], [closing(1)]]
  const mounted = vi.spyOn(QueryClient.prototype, 'mount')
  // All that the page keeps of the answers, also what nothing shows and what somebody before had.
  const kept = () => JSON.stringify((mounted.mock.contexts as QueryClient[]).flatMap((client) => client.getQueryCache().getAll().map(({ state }) => state.data)))
  await open('/sale/bill-queue?view=closed')
  expect([page().includes(typed), kept().includes(typed)]).toEqual([true, true])
  await happens()
  await settle() // what is not shown any more is dropped a turn later
  expect([page().includes(typed), kept().includes(typed)]).toEqual([false, false])
})

test('BIL-01/S344 when the program asks again who is here, the keyboard stays on the button of its bill', async () => {
  await open('/sale/bill-queue?view=closed')
  const its = button('เปิดบิล A1-1')!
  its.focus()
  await look()
  expect([document.activeElement === its, its.isConnected]).toEqual([true, true])
})

test.each(['view-cost', 'refund'])('BIL-01/S345 without the right to the report what somebody types to close one stays, and without %s it goes', async (needed) => {
  await open()
  await push('ดูรายการ บิล A1-1')
  await choose(find<HTMLInputElement>('[role=dialog] input'), 'ยังพิมพ์ไม่จบ')
  rights = may.filter((right) => right !== 'view-sales-report')
  await look()
  expect([button('ปิดแล้ว'), find<HTMLInputElement>('[role=dialog] input').value]).toEqual([undefined, 'ยังพิมพ์ไม่จบ'])
  rights = rights.filter((right) => right !== needed)
  await look()
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

test('BIL-01/S337 a list that did not come is not an empty one, and the next page can be asked for again', async () => {
  fails = [503, 'busy']
  await open('/sale/bill-queue?view=closed')
  expect([main().includes('จึงไม่ทราบว่ามีรายการหรือไม่'), main().includes('ยังไม่มีใครปิด')]).toEqual([true, false])
  ;[fails, pages] = [undefined, [[closing(2)], [closing(1)]]]
  await push('ลองใหม่')
  fails = [503, 'busy']
  await push('ดูเพิ่ม')
  expect([rows().length, main().includes('ที่เห็นอาจไม่ครบ')]).toEqual([1, true])
  fails = undefined
  await push('ลองใหม่')
  expect([rows().length, closedAsks().at(-1), main().includes('โหลดแล้ว 2 ครั้ง ครบแล้ว')]).toEqual([2, '/api/bill-queue/closed?page=1', true])
})

test('BIL-01/S340 the page says how many there are in all, and one less after one is closed, also when nothing can be loaded', async () => {
  total = 1234
  await open()
  const clock = performance.now.bind(performance)
  expect(main()).toContain('โหลดแล้ว 2 รายการ จากทั้งหมด 1,234 รายการ ยังมีอีก')
  await push('ดูรายการ บิล A1-1')
  await choose(find<HTMLInputElement>('[role=dialog] input'), 'ดูแล้ว')
  fails = [503, 'busy']
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + 1000) // so long somebody read
  await push('ปิดรายการนี้')
  await until(() => expect(main()).toContain('ปิดรายการแล้ว'))
  expect(main()).toContain('โหลดแล้ว 1 รายการ จากทั้งหมด 1,233 รายการ')
})

test.each<[SalesScope | undefined, boolean, boolean]>([['own', true, false], ['all', false, false], [undefined, false, true]])('BIL-01/S341 BIL-01/S342 who sees %s bills: the three pages say it to them only, and to everybody when nobody knows', async (whose, mine, anybody) => {
  scope = whose
  rights = [...may, 'sell']
  await open('/sale/shifts')
  for (const path of ['/sale/bills', '/sale/owner-list', '/sale/bill-queue']) {
    await act(async () => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) })
    await settle()
    expect([path, main().includes('คุณเห็นเฉพาะบิล'), main().includes('คนที่ร้านตั้งให้เห็นเฉพาะบิลของตัวเอง')]).toEqual([path, mine, anybody])
  }
  await push('ดูรายการ บิล A1-1')
  expect([!!button('ปิดรายการนี้'), !!button('ปิดกล่องนี้')]).toEqual([!mine, mine])
})

test('BIL-01/S340 BIL-01/S342 without a total there is only what was loaded, and whoever is set to see only their own while the page is open: what came before goes', async () => {
  await open()
  expect([main().includes('โหลดแล้ว 2 รายการ ครบแล้ว'), main().includes('จากทั้งหมด')]).toEqual([true, false])
  ;[scope, fails] = ['own', [503, 'busy']]
  await look()
  expect([main().includes('A1-1'), main().includes('คุณเห็นเฉพาะบิลที่ตัวเองขาย')]).toEqual([false, true])
})
