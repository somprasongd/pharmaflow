// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Me, PendingWork } from '@/api/api.gen.schemas'
import { choose, click, find, mount, settled, until } from '@/ui/testing'
import { linkTo } from './app'
import { Program } from './program'

type Reply = { status: number; body?: unknown } | 'no answer'
let work: PendingWork[]
/** Instead of what the server would say, once each. */
let replies: Reply[]
/** Answers about the work wait for it. */
let hold: Promise<void> | undefined
let person: Me | undefined
let asked: string[]
/** The list of products. What else there is of one cannot be read. */
let goods: unknown[]

const me = (id: number, name: string): Me => ({
  id, name, roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light',
  rights: ['edit-products', 'classify-drugs', 'manage-shop', 'enable-unverified'],
} as unknown as Me)
const of = (kind: string, rest: Partial<PendingWork> = {}): PendingWork => ({ kind, title: `สมมติ ${kind}`, isUrgent: false, count: 2, openAt: '/catalog/products?status=can_sell&unchecked=true', ...rest })
const waiting = of('product.waiting', { isUrgent: true, count: 1234, openAt: '/catalog/products?status=cannot_sell' })
const topics = of('topic.unconfirmed', { openAt: '/settings/shop#topics' })

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  history.replaceState(null, '', '/tasks')
  localStorage.clear()
  sessionStorage.clear()
  work = [waiting, of('product.unchecked'), topics]
  replies = []
  hold = undefined
  person = me(1, 'สมมติ หนึ่ง')
  asked = []
  goods = []
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    if (path === '/api/me') return person ? answer(200, person) : answer(401, { code: 'locked', message: 'ล็อกอยู่' })
    if (path === '/api/device') return answer(200, { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [] })
    if (path === '/api/device/lock') { person = undefined; return new Response(null, { status: 204 }) }
    if (path.startsWith('/api/products') && !(goods.length && path.startsWith('/api/products/'))) return answer(200, { products: goods })
    if (path === '/api/settings') return answer(200, { colorMode: { value: 'light', version: 1 }, shop: [] })
    if (path !== '/api/pending') return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    const reply = replies.shift() ?? { status: 200, body: work }
    await hold
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return answer(reply.status, reply.body)
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
/** Waits for what comes of an answer that was held back, however slow the machine is. */
const comes = (check: () => void) => until(async () => { await act(async () => {}); check() })
const open = async () => { await mount(<Program />); await settle() }
const main = () => find('main').textContent
const questions = () => asked.filter((path) => path === '/api/pending').length
const lists = () => asked.filter((path) => path.startsWith('/api/products')).map((path) => path.split('?')[1] ?? '')
const address = () => location.pathname + location.search + location.hash
const groups = () => [...document.querySelectorAll('main section')].map((each) => [each.querySelector('h2')?.textContent, ...[...each.querySelectorAll('li')].map((row) => row.textContent)])
const task = (kind: string) => {
  const found = [...document.querySelectorAll<HTMLAnchorElement>('main li a')].find((each) => each.textContent.includes(kind))
  if (!found) throw new Error(`no link ${kind} in ${main()}`)
  return found
}
const follow = async (link: HTMLElement) => { await click(link); await settle() }
const menu = (path: string) => find<HTMLAnchorElement>(`nav[aria-label="Menu หลัก"] a[href="${path}"]`)
const mark = () => find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((each) => each.textContent === name)
  if (!found) throw new Error(`no button ${name}`)
  return found
}
async function back() {
  await act(async () => {
    const gone = new Promise((done) => { addEventListener('popstate', done, { once: true }) })
    history.back()
    await gone
  })
  await settle()
}
function field<E extends HTMLElement = HTMLSelectElement>(label: string) {
  const own = [...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(label))
  return find<E>(`[id="${own?.htmlFor}"]`)
}
const filters = () => [field('ชนิด').value, field('สถานะ').value, find('main [role=checkbox]').getAttribute('aria-checked')]

test('SYS-07/S11 what comes first apart from the rest, each with its number and a link, also a kind that the page does not know', async () => {
  work.push(of('fridge.of_a_newer_server', { count: 1 }))
  await open()
  expect(groups()).toEqual([
    ['ทำวันนี้', 'สมมติ product.waiting1,234 รายการ'],
    ['ทำเมื่อว่าง', 'สมมติ product.unchecked2 รายการ', 'สมมติ topic.unconfirmed2 รายการ', 'สมมติ fridge.of_a_newer_server1 รายการ'],
  ])
  expect([...document.querySelectorAll('main li a')].map((each) => each.getAttribute('href'))).toEqual(work.map(({ openAt }) => openAt))
  expect(main()).toContain('อาจแสดงมากกว่าจำนวนที่นับ')
  work = [topics]
  await follow(menu('/dashboard'))
  await follow(menu('/tasks'))
  expect(groups().map(([title]) => title)).toEqual(['ทำเมื่อว่าง'])
})

test('SYS-07/S12 a number that could not be read is not known, never 0, and the link stays', async () => {
  work = [{ ...waiting, count: null }]
  await open()
  expect(groups()).toEqual([['ทำวันนี้', 'สมมติ product.waitingนับไม่ได้ตอนนี้ไม่ทราบ']])
  expect(task('product.waiting').getAttribute('href')).toBe(waiting.openAt)
  expect(main()).not.toMatch(/\b0\b/)
})

test('SYS-07/S13 no work and no answer are not the same words, also when there was none before', async () => {
  work = []
  await open()
  expect([main().includes('ไม่มีงานค้าง'), main().includes('เฉพาะงานที่คุณมีสิทธิ์ทำ')]).toEqual([true, true])
  replies = ['no answer']
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([main().includes('ไม่มีงานค้าง'), main().includes('ไม่ทราบ: ติดต่อเซิร์ฟเวอร์ไม่ได้'), main().includes('จึงไม่ทราบว่ามีงานค้างหรือไม่')]).toEqual([false, true, true])
  button('ลองใหม่').focus()
  await click(button('ลองใหม่'))
  await settle()
  expect(main()).toContain('ไม่มีงานค้าง')
  expect([document.activeElement === document.body, find('main').contains(document.activeElement)]).toEqual([false, true])
})

test('SYS-07/S13 the first answer is a refusal, and what was loaded stays when the next one is', async () => {
  replies = [{ status: 503, body: { code: 'busy', message: 'ฐานข้อมูลไม่ว่าง' } }]
  await open()
  expect([main().includes('ฐานข้อมูลไม่ว่าง'), main().includes('จึงไม่ทราบ'), main().includes('ไม่มีงานค้าง'), groups()]).toEqual([true, true, false, []])
  await click(button('ลองใหม่'))
  await settle()
  expect(groups()).toHaveLength(2)
  replies = ['no answer']
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([groups().length, main().includes('ที่เห็นอาจไม่ใช่ล่าสุด')]).toEqual([2, true])
})

test('SYS-07/S14 only a page of the program is a link', async () => {
  const outside = ['https://shop.example/tasks', '//shop.example/tasks', '/\\shop.example/tasks', 'javascript:alert(1)', 'data:text/html,x', 'http://', '/api/products', '/nowhere', '']
  expect(outside.map((each) => linkTo(each))).toEqual(outside.map(() => undefined))
  expect(linkTo('/catalog/products?status=cannot_sell')?.href).toBe('/catalog/products?status=cannot_sell')
  work = [{ ...waiting, openAt: 'https://shop.example/tasks' }]
  await open()
  expect([groups()[0]?.[1], document.querySelectorAll('main a')]).toEqual(['สมมติ product.waitingเปิดจากที่นี่ไม่ได้ โหลดโปรแกรมใหม่แล้วลองอีกครั้ง1,234 รายการ', expect.objectContaining({ length: 0 })])
})

test('SYS-07/S15 work opens the list with its filters, the address follows them, and back goes the same way', async () => {
  await open()
  await follow(task('product.unchecked'))
  expect([address(), filters(), lists()]).toEqual(['/catalog/products?status=can_sell&unchecked=true', ['', 'can_sell', 'true'], ['status=can_sell&unchecked=true']])
  await choose(field('ชนิด'), 'herbal')
  await settle()
  await click(find('main label input'))
  await settle()
  expect([address(), lists().at(-1)]).toEqual(['/catalog/products?kind=herbal&status=can_sell', 'kind=herbal&status=can_sell'])
  // The words that were searched may be the name of a product.
  await choose(field<HTMLInputElement>('ค้นด้วย'), 'Sommut')
  await act(async () => { await new Promise((done) => setTimeout(done, 300)) })
  await settle()
  expect([address().includes('Sommut'), lists().at(-1)]).toEqual([false, 'q=Sommut&kind=herbal&status=can_sell'])
  await back()
  expect([address(), filters()]).toEqual(['/catalog/products?kind=herbal&status=can_sell&unchecked=true', ['herbal', 'can_sell', 'true']])
  await back()
  expect(filters()).toEqual(['', 'can_sell', 'true'])
  await back()
  expect([address(), find('main h1').textContent]).toEqual(['/tasks', 'งานค้าง'])
})

test('SYS-07/S15 what the address says and the page does not know is left out', async () => {
  history.replaceState(null, '', '/catalog/products?status=nonsense&kind=%E0%A4%A&unchecked=1&page=x&status=can_sell')
  await open()
  expect([filters(), lists()]).toEqual([['', '', 'false'], ['']])
  await choose(field('สถานะ'), 'suspended')
  await settle()
  expect(address()).toBe('/catalog/products?status=suspended')
  // The menu opens the page without filters.
  await follow(menu('/catalog/products'))
  expect([address(), filters()]).toEqual(['/catalog/products', ['', '', 'false']])
})

test.each([['#topics', 'เรื่องที่ยังไม่มีคนยืนยัน'], ['#nonsense', 'ข้อมูลร้าน']])('SYS-07/S16 the settings open at the part that the address names: %s', async (hash, tab) => {
  work = [{ ...topics, openAt: `/settings/shop${hash}` }]
  await open()
  await follow(task('topic.unconfirmed'))
  expect([address(), find('[role=tab][aria-selected=true]').textContent]).toEqual([`/settings/shop${hash}`, tab])
})

test('SYS-07/S17 what is done is gone on coming back, and the server is asked once for each page and window, not by the clock', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date', 'performance'] })
  await open()
  expect(questions()).toBe(1)
  await follow(task('product.waiting'))
  expect(questions()).toBe(2)
  work = [topics]
  await back()
  expect([groups().map(([title]) => title), questions()]).toEqual([['ทำเมื่อว่าง'], 3])
  work = []
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([main().includes('ไม่มีงานค้าง'), questions()]).toEqual([true, 4])
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000) })
  await settle()
  expect(questions()).toBe(4)
})

test('SYS-07/S17 a window that was seen all the time asks once when somebody comes back to it, and the focus stays in the page', async () => {
  await open()
  task('product.waiting').focus()
  work = [topics]
  // A tab that was hidden gets both at once.
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
  await settle()
  expect([groups().map(([title]) => title), questions()]).toEqual([['ทำเมื่อว่าง'], 2])
  expect([document.activeElement === document.body, find('main').contains(document.activeElement)]).toEqual([false, true])
  work = []
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
  expect([main().includes('ไม่มีงานค้าง'), questions()]).toEqual([true, 3])
})

test('SYS-07/S18 another person sees nothing of the one before, also when that answer comes late', async () => {
  await open()
  expect(main()).toContain('product.waiting')
  let release!: () => void
  hold = new Promise((done) => { release = done })
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')) })
  work = [topics]
  person = me(2, 'สมมติ สอง')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([!!document.querySelector('[title="สมมติ สอง"]'), main().includes('product.waiting'), mark()]).toEqual([true, false, 'งานค้าง'])
  release()
  const own = [['ทำเมื่อว่าง', 'สมมติ topic.unconfirmed2 รายการ']]
  await comes(() => expect(groups()).toEqual(own))
  // Nor does the answer to the one before take its place afterwards.
  await act(settled)
  expect(groups()).toEqual(own)
})

test('SYS-07/S19 the bar at the bottom says how many kinds there are, nothing without work, and ? when nobody knows', async () => {
  await open()
  expect(mark()).toBe('งานค้าง3 เรื่อง')
  work = []
  await follow(menu('/dashboard'))
  expect(mark()).toBe('งานค้าง')
  replies = ['no answer']
  await follow(menu('/tasks'))
  expect(mark()).toBe('งานค้าง? ไม่ทราบจำนวน')
})

test('SYS-07/S19 while it is asked again after no answer the bar still says that nobody knows', async () => {
  replies = ['no answer']
  await open()
  expect(mark()).toBe('งานค้าง? ไม่ทราบจำนวน')
  let release!: () => void
  hold = new Promise((done) => { release = done })
  await follow(menu('/dashboard'))
  expect([questions(), mark()]).toEqual([2, 'งานค้าง? ไม่ทราบจำนวน'])
  release()
  await comes(() => expect(mark()).toBe('งานค้าง3 เรื่อง'))
})

const shift = (id: number, since: string | null) => ({ title: `หน้าร้านสมมติ (${id})`, detail: 'คนเปิด: สมมติ สอง', since, openAt: `/sale/shifts?shift=${id}` })

test('PAY-03/S118 PAY-03/S120 each shift that was left open is a link to it, with who and since when', async () => {
  const all = of('shift.not_closed', { count: 25, openAt: '/sale/shifts?closed=false', items: [shift(7, '2026-01-02T02:00:00Z'), shift(8, null)] })
  person = { ...me(1, 'สมมติ หนึ่ง'), rights: ['sell'] } as Me
  work = [all]
  await open()
  const rows = [...document.querySelectorAll('main li li')].map((each) => [each.querySelector('a')?.getAttribute('href'), each.textContent])
  expect(rows).toEqual([
    ['/sale/shifts?shift=7', 'หน้าร้านสมมติ (7)คนเปิด: สมมติ สอง · ตั้งแต่ 2 ม.ค. 2569 09:00'],
    ['/sale/shifts?shift=8', 'หน้าร้านสมมติ (8)คนเปิด: สมมติ สอง · ตั้งแต่ ไม่ทราบ'],
    [undefined, 'แสดง 2 รายการที่ค้างนานที่สุด จากทั้งหมด 25'],
  ])
  await follow(task('(7)'))
  expect([address(), asked.includes('/api/shifts/7')]).toEqual(['/sale/shifts?shift=7', true])
  work = [{ ...all, count: 2 }]
  await back()
  expect(main()).not.toContain('จากทั้งหมด')
})

const waitingRows = () => [...document.querySelectorAll('main li li')].map((each) => each.textContent)
const oneOfTwo = (id: number) => `/catalog/products?fromTill=true&ids=7&ids=8&open=${id}`

test('POS-03/S68 POS-03/S121 each product that a till added says why it comes first, and opens by itself without its labels', async () => {
  const its = { since: '2026-12-30T17:05:00Z', title: 'ของสมมติ' }
  const all = of('product.from_till', { count: 1250, note: 'ลำดับสมมติ', items: [
    { ...its, detail: 'ราคาปลีก 25.05 บาท', badge: 'ชื่อคล้ายยา Made-up', openAt: oneOfTwo(7) },
    { ...its, detail: 'เพิ่มที่สาขาอื่น', since: null, isElsewhere: true, openAt: oneOfTwo(8) },
  ] })
  goods = [{ id: 7, version: 1, tradeName: 'ของสมมติ', nameTh: null, genericName: null, strengthText: null, kind: 'other', legalClass: null, baseUnit: 'ชิ้น', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, pictureId: null, pictureToCheck: false }]
  work = [all]
  await open()
  expect(waitingRows()).toEqual(['ของสมมติชื่อคล้ายยา Made-upราคาปลีก 25.05 บาท · ตั้งแต่ 31 ธ.ค. 2569 00:05', 'ของสมมติเพิ่มที่สาขาอื่น', 'แสดง 2 รายการแรก จากทั้งหมด 1,250 · ลำดับสมมติ'])
  await follow(task('ชื่อคล้ายยา'))
  const dialog = find('[role=dialog]')
  expect([address(), dialog.querySelector('h2')?.textContent, dialog.textContent.includes('ดูฉลากจากฐานกลาง')]).toEqual([oneOfTwo(7), 'ของสมมติ', true])
  await click(button('ปิด'))
  await settle()
  expect([address(), document.querySelector('[role=dialog]')]).toEqual(['/catalog/products?fromTill=true&ids=7&ids=8', null])
  work = [{ ...all, count: 2 }]
  await follow(menu('/tasks'))
  expect(waitingRows().at(-1)).toBe('ลำดับสมมติ')
})
