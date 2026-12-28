// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceiptUnit, PriceDecision, PriceProposal } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { ProposalsPage } from './proposals-page'

// Every product, name and number here is made up.
const box: GoodsReceiptUnit = { unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด' }
const tablet: GoodsReceiptUnit = { unitId: 1, unitName: 'เม็ด', unitFactor: 1, baseUnit: 'เม็ด' }
const bottle: GoodsReceiptUnit = { unitId: 4, unitName: 'ขวด', unitFactor: 1, baseUnit: 'ขวด' }
const of = (id: number, unit: GoodsReceiptUnit, rest: Partial<PriceProposal> = {}): PriceProposal => ({
  id, receiptId: 1, receiptNo: 'RC-2569-12-A-000001', proposedAt: '2026-12-01T03:00:00Z', productId: 1, tradeName: 'Made-up A', strengthText: '500 mg', unit, unitNow: unit,
  thenSatang: 10000, nowSatang: 10000, priceSatang: 11050, isUnusual: false, keyedBy: 'สมมติ หนึ่ง', savedBy: 'สมมติ สอง', ...rest,
})
const [boxName, tabletName, bottleName] = ['Made-up A 500 mg · กล่อง (10 เม็ด)', 'Made-up A 500 mg · เม็ด', 'Made-up B ความแรงไม่ทราบ · ขวด']
const [boxFull, tabletFull, bottleFull] = [`110.50 ${boxName} จาก RC-2569-12-A-000001`, `12.00 ${tabletName} จาก RC-2569-12-A-000001`, `55.00 ${bottleName} จาก RC-2569-11-A-000009`]
type Reply = { status: number; code?: string; message?: string; fields?: { field: string; message: string }[] } | 'no answer' | 'done, no answer'

/** What waits, the first on top. */
let waiting: PriceProposal[]
let sent: ({ id: number } & PriceDecision)[]
let asked: string[]
/** Instead of what the server would say, once each. */
let replies: { list: Reply[]; decide: Reply[] }
/** Done by somebody else just before a decision comes in. */
let meanwhile: (() => void) | undefined
let pageSize: number
let decided: Map<number, string>
/** Added to the clock: a person takes a second between two presses. */
let waited: number
const one = (id: number) => waiting.find((each) => each.id === id)!

function decide(id: number, body: PriceDecision): Reply {
  meanwhile?.()
  const said = JSON.stringify(body)
  if (decided.has(id)) return decided.get(id) === said ? { status: 204 } : { status: 409, code: 'price_decided', message: `ข้อเสนอนี้ตัดสินไปแล้ว: ${decided.get(id)}` }
  const { unit, unitNow, nowSatang, priceSatang, isUnusual } = one(id)
  if (body.isTaken && JSON.stringify(unit) !== JSON.stringify(unitNow)) return { status: 409, code: 'unit_changed', message: 'หน่วยเปลี่ยน' }
  if (body.isTaken && JSON.stringify(body.seen) !== JSON.stringify({ nowSatang, priceSatang, isUnusual })) return { status: 409, code: 'price_changed', message: 'ราคาไม่ตรง' }
  decided.set(id, said)
  waiting = waiting.filter((each) => each.id !== id).map((each) => (body.isTaken && each.unit.unitId === unit.unitId ? { ...each, nowSatang: priceSatang } : each))
  return { status: 204 }
}

beforeEach(() => {
  waiting = [
    of(9, box),
    of(8, tablet, { nowSatang: null, thenSatang: null, priceSatang: 1200, isUnusual: true, next: { startsAt: '2026-12-31T17:00:00Z', priceSatang: 1300 } }),
    of(7, bottle, { productId: 2, tradeName: 'Made-up B', strengthText: null, nowSatang: 5000, priceSatang: 5500, isUnusual: null, keyedBy: null, receiptNo: 'RC-2569-11-A-000009' }),
    of(6, box, { priceSatang: 10900 }),
  ]
  sent = []
  asked = []
  replies = { list: [], decide: [] }
  meanwhile = undefined
  pageSize = 50
  decided = new Map()
  waited = 0
  const clock = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + waited)
  const order = [9, 8, 7, 6]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    asked.push(path)
    const url = new URL(path, 'http://shop.test')
    let reply: Reply | undefined
    let data: unknown
    if (method === 'POST') {
      const id = Number(url.pathname.split('/')[3])
      const read = JSON.parse(body as string) as PriceDecision
      sent.push({ id, ...read })
      reply = replies.decide.shift()
      if (!reply || reply === 'done, no answer') { const came = decide(id, read); reply ??= came }
    } else {
      reply = replies.list.shift()
      const before = Number(url.searchParams.get('before'))
      const rest = before ? waiting.filter(({ id }) => order.indexOf(id) > order.indexOf(before)) : waiting
      data = { proposals: rest.slice(0, pageSize), ...(rest.length > pageSize && { next: rest[pageSize - 1]?.id }) }
    }
    if (typeof reply === 'string') throw new TypeError('Failed to fetch')
    return reply?.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(reply ?? data), { status: reply?.status ?? 200 })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const soon = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const settle = async () => { await soon(); waited += 1000 }
async function open() {
  await mount(<QueryClientProvider client={new QueryClient()}><ProposalsPage title="ข้อเสนอราคาขาย" /></QueryClientProvider>)
  await settle()
}
const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent
const row = (name: string) => [...document.querySelectorAll('tbody tr')].find((each) => each.textContent.startsWith(name))?.textContent
const names = () => [...document.querySelectorAll('button')].map((each) => each.getAttribute('aria-label') ?? each.textContent)
async function push(name: string, wait = settle) {
  const found = [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!found) throw new Error(`no button ${name} in ${names().join()}`)
  found.focus()
  await click(found)
  await wait()
}
const tick = async () => { await click(document.querySelector<HTMLInputElement>('[role=dialog] input[type=checkbox]')!); await settle() }
const reason = () => document.querySelector<HTMLInputElement>('[role=dialog] input:not([type=checkbox])')!
const [takeBox, declineBox] = [`รับ ${boxFull}`, `ไม่รับ ${boxFull}`]
const [yes, no] = ['รับ ตั้งราคา 110.50', 'ไม่รับ ราคาขายไม่เปลี่ยน']

test('BUY-01/S111 a row says everything about its own price, and what nobody knows', async () => {
  await open()
  expect(row(tabletName)).toMatch(/ยังไม่ตั้ง.*1 ม\.ค\. 2570.*13\.00.*12\.00.*ราคาผิดปกติ/)
  expect(row(boxName)).toMatch(/100\.00.*110\.50.*ไม่พบคำเตือน.*สมมติ หนึ่ง.*สมมติ สอง.*RC-2569-12-A-000001.*1 ธ\.ค\. 2569/)
  expect(row(bottleName)).toMatch(/50\.00.*55\.00.*ตรวจราคาไม่ได้.*ไม่ทราบ/)
  expect(text()).not.toMatch(/ทุน|สูงไป|ต่ำไป|(^|[^\d.,])0\.00/)
  await push(`รับ ${tabletFull}`)
  expect(dialog()).toMatch(/ยังไม่ตั้ง.*12\.00.*1 ม\.ค\. 2570.*13\.00.*สมมติ หนึ่ง.*สมมติ สอง/)
  expect(dialog()).not.toMatch(/ทุน|สูงไป|ต่ำไป/)
})

test('BUY-01/S112 only what the dialog shows is sent, for that one only, and what else changes is loaded', async () => {
  await open()
  await push(takeBox)
  expect(dialog()).toContain('จาก 100.00 เป็น 110.50')
  await push(yes)
  expect(sent).toEqual([{ id: 9, isTaken: true, seen: { nowSatang: 10000, priceSatang: 11050, isUnusual: false } }])
  expect([dialog(), text().includes(`รับแล้ว: ${boxFull}`), document.querySelectorAll('tbody tr').length]).toEqual([undefined, true, 3])
  // Another receipt proposes a price for the same box.
  expect(row(boxName)).toMatch(/110\.50.*109\.00/)
})

test('BUY-01/S112 an unusual price is not sent before somebody says that they saw it', async () => {
  await open()
  await push(`รับ ${tabletFull}`)
  await push('รับ ตั้งราคา 12.00')
  expect([sent, dialog()?.includes('กดช่องนี้ก่อน')]).toEqual([[], true])
  await tick()
  await push('รับ ตั้งราคา 12.00')
  expect(sent).toEqual([{ id: 8, isTaken: true, seen: { nowSatang: null, priceSatang: 1200, isUnusual: true } }])
})

test('BUY-01/S113 a reason is not needed, and the field warns about names of customers', async () => {
  await open()
  await push(declineBox)
  expect(described(reason()).join()).toContain('อย่าใส่ชื่อหรือข้อมูลของลูกค้า')
  await choose(reason(), '  ')
  await push(no)
  await push(`ไม่รับ ${bottleFull}`)
  await choose(reason(), ' ราคาสมมติไม่ถูก ')
  replies.decide = [{ status: 422, code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'reason', message: 'เหตุผลยาวไป' }] }]
  await push(no)
  expect([described(reason()).join().includes('เหตุผลยาวไป'), reason().value]).toEqual([true, ' ราคาสมมติไม่ถูก '])
  await push(no)
  expect(sent).toEqual([{ id: 9, isTaken: false }, ...[1, 2].map(() => ({ id: 7, isTaken: false, reason: 'ราคาสมมติไม่ถูก' }))])
  expect(text()).toContain(`ไม่รับแล้ว: ${bottleFull}`)
})

const later = { startsAt: '2026-12-30T17:00:00Z', priceSatang: 12500 }
test.each<[string, Partial<PriceProposal>, RegExp]>([
  ['the price of now', { nowSatang: 10700 }, /ราคาตอนนี้: เดิม 100\.00 ตอนนี้ 107\.00/],
  ['a price for later', { next: later }, /ตั้งล่วงหน้า: เดิม ไม่มี ตอนนี้ .*31 ธ\.ค\. 2569.*125\.00/],
  ['what the check says', { isUnusual: true }, /ผลตรวจราคา: เดิม ไม่พบคำเตือน ตอนนี้ ราคาผิดปกติ/],
])('BUY-01/S114 %s changed since: both are shown, and a person presses again', async (_, change, words) => {
  await open()
  await push(takeBox)
  Object.assign(one(9), change)
  await push(yes)
  expect([sent, dialog()]).toEqual([[], expect.stringMatching(words)])
  await push(yes) // the second press of a double click
  expect(sent).toEqual([])
  await tick()
  await push(yes)
  expect(sent).toEqual([{ id: 9, isTaken: true, seen: { nowSatang: change.nowSatang ?? 10000, priceSatang: 11050, isUnusual: change.isUnusual ?? false } }])
})

test('BUY-01/S114 it changed after the last look: the refusal of the server is not sent again by itself', async () => {
  await open()
  await push(takeBox)
  meanwhile = () => { one(9).nowSatang = 10700; meanwhile = undefined }
  await push(yes)
  expect(sent).toHaveLength(1)
  expect(dialog()).toMatch(/ยังไม่ได้รับ.*เดิม 100\.00 ตอนนี้ 107\.00/)
  await tick()
  await push(yes)
  expect(sent.map(({ seen }) => seen?.nowSatang)).toEqual([10000, 10700])
  expect(text()).toContain(`รับแล้ว: ${boxFull}`)
})

test('BUY-01/S114 ticked, and then the price changed: it has to be ticked again', async () => {
  await open()
  await push(`รับ ${tabletFull}`)
  await tick()
  one(8).nowSatang = 1100
  await push('รับ ตั้งราคา 12.00')
  await push('รับ ตั้งราคา 12.00')
  expect([sent, dialog()]).toEqual([[], expect.stringContaining('ราคาตอนนี้: เดิม ยังไม่ตั้ง ตอนนี้ 11.00')])
  await tick()
  await push('รับ ตั้งราคา 12.00')
  expect(sent.map(({ seen }) => seen?.nowSatang)).toEqual([1100])
})

test('BUY-01/S114 one of the second page is compared too, with its price for later', async () => {
  pageSize = 2
  await open()
  await push('ดูเพิ่ม')
  await push(takeBox.replace('110.50', '109.00'))
  one(6).next = later
  await push('รับ ตั้งราคา 109.00')
  expect([sent, dialog()]).toEqual([[], expect.stringMatching(/ตั้งล่วงหน้า: เดิม ไม่มี ตอนนี้ .*125\.00/)])
})

test('BUY-01/S115 the unit only got another name: it cannot be taken, and what is known of its prices stays', async () => {
  await open()
  await push(takeBox)
  one(9).unitNow = { ...box, unitName: 'แผง' }
  await push(yes)
  expect([sent, dialog()]).toEqual([[], expect.stringMatching(/ตอนนี้เป็น แผง \(10 เม็ด\).*รับไม่ได้.*ราคาตอนนี้100\.00.*ราคาที่ตั้งล่วงหน้าไม่มี/)])
  expect([dialog()?.includes('ไม่ทราบ'), names().includes(yes)]).toEqual([false, false])
})

test('BUY-01/S115 the unit changed after the last look: the refusal leads to declining', async () => {
  await open()
  await push(takeBox)
  meanwhile = () => { one(9).unitNow = null; meanwhile = undefined }
  await push(yes)
  expect([sent.length, dialog()]).toEqual([1, expect.stringMatching(/ยังไม่ได้รับ มีของเปลี่ยนไป.*เลิกใช้แล้ว.*รับไม่ได้/)])
  expect(names()).toContain('ไปที่ไม่รับ')
})

test('BUY-01/S115 a unit that is not the same any more: the row and the dialog say so, and only declining is left', async () => {
  one(7).unitNow = null
  await open()
  expect(row(bottleName)).toMatch(/รับไม่ได้.*เลิกใช้แล้ว/)
  expect(names()).not.toContain(`รับ ${bottleFull}`)
  await push(takeBox)
  one(9).unitNow = { ...box, unitId: 12, unitFactor: 12 }
  await push(yes)
  expect([sent, dialog()]).toEqual([[], expect.stringMatching(/หน่วย: เดิม กล่อง \(10 เม็ด\) ตอนนี้เป็น กล่อง \(12 เม็ด\).*รับไม่ได้/)])
  await push('ไปที่ไม่รับ')
  expect([sent, dialog()?.includes('เหตุผลที่ไม่รับ')]).toEqual([[], true])
  await push(no)
  expect(sent).toEqual([{ id: 9, isTaken: false }])
})

test('BUY-01/S116 somebody else decided: what the server says, with the name of that one', async () => {
  await open()
  await push(takeBox)
  waiting = waiting.filter(({ id }) => id !== 9)
  decided.set(9, 'สมมติ สาม ไม่รับ')
  await push(yes)
  expect([dialog(), text().includes('รับแล้ว'), document.querySelectorAll('tbody tr').length]).toEqual([undefined, false, 3])
  expect(text()).toMatch(/110\.50 Made-up A 500 mg · กล่อง \(10 เม็ด\).*ข้อเสนอนี้ตัดสินไปแล้ว: สมมติ สาม ไม่รับ/)
})

test('BUY-01/S116 the right is gone before the press', async () => {
  await open()
  await push(declineBox)
  replies.decide = [{ status: 403, code: 'forbidden', message: 'ไม่มีสิทธิ์' }]
  await push(no)
  expect(dialog()).toContain('ยังไม่ได้บันทึกว่าไม่รับ ไม่มีสิทธิ์')
})

test('BUY-01/S117 no answer: nobody says that it is taken, and the same is sent again', async () => {
  await open()
  await push(takeBox)
  replies.decide = ['done, no answer']
  await push(yes)
  expect([dialog()?.includes('ไม่ทราบว่ารับแล้วหรือยัง'), text().includes('รับแล้ว:')]).toEqual([true, false])
  replies.list = ['no answer']
  await push(yes)
  expect([sent.length, dialog()?.includes('ไม่ทราบว่ารับแล้วหรือยัง')]).toEqual([1, true])
  await push(yes)
  expect(sent[1]).toEqual(sent[0])
  expect([dialog(), text().includes(`รับแล้ว: ${boxFull}`)]).toEqual([undefined, true])
})

test('BUY-01/S117 it changed, and then no answer: nothing says that it is not taken', async () => {
  await open()
  await push(takeBox)
  one(9).nowSatang = 10700
  await push(yes)
  await tick()
  replies.decide = ['done, no answer']
  await push(yes)
  expect(dialog()).toMatch(/ไม่ทราบว่ารับแล้วหรือยัง.*เดิม 100\.00 ตอนนี้ 107\.00/)
  expect(dialog()).not.toContain('ยังไม่ได้รับ')
})

test('BUY-01/S117 closed without knowing: the list is loaded, and the words are about that one until another is opened', async () => {
  await open()
  await push(declineBox)
  replies.decide = ['done, no answer']
  await push(no)
  await push('ไม่ทำ')
  expect([text().includes(`ไม่ทราบว่าไม่รับแล้วหรือยัง: ${boxFull}`), document.querySelectorAll('tbody tr').length]).toEqual([true, 3])
  expect(document.querySelector('[tabindex="-1"]')?.contains(document.activeElement)).toBe(true)
  await push(`รับ ${bottleFull}`)
  expect(text()).not.toContain('ไม่ทราบว่า')
})

test('BUY-01/S117 what is now cannot be read: nothing is sent, and it says so', async () => {
  await open()
  await push(takeBox)
  replies.list = ['no answer']
  await push(yes)
  expect([sent, dialog()?.includes('ยังไม่ได้รับ ติดต่อเซิร์ฟเวอร์ไม่ได้')]).toEqual([[], true])
})

test('BUY-01/S118 every page, each one once, also after a decision', async () => {
  pageSize = 2
  await open()
  await push(declineBox)
  replies.list = ['no answer'] // the list after it stays as it was
  await push(no)
  expect([row(tabletName) !== undefined, names().includes(declineBox), text().includes('ไม่ใช่ล่าสุด')]).toEqual([true, false, true])
  await push('ลองใหม่')
  await push('ดูเพิ่ม')
  expect([...document.querySelectorAll('tbody tr th')].map((each) => each.textContent)).toEqual([tabletName, bottleName, boxName])
  expect(text()).toContain('3 ข้อ ครบแล้ว')
  // Of the second page: it is looked up there before it is taken.
  await push(takeBox.replace('110.50', '109.00'))
  await push('รับ ตั้งราคา 109.00')
  expect(sent.map(({ id }) => id)).toEqual([9, 6])
})

test('BUY-01/S118 nothing waits, and nobody knows, are not the same words', async () => {
  replies.list = ['no answer']
  waiting = []
  await open()
  expect([text().includes('โหลดข้อเสนอราคาไม่ได้'), text().includes('ไม่มีข้อเสนอ')]).toEqual([true, false])
  await push('ลองใหม่')
  expect([text().includes('โหลดข้อเสนอราคาไม่ได้'), text().includes('ไม่มีข้อเสนอ')]).toEqual([false, true])
})

test('BUY-01/S119 a scanner and an Enter that is held down decide nothing, and the focus is never lost', async () => {
  await open()
  ;[...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label') === takeBox)?.focus()
  await scan('2000000000022')
  expect(dialog()).toBeUndefined()
  await press('Enter')
  await settle()
  await scan('2000000000039')
  await press('Enter', { repeat: true })
  ;[...document.querySelectorAll<HTMLElement>('[role=dialog] button')].at(-1)?.focus()
  await scan('2000000000046')
  await press('Enter', { repeat: true })
  await settle()
  expect([sent, dialog() !== undefined]).toEqual([[], true])
  await press('Enter')
  await settle()
  expect(sent).toHaveLength(1)
  expect(document.activeElement?.textContent).toContain(`รับแล้ว: ${boxFull}`)
})

test.each([200, 1500])('BUY-01/S119 Enter twice on declining, %i ms apart, only opens it, and the keyboard alone gets to the end', async (after) => {
  await open()
  ;[...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label') === declineBox)?.focus()
  await press('Enter')
  await soon()
  waited += after
  await press('Enter', { at: performance.now() })
  await settle()
  expect([sent, find('[role=dialog]').contains(document.activeElement)]).toEqual([[], true])
  for (let i = 0; i < 5 && document.activeElement !== reason(); i++) await press('Tab')
  await scan('2000000000053')
  await settle()
  expect([sent, document.activeElement === reason()]).toEqual([[], true])
  await press('Enter')
  await settle()
  expect([sent.length, document.activeElement?.textContent.includes(`ไม่รับแล้ว: ${boxFull}`)]).toEqual([1, true])
})

test('BUY-01/S119 a double click that leads to declining does not decline', async () => {
  await open()
  await push(takeBox)
  one(9).unitNow = null
  await push(yes)
  await push('ไปที่ไม่รับ', soon)
  await push(no, soon)
  expect([sent, dialog()?.includes('เหตุผลที่ไม่รับ')]).toEqual([[], true])
  await settle()
  await push(no)
  expect(sent).toEqual([{ id: 9, isTaken: false }])
})
