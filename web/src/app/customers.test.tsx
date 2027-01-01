// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CustomerAdd } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press } from '@/ui/testing'
import { Program } from './program'

// Every customer here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let who: number
/** What holds the answer to a search back. */
let held: Promise<void> | undefined
let go: () => void
const hold = () => { held = new Promise((done) => { go = done }) }
type File = { key: string; name: string; phone: string | null }
let files: File[]
let isMore: boolean
let rights: string[]
/** Instead of what the server would say to this path, once each. after: the server does it all the same. */
let replies: Record<string, (Reply | { after: Reply })[]>
let asked: { path: string; body?: { q?: string } & Partial<CustomerAdd> }[]

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status })
const made = (n: number, name: string, phone: string | null): File => ({ key: `00000000-0000-4000-8000-00000000000${n}`, name, phone })
function answer(path: string, body: { q?: string } & Partial<CustomerAdd>): Reply {
  if (path === '/api/customers/search') {
    const q = body.q ?? ''
    const customers = files.filter((each) => each.name.includes(q) || each.phone?.includes(q)).map(({ key, name, phone }) => ({ key, name, phoneEnd: phone?.slice(-4) ?? null }))
    return { status: 200, body: { customers, isMore } }
  }
  if (path === '/api/customers') {
    if (!files.some(({ key }) => key === body.key)) files.push({ key: body.key ?? '', name: body.name ?? '', phone: body.phone ?? null })
    return { status: 204 }
  }
  const one = files.find(({ key }) => path.endsWith(key))
  return one ? { status: 200, body: { ...one, addedAt: '2027-01-01T03:00:00Z', addedBy: 'สมมติ หนึ่ง' } } : { status: 404, body: { code: 'customer_not_found', message: 'ไม่พบลูกค้านี้' } }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/customers')
  files = [made(1, 'ลูกค้าสมมติ ก', '0000000001'), made(2, 'ลูกค้าสมมติ ข', null)]
  isMore = false
  rights = ['view-customers']
  replies = {}
  who = 1
  held = undefined
  asked = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/me') return json(200, { id: who, name: 'สมมติ หนึ่ง', roles: ['assistant'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (!path.startsWith('/api/customers')) return json(503, { code: 'busy', message: 'ไม่ว่าง' })
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as { q?: string } : undefined
    asked.push({ path, body })
    await held
    const own = replies[path]?.shift()
    const said = own && typeof own === 'object' && 'after' in own ? (answer(path, body ?? {}), own.after) : own ?? answer(path, body ?? {})
    if (said === 'no answer') throw new TypeError('Failed to fetch')
    return json(said.status, said.body)
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
const open = async () => { await mount(<Program />); await settle() }
const main = () => find('main').textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const field = (label: string) => find<HTMLInputElement>(`[id="${[...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))?.htmlFor}"]`)
const search = async (q: string) => { await choose(field('ค้นด้วย'), q); await settle(350); await settle() }
async function push(name: string) {
  const button = [...document.querySelectorAll('button')].findLast((each) => each.textContent === name || each.getAttribute('aria-label') === name)
  if (!button) throw new Error(`no button ${name} in ${document.body.textContent}`)
  button.focus()
  await click(button)
  await settle()
}
const rows = () => [...document.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.lastElementChild?.textContent ?? cell.textContent))
const facts = () => Object.fromEntries([...document.querySelectorAll('[role=dialog] dt')].map((each) => [each.textContent, each.nextElementSibling?.textContent]))
const adds = () => asked.filter(({ path }) => path === '/api/customers').map(({ body }) => body)
async function fill(name: string, phone: string) {
  await push('เพิ่มลูกค้า')
  await choose(field('ชื่อ'), name)
  await choose(field('เบอร์'), phone)
}
const read = () => settle(650)
const send = async () => { await press('Enter'); await settle() }

test('CUS-01/S10 it asks only for enough, and shows a name with the end of a phone', async () => {
  await open()
  for (const q of ['ก', '123', '1-2 3', ' ก ']) await search(q)
  expect(asked).toEqual([])
  await search('สมมติ')
  expect(asked).toEqual([{ path: '/api/customers/search', body: { q: 'สมมติ' } }])
  expect(rows()).toEqual([['ลูกค้าสมมติ ก', 'ลงท้าย 0001'], ['ลูกค้าสมมติ ข', 'ไม่ทราบ']])
  expect(main()).toContain('พบ 2 ราย')
  expect(main()).not.toContain('0000000001')
  await search('ไม่มีคนนี้')
  expect(main()).toContain('ไม่พบในแฟ้มลูกค้าของร้าน')
  isMore = true
  await search('ลูกค้า')
  expect(main()).toContain('แสดง 2 รายแรก ยังมีอีก พิมพ์ให้ละเอียดขึ้น')
  expect(location.pathname + location.search + location.hash).toBe('/customers')
})

test('CUS-01/S11 a file says what it does not know', async () => {
  await open()
  await search('สมมติ')
  await push('ลูกค้าสมมติ ก')
  expect(facts()).toEqual({ เบอร์: '0000000001', เพิ่มเมื่อ: '1 ม.ค. 2570 10:00', เพิ่มโดย: 'สมมติ หนึ่ง' })
  expect(dialog()).toContain('ไม่ทราบว่าลูกค้าแพ้ยาหรือไม่ ให้ถามทุกครั้ง')
  expect(dialog()).not.toMatch(/ไม่แพ้ยา|ไม่มีประวัติ|ปลอดภัย/)
  await press('Escape')
  await settle()
  expect([dialog(), document.activeElement?.textContent]).toEqual(['', 'ลูกค้าสมมติ ก'])
  await push('ลูกค้าสมมติ ข')
  expect(facts()).toMatchObject({ เบอร์: 'ไม่ทราบ' })
})

test('CUS-01/S12 a customer without a phone is added with the keyboard, and the file opens', async () => {
  await open()
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('อย่าใส่เรื่องแพ้ยาหรือโรค')
  replies['/api/customers'] = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'name', message: 'ใส่ชื่อ' }] } }]
  field('ชื่อ').focus()
  await send()
  expect([document.activeElement === field('ชื่อ'), field('ชื่อ').getAttribute('aria-invalid'), dialog().includes('ใส่ชื่อ')]).toEqual([true, 'true', true])
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ ค')
  await send()
  expect(adds().at(-1)).toMatchObject({ name: 'ลูกค้าสมมติ ค', phone: null })
  expect(dialog()).toContain('เพิ่มลูกค้าแล้ว')
  expect(facts()).toMatchObject({ เบอร์: 'ไม่ทราบ' })
  expect(asked.some(({ path }) => path === '/api/customers/search')).toBe(false)
})

test('CUS-01/S13 a phone that is there already warns, and blocks nothing', async () => {
  await open()
  await fill('ลูกค้าสมมติ ค', '0000000001')
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('มีแฟ้มที่ใช้เบอร์นี้แล้ว 1 ราย')
  expect(adds()).toEqual([])
  await choose(field('เบอร์'), '0000000002')
  expect(dialog()).not.toContain('มีแฟ้มที่ใช้เบอร์นี้แล้ว')
  await choose(field('เบอร์'), '0000000001')
  await push('เพิ่มลูกค้า')
  await read()
  await push('บันทึกเป็นคนใหม่')
  expect(adds()).toMatchObject([{ name: 'ลูกค้าสมมติ ค', phone: '0000000001' }])
  expect(facts()).toMatchObject({ เบอร์: '0000000001' })
  await push('ปิด')
  await fill('ลูกค้าสมมติ ง', '0000000001')
  await push('เพิ่มลูกค้า')
  await read()
  await push('เปิดแฟ้ม ลูกค้าสมมติ ก')
  expect([adds().length, find('[role=dialog] h2').textContent]).toEqual([1, 'ลูกค้าสมมติ ก'])
})

test('CUS-01/S14 without an answer it does not guess, and the next press is the same file', async () => {
  await open()
  replies['/api/customers'] = [{ after: 'no answer' }]
  await fill('ลูกค้าสมมติ ค', '')
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  await push('เพิ่มลูกค้า')
  expect([new Set(adds().map((each) => each?.key)).size, adds().length, files.length]).toEqual([1, 2, 3])
  await push('ปิด')

  replies['/api/customers/search'] = ['no answer']
  await search('สมมติ')
  expect(main()).toContain('ยังไม่ได้ค้น จึงไม่ทราบว่ามีลูกค้านี้หรือไม่')
  expect(main()).not.toContain('ไม่พบ')
  await push('ลองใหม่')
  expect(rows()).toHaveLength(3)
  replies['/api/customers/search'] = ['no answer']
  await fill('ลูกค้าสมมติ ง', '0000000009')
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('ยังไม่ได้บันทึก เพราะตรวจเบอร์ซ้ำไม่ได้')
  expect(adds()).toHaveLength(2)
  await push('ไม่บันทึก')
  await search('ลูกค้า')
  replies[`/api/customers/${files[0]?.key}`] = ['no answer']
  await push('ลูกค้าสมมติ ก')
  expect([dialog().includes('เปิดแฟ้มนี้ไม่ได้'), Object.keys(facts())]).toEqual([true, []])
  await push('ลองใหม่')
  expect(facts()).toMatchObject({ เบอร์: '0000000001' })
})

test('CUS-01/S15 without the right there is no menu, no page and no question', async () => {
  rights = ['sell']
  await open()
  expect([document.querySelector('nav a[href="/customers"]'), main().includes('ไม่มีสิทธิ์เปิดหน้านี้'), asked]).toEqual([null, true, []])
})

test('CUS-01/S25 the second of two quick presses is not for a warning that just came', async () => {
  await open()
  await fill('ลูกค้าสมมติ ค', '0000000001')
  await push('เพิ่มลูกค้า')
  const button = find<HTMLButtonElement>('[role=dialog] button[type=submit]')
  await click(button, { detail: 2 }) // a mouse or a finger
  button.focus()
  await send()
  await push('เปิดแฟ้ม ลูกค้าสมมติ ก')
  await push('ไม่บันทึก')
  expect([adds(), find('[role=dialog] h2').textContent, button.textContent]).toEqual([[], 'เพิ่มลูกค้า', 'บันทึกเป็นคนใหม่'])
  await read()
  await push('บันทึกเป็นคนใหม่')
  expect(adds()).toHaveLength(1)
})

test('CUS-01/S26 no answer and no warning that goes away takes the focus from a phone being typed', async () => {
  const noName: Reply = { status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'name', message: 'ใส่ชื่อ' }] } }
  await open()
  await fill('', '0000000001')
  const phone = field('เบอร์')
  for (const reply of [noName, 'no answer'] as const) {
    await choose(phone, '0000000001')
    await push('เพิ่มลูกค้า')
    await read()
    replies['/api/customers'] = [reply]
    await push('บันทึกเป็นคนใหม่')
    expect(document.activeElement === phone).toBe(false)
    phone.focus()
    await choose(phone, '0000000009')
    expect([dialog().includes('มีแฟ้มที่ใช้เบอร์นี้แล้ว'), document.activeElement === phone]).toEqual([false, true])
  }
  for (const [from, goOn] of [[phone, () => press('7')], [find('[role=dialog] button[type=submit]'), async () => phone.focus()]] as const) {
    hold()
    replies['/api/customers'] = [noName]
    from.focus()
    await press('Enter')
    await goOn()
    go()
    await settle()
    expect([document.activeElement === phone, field('ชื่อ').value, dialog().includes('ใส่ชื่อ')]).toEqual([true, '', true])
  }
})

test.each(['another person', 'no right any more', 'another page'])('CUS-01/S27 nothing is added after the search when there is %s', async (what) => {
  await open()
  await fill('ลูกค้าสมมติ ค', '0000000009')
  hold()
  await push('เพิ่มลูกค้า')
  expect(asked).toHaveLength(1)
  if (what === 'another person') who = 2
  else if (what === 'no right any more') rights = ['sell']
  else await act(async () => { history.pushState(null, '', '/about'); dispatchEvent(new PopStateEvent('popstate')) })
  await act(async () => { dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect(dialog()).toBe('')
  go()
  await settle()
  expect(adds()).toEqual([])
})

test('CUS-01/S28 its own file is no double, and it says so before it closes without knowing', async () => {
  await open()
  replies['/api/customers'] = [{ after: 'no answer' }]
  await fill('ลูกค้าสมมติ ค', '0000000009')
  await push('เพิ่มลูกค้า')
  await push('ไม่บันทึก')
  await push('กลับไปบันทึกอีกครั้ง')
  await push('เพิ่มลูกค้า')
  expect([adds().length, new Set(adds().map((each) => each?.key)).size, files.length, facts()['เบอร์']]).toEqual([2, 1, 3, '0000000009'])
  await push('ปิด')

  replies['/api/customers'] = [{ after: 'no answer' }]
  await fill('ลูกค้าสมมติ ง', '0000000008')
  await push('เพิ่มลูกค้า')
  files.push(made(9, 'ลูกค้าสมมติ จ', '0000000008'))
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('มีแฟ้มที่ใช้เบอร์นี้แล้ว 1 ราย')
  await read()
  await push('เปิดแฟ้ม ลูกค้าสมมติ จ')
  await push('กลับไปบันทึกอีกครั้ง')
  await read()
  await push('บันทึกเป็นคนใหม่')
  expect(find('[role=dialog] h2').textContent).toBe('ลูกค้าสมมติ ง')
  await push('ปิด')

  replies['/api/customers'] = ['no answer']
  await fill('ลูกค้าสมมติ ฉ', '')
  await push('เพิ่มลูกค้า')
  await push('ไม่บันทึก')
  await push('ปิดโดยยังไม่ทราบผล') // the second of two quick presses
  await read()
  await push('ปิดโดยยังไม่ทราบผล')
  expect(dialog()).toBe('')
})
