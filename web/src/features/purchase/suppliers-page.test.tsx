// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { LicenseStatus, Supplier, SupplierDetails, SupplierLicense } from '@/api/api.gen.schemas'
import { choose, click, find, mount } from '@/ui/testing'
import { SuppliersPage } from './suppliers-page'

// Every supplier here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
type Body = { version?: number; details?: SupplierDetails; creditDays?: number | null; licenseNo?: string; expiresOn?: string | null } & Partial<SupplierDetails>
let suppliers: Supplier[]
/** Instead of what the server would say to this path, once each. after: the server does it all the same. */
let replies: Record<string, (Reply | { after: Reply })[]>
let asked: string[]
let sent: { path: string; body: Body }[]
/** What another device does just before the server answers something that was sent. */
let meanwhile: (() => void) | undefined
let hold: Promise<void> | undefined
let pageSize: number

const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const none: SupplierDetails = { name: '', taxId: null, phone: null, contact: null, address: null, fdaPartnerType: null, fdaPartnerCode: null }
const licence = (id: number, expiresOn: string | null, rest: Partial<SupplierLicense> = {}): SupplierLicense => ({ id, licenseNo: `MADE-UP ${id}`, expiresOn, isExpired: !!expiresOn && expiresOn < '2026-12-27', isRetired: false, ...rest })
const made = (id: number, rest: Partial<Supplier> = {}, details: Partial<SupplierDetails> = {}): Supplier =>
  ({ id, version: 1, creditDays: null, isRetired: false, licenses: [], ...rest, licenseStatus: rest.licenseStatus ?? statusOf(rest.licenses ?? []), details: { ...none, name: `สมมติ ${id}`, ...details } })
function statusOf(licenses: SupplierLicense[]): LicenseStatus {
  const inUse = licenses.filter(({ isRetired }) => !isRetired)
  if (inUse.length === 0) return 'missing'
  if (inUse.some(({ expiresOn, isExpired }) => expiresOn && !isExpired)) return 'valid'
  return inUse.some(({ expiresOn }) => !expiresOn) ? 'expiry_unknown' : 'expired'
}
const inList = ({ id, details: { name, phone }, creditDays, isRetired, licenseStatus }: Supplier) => ({ id, name, phone, creditDays, isRetired, licenseStatus })
const changed = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง')

function answer(url: URL, body?: Body): Reply {
  const [, id, what, license] = /^\/api\/suppliers\/(\d+)\/?([\w-]*)\/?(\d*)/.exec(url.pathname) ?? []
  const one = suppliers.find((each) => `${each.id}` === id)
  if (!one && body) {
    const there = suppliers.find(({ details: { name } }) => name === body.name)
    if (!there) suppliers.push(made(suppliers.length + 1, {}, body))
    return { status: 200, body: { id: there?.id ?? suppliers.length, isNew: !there, isRetired: !!there?.isRetired } }
  }
  if (!one) {
    const [q, filter, after] = [url.searchParams.get('q') ?? '', url.searchParams.get('license'), Number(url.searchParams.get('page') ?? 0)]
    const statuses = filter === 'expired' ? ['expired'] : ['missing', 'expiry_unknown']
    const rest = suppliers.filter((each) => each.id > after && each.details.name.includes(q) && each.isRetired === (url.searchParams.get('retired') === 'true') && (!filter || statuses.includes(each.licenseStatus)))
    return { status: 200, body: { suppliers: rest.slice(0, pageSize).map(inList), ...(rest.length > pageSize && { next: `${rest[pageSize - 1]?.id}` }) } }
  }
  if (!body) return { status: 200, body: one }
  if ((what === 'change' || what === 'credit-days') && body.version !== one.version) return changed
  if (what === 'change' && body.details) one.details = body.details
  if (what === 'credit-days') one.creditDays = body.creditDays ?? null
  if (what === 'licenses' && !license) one.licenses = [...one.licenses, licence(9, body.expiresOn ?? null, { licenseNo: body.licenseNo })]
  if (license) one.licenses = one.licenses.map((each) => (`${each.id}` === license ? { ...each, isRetired: true } : each))
  else if (what === 'retire' || what === 'resume') one.isRetired = what === 'retire'
  one.licenseStatus = statusOf(one.licenses)
  one.version += 1
  return what === 'licenses' && !license ? { status: 200, body: { id: 9 } } : { status: 204 }
}

beforeEach(() => {
  suppliers = [made(1)]
  replies = {}
  asked = []
  sent = []
  meanwhile = undefined
  hold = undefined
  pageSize = 50
  vi.stubGlobal('fetch', async (path: string, { method, body, signal }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    const typed = method === 'POST' ? JSON.parse(body as string) as Body : undefined
    if (typed) { sent.push({ path, body: typed }); await hold; meanwhile?.(); meanwhile = undefined } else asked.push(path)
    const own = replies[`${method === 'POST' ? 'POST ' : ''}${url.pathname}`]?.shift()
    if (own && typeof own === 'object' && 'after' in own) answer(url, typed)
    const reply = own ? (typeof own === 'object' && 'after' in own ? own.after : own) : structuredClone(answer(url, typed))
    if (signal?.aborted) throw signal.reason
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
const afterPause = async () => { await settle(300); await settle() }
let address: string
function Address({ mayEdit, mayPay }: { mayEdit: boolean; mayPay: boolean }) {
  const [search, setSearch] = useState(address)
  return <SuppliersPage title="ผู้ขาย" mayEdit={mayEdit} mayPay={mayPay} search={search} onSearch={(next) => { address = next; setSearch(next) }} />
}
async function open({ mayEdit = true, mayPay = false, search = '' } = {}) {
  address = search
  await mount(<QueryClientProvider client={new QueryClient()}><Address mayEdit={mayEdit} mayPay={mayPay} /></QueryClientProvider>)
  await settle()
}
const dialogs = () => [...document.querySelectorAll('[role=dialog]')]
const text = () => document.body.textContent
const top = () => dialogs().at(-1)?.textContent ?? ''
const buttons = () => [...(dialogs().at(-1) ?? document).querySelectorAll('button')].map((each) => each.getAttribute('aria-label') ?? each.textContent)
function button(name: string) {
  const found = [...document.querySelectorAll('button')].findLast((each) => each.textContent === name || each.getAttribute('aria-label') === name)
  if (!found) throw new Error(`no button ${name} in ${buttons().join()}`)
  return found
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const rowButton = (name: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('tbody button')].find((each) => each.textContent === name)
  if (!found) throw new Error(`no row ${name}`)
  return found
}
const openRow = async (name = 'สมมติ 1') => { rowButton(name).focus(); await click(rowButton(name)); await settle() }
const rows = () => [...document.querySelectorAll('tbody tr')].map((each) => [...each.querySelectorAll('th, td')].map((cell) => cell.lastElementChild?.textContent ?? cell.textContent))
const names = () => [...document.querySelectorAll('tbody button')].map((each) => each.textContent)
const field = <E extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(label: string) => find<E>(`[id="${[...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))?.htmlFor}"]`)
const facts = () => Object.fromEntries([...document.querySelectorAll('[role=dialog] dt')].map((each) => [each.textContent, each.nextElementSibling?.textContent]))
const lists = () => asked.filter((path) => !/suppliers\/\d/.test(path)).map((path) => path.split('?')[1] ?? '')
const listed = (label: string) => [...document.querySelectorAll(`ul[aria-label="${label}"] li`)].map((each) => each.querySelector('div')?.textContent)
const [look, unsure] = ['โหลดค่าตอนนี้', 'ไม่ทราบว่าบันทึกแล้วหรือยัง']

test('BUY-03/S20 the list says what is known in words, and unknown is never good and never 0', async () => {
  suppliers = [
    made(1, { licenses: [licence(1, '2027-12-31')], creditDays: 30 }, { phone: '02-000-0000' }), made(2, { licenses: [licence(2, '2020-12-31')], creditDays: 0 }),
    made(3), made(4, { licenses: [licence(4, null)] }), made(5, { licenseStatus: 'something new' as LicenseStatus }),
  ]
  await open()
  const seen = rows().map((cells) => cells.join(' | '))
  expect(seen[0]).toMatch(/สมมติ 1.*ใช้ได้.*02-000-0000.*30 วัน/)
  expect(seen[1]).toMatch(/หมดอายุ.*ไม่ทราบ.*เงินสด/)
  expect(seen[2]).toMatch(/ไม่มีเลขใบอนุญาต.*ไม่ทราบ.*ไม่ทราบ/)
  expect(seen[3]).toContain('ไม่ทราบวันหมดอายุ')
  expect(seen[4]).toMatch(/สมมติ 5 \| ไม่ทราบ/)
  expect(seen[4]).not.toContain('ใช้ได้')
})

test('BUY-03/S21 searches by name after a pause, adds the next page, and keeps what was loaded when the next one fails', async () => {
  suppliers = [made(1), made(2), made(3)]
  pageSize = 2
  replies['/api/suppliers'] = [refused(503, 'busy', 'ไม่ว่าง')]
  await open()
  expect(text()).toContain('โหลดรายชื่อผู้ขายไม่ได้')
  expect(text()).not.toContain('ยังไม่มีผู้ขาย')
  await push('ลองใหม่')
  expect(names()).toEqual(['สมมติ 1', 'สมมติ 2'])
  replies['/api/suppliers'] = ['no answer']
  await push('ดูเพิ่ม')
  expect(text()).toContain('ที่เห็นอยู่ยังไม่ครบ')
  expect(names()).toHaveLength(2)
  await push('ลองใหม่')
  expect(names()).toEqual(['สมมติ 1', 'สมมติ 2', 'สมมติ 3'])
  expect(text()).toContain('ครบแล้ว')

  asked = []
  await choose(field('ค้นด้วย'), 'สม')
  await choose(field('ค้นด้วย'), 'สมมติ 3')
  await afterPause()
  expect(lists()).toEqual([`q=${encodeURIComponent('สมมติ 3').replaceAll('%20', '+')}`])
  expect(names()).toEqual(['สมมติ 3'])
  expect(address).toBe('')
  await choose(field('ค้นด้วย'), 'ไม่มีชื่อนี้')
  await afterPause()
  expect(text()).toContain('ไม่พบผู้ขายที่ตรงกับคำค้นหรือตัวกรอง')
})

test('BUY-03/S21 without a supplier it says to add one', async () => {
  suppliers = []
  await open()
  expect(text()).toContain('ยังไม่มีผู้ขาย')
  expect(text()).toContain('ใส่แค่ชื่อก็ได้')
})

test('BUY-03/S22 the filters stand in the address, and what it does not know does not count', async () => {
  suppliers = [made(1), made(2, { licenses: [licence(2, '2020-12-31')] }), made(3, { isRetired: true })]
  await open({ search: '?license=expired' })
  expect(names()).toEqual(['สมมติ 2'])
  await choose(field<HTMLSelectElement>('ใบอนุญาต'), 'incomplete')
  await settle()
  expect([address, names()]).toEqual(['?license=incomplete', ['สมมติ 1']])
  await click(find('label input'))
  await settle()
  expect(address).toBe('?license=incomplete&retired=true')
  expect(names()).toEqual(['สมมติ 3'])
  expect(rows()[0]?.join()).toContain('เลิกใช้แล้ว')
  await choose(field<HTMLSelectElement>('ใบอนุญาต'), '')
  await click(find('label input'))
  expect(address).toBe('')
})

test('BUY-03/S22 strange filters in the address ask for everything', async () => {
  await open({ search: '?license=good&retired=yes&q=x' })
  expect(lists()).toEqual([''])
})

test('BUY-03/S23 a name is enough, the rest is not known, and what is wrong stands at its field', async () => {
  await open()
  await push('เพิ่มผู้ขาย')
  await choose(field('ชื่อ'), 'สมมติ ใหม่')
  await choose(field('เลขผู้เสียภาษี'), '12')
  replies['POST /api/suppliers'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'taxId', message: 'ใส่เลข 13 หลัก' }] })]
  await push('เพิ่มผู้ขาย')
  expect(top()).toContain('ใส่เลข 13 หลัก')
  expect([field('ชื่อ').value, document.activeElement]).toEqual(['สมมติ ใหม่', field('เลขผู้เสียภาษี')])
  await choose(field('เลขผู้เสียภาษี'), '')
  await push('เพิ่มผู้ขาย')
  expect(sent.at(-1)?.body).toEqual({ ...none, name: 'สมมติ ใหม่' })
  expect(dialogs()).toHaveLength(1)
  expect(top()).toContain('เพิ่มผู้ขายแล้ว')
  expect(top()).not.toContain('มีผู้ขายชื่อนี้อยู่แล้ว')
  expect(facts()['ชื่อ']).toBe('สมมติ ใหม่')
  expect(names()).toContain('สมมติ ใหม่')
})

test('BUY-03/S24 a name that is there opens that one, says what was not saved, and uses a retired one again only when somebody says so', async () => {
  suppliers = [made(1, { isRetired: true }, { phone: '02-000-0000' })]
  await open()
  await push('เพิ่มผู้ขาย')
  await choose(field('ชื่อ'), 'สมมติ 1')
  await choose(field('โทร'), '02-111-1111')
  await push('เพิ่มผู้ขาย')
  expect(top()).toContain('มีผู้ขายชื่อนี้อยู่แล้ว')
  expect(top()).toContain('ไม่ได้บันทึก:โทร: 02-111-1111')
  expect(top()).toContain('ตัวนี้เลิกใช้แล้ว')
  expect(top()).not.toContain('เพิ่มผู้ขายแล้ว')
  expect(facts()['โทร']).toBe('02-000-0000')
  expect(sent.map(({ path }) => path)).toEqual(['/api/suppliers'])
  await push('กลับมาใช้')
  await push('กลับมาใช้ผู้ขายนี้')
  expect(sent.at(-1)?.path).toBe('/api/suppliers/1/resume')
  expect(top()).toContain('กลับมาใช้ผู้ขายแล้ว')
  expect(top()).not.toContain('ตัวนี้เลิกใช้แล้ว')
})

test('BUY-03/S25 the details write out what nobody knows, dates in the Thai year and old licences apart', async () => {
  suppliers = [made(1, { creditDays: null, licenses: [licence(1, '2027-12-31'), licence(2, null), licence(3, '2020-12-31', { isRetired: true })] })]
  await open()
  await openRow()
  const { ชื่อ: name, ...rest } = facts()
  expect(name).toBe('สมมติ 1')
  expect(Object.keys(rest)).toHaveLength(7)
  expect(new Set(Object.values(rest))).toEqual(new Set(['ไม่ทราบ']))
  expect(listed('ใบที่ใช้อยู่')).toEqual(['MADE-UP 1ใช้ได้ถึง 31 ธ.ค. 2570', 'MADE-UP 2ไม่ทราบวันหมดอายุ'])
  expect(listed('ใบที่เลิกใช้แล้ว')).toEqual(['MADE-UP 3หมดอายุแล้วเมื่อ 31 ธ.ค. 2563'])
  expect(top()).not.toMatch(/ซื้อทั้งหมด|ค้างจ่าย|บาท/)
})

test('BUY-03/S25 details that cannot be loaded are not said to be unknown', async () => {
  replies['/api/suppliers/1'] = ['no answer']
  await open()
  await openRow()
  expect(top()).toContain('โหลดรายละเอียดของผู้ขายไม่ได้')
  expect(top()).not.toContain('ไม่ทราบ')
  expect(buttons()).not.toContain('แก้ข้อมูล')
  await push(look)
  expect(facts()['โทร']).toBe('ไม่ทราบ')
})

test.each<[string, Partial<Supplier>, string | undefined]>([
  ['no licence', {}, 'ผู้ขายนี้ไม่มีเลขใบอนุญาต'], ['no day', { licenses: [licence(1, null)] }, 'ไม่ทราบวันหมดอายุใบอนุญาตของผู้ขายนี้'], ['expired', { licenses: [licence(1, '2020-12-31')] }, 'ใบอนุญาตของผู้ขายนี้หมดอายุแล้ว'],
  ['good', { licenses: [licence(1, '2027-12-31')] }, undefined], ['retired', { isRetired: true }, undefined],
])('BUY-03/S26 the warning for %s', async (_, rest, title) => {
  suppliers = [made(1, rest)]
  await open({ search: rest.isRetired ? '?retired=true' : '' })
  await openRow()
  if (!title) return expect(top()).not.toContain('ขึ้นงานค้าง')
  expect(top()).toContain(title)
  expect(top()).toContain('ไม่กั้นการรับยาจากผู้ขายนี้ แต่ขึ้นงานค้างจนกว่าจะ')
})

test('BUY-03/S27 somebody else saved first: what was typed stays, the rest is new, and only another press sends it', async () => {
  suppliers = [made(1, {}, { phone: '02-000-0000', contact: 'สมมติ ก' })]
  await open()
  await openRow()
  await push('แก้ข้อมูล')
  await choose(field('โทร'), '02-111-1111')
  meanwhile = () => { suppliers = [made(1, { version: 5 }, { phone: '02-222-2222', contact: 'สมมติ ข' })] }
  await push('บันทึกผู้ขาย')
  expect(top()).toContain('ครั้งนี้จึงยังไม่ได้บันทึก')
  expect(top()).toContain('โทร: ตอนนี้เป็น “02-222-2222” แต่คุณพิมพ์ “02-111-1111”')
  expect(top()).toContain('ผู้ติดต่อ: ตอนนี้เป็น “สมมติ ข”')
  expect([field('โทร').value, field('ผู้ติดต่อ').value]).toEqual(['02-111-1111', 'สมมติ ข'])
  expect(sent).toHaveLength(1)
  await push('บันทึกผู้ขาย')
  expect(sent[1]?.body).toEqual({ version: 5, details: { ...none, name: 'สมมติ 1', phone: '02-111-1111', contact: 'สมมติ ข' } })
  expect(dialogs()).toHaveLength(1)
  expect(top()).toContain('บันทึกผู้ขายแล้ว')
})

test('BUY-03/S27 the days to pay: nothing is sent again until what is there now was loaded', async () => {
  await open({ mayPay: true })
  await openRow()
  await push('แก้วันเครดิต')
  await choose(field('วันเครดิต'), '45')
  meanwhile = () => { suppliers = [made(1, { version: 5, creditDays: 7 })]; replies['/api/suppliers/1'] = ['no answer'] }
  await push('บันทึกวันเครดิต')
  expect(top()).toContain('โหลดค่าตอนนี้ไม่ได้')
  await push('บันทึกวันเครดิต')
  expect(sent).toHaveLength(1)
  await push(look)
  expect(top()).toContain('วันเครดิต: ตอนนี้เป็น “7” แต่คุณพิมพ์ “45”')
  await push('บันทึกวันเครดิต')
  expect(sent[1]?.body).toEqual({ version: 5, creditDays: 45 })
  expect(facts()['วันเครดิต']).toBe('45 วัน')
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['a failure of the server', refused(500, 'internal', 'ผิดพลาด')]])('BUY-03/S28 after %s nothing is said to be saved', async (_, reply) => {
  await open()
  await openRow()
  await push('แก้ข้อมูล')
  await choose(field('โทร'), '02-111-1111')
  replies['POST /api/suppliers/1/change'] = [reply, { after: reply }]
  await push('บันทึกผู้ขาย')
  expect(top()).toContain(unsure)
  expect(text()).not.toContain('บันทึกผู้ขายแล้ว')
  await push('บันทึกผู้ขาย')
  expect(sent).toHaveLength(1)
  await push(look)
  expect(top()).toContain('ยังไม่ตรงกับที่คุณพิมพ์')
  expect(field('โทร').value).toBe('02-111-1111')
  // This time the server did it, and only the answer was lost.
  await push('บันทึกผู้ขาย')
  await push(look)
  expect(top()).toContain('ไม่ต้องบันทึกอีก')
  await push('ไม่บันทึก')
  expect(facts()['โทร']).toBe('02-111-1111')
})

test.each<[string, string, string, string, string, Partial<Body>]>([
  ['the days to pay', 'แก้วันเครดิต', 'วันเครดิต', '30', '45', { creditDays: 30 }],
  ['the details', 'แก้ข้อมูล', 'โทร', '02-000-0000', '02-111-1111', { details: { ...none, name: 'สมมติ 1', phone: '02-000-0000' } }],
])('BUY-03/S35 %s: a field that is as before again after a lost answer is still what somebody typed', async (_, first, label, old, next, body) => {
  suppliers = [made(1, { creditDays: 30 }, { phone: '02-000-0000' })]
  await open({ mayPay: true })
  await openRow()
  await push(first)
  const confirm = buttons().at(-1) ?? ''
  await choose(field(label), next)
  replies['POST /api/suppliers/1/change'] = [{ after: 'no answer' }]
  replies['POST /api/suppliers/1/credit-days'] = [{ after: 'no answer' }]
  await push(confirm)
  await choose(field(label), old)
  await push(look)
  expect(field(label).value).toBe(old)
  expect(top()).toContain(`${label}: ตอนนี้เป็น “${next}” แต่คุณพิมพ์ “${old}”`)
  expect(top()).not.toContain('ไม่ต้องบันทึกอีก')
  await push(confirm)
  expect(sent[1]?.body).toEqual({ version: 2, ...body })
})

test.each<[string, string, string, string]>([['is there', '02-111-1111', '02-111-1111', '02-111-1111'], ['is not there, and is changed back', '02-111-1111', '02-000-0000', '02-000-0000'], ['is there in another way of writing', ' 02-111-1111 ', '02-111-1111', ' 02-111-1111 ']])('BUY-03/S37 after a look at what was sent and %s, a later change by somebody else is not overwritten', async (_, sentPhone, there, typed) => {
  suppliers = [made(1, {}, { phone: '02-000-0000' })]
  await open()
  await openRow()
  await push('แก้ข้อมูล')
  await choose(field('โทร'), sentPhone)
  replies['POST /api/suppliers/1/change'] = ['no answer']
  await push('บันทึกผู้ขาย')
  if (typed !== sentPhone) await choose(field('โทร'), typed)
  suppliers = [made(1, { version: 2 }, { phone: there })]
  await push(look)
  await choose(field('ผู้ติดต่อ'), 'สมมติ ก')
  meanwhile = () => { suppliers = [made(1, { version: 3 }, { phone: '02-222-2222' })] }
  await push('บันทึกผู้ขาย')
  expect([field('โทร').value, field('ผู้ติดต่อ').value]).toEqual(['02-222-2222', 'สมมติ ก'])
  expect(top()).toContain('โทร: ตอนนี้เป็น “02-222-2222”')
  await push('บันทึกผู้ขาย')
  expect(sent[2]?.body).toEqual({ version: 3, details: { ...none, name: 'สมมติ 1', phone: '02-222-2222', contact: 'สมมติ ก' } })
})

test.each<[string, string, string, string, string, Partial<Supplier>, Partial<SupplierDetails>]>([
  ['the days to pay', 'แก้วันเครดิต', 'วันเครดิต', '30', '60', { creditDays: 60 }, {}],
  ['the details', 'แก้ข้อมูล', 'โทร', '02-000-0000', '02-222-2222', {}, { phone: '02-222-2222' }],
])('BUY-03/S38 %s: a field that was changed back before anything was sent is what somebody else made of it', async (_, first, label, old, theirs, rest, details) => {
  suppliers = [made(1, { creditDays: 30 }, { phone: '02-000-0000' })]
  await open({ mayPay: true })
  await openRow()
  await push(first)
  await choose(field(label), '7')
  await choose(field(label), old)
  meanwhile = () => { suppliers = [made(1, { version: 5, creditDays: 30, ...rest }, { phone: '02-000-0000', ...details })] }
  await push(buttons().at(-1) ?? '')
  expect(field(label).value).toBe(theirs)
  expect(top()).toContain(`${label}: ตอนนี้เป็น “${theirs}”`)
  // Nothing that was typed is there.
  expect(top()).not.toContain('ไม่ต้องบันทึกอีก')
})

test('BUY-03/S36 a tax number typed with dashes is the one that the server has', async () => {
  const typed = '0-0000 00000-00-๐'
  await open()
  await openRow()
  await push('แก้ข้อมูล')
  await choose(field('เลขผู้เสียภาษี'), typed)
  replies['POST /api/suppliers/1/change'] = ['no answer']
  meanwhile = () => { suppliers = [made(1, { version: 2 }, { taxId: '0000000000000' })] }
  await push('บันทึกผู้ขาย')
  await push(look)
  expect(top()).toContain('ไม่ต้องบันทึกอีก')
  // Not so any more with the next letter.
  await choose(field('เลขผู้เสียภาษี'), '1')
  expect(top()).not.toContain('ไม่ต้องบันทึกอีก')
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  await push('ปิด')
  await push('เพิ่มผู้ขาย')
  await choose(field('ชื่อ'), 'สมมติ 1')
  await choose(field('เลขผู้เสียภาษี'), typed)
  await choose(field('โทร'), '-')
  await push('เพิ่มผู้ขาย')
  expect(top()).toContain('มีผู้ขายชื่อนี้อยู่แล้ว')
  expect(top()).not.toContain('ไม่ได้บันทึก:')
})

test('BUY-03/S28 adding, whose answer was lost, may be sent again and gives the same one', async () => {
  await open()
  await push('เพิ่มผู้ขาย')
  await choose(field('ชื่อ'), 'สมมติ ใหม่')
  replies['POST /api/suppliers'] = [{ after: 'no answer' }]
  await push('เพิ่มผู้ขาย')
  expect(top()).toContain(unsure)
  expect(field('ชื่อ').value).toBe('สมมติ ใหม่')
  await push('เพิ่มผู้ขาย')
  expect(top()).toContain('มีผู้ขายชื่อนี้อยู่แล้ว')
  expect(suppliers).toHaveLength(2)
})

test.each<[string, string, string, Partial<Supplier>, string]>([
  ['retire', 'เลิกใช้', 'เลิกใช้ผู้ขายนี้', {}, 'ไม่ทราบว่าเลิกใช้ผู้ขายแล้วหรือยัง'],
  ['resume', 'กลับมาใช้', 'กลับมาใช้ผู้ขายนี้', { isRetired: true }, 'ไม่ทราบว่ากลับมาใช้ผู้ขายแล้วหรือยัง'],
  ['licenses/1/retire', 'เลิกใช้ใบอนุญาต MADE-UP 1', 'เลิกใช้ใบนี้', { licenses: [licence(1, '2027-12-31')] }, 'ไม่ทราบว่าเลิกใช้ใบอนุญาตแล้วหรือยัง'],
])('BUY-03/S28 %s without an answer: nothing else until it was loaded', async (path, first, confirm, rest, said) => {
  suppliers = [made(1, rest)]
  await open({ search: rest.isRetired ? '?retired=true' : '' })
  await openRow()
  replies[`POST /api/suppliers/1/${path}`] = ['no answer']
  await push(first)
  await push(confirm)
  expect(top()).toContain(said)
  await push('แก้ข้อมูล')
  expect(dialogs()).toHaveLength(1)
  await push(look)
  expect(top()).toContain('ดูก่อนว่าครั้งก่อนสำเร็จหรือไม่')
  await push('แก้ข้อมูล')
  expect(dialogs()).toHaveLength(2)
})

test('BUY-03/S29 ui/S17 a licence is added, also without a day, and retired after a question', async () => {
  await open()
  await openRow()
  await push('เพิ่มใบอนุญาต')
  await choose(field('เลขใบอนุญาต'), 'MADE-UP 9')
  expect(top()).toContain('เว้นว่างถ้าไม่ทราบ')
  replies['POST /api/suppliers/1/licenses'] = [{ after: 'no answer' }]
  await push('เพิ่มใบอนุญาต')
  expect(sent[0]?.body).toEqual({ licenseNo: 'MADE-UP 9', expiresOn: null })
  await push(look)
  expect(top()).toContain('ไม่ต้องบันทึกอีก')
  await push('ไม่บันทึก')
  expect(listed('ใบที่ใช้อยู่')).toEqual(['MADE-UP 9ไม่ทราบวันหมดอายุ'])

  suppliers = [made(1)]
  await push('เพิ่มใบอนุญาต')
  await choose(field('เลขใบอนุญาต'), 'MADE-UP 10')
  await choose(field('วันหมดอายุ'), '2570-12-31')
  expect(top()).toContain('ปีในช่องนี้เป็น ค.ศ. เช่น 2027 คือ พ.ศ. 2570')
  expect(top()).not.toContain('3113')
  await choose(field('วันหมดอายุ'), '2027-12-31')
  expect(top()).toContain('ใช้ได้ถึงวันที่ 31 ธ.ค. 2570')
  await push('เพิ่มใบอนุญาต')
  expect(top()).toContain('เพิ่มใบอนุญาตแล้ว')
  expect(rows()[0]?.join()).toContain('ใช้ได้')
  await push('เลิกใช้ใบอนุญาต MADE-UP 10')
  expect(sent).toHaveLength(2)
  await push('เลิกใช้ใบนี้')
  expect(sent[2]?.path).toBe('/api/suppliers/1/licenses/9/retire')
  expect(listed('ใบที่เลิกใช้แล้ว')).toEqual(['MADE-UP 10ใช้ได้ถึง 31 ธ.ค. 2570'])
  expect(top()).toContain('ผู้ขายนี้ไม่มีเลขใบอนุญาต')
})

test.each<[string, number | null, string]>([['', null, 'ไม่ทราบ'], ['0', 0, 'เงินสด'], ['๓๐', 30, '30 วัน']])('BUY-03/S30 the days to pay typed as "%s"', async (typed, days, said) => {
  suppliers = [made(1, { creditDays: 7 })]
  await open({ mayPay: true })
  await openRow()
  await push('แก้วันเครดิต')
  await choose(field('วันเครดิต'), '1.5')
  await push('บันทึกวันเครดิต')
  expect(top()).toContain('ใส่จำนวนวันเป็นเลขเต็ม')
  expect(sent).toHaveLength(0)
  await choose(field('วันเครดิต'), typed)
  await push('บันทึกวันเครดิต')
  expect(sent[0]?.body).toEqual({ version: 1, creditDays: days })
  expect(facts()['วันเครดิต']).toBe(said)
})

test('BUY-03/S31 a retired supplier leaves the list with its data, and comes back', async () => {
  await open()
  await openRow()
  await push('เลิกใช้')
  expect(top()).toContain('ข้อมูลและใบอนุญาตยังอยู่')
  expect(sent).toHaveLength(0)
  await push('เลิกใช้ผู้ขายนี้')
  expect(top()).toContain('เลิกใช้ผู้ขายแล้ว')
  expect(names()).toEqual([])
  await push('กลับมาใช้')
  await push('กลับมาใช้ผู้ขายนี้')
  expect(names()).toEqual(['สมมติ 1'])
})

test.each<[boolean, boolean, string[]]>([[true, false, ['ปิด', 'เลิกใช้ใบอนุญาต MADE-UP 1', 'เพิ่มใบอนุญาต', 'เลิกใช้', 'แก้ข้อมูล', 'ปิด']], [false, true, ['ปิด', 'แก้วันเครดิต', 'ปิด']]])('BUY-03/S32 receives goods: %s, pays: %s', async (mayEdit, mayPay, expected) => {
  suppliers = [made(1, { licenses: [licence(1, '2027-12-31')] })]
  await open({ mayEdit, mayPay })
  expect(buttons().includes('เพิ่มผู้ขาย')).toBe(mayEdit)
  await openRow()
  expect(buttons()).toEqual(expected)
})

test('BUY-03/S33 asks before what was typed is thrown away, sends once, and gives the focus back', async () => {
  await open()
  await openRow()
  await push('แก้ข้อมูล')
  await choose(field('โทร'), '02-111-1111')
  await push('ไม่บันทึก')
  expect(top()).toContain('ออกแล้วที่พิมพ์ไว้จะหาย')
  await push('กลับไปแก้ต่อ')
  expect(field('โทร').value).toBe('02-111-1111')
  let release: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  await click(button('บันทึกผู้ขาย'))
  await click(button('บันทึกผู้ขาย'))
  release?.()
  await settle()
  expect(sent).toHaveLength(1)
  await push('แก้ข้อมูล')
  await push('ไม่บันทึก')
  expect(dialogs()).toHaveLength(1)
  await click(button('ปิด'))
  await settle()
  expect(dialogs()).toHaveLength(0)
  expect(document.activeElement).toBe(rowButton('สมมติ 1'))
})

test('BUY-03/S33 the form to add one asks only when somebody typed in it', async () => {
  await open()
  for (const wait of [afterPause, () => settle(0)]) {
    await choose(field('ค้นด้วยชื่อผู้ขาย'), wait === afterPause ? 'สมมติ ใหม่' : 'สมมติ อื่น')
    await wait()
    await push('เพิ่มผู้ขาย')
    expect(field('ชื่อ').value).toBe(wait === afterPause ? 'สมมติ ใหม่' : '')
    await afterPause()
    await push('ไม่บันทึก')
    expect(dialogs()).toHaveLength(0)
  }
  await push('เพิ่มผู้ขาย')
  await choose(field('โทร'), '02-111-1111')
  await push('ไม่บันทึก')
  expect(top()).toContain('ออกแล้วที่พิมพ์ไว้จะหาย')
})
