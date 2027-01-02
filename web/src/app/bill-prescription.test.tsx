// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillPrescription, PrescriptionField, PrescriptionFields, PrescriptionFill } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, scan, settled } from '@/ui/testing'
import { Program } from './program'

// The prescription in the page of a bill, in the whole program. The server is made up, as is everybody in it. A barcode is one of those for tests.
const none: PrescriptionFields = { patientName: null, patientYears: null, patientMonths: null, patientAddress: null, prescriberName: null, prescriberProfession: null, prescriberPlace: null, prescriptionNo: null, hasNoNumber: false }
const came: PrescriptionFields = { ...none, prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician', patientName: 'ผู้ป่วยสมมติ', patientYears: 40, prescriberPlace: 'ที่ทำงานสมมติ' }
const fill = (fields: Partial<PrescriptionFields>, more: Partial<PrescriptionFill> = {}): PrescriptionFill => ({ staffId: 3, staffName: 'เภสัชกรสมมติ', deviceName: 'เครื่องสมมติ', at: '2026-12-31T18:05:00Z', fields: { ...none, ...fields }, ...more })
const pharmacist = ['sell', 'view-health', 'edit-drug-register']

let me: { id: number; rights: string[] } | undefined
let paper: Pick<BillPrescription, 'state' | 'sold' | 'fills' | 'isVoid' | 'lines'> | undefined
/** Every question about the prescription, and what was sent. */
let asked: string[]
let sent: { fillsSeen: number; fields: PrescriptionFields }[]
/** In place of what the server would say, once each. lost: it did it, and the answer did not come. */
let replies: (number | 'lost' | { status: number; body: unknown })[]
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function now({ sold, fills }: NonNullable<typeof paper>) {
  const [last, its] = [fills.at(-1)?.fields ?? none, Object.fromEntries(Object.entries(sold).filter(([, value]) => value !== null && value !== false))]
  const fields: PrescriptionFields = { ...last, ...its, ...('prescriptionNo' in its && { hasNoNumber: false }) }
  const has: Record<PrescriptionField, unknown> = { ...fields, patientAge: fields.patientYears ?? fields.patientMonths, prescriptionNo: fields.prescriptionNo ?? (fields.hasNoNumber || null) }
  const all: PrescriptionField[] = ['patientName', 'patientAge', 'patientAddress', 'prescriberName', 'prescriberProfession', 'prescriberPlace', 'prescriptionNo']
  return { fields, missing: all.filter((name) => has[name] === null) }
}
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear();
  [me, asked, sent, replies] = [{ id: 3, rights: pharmacist }, [], [], []]
  paper = { state: 'came', sold: came, fills: [], isVoid: false, lines: [2] }
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/me') return me ? json({ name: `สมมติ ${me.id}`, roles: [], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...me }) : json({ code: 'locked', message: 'ล็อกอยู่' }, 401)
    if (path === '/api/device') return json({ shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [] })
    if (path === '/api/bills/5/prescription') {
      const method = init?.method ?? 'GET'
      asked.push(method)
      const reply = replies.shift()
      if (typeof reply === 'number') return json({ code: reply === 403 ? 'forbidden' : 'busy', message: 'สมมติว่าไม่ได้' }, reply)
      if (typeof reply === 'object') return json(reply.body, reply.status)
      if (!paper) return json({ code: 'not_found', message: 'ไม่มีใบสั่งสมมติ' }, 404)
      if (method === 'GET') return json({ ...paper, ...now(paper) })
      const its = JSON.parse(init?.body as string) as (typeof sent)[0]
      sent.push(its)
      if (its.fillsSeen !== paper.fills.length) return json({ code: 'prescription_filled', message: 'มีคนเติมแล้วสมมติ' }, 409)
      paper = { ...paper, fills: [...paper.fills, fill(its.fields)] }
      if (reply === 'lost') throw new TypeError('Failed to fetch')
      return new Response(null, { status: 204 })
    }
    if (path.endsWith('/returns')) return json({ why: null, paidSatang: 0, leftSatang: 0, cashStepSatang: 25, lines: [], returns: [] })
    const bill = { billId: 5, no: 'RX-5', soldAt: '2026-12-28T03:00:00Z', receivedAt: null, sellerId: 2, sellerName: 'สมมติ สอง', deviceName: 'เครื่องสมมติ', totalSatang: 0, methods: [], itemCount: 2 }
    const lines = [1, 2].map((line) => ({ line, name: `ยาสมมติ ${line}`, unitName: 'แผง', qty: 1, qtyBase: 10, setPriceSatang: null, totalSatang: 0, discountSatang: 0, lots: [] }))
    const missing = paper && now(paper).missing.length
    if (path === '/api/bills/5') return json({ bill, roundingSatang: 0, lines, payments: [], ...(paper && { prescription: { state: paper.state, missing } }) })
    if (path === '/api/pending') return json(missing ? [{ kind: 'bill.prescription_incomplete', title: 'ใบสั่งสมมติ', isUrgent: false, count: 1, openAt: '/sale/bills', items: [{ title: 'บิล RX-5', detail: 'ขาด', since: null, openAt: '/sale/bills?bill=5' }] }] : [])
    if (path === '/api/customers/lately' || !path.startsWith('/api/bills')) return json({ code: 'busy', message: 'ไม่ว่าง' }, 503)
    return json({ bills: [] })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(settled)
const text = () => document.body.textContent
const named = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
const push = async (name: string) => { const its = named(name); if (!its) throw new Error(`no ${name} in ${text()}`); await click(its); await settle() }
const field = (label: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(label)); return (its?.htmlFor ? document.getElementById(its.htmlFor) : its?.querySelector('[role=checkbox]') ?? null) as HTMLInputElement | null }
const tick = () => click([...document.querySelectorAll('label')].find((each) => each.textContent === 'ใบสั่งไม่มีเลข')!.querySelector('input')!)
/** Until a press counts as one by who read what came just now. */
const isRead = () => act(() => new Promise((done) => setTimeout(done, 650)))
const type = async (label: string, value: string) => { await choose(field(label)!, value); await settle() }
async function open(path = '/sale/bills?bill=5') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}
const look = async () => { await open(); await push('เปิดดูใบสั่งยา') }
const edit = async (name = 'เติมช่องที่ขาด') => { await look(); await push(name) }
const tasks = () => [...document.querySelectorAll('nav a[href="/tasks"]')].map((each) => each.textContent).join()
const isNow = async (next: typeof me) => { me = next; await act(async () => document.dispatchEvent(new Event('visibilitychange'))); await settle() }
const people = /ผู้สั่งสมมติ|ผู้ป่วยสมมติ|ที่อยู่สมมติ/
const wrongAt = (label: string) => document.getElementById(field(label)?.getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent

test.each<[string, typeof paper, string | null]>([
  ['none', undefined, null], ['one that lacks two', { state: 'came', sold: came, fills: [], isVoid: false, lines: [1] }, 'มีใบสั่งยา · ขาด 2 ช่อง'],
  ['a whole one', { state: 'came', sold: { ...came, patientAddress: 'ที่อยู่สมมติ', prescriptionNo: 'ส-1' }, fills: [], isVoid: false, lines: [1] }, 'มีใบสั่งยา · ครบทุกช่องแล้ว'],
  ['one that did not come', { state: 'not_arrived', sold: none, fills: [], isVoid: false, lines: [1] }, 'ใบสั่งยาไม่มาถึงเซิร์ฟเวอร์ · ขาด 7 ช่อง'], ['another one', { state: 'other', sold: none, fills: [], isVoid: false, lines: [] }, 'ใบสั่งยาที่มาไม่ตรงกับบิล · ขาด 7 ช่อง'],
])('POS-07/S160 a bill with %s says so, and nobody is named or asked for before a press', async (_, its, words) => {
  paper = its
  await open()
  expect([text().includes('การคืนสินค้า'), words === null ? text().includes('ใบสั่งยา') : !text().includes(words), text().includes('การเปิดดูลงร่องรอยไว้ว่าใครเปิด'), asked, people.test(text())]).toEqual([true, false, words !== null, [], false])
})

test.each([['/sale/bills?bill=5'], ['/sale/owner-list?bill=5']])('POS-07/S161 at %s who may not see health data has no button, and who may only look has no field', async (path) => {
  me = { id: 1, rights: ['sell', 'view-sales-report', 'edit-drug-register'] }
  await open(path)
  expect([text().includes('ขาด 2 ช่อง'), text().includes('คุณไม่มีสิทธิ์ดู'), named('เปิดดูใบสั่งยา'), asked]).toEqual([true, true, undefined, []])
  for (const right of ['open-health-when-needed', 'view-health']) {
    await isNow({ id: 1, rights: ['sell', 'view-sales-report', right, ...(right === 'view-health' ? [] : ['edit-drug-register'])] })
    await push('เปิดดูใบสั่งยา')
    expect([text().includes('ผู้ป่วยสมมติ'), text().includes('คุณดูได้แต่เติมไม่ได้'), named('เติมช่องที่ขาด')], right).toEqual([true, true, undefined])
  }
})

test('POS-07/S162 it says what came, what was filled in, by whom and when, what was there before, and that the bill was voided', async () => {
  paper = { ...paper!, isVoid: true, fills: [fill({ patientAddress: 'ที่อยู่ผิดสมมติ' }), fill({ patientAddress: 'ที่อยู่สมมติ', hasNoNumber: true }, { staffName: null, at: '2027-01-01T02:00:00Z' })] }
  await look()
  const rows = Object.fromEntries([...document.querySelectorAll('[role=dialog] dl > div')].map((each) => [each.querySelector('dt')?.textContent, each.querySelector('dd')?.textContent]))
  expect(rows).toMatchObject({ ชื่อผู้สั่งยา: 'ผู้สั่งสมมติ', วิชาชีพผู้สั่ง: 'แพทย์', เลขใบสั่ง: 'ใบสั่งไม่มีเลข · เติมหลังขาย', อายุผู้ป่วย: '40 ปี', ที่อยู่ผู้ป่วย: 'ที่อยู่สมมติ · เติมหลังขาย' })
  for (const words of ['บิลนี้ยกเลิกทั้งใบแล้ว', 'ครอบ ยาสมมติ 2', 'เภสัชกรสมมติ เติมเมื่อ 1 ม.ค. 2570 01:05 ที่เครื่อง เครื่องสมมติที่อยู่ผู้ป่วย: ที่อยู่ผิดสมมติ (เดิม ไม่ทราบ)', 'ไม่ทราบชื่อ (เลข 3) เติมเมื่อ 1 ม.ค. 2570 09:00', 'เลขใบสั่ง: ใบสั่งไม่มีเลข (เดิม ไม่ทราบ)', 'ที่อยู่ผู้ป่วย: ที่อยู่สมมติ (เดิม ที่อยู่ผิดสมมติ)']) expect(text()).toContain(words)
})

test('POS-07/S163 all that is filled in goes each time, without what came, and the bill says what is missing now', async () => {
  paper!.fills = [fill({ patientAddress: 'ที่อยู่สมมติ', patientName: 'ชื่อที่เคยเติมสมมติ' })]
  await edit()
  expect(['ชื่อผู้สั่งยา', 'ชื่อผู้ป่วย', 'อายุ (ปี)', 'เดือน', 'ที่อยู่หรือ'].map(field)).toEqual([null, null, null, null, null])
  expect([text().includes('แก้ไม่ได้ เพราะเป็นหลักฐานของตอนขาย'), field('ที่อยู่ผู้ป่วย')?.value]).toEqual([true, 'ที่อยู่สมมติ'])
  await tick()
  expect(tasks()).toContain('1 เรื่อง')
  await push('บันทึก')
  expect(tasks()).not.toMatch(/\d|ไม่ทราบ/)
  expect(sent).toEqual([{ fillsSeen: 1, fields: { ...none, patientAddress: 'ที่อยู่สมมติ', hasNoNumber: true } }])
  expect([asked, text().includes('บันทึกที่เติมแล้ว'), text().includes('ครบทุกช่องแล้ว')]).toEqual([['GET', 'POST', 'GET'], true, true])
  await push('แก้ที่เติมไว้')
  await type('ที่อยู่ผู้ป่วย', '')
  await push('บันทึก')
  expect([sent[1], text().includes('ขาด 1 ช่อง')]).toEqual([{ fillsSeen: 2, fields: { ...none, hasNoNumber: true } }, true])
})

test('POS-07/S163 POS-07/S164 one that did not come is filled in whole from the paper, and what cannot be is told at its field', async () => {
  paper = { ...paper!, state: 'not_arrived', sold: none }
  await edit()
  for (const [label, value] of [['ชื่อผู้สั่งยา', 'ผู้สั่งสมมติ 2000000000022'], ['อายุ (ปี)', '151'], ['เดือน', '12'], ['เลขใบสั่ง', 'ส-1'], ['ที่อยู่หรือ', 'ที่ทำงานสมมติ']] as const) await type(label, value)
  await tick()
  await push('บันทึก')
  expect([asked, ...['ชื่อผู้สั่งยา', 'อายุ (ปี)', 'เดือน', 'ใบสั่งไม่มีเลข'].map(wrongAt)]).toEqual([['GET'], 'มีเลขเหมือน Barcode ลบออกก่อนบันทึก', 'ใส่ 0 ถึง 150 ปี', 'ใส่ 0 ถึง 11 เดือน', 'ใส่เลขใบสั่ง หรือบอกว่าไม่มีเลข อย่างใดอย่างหนึ่ง'])
  await tick()
  for (const [label, value] of [['วิชาชีพผู้สั่ง', 'ทันตแพทย์'], ['ชื่อผู้สั่งยา', 'ผู้สั่งสมมติ'], ['อายุ (ปี)', '๐'], ['เดือน', '5'], ['ชื่อผู้ป่วย', 'ผู้ป่วยสมมติ']] as const) await type(label, value)
  replies = [{ status: 422, body: { code: 'invalid_input', message: 'ผิดสมมติ', fields: [{ field: 'fields.patientAddress', message: 'ยาวไปสมมติ' }] } }]
  await push('บันทึก')
  expect([wrongAt('ที่อยู่ผู้ป่วย'), sent]).toEqual(['ยาวไปสมมติ', []])
  await push('บันทึก')
  expect(sent[0]?.fields).toEqual({ ...came, patientYears: 0, patientMonths: 5, prescriberProfession: 'dentist', prescriptionNo: 'ส-1' })
  expect(text()).toContain('ใบสั่งยาไม่มาถึงเซิร์ฟเวอร์ · ขาด 1 ช่อง')
})

test('POS-07/S165 what somebody else filled in first is shown, what was typed stays, and the next press sends what was chosen', async () => {
  await edit()
  await type('ที่อยู่ผู้ป่วย', 'ที่อยู่ที่ฉันพิมพ์สมมติ')
  paper!.fills = [fill({ patientAddress: 'ที่อยู่ของอีกคนสมมติ', prescriptionNo: 'ส-9' })]
  await push('บันทึก')
  expect([field('ที่อยู่ผู้ป่วย')?.value, field('เลขใบสั่ง')?.value, paper!.fills.length]).toEqual(['ที่อยู่ที่ฉันพิมพ์สมมติ', 'ส-9', 1])
  expect(text()).toContain('ที่อยู่ผู้ป่วย: ตอนนี้เป็น “ที่อยู่ของอีกคนสมมติ” แต่คุณพิมพ์ “ที่อยู่ที่ฉันพิมพ์สมมติ”')
  await isRead()
  await push('บันทึก')
  expect(sent[1]).toEqual({ fillsSeen: 1, fields: { ...none, patientAddress: 'ที่อยู่ที่ฉันพิมพ์สมมติ', prescriptionNo: 'ส-9' } })
})

test('POS-07/S165 when the one that the bill was sold with came meanwhile, its fields cannot be filled in any more', async () => {
  paper = { ...paper!, state: 'not_arrived', sold: none, fills: [fill({ prescriberName: 'ผู้สั่งคนเดิมสมมติ', prescriptionNo: 'ส-7' })] }
  await edit()
  for (const [label, value] of [['ชื่อผู้ป่วย', 'ชื่อที่พิมพ์สมมติ'], ['ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ']] as const) await type(label, value)
  paper = { ...paper, state: 'came', sold: came }
  replies = [{ status: 409, body: { code: 'prescription_has_it', message: 'มีช่องนี้แล้วสมมติ' } }]
  await push('บันทึก')
  expect([field('ชื่อผู้ป่วย'), field('ที่อยู่ผู้ป่วย')?.value, text().includes('แต่คุณพิมพ์ “ชื่อที่พิมพ์สมมติ”')]).toEqual([null, 'ที่อยู่สมมติ', true])
  expect(text()).toContain('ชื่อผู้สั่งยา: เคยเติมว่า ผู้สั่งคนเดิมสมมติ ใบที่มาเป็น ผู้สั่งสมมติ')
  await isRead()
  await push('บันทึก')
  expect(sent).toEqual([{ fillsSeen: 1, fields: { ...none, patientAddress: 'ที่อยู่สมมติ', prescriptionNo: 'ส-7' } }])
  expect(text()).not.toContain('ที่เคยเติมต่างจากใบสั่ง')
})

test('POS-07/S166 without an answer nobody says that it is saved, nothing goes again by itself, and what is there is loaded first', async () => {
  await edit()
  await type('ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ')
  replies = ['lost', 503]
  await push('บันทึก')
  expect([text().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง'), named('บันทึก')?.getAttribute('aria-disabled'), sent.length]).toEqual([true, 'true', 1])
  await push('โหลดค่าตอนนี้')
  expect([field('ที่อยู่ผู้ป่วย')?.value, text().includes('โหลดค่าตอนนี้ไม่ได้')]).toEqual(['ที่อยู่สมมติ', true])
  await push('โหลดค่าตอนนี้')
  expect([text().includes('ไม่ต้องบันทึกอีก'), sent.length]).toEqual([true, 1])
  await push('ไม่บันทึก')
  expect([field('ที่อยู่ผู้ป่วย'), text().includes('ที่อยู่สมมติ · เติมหลังขาย'), text().includes('ขาด 1 ช่อง')]).toEqual([null, true, true])
})

test.each([['หน้าร้าน'], ['เครื่องอื่นสมมติ'], [null]])('POS-07/S166 somebody filled it in after one without an answer, and the same is there from: %s', async (deviceName) => {
  const isKept = deviceName !== null
  await edit()
  await type('ที่อยู่ผู้ป่วย', ' ที่อยู่สมมติ ')
  replies = [isKept ? 'lost' : 503]
  await push('บันทึก')
  paper!.fills.push(fill({ patientAddress: 'ที่อยู่ของอีกคนสมมติ' }))
  if (isKept) paper!.fills[0] = fill({ patientAddress: 'ที่อยู่สมมติ' }, { deviceName }) // as the server cleans it
  await push('โหลดค่าตอนนี้')
  const told = () => ['ที่คุณส่งครั้งก่อนบันทึกแล้ว แต่มีคนแก้ต่อจากนั้น', 'มีการเติมตรงกับที่คุณส่งครั้งก่อน'].map((words) => text().includes(words))
  expect([told(), text().includes('ครั้งนี้จึงยังไม่ได้บันทึก'), field('ที่อยู่ผู้ป่วย')?.value]).toEqual([[deviceName === 'หน้าร้าน', deviceName === 'เครื่องอื่นสมมติ'], false, ' ที่อยู่สมมติ '])
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  await push('เติมช่องที่ขาด')
  expect([field('ที่อยู่ผู้ป่วย')?.value, told()]).toEqual(['ที่อยู่ของอีกคนสมมติ', [false, false]])
})

test('POS-07/S167 the pending work leads to the prescription of the bill, and is gone when nothing is missing', async () => {
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
  await open('/tasks')
  await click(find('main li li a'))
  await settle()
  const at = document.activeElement
  expect([location.pathname + location.search + location.hash, at?.querySelector('h3')?.textContent, scrolled.mock.contexts.includes(at), asked]).toEqual(['/sale/bills?bill=5#prescription', 'ใบสั่งยา', true, []])
  await push('เปิดดูใบสั่งยา')
  await push('เติมช่องที่ขาด')
  for (const [label, value] of [['ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ'], ['เลขใบสั่ง', 'ส-1']] as const) await type(label, value)
  await push('บันทึก')
  await click(find('[role=dialog] button[aria-label="ปิด"]'))
  await settle()
  expect(location.pathname + location.search + location.hash).toBe('/sale/bills')
  await click(find('nav[aria-label="Menu หลัก"] a[href="/tasks"]'))
  await settle()
  expect(text()).toContain('ไม่มีงานค้าง')
})

test.each<[string, () => Promise<void>]>([
  ['the screen is locked', () => isNow(undefined)], ['somebody else is here', () => isNow({ id: 4, rights: pharmacist })], ['the right is gone', () => isNow({ id: 3, rights: ['sell'] })],
  ['the server refuses what was typed', async () => { replies = [403]; await push('บันทึก') }], ['the server refuses the look after it', async () => { paper!.fills = [fill({})]; replies = [{ status: 409, body: { code: 'prescription_filled', message: 'สมมติ' } }, 403]; await push('บันทึก') }],
])('POS-07/S168 when %s the names and what was typed are gone at once, and nowhere else', async (_, happens) => {
  await edit()
  await type('ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ')
  const kept = JSON.stringify([location.href, document.title, { ...localStorage }, { ...sessionStorage }])
  await happens()
  expect([people.test(text()), people.test(decodeURIComponent(kept)), document.querySelector('input[value*="สมมติ"]'), field('ที่อยู่ผู้ป่วย')]).toEqual([false, false, null, null])
  const before = asked.length
  await isNow({ id: 3, rights: pharmacist })
  expect([asked.length, people.test(text())]).toEqual([before, false])
})

test('POS-07/S168 who has only the right to open it when needed presses again after it came back, and nothing is asked for by itself', async () => {
  const only = { id: 3, rights: ['sell', 'open-health-when-needed'] }
  me = only
  await look()
  await act(async () => { for (const name of ['visibilitychange', 'focus', 'offline', 'online']) dispatchEvent(new Event(name)) })
  await settle()
  expect([asked, people.test(text())]).toEqual([['GET'], true])
  await isNow({ id: 3, rights: ['sell'] })
  expect(people.test(text())).toBe(false)
  await isNow(only)
  expect([asked, people.test(text()), !!named('เปิดดูใบสั่งยา')]).toEqual([['GET'], false, true])
})

const leaves = () => dispatchEvent(new Event('beforeunload', { cancelable: true }))
test('POS-07/S168 whoever leaves with something typed is asked first', async () => {
  await edit()
  expect(leaves()).toBe(true)
  await type('ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ')
  expect(leaves()).toBe(false)
  await push('ไม่บันทึก')
  expect(text()).toContain('ออกแล้วที่พิมพ์ไว้จะหาย')
  await push('ทิ้งที่พิมพ์ไว้')
  expect([field('ที่อยู่ผู้ป่วย'), leaves(), sent]).toEqual([null, true, []])
})

test('POS-07/S190 who writes that they do not know leaves it empty, and a number is never said to be none by itself', async () => {
  paper = { ...paper!, state: 'not_arrived', sold: none }
  await edit()
  for (const [label, value] of [['ชื่อผู้สั่งยา', 'ไม่รู้'], ['อายุ (ปี)', 'ไม่ทราบ'], ['ที่อยู่ผู้ป่วย', ' ไม่ทราบ '], ['ที่อยู่หรือ', 'ไม่ทราบเลขที่ ถนนสมมติ'], ['เลขใบสั่ง', 'ไม่มี']] as const) await type(label, value)
  await push('บันทึก')
  expect([sent, wrongAt('เลขใบสั่ง')]).toEqual([[], 'ใบสั่งไม่มีเลขให้เลือก “ใบสั่งไม่มีเลข” แทนการพิมพ์'])
  await type('เลขใบสั่ง', 'ไม่ทราบ')
  await push('บันทึก')
  expect([sent.map(({ fields }) => fields), text().includes('ขาด 6 ช่อง')]).toEqual([[{ ...none, prescriberPlace: 'ไม่ทราบเลขที่ ถนนสมมติ' }], true])
})

test('POS-07/S169 two presses send once, and the keys alone are enough', async () => {
  await open()
  named('เปิดดูใบสั่งยา')!.focus()
  await press('Enter')
  await settle()
  named('เติมช่องที่ขาด')!.focus()
  await press('Enter')
  await settle()
  expect(document.activeElement).toBe(field('เลขใบสั่ง'))
  for (const key of 'AB-1') await press(key)
  await press('Enter', { after: 700 })
  await settle()
  expect(sent.map(({ fields }) => fields.prescriptionNo)).toEqual(['AB-1'])
  await push('เติมช่องที่ขาด')
  await type('ที่อยู่ผู้ป่วย', 'ที่อยู่สมมติ')
  await act(async () => { const its = named('บันทึก')!; its.click(); its.click() })
  await settle()
  expect(sent).toHaveLength(2)
})

test.each([['fast', 5], ['slow', 80]])('POS-07/S169 a %s scanner opens nothing and saves nothing, and a long number is asked about', async (_, gap) => {
  const shoot = async () => { if (gap === 5) await scan('2000000000022'); else for (const key of [...'2000000000022', 'Enter']) await press(key, { after: gap }); await settle() }
  await open()
  named('เปิดดูใบสั่งยา')!.focus()
  await shoot()
  expect(asked).toEqual([])
  await push('เปิดดูใบสั่งยา')
  await push('เติมช่องที่ขาด')
  field('เลขใบสั่ง')!.focus()
  await shoot()
  expect([sent, field('เลขใบสั่ง')?.value]).toEqual([[], '2000000000022'])
  await push('บันทึก')
  expect([sent, text().includes('มีเลขยาวที่อาจมาจากเครื่องยิง Barcode')]).toEqual([[], true])
  await isRead()
  await push('บันทึกตามที่พิมพ์')
  expect(sent).toHaveLength(1)
})
