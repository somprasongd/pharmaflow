// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CustomerAdd, CustomerBefore } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press } from '@/ui/testing'
import { Program } from './program'

// Every customer here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
type Body = { q?: string; version?: number } & Partial<CustomerAdd>
type File = { key: string; version: number; name: string; phone: string | null; changes: CustomerBefore[] }
let who: number
/** What holds the answer to a search back. */
let held: Promise<void> | undefined
let go: () => void
const hold = () => { held = new Promise((done) => { go = done }) }
let files: File[]
let isMore: boolean
let rights: string[]
/** Instead of what the server would say to this path, once each. after: the server does it all the same. */
let replies: Record<string, (Reply | { after: Reply })[]>
let asked: { path: string; body?: Body }[]
/** What somebody else does just before the server answers a change. */
let meanwhile: (() => void) | undefined

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status })
const made = (n: number, name: string, phone: string | null): File => ({ key: `00000000-0000-4000-8000-00000000000${n}`, version: 1, name, phone, changes: [] })
function save(one: File, name = '', phone: string | null = null) {
  one.changes.unshift({ name: one.name, phone: one.phone, changedAt: '2027-01-02T03:00:00Z', changedBy: 'สมมติ สอง' })
  Object.assign(one, { name, phone, version: one.version + 1 })
}
function answer(path: string, body: Body): Reply {
  if (path === '/api/customers/search') {
    const q = body.q ?? ''
    const digits = /^[\d-]+$/.test(q) ? q.replaceAll('-', '') : undefined
    const customers = files.filter((each) => (digits === undefined ? each.name.includes(q) : digits.length === 4 ? each.phone?.endsWith(digits) : each.phone === digits)).map(({ key, name, phone }) => ({ key, name, phoneEnd: phone?.slice(-4) ?? null }))
    return { status: 200, body: { customers, isMore } }
  }
  if (path === '/api/customers') {
    if (!files.some(({ key }) => key === body.key)) files.push({ ...made(0, body.name ?? '', body.phone ?? null), key: body.key ?? '' })
    return { status: 204 }
  }
  const one = files.find(({ key }) => path.includes(key))
  if (one && path.endsWith('/change')) {
    meanwhile?.()
    meanwhile = undefined
    if (one.name === body.name && one.phone === body.phone) return { status: 204 }
    if (one.version !== body.version) return { status: 409, body: { code: 'changed', message: 'มีคนแก้ข้อมูลนี้ไปก่อน' } }
    save(one, body.name, body.phone?.replaceAll('-', ''))
    return { status: 204 }
  }
  return one ? { status: 200, body: { ...one, hasOlderChanges: false, addedAt: '2027-01-01T03:00:00Z', addedBy: 'สมมติ หนึ่ง' } } : { status: 404, body: { code: 'customer_not_found', message: 'ไม่พบลูกค้านี้' } }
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
  meanwhile = undefined
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/me') return json(200, { id: who, name: 'สมมติ หนึ่ง', roles: ['assistant'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (!path.startsWith('/api/customers')) return json(503, { code: 'busy', message: 'ไม่ว่าง' })
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Body : undefined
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
const text = () => document.body.textContent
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
const changes = () => asked.filter(({ path }) => path.endsWith('/change')).map(({ body }) => body)
const past = () => [...document.querySelectorAll('[role=dialog] li p')].map((each) => each.textContent)
/** The form that changes the first customer, whose phone is 0000000001. */
async function edit() {
  await open()
  await search('สมมติ')
  await push('ลูกค้าสมมติ ก')
  await push('แก้ชื่อหรือเบอร์')
}
const read = () => settle(650)
const send = async () => { await press('Enter'); await settle() }

test('CUS-01/S10 it asks only for enough, and shows a name with the end of a phone', async () => {
  await open()
  for (const q of ['ก', '123', '1-2 3', ' ก ', 'ก า']) await search(q)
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

const here = 'ตามที่เครื่องขายบอก'
test.each([
  [{ addedBySaid: 'สมมติ สอง', addedAtSaid: '2026-12-31T03:00:00Z' }, { เพิ่มเมื่อ: `31 ธ.ค. 2569 10:00 ${here}`, เซิร์ฟเวอร์ได้รับเมื่อ: '1 ม.ค. 2570 10:00', เพิ่มโดย: `สมมติ สอง ${here}` }],
  [{ addedBySaid: 'สมมติ สอง', addedAtSaid: '2027-01-01T03:00:10Z' }, { เพิ่มเมื่อ: `1 ม.ค. 2570 10:00 ${here}`, เพิ่มโดย: `สมมติ สอง ${here}` }],
  [{}, { เพิ่มเมื่อ: 'ไม่ทราบ · เพิ่มที่เครื่องขาย', เซิร์ฟเวอร์ได้รับเมื่อ: '1 ม.ค. 2570 10:00', เพิ่มโดย: 'ไม่ทราบ · เพิ่มที่เครื่องขาย' }],
])('CUS-02/S43 CUS-02/S54 a file from a till says that only the till told who added it and when: %j', async (said, want) => {
  replies[`/api/customers/${files[0]!.key}`] = [{ status: 200, body: { ...files[0], hasOlderChanges: false, addedAt: '2027-01-01T03:00:00Z', addedBy: null, isFromTill: true, ...said } }]
  await open()
  await search('สมมติ')
  await push('ลูกค้าสมมติ ก')
  expect(facts()).toEqual({ เบอร์: '0000000001', ...want })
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

test('CUS-02/S78 a phone of a file that was merged is said to be of that one, when somebody is added and when a file is changed', async () => {
  const found = { status: 200, body: { customers: [{ key: files[0]!.key, name: 'ลูกค้าสมมติ ก', phoneEnd: '0001', foundAs: 'ชื่อเก่าสมมติ' }], isMore: false } }
  await open()
  await fill('ลูกค้าสมมติ ค', '0000000009')
  replies['/api/customers/search'] = [found]
  await push('เพิ่มลูกค้า')
  expect(dialog()).toContain('เปิดแฟ้ม ลูกค้าสมมติ ก (พบจากแฟ้ม “ชื่อเก่าสมมติ” ที่รวมอยู่กับแฟ้มนี้)')
  await read()
  await push('บันทึกเป็นคนใหม่')
  await push('แก้ชื่อหรือเบอร์')
  await choose(field('เบอร์'), '0000000008')
  replies['/api/customers/search'] = [found]
  await push('บันทึก')
  expect(text()).toContain('“ลูกค้าสมมติ ก” (พบจากแฟ้ม “ชื่อเก่าสมมติ” ที่รวมอยู่กับแฟ้มนี้)')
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

test('CUS-01/S20 what was changed shows in the file, in its history and in the list', async () => {
  await edit()
  expect([field('ชื่อ').value, field('เบอร์').value]).toEqual(['ลูกค้าสมมติ ก', '0000000001'])
  replies[`/api/customers/${files[0]?.key}/change`] = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'name', message: 'ใส่ชื่อลูกค้า' }] } }]
  await choose(field('ชื่อ'), '')
  await push('บันทึก')
  expect([document.activeElement === field('ชื่อ'), field('ชื่อ').getAttribute('aria-invalid')]).toEqual([true, 'true'])
  await choose(field('ชื่อ'), 'คนใหม่สมมติ')
  await choose(field('เบอร์'), '')
  field('เบอร์').focus()
  await send()
  expect(changes().at(-1)).toEqual({ version: 1, name: 'คนใหม่สมมติ', phone: null })
  expect([find('[role=dialog] h2').textContent, facts()['เบอร์'], dialog().includes('บันทึกแล้ว')]).toEqual(['คนใหม่สมมติ', 'ไม่ทราบ', true])
  expect(past()).toEqual(['2 ม.ค. 2570 10:00 · สมมติ สอง', 'ชื่อ: “ลูกค้าสมมติ ก” แก้เป็น “คนใหม่สมมติ”', 'เบอร์: 0000000001 แก้เป็น ไม่ทราบ'])
  await push('แก้ชื่อหรือเบอร์')
  await choose(field('เบอร์'), '0000000007')
  await push('บันทึก')
  expect(past()).toEqual(['2 ม.ค. 2570 10:00 · สมมติ สอง', 'เบอร์: ไม่ทราบ แก้เป็น 0000000007', '2 ม.ค. 2570 10:00 · สมมติ สอง', 'ชื่อ: “ลูกค้าสมมติ ก” แก้เป็น “คนใหม่สมมติ”', 'เบอร์: 0000000001 แก้เป็น ไม่ทราบ'])
  await push('ปิด')
  expect(rows()[0]).toEqual(['คนใหม่สมมติ', 'ลงท้าย 0007'])
})

test('CUS-01/S21 a phone of another file warns, and the next press saves it', async () => {
  files.push(made(3, 'ลูกค้าสมมติ ค', '0000000003'))
  await edit()
  const searches = () => asked.filter(({ path }) => path === '/api/customers/search').length
  const before = searches()
  await choose(field('ชื่อ'), 'คนใหม่สมมติ')
  await choose(field('เบอร์'), '000-000-0001')
  await push('บันทึก')
  // The list behind the file is asked again. Nothing asked about a phone that is the same.
  expect([changes().length, asked.slice(-3).some(({ body }) => body?.q === '000-000-0001'), searches() - before]).toEqual([1, false, 1])
  await push('แก้ชื่อหรือเบอร์')
  if (files[0]) files[0].phone = '0000000005' // somebody else just saved the same, so this file has the phone itself
  await choose(field('เบอร์'), '0000000005')
  await push('บันทึก')
  expect(changes()).toHaveLength(2)

  await push('แก้ชื่อหรือเบอร์')
  await choose(field('เบอร์'), '0000000003')
  replies['/api/customers/search'] = ['no answer']
  await push('บันทึก')
  expect(text()).toContain('ยังไม่ได้บันทึก เพราะตรวจเบอร์ซ้ำไม่ได้')
  await push('บันทึก')
  expect(text()).toContain('มีแฟ้มอื่นที่ใช้เบอร์นี้แล้ว 1 ราย“ลูกค้าสมมติ ค”')
  expect(changes()).toHaveLength(2)
  await choose(field('เบอร์'), '0000000004')
  expect(text()).not.toContain('มีแฟ้มอื่นที่ใช้เบอร์นี้แล้ว')
  await choose(field('เบอร์'), '0000000003')
  await push('บันทึก')
  await read()
  await push('บันทึกทั้งที่เบอร์ซ้ำ')
  expect(changes().at(-1)).toMatchObject({ phone: '0000000003' })
  expect(facts()['เบอร์']).toBe('0000000003')
})

test('CUS-01/S22 who saves after somebody else is told, and loses nothing', async () => {
  await edit()
  await choose(field('ชื่อ'), 'คนหลังสมมติ')
  meanwhile = () => { if (files[0]) save(files[0], 'คนแรกสมมติ', '0000000008') }
  await push('บันทึก')
  expect(text()).toContain('มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก')
  expect(text()).toContain('ชื่อ: ตอนนี้เป็น “คนแรกสมมติ” แต่คุณพิมพ์ “คนหลังสมมติ”')
  // What nobody typed here is what the server has now.
  expect([field('ชื่อ').value, field('เบอร์').value, files[0]?.name]).toEqual(['คนหลังสมมติ', '0000000008', 'คนแรกสมมติ'])
  replies[`/api/customers/${files[0]?.key}/change`] = [{ after: 'no answer' }]
  await read()
  await push('บันทึก')
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  await push('โหลดค่าตอนนี้')
  expect(text()).toContain('ค่าตอนนี้ตรงกับที่คุณพิมพ์แล้ว ไม่ต้องบันทึกอีก')
  await push('ไม่บันทึก')
  expect([find('[role=dialog] h2').textContent, files[0]?.changes.length]).toEqual(['คนหลังสมมติ', 2])
})

const opens = () => asked.filter(({ path }) => path === `/api/customers/${files[0]?.key}`).length
test('CUS-01/S22 who leaves without knowing sees what is there now, and who sent nothing opens nothing', async () => {
  await edit()
  await choose(field('เบอร์'), '0000000009')
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  expect(opens()).toBe(1)
  for (const [phone, isLost] of [['0000000009', false], ['0000000008', true]] as const) {
    await push('แก้ชื่อหรือเบอร์')
    await choose(field('เบอร์'), phone)
    replies[`/api/customers/${files[0]?.key}/change`] = [{ after: 'no answer' }]
    await push('บันทึก')
    if (isLost) replies[`/api/customers/${files[0]?.key}`] = ['no answer']
    hold()
    await push('ไม่บันทึก')
    await push('ทิ้งที่พิมพ์ไว้')
    expect(dialog()).toContain('ที่เห็นอาจเป็นค่าเก่า')
    go()
    await settle()
    expect([dialog().includes('อาจเป็นค่าเก่า'), dialog().includes('นี่คือค่าตอนนี้')]).toEqual([isLost, !isLost])
    if (isLost) await push('ลองใหม่')
    expect([facts()['เบอร์'], rows()[0]?.[1]]).toEqual([phone, `ลงท้าย ${phone.slice(-4)}`])
  }
})

test('CUS-01/S22 who leaves after a refusal, when what is there now did not load, sees it then', async () => {
  await edit()
  await choose(field('เบอร์'), '0000000009')
  meanwhile = () => { if (files[0]) save(files[0], 'คนแรกสมมติ', '0000000008') }
  replies[`/api/customers/${files[0]?.key}`] = ['no answer']
  await push('บันทึก')
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  expect([find('[role=dialog] h2').textContent, facts()['เบอร์'], dialog().includes('นี่คือค่าตอนนี้')]).toEqual(['คนแรกสมมติ', '0000000008', true])
})

test('CUS-01/S22 a phone that the server sent is compared as it is', async () => {
  files = [made(1, 'ลูกค้าสมมติ ก', '685000000')]
  await edit()
  await choose(field('เบอร์'), '0685000000')
  meanwhile = () => { if (files[0]) save(files[0], 'คนแรกสมมติ', '685000000') }
  await push('บันทึก')
  expect([field('ชื่อ').value, field('เบอร์').value]).toEqual(['คนแรกสมมติ', '0685000000'])
})

test('CUS-01/S23 a phone of another country that nobody changed is sent as it is there, and asks nothing', async () => {
  files = [made(1, 'ลูกค้าสมมติ ก', '685000000')]
  await edit()
  await choose(field('ชื่อ'), 'คนใหม่สมมติ')
  const before = asked.length
  await push('บันทึก')
  expect(asked[before]).toMatchObject({ path: `/api/customers/${files[0]?.key}/change`, body: { name: 'คนใหม่สมมติ', phone: '685000000' } })
})

test('CUS-01/S24 a phone that lacks some digits is not called not found', async () => {
  const notYet = 'เบอร์ยังไม่ครบ พิมพ์ให้ครบ หรือใช้แค่ 4 ตัวท้าย'
  files.push(made(3, 'ลูกค้าสมมติ ค', '0800000000'))
  await open()
  expect(main()).toContain('เบอร์ให้ครบ หรือ 4 ตัวท้ายของเบอร์')
  for (const q of ['00000', '080-0000']) {
    await search(q)
    expect([main().includes(notYet), main().includes('ไม่พบ')]).toEqual([true, false])
  }
  expect(asked).toEqual([])
  await search('080000000') // one less, and a phone at a place may be as long
  expect([asked.length, main().includes(notYet), main().includes('ไม่พบ')]).toEqual([1, true, false])
  for (const q of ['0800000000', '0000']) {
    await search(q)
    expect([rows().at(-1)?.[0], main().includes(notYet)]).toEqual(['ลูกค้าสมมติ ค', false])
  }
  await search('0000000009')
  expect(main()).toContain('ไม่พบในแฟ้มลูกค้าของร้าน')
})

test('CUS-01/S24 what is no phone is told at its field, and nobody searches for it', async () => {
  const notPhone: Reply = { status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'phone', message: 'ใส่เบอร์เป็นตัวเลข' }] } }
  await edit()
  const before = asked.length
  for (const [path, button] of [[`/api/customers/${files[0]?.key}/change`, 'บันทึก'], ['/api/customers', 'เพิ่มลูกค้า']] as const) {
    for (const typed of ['0000000001 0000000002', 'ลูกค้าสมมติ ข']) {
      await choose(field('เบอร์'), typed)
      replies[path] = [notPhone]
      await push(button)
      expect([asked.at(-1)?.path, field('เบอร์').getAttribute('aria-invalid'), text().includes('ใส่เบอร์เป็นตัวเลข')]).toEqual([path, 'true', true])
    }
    if (button === 'เพิ่มลูกค้า') break
    await push('ไม่บันทึก')
    await push('ทิ้งที่พิมพ์ไว้')
    await push('ปิด')
    await fill('ลูกค้าสมมติ ค', '')
  }
  expect(asked.slice(before).filter(({ path }) => path.endsWith('/search'))).toEqual([])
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

test.each(['saved', 'changed', 'no answer'])('CUS-01/S27 %s comes after another person took over, and opens no file for them', async (what) => {
  await edit()
  await choose(field('ชื่อ'), 'คนใหม่สมมติ')
  if (what === 'changed') meanwhile = () => { if (files[0]) save(files[0], 'คนแรกสมมติ') }
  if (what === 'no answer') replies[`/api/customers/${files[0]?.key}/change`] = ['no answer']
  hold()
  await push('บันทึก')
  who = 2
  await act(async () => { dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  go()
  await settle()
  expect([dialog(), changes().length, opens()]).toEqual(['', 1, 1])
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

test('CUS-01/S25 CUS-01/S26 CUS-01/S27 a change waits for a reader, for who types, and for the same person', async () => {
  files.push(made(3, 'ลูกค้าสมมติ ค', '0000000003'))
  const change = `/api/customers/${files[0]?.key}/change`
  await edit()
  const phone = field('เบอร์')
  await choose(phone, '0000000003')
  await push('บันทึก')
  await push('บันทึกทั้งที่เบอร์ซ้ำ') // the second of two quick presses
  expect(changes()).toEqual([])
  await read()
  // Without an answer, what is said stays when the phone is typed again: it has the button to go on.
  replies[change] = ['no answer']
  await push('บันทึกทั้งที่เบอร์ซ้ำ')
  phone.focus()
  await choose(phone, '0000000009')
  expect([document.activeElement === phone, text().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง')]).toEqual([true, true])
  await push('โหลดค่าตอนนี้')
  await read()

  meanwhile = () => { if (files[0]) save(files[0], 'คนแรกสมมติ', '0000000008') }
  await push('บันทึก')
  await push('บันทึก') // the second again: it would write over what nobody read
  expect([changes().length, files[0]?.name]).toEqual([2, 'คนแรกสมมติ'])
  await read()

  replies[change] = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'name', message: 'ใส่ชื่อลูกค้า' }] } }]
  hold()
  phone.focus()
  await press('Enter')
  await press('7')
  go()
  await settle()
  expect([document.activeElement === phone, text().includes('ใส่ชื่อลูกค้า')]).toEqual([true, true])

  hold()
  await push('บันทึก')
  who = 2
  await act(async () => { dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  go()
  await settle()
  expect([dialog(), changes().length]).toEqual(['', 3])
})
