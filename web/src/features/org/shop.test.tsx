// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { LegalEntityDetails, Shop, ShopDetails } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { percentOf, rateOf } from './shop-form'
import { ShopForms } from './shop-page'

// The shop, the company and every number are made up.
const details: ShopDetails = { name: 'ร้านสมมติ', addressShort: '1 ถนนสมมติ', taxAddress: null, province: 'จังหวัดสมมติ', phone: '000', licenseNo: 'สมมติ 1', licenseHours: null, taxBranch: null }
const entity: LegalEntityDetails = { kind: 'company', name: 'บริษัทสมมติ', taxId: '0000000000001', vatRegistered: true, vatRate: 700 }

type Reply = { status: number; body?: unknown } | 'no answer'
let shop: { version: number; details: ShopDetails }
let legal: { version: number; details: LegalEntityDetails }
let more: Partial<Shop['printed']>
let otherShops: number
let has: 'both forms' | 'the form of the shop' | 'no form'
let replies: Record<string, Reply>
let sent: { path: string; body: any }[]
let hold: Promise<void> | undefined
const nothing = () => {}
const [toShop, toEntity] = ['/api/shop/change', '/api/legal-entity/change']
const refused = (status: number, code: string, message: string, fields?: { field: string; message: string }[]): Reply => ({ status, body: { code, message, fields } })
const stored = (): Shop => {
  const { taxId: _, kind: _kind, name: legalName, ...vat } = legal.details
  const { province: _province, licenseHours: _hours, ...printed } = shop.details
  const forms = { shop, otherShops, ...(has === 'both forms' && { legalEntity: legal }) }
  return { printed: { ...printed, legalName, ...vat, ...more }, ...(has !== 'no form' && { forms }) }
}

beforeEach(() => {
  shop = { version: 5, details }
  legal = { version: 8, details: entity }
  more = {}
  otherShops = 0
  has = 'both forms'
  replies = {}
  sent = []
  hold = undefined
  vi.stubGlobal('fetch', async (path: string, { method, body, signal }: RequestInit) => {
    if (method === 'POST') {
      sent.push({ path, body: JSON.parse(String(body)) })
      await Promise.race([hold, new Promise((_, stop) => signal?.addEventListener('abort', () => stop(signal.reason)))])
    }
    const reply = replies[path] ?? (method === 'GET' ? { status: 200, body: stored() } : { status: 204 })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
async function open() {
  await mount(<QueryClientProvider client={new QueryClient()}><ShopForms /></QueryClientProvider>)
  await settle()
}
const text = () => document.body.textContent
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.textContent)
async function push(name: string) {
  const button = [...document.querySelectorAll('button')].find((each) => each.textContent === name)
  if (!button) throw new Error(`no button ${name} in ${text()}`)
  await click(button)
  await settle()
}
const labels = () => [...document.querySelectorAll('label')].map((each) => each.textContent)
const field = (label: string) => {
  const found = [...document.querySelectorAll('label')].find((each) => each.textContent === label)
  if (!found) throw new Error(`no field ${label} in ${labels().join()}`)
  return find<HTMLInputElement>(`[id="${found.htmlFor}"]`)
}
/** What a person sees in the field. */
const seen = (label: string) => field(label).value || field(label).placeholder
const radio = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=radio]')].filter((each) => each.textContent === name)
const chosen = () => [...document.querySelectorAll('[role=radio][aria-checked=true]')].map((each) => each.textContent)
async function pick(name: string, at = 0) {
  await click(radio(name)[at]!)
  await settle()
}
const values = () => [...document.querySelectorAll('dd')].map((each) => each.textContent)
const [saveShop, saveEntity] = ['บันทึกข้อมูลร้าน', 'บันทึกข้อมูลผู้เสียภาษี']

test('SYS-01/S13 every value that is stored, and in words what nobody knows', async () => {
  await open()
  expect(['ชื่อร้าน', 'เบอร์โทร', 'ที่อยู่บนใบเสร็จและฉลาก', 'ที่อยู่บนเอกสารภาษี', 'จังหวัด', 'เลขใบอนุญาตขายยา', 'เวลาทำการตามใบอนุญาต', 'สาขาภาษี'].map(seen))
    .toEqual(['ร้านสมมติ', '000', '1 ถนนสมมติ', 'ไม่ทราบ', 'จังหวัดสมมติ', 'สมมติ 1', 'ไม่ทราบ', 'ไม่ทราบ'])
  expect(['ชื่อผู้เสียภาษี', 'เลขประจำตัวผู้เสียภาษี', 'อัตรา VAT (%)'].map(seen)).toEqual(['บริษัทสมมติ', '0000000000001', '7'])
  expect(chosen()).toEqual(['นิติบุคคล', 'จด VAT'])
})

test('SYS-01/S13 a new shop: nothing is known, and nothing is chosen for it', async () => {
  legal = { version: 1, details: { kind: null, name: 'สมมติ', taxId: null, vatRegistered: null, vatRate: null } }
  await open()
  expect(seen('เลขประจำตัวผู้เสียภาษี')).toBe('ไม่ทราบ')
  expect(chosen()).toEqual(['ไม่ทราบ', 'ไม่ทราบ'])
})

test.each<[string, Reply, string]>([
  ['refuses', refused(503, 'busy', 'ฐานข้อมูลไม่ว่าง'), 'ฐานข้อมูลไม่ว่าง'],
  ['does not answer', 'no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
  ['is behind a proxy that says nothing', { status: 502 }, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
])('SYS-01/S13 a server that %s: the reason, and no empty form', async (_, reply, reason) => {
  replies['/api/shop'] = reply
  await open()
  expect(find('[role=status]').textContent).toContain(reason)
  expect(document.querySelector('form')).toBeNull()
  replies = {}
  await push('ลองใหม่')
  expect(seen('ชื่อร้าน')).toBe('ร้านสมมติ')
  expect(text()).not.toContain(reason)
})

test('SYS-01/S14 saves once, all fields with the version, and an emptied field as not known', async () => {
  await open()
  await choose(field('ชื่อผู้เสียภาษี'), 'บริษัทสมมติ พิมพ์ค้าง')
  await choose(field('เบอร์โทร'), '')
  await choose(field('จังหวัด'), '  ')
  await choose(field('สาขาภาษี'), ' สำนักงานใหญ่ ')
  field('สาขาภาษี').focus()
  await scan()
  expect(sent).toEqual([])
  let answer = nothing
  hold = new Promise((done) => { answer = done })
  await choose(field('สาขาภาษี'), ' สำนักงานใหญ่ ')
  await press('Enter')
  await press('Enter')
  await push(saveShop)
  shop = { version: 6, details: { ...details, phone: null, province: null, taxBranch: 'สำนักงานใหญ่ (อย่างที่เก็บ)' } }
  await act(async () => answer())
  await settle()
  expect(sent).toEqual([{ path: toShop, body: { version: 5, details: { ...details, phone: null, province: null, taxBranch: 'สำนักงานใหญ่' } } }])
  expect(text()).toContain('บันทึกแล้ว')
  expect(['เบอร์โทร', 'สาขาภาษี', 'ชื่อผู้เสียภาษี'].map(seen)).toEqual(['ไม่ทราบ', 'สำนักงานใหญ่ (อย่างที่เก็บ)', 'บริษัทสมมติ พิมพ์ค้าง'])
  await push(saveShop)
  expect(sent.at(-1)?.body.version).toBe(6)
})

test('SYS-01/S15 percent and the whole number of the server, both ways and exactly', () => {
  expect([700, 725, 750, 1000, 57, 1, 10000].map(percentOf)).toEqual(['7', '7.25', '7.5', '10', '0.57', '0.01', '100'])
  // With floating point 0.57, 1.15 and 8.2 times 100 are not whole.
  expect(['7', '7.25', '7.5', '0.57', '1.15', '8.2', ' 7 % ', '๗.๕', '0', ''].map(rateOf)).toEqual([700, 725, 750, 57, 115, 820, 700, 750, 0, null])
  expect(['7.255', 'abc', '-7', '7,5', '%', '1e2', '.5'].map(rateOf)).toEqual(Array(7).fill(undefined))
})

test('SYS-01/S15 what is not a percentage is not sent, and without VAT there is no rate', async () => {
  await open()
  await choose(field('อัตรา VAT (%)'), 'เจ็ด')
  await push(saveEntity)
  expect(sent).toEqual([])
  expect(described(field('อัตรา VAT (%)'))[0]).toContain('ทศนิยมไม่เกิน 2 ตำแหน่ง')
  expect(document.activeElement).toBe(field('อัตรา VAT (%)'))
  await choose(field('อัตรา VAT (%)'), '6.5')
  await push(saveEntity)
  await choose(field('อัตรา VAT (%)'), '')
  await push(saveEntity)
  await pick('ไม่จด VAT')
  expect(labels()).not.toContain('อัตรา VAT (%)')
  await push(saveEntity)
  await pick('ไม่ทราบ', 0)
  await pick('ไม่ทราบ', 1)
  await push(saveEntity)
  expect(sent.map(({ path, body }) => [path, body.version, body.details.kind, body.details.vatRegistered, body.details.vatRate])).toEqual([
    [toEntity, 8, 'company', true, 650],
    [toEntity, 8, 'company', true, null],
    [toEntity, 8, 'company', false, null],
    [toEntity, 8, null, null, null],
  ])
})

test('SYS-01/S16 other shops share the legal entity: said before saving', async () => {
  otherShops = 2
  await open()
  expect(text()).toContain('อีก 2 สาขาใช้ข้อมูลนี้ร่วมกัน')
  expect(buttons()).toEqual([saveShop, 'บันทึกทั้ง 3 สาขา'])
})

test('SYS-01/S16 who may not change the legal entity sees what the server gives, and why', async () => {
  otherShops = 2
  has = 'the form of the shop'
  legal.details = { ...entity, vatRegistered: false, vatRate: null }
  await open()
  expect(values()).toEqual(['บริษัทสมมติ', 'เห็นได้เฉพาะคนที่แก้ข้อมูลนี้ได้', 'ไม่จด VAT'])
  expect(text()).toContain('ใช้ร่วมกับอีก 2 สาขา แก้ได้เฉพาะคนที่เป็นเจ้าของทุกสาขา')
  expect(buttons()).toEqual([saveShop])
  legal.details = { ...entity, vatRate: null }
  await push(saveShop) // loads again
  expect(values()).toEqual(['บริษัทสมมติ', 'ไม่ทราบ', 'จด VAT', 'ไม่ทราบ'])
  more = { taxId: '0000000000001', vatRate: 700 }
  await push(saveShop)
  expect(values()).toEqual(['บริษัทสมมติ', '0000000000001', 'จด VAT', '7%'])
})

test('SYS-01/S17 a refusal stands beside what is wrong, and nothing that was typed is lost', async () => {
  await open()
  await choose(field('ชื่อผู้เสียภาษี'), '')
  await choose(field('เลขประจำตัวผู้เสียภาษี'), '12')
  replies[toEntity] = refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', [{ field: 'details.taxId', message: 'ใส่ 13 หลัก' }, { field: 'details.other', message: 'ผิดที่อื่น' }])
  await push(saveEntity)
  expect(described(field('เลขประจำตัวผู้เสียภาษี'))[0]).toBe('ใส่ 13 หลัก')
  expect(document.activeElement).toBe(field('เลขประจำตัวผู้เสียภาษี'))
  expect(find('[role=alert]').textContent).toContain('ผิดที่อื่น')
  expect(find('[role=alert]').textContent).not.toContain('13 หลัก')
  expect(['ชื่อผู้เสียภาษี', 'เลขประจำตัวผู้เสียภาษี'].map((each) => field(each).value)).toEqual(['', '12'])
})

const rows = () => [...find('[role=alert]').querySelectorAll('li')].map((each) => each.textContent)
/** Both changed the phone, the other one the province too, and this person the name. */
async function twoPeople() {
  await open()
  await choose(field('เบอร์โทร'), '111')
  await choose(field('ชื่อร้าน'), 'ร้านสมมติ ใหม่')
  shop = { version: 6, details: { ...details, phone: '222', province: null } }
  replies[toShop] = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
}

test('SYS-01/S18 somebody else was first: both values are there, and this person decides', async () => {
  await twoPeople()
  await push(saveShop)
  expect(find('[role=alert]').textContent).toContain('มีคนแก้ข้อมูลนี้ไปก่อน')
  expect(rows()).toEqual(['ชื่อร้าน ตอนนี้: ร้านสมมติ · ที่คุณพิมพ์: ร้านสมมติ ใหม่', 'เบอร์โทร ตอนนี้: 222 · ที่คุณพิมพ์: 111', 'จังหวัด ตอนนี้: ไม่ทราบ'])
  expect(['เบอร์โทร', 'ชื่อร้าน'].map(seen)).toEqual(['111', 'ร้านสมมติ ใหม่'])
  field('เบอร์โทร').focus()
  await press('Enter')
  await push(saveShop)
  expect(sent).toHaveLength(1)
  replies = {}
  await push('เก็บที่พิมพ์ไว้')
  expect(sent).toHaveLength(1)
  expect(['เบอร์โทร', 'ชื่อร้าน', 'จังหวัด'].map(seen)).toEqual(['111', 'ร้านสมมติ ใหม่', 'ไม่ทราบ'])
  await push(saveShop)
  expect(sent[1]?.body).toEqual({ version: 6, details: { ...details, name: 'ร้านสมมติ ใหม่', phone: '111', province: null } })
})

test('SYS-01/S18 what was typed is kept also when it is the old value again', async () => {
  await open()
  await choose(field('เบอร์โทร'), '111')
  replies[toShop] = 'no answer'
  await push(saveShop)
  // That was saved, and only the answer was lost.
  shop = { version: 6, details: { ...details, phone: '111' } }
  replies[toShop] = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
  await choose(field('เบอร์โทร'), '000')
  await push(saveShop)
  expect(rows()).toEqual(['เบอร์โทร ตอนนี้: 111 · ที่คุณพิมพ์: 000'])
  await push('เก็บที่พิมพ์ไว้')
  expect(seen('เบอร์โทร')).toBe('000')
  // Somebody else is first once more.
  shop = { version: 7, details: { ...details, phone: '333' } }
  await push(saveShop)
  await push('เก็บที่พิมพ์ไว้')
  replies = {}
  await push(saveShop)
  expect(sent.at(-1)?.body).toEqual({ version: 7, details })
})

test('SYS-01/S18 a rate that was typed is dropped, and said so, when somebody else turned VAT off', async () => {
  await open()
  await choose(field('อัตรา VAT (%)'), '10')
  legal = { version: 9, details: { ...entity, vatRegistered: false, vatRate: null } }
  replies[toEntity] = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
  await push(saveEntity)
  expect(rows()).toEqual(['VAT ตอนนี้: ไม่จด VAT', 'อัตรา VAT (%) ตอนนี้: ไม่มี · ที่คุณพิมพ์: 10% จะไม่ถูกใช้ เพราะไม่ได้ตั้งว่าจด VAT'])
  replies = {}
  await push('เก็บที่พิมพ์ไว้')
  await push(saveEntity)
  expect(sent.at(-1)?.body).toEqual(legal)
})

test('SYS-01/S18 newer values that load while somebody types do not become the version that they saw', async () => {
  await open()
  await choose(field('เบอร์โทร'), '111')
  shop = { version: 6, details: { ...details, phone: '222' } }
  await push(saveEntity) // loads again
  await choose(field('เบอร์โทร'), '1112')
  await push(saveShop)
  expect(sent.at(-1)?.body).toEqual({ version: 5, details: { ...details, phone: '1112' } })
})

test('SYS-01/S18 the present values can be taken, also when they load only later', async () => {
  await twoPeople()
  replies['/api/shop'] = 'no answer'
  await push(saveShop)
  expect(find('[role=alert]').textContent).toContain('โหลดค่าตอนนี้มาเทียบไม่ได้')
  expect(buttons()).not.toContain('เก็บที่พิมพ์ไว้')
  replies = {}
  await push('โหลดค่าตอนนี้')
  expect(['เบอร์โทร', 'ชื่อร้าน'].map(seen)).toEqual(['111', 'ร้านสมมติ ใหม่'])
  await push('ใช้ค่าตอนนี้ ทิ้งที่พิมพ์ไว้')
  expect(['เบอร์โทร', 'ชื่อร้าน', 'จังหวัด'].map(seen)).toEqual(['222', 'ร้านสมมติ', 'ไม่ทราบ'])
  expect(sent).toHaveLength(1)
})

test('SYS-01/S19 without an answer nobody says that it was not saved, and the same is sent again', async () => {
  await open()
  await choose(field('เบอร์โทร'), '111')
  replies[toShop] = 'no answer'
  await push(saveShop)
  expect(find('[role=alert]').textContent).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  expect(seen('เบอร์โทร')).toBe('111')
  // It was saved. Saving the other form loads that.
  shop = { version: 6, details: { ...details, phone: '111' } }
  replies = {}
  await push(saveEntity)
  await push(saveShop)
  const mine = sent.filter(({ path }) => path === toShop).map(({ body }) => body)
  expect(mine).toHaveLength(2)
  expect(mine[1]).toEqual(mine[0])
  expect(mine[1].version).toBe(5)
  expect(document.querySelector('[role=alert]')).toBeNull()
})

test('SYS-01/S19 a server that never answers is given up on, and the form can be used again', async () => {
  await open()
  const limit = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
  hold = new Promise(nothing)
  await choose(field('เบอร์โทร'), '111')
  await push(saveShop)
  expect(text()).toContain('กำลังบันทึก…')
  await act(async () => limit.abort())
  await settle()
  timeout.mockRestore()
  expect(find('[role=alert]').textContent).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  hold = undefined
  await push(saveShop)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0])
})

test('SYS-01/S19 an answer that nobody thought of does not lock the form', async () => {
  await open()
  replies[toShop] = { status: 422, body: { code: 'invalid', message: 'ผิด', fields: 5 } }
  await push(saveShop)
  expect(find('[role=alert]').textContent).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  replies = {}
  await push(saveShop)
  expect(sent).toHaveLength(2)
  expect(text()).toContain('บันทึกแล้ว')
})

test('SYS-01/S19 saved, but the new values do not load: both are said', async () => {
  await open()
  await choose(field('เบอร์โทร'), '111')
  replies['/api/shop'] = 'no answer'
  await push(saveShop)
  expect(text()).toContain('บันทึกแล้ว')
  expect(text()).toContain('ที่เห็นอาจเป็นค่าเก่า')
  expect(seen('เบอร์โทร')).toBe('111')
  shop = { version: 6, details: { ...details, phone: '111 อย่างที่เก็บ' } }
  replies = {}
  await push('ลองใหม่')
  expect(seen('เบอร์โทร')).toBe('111 อย่างที่เก็บ')
  await push(saveShop)
  expect(sent.at(-1)?.body.version).toBe(6)
})

test('SYS-01/S19 the save before this one may be what changed it: nobody else is blamed', async () => {
  await open()
  await choose(field('เบอร์โทร'), '111')
  replies[toShop] = 'no answer'
  await push(saveShop)
  await choose(field('เบอร์โทร'), '222')
  shop = { version: 6, details: { ...details, phone: '111' } }
  replies[toShop] = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
  await push(saveShop)
  expect(find('[role=alert]').textContent).toContain('อาจเป็นครั้งก่อนที่บันทึกจากหน้านี้เอง')
  expect(find('[role=alert]').textContent).not.toContain('มีคนแก้')
})

test.each([['shop', saveShop], ['taxpayer', saveEntity]])('SYS-01/S20 the right is taken away while the page is open, and the %s is saved: no forms, and the reason', async (_, button) => {
  await open()
  has = 'no form'
  replies[toShop] = replies[toEntity] = refused(403, 'forbidden', 'ไม่มีสิทธิ์')
  await push(button)
  expect(document.querySelector('form')).toBeNull()
  expect(find('[role=alert]').textContent).toContain('ไม่มีสิทธิ์จัดการร้านแล้ว')
  expect(sent).toHaveLength(1)
})

test('SYS-01/S20 a new shop of somebody else: the legal entity can only be read', async () => {
  await open()
  otherShops = 1
  has = 'the form of the shop'
  replies[toEntity] = refused(403, 'other_shops', 'แก้ได้เฉพาะคนที่เป็นเจ้าของทุกสาขา')
  await push(saveEntity)
  expect(buttons()).toEqual([saveShop])
  expect(text()).toContain('ใช้ร่วมกับอีก 1 สาขา แก้ได้เฉพาะคนที่เป็นเจ้าของทุกสาขา')
})

const titles = () => [...document.querySelectorAll('h2')].map((each) => each.textContent)
test('SYS-01/S22 a single shop does not hear of the legal entity, except as a kind of taxpayer', async () => {
  await open()
  expect(titles()).toEqual(['ข้อมูลร้าน', 'ผู้เสียภาษีและ VAT'])
  expect(buttons()).toEqual([saveShop, saveEntity])
  expect(text()?.match(/นิติบุคคล/g)).toHaveLength(1)
  otherShops = 1
  await push(saveShop) // loads again
  expect(titles()).toEqual(['ข้อมูลร้าน', 'นิติบุคคลและภาษี'])
})
