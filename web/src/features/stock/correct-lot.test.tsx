// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Lot, LotChange, LotCorrection, SameLot } from '@/api/api.gen.schemas'
import { choose, click, described, mount, press, scan } from '@/ui/testing'
import { CorrectLot } from './correct-lot'

// Every number, name and day here is made up.
const fresh: Lot = { id: 7, productId: 1, lotNo: 'MADE-UP 1', madeOn: null, expiresOn: '2099-12-31', isExpired: false, receivedAt: '2026-12-01T03:00:00Z', version: 0 }
const change = (version: number, rest: Partial<LotChange> = {}): LotChange => ({ version, at: '2026-12-02T03:00:00Z', by: 'สมมติ สอง', reason: `เหตุผล ${version}`, before: { lotNo: null, madeOn: null, expiresOn: '2098-01-31' }, after: { lotNo: 'MADE-UP 1', madeOn: null, expiresOn: '2098-01-31' }, ...rest })
const same = (id: number, rest: Partial<SameLot> = {}): SameLot => ({ id, lotNo: 'MADE-UP 1', expiresOn: '2099-12-31', receivedAt: '2026-11-01T03:00:00Z', isExpiryDifferent: false, ...rest })
type Reply = { status: number; body: unknown } | 'no answer'
let lot: Lot
let pages: Record<string, { changes: LotChange[]; next?: number } | undefined>
let sent: LotCorrection[]
/** What the server says to each correction, one after the other. */
let replies: Reply[]
let closed: (string | undefined)[]

beforeEach(() => {
  lot = fresh
  pages = { '': { changes: [] } }
  sent = []
  replies = []
  closed = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      sent.push(JSON.parse(init.body as string))
      const reply = replies.shift() ?? 'no answer'
      if (reply === 'no answer') throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify(reply.body), { status: reply.status })
    }
    const page = pages[path.replace('/api/lots/7', '')]
    return new Response(JSON.stringify(page ? { lot, ...page } : { code: 'busy', message: 'ไม่ว่าง' }), { status: page ? 200 : 503 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const text = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)!
const push = async (name: string) => { await click(button(name)); await settle() }
const labelled = (name: string) => [...document.querySelectorAll('label')].find((each) => each.textContent?.startsWith(name))!
const field = (name: string) => document.getElementById(labelled(name).htmlFor) as HTMLInputElement
const type = (name: string, value: string) => choose(field(name), value)
const under = (name: string) => described(field(name)).join(' ')
/** Ticks the box whose words begin like this. */
const tick = async (name: string) => { await click(labelled(name).querySelector<HTMLElement>('input[type=checkbox]')!) }
const saved = (rest: Partial<Lot>, sameLots: SameLot[] = [], hasMoreSameLots = false): Reply => ({ status: 200, body: { lot: lot = { ...lot, version: lot.version + 1, ...rest }, isChanged: true, sameLots, hasMoreSameLots } })
const conflict = (code: string): Reply => ({ status: 409, body: { code, message: 'สมมติ', lot } })

function Opener() {
  const [isOpen, setIsOpen] = useState(false)
  return <><button onClick={() => setIsOpen(true)}>เปิด</button>{isOpen && <CorrectLot lotId={7} name="Made-up A" onClose={(said) => { closed.push(said); setIsOpen(false) }} />}</>
}
async function open() {
  await mount(<QueryClientProvider client={new QueryClient()}><Opener /></QueryClientProvider>)
  button('เปิด').focus()
  await push('เปิด')
}

test('STK-11/S17 the history says what it was, who, when and why, page by page, and what nobody knows', async () => {
  pages = { '': { changes: [change(52), change(3, { by: null })], next: 3 }, '?before=3': undefined }
  await open()
  for (const said of ['แก้ Lot: Made-up A', '2 ธ.ค. 2569 10:00 · สมมติ สอง', 'เลข Lot: ไม่ทราบ → MADE-UP 1', 'เหตุผล: เหตุผล 52', '10:00 · ไม่ทราบ', 'เห็น 2 ครั้ง ยังมีอีก']) expect(text()).toContain(said)
  expect(text()).not.toContain('วันหมดอายุ: 31 ม.ค. 2641') // it did not change
  expect(document.querySelectorAll('[role=dialog] li:first-child bdi')).toHaveLength(2) // so that the old one stays before the arrow in any script
  await push('ดูครั้งก่อนหน้า')
  expect(text()).toContain('ไม่ว่าง')
  pages['?before=3'] = { changes: [change(1)] }
  await push('ลองใหม่')
  expect(text()).toContain('เห็น 3 ครั้ง ครบแล้ว')
  expect(button('ดูครั้งก่อนหน้า')).toBeUndefined()
})

test('STK-11/S17 without an answer nothing can be typed, and it can be tried again', async () => {
  pages = {}
  await open()
  expect([text().includes('ไม่ว่าง'), document.querySelector('input')]).toEqual([true, null])
  pages = { '': { changes: [] } }
  await push('ลองใหม่')
  expect(field('เลข Lot').value).toBe('MADE-UP 1')
  expect(text()).toContain('ยังไม่เคยแก้ตั้งแต่รับเข้า')
})

test('STK-11/S18 only what was changed is sent, and unknown is a choice and not an empty field', async () => {
  await open()
  await push('บันทึก')
  expect(text()).toContain('ไม่มีช่องใดต่างจากค่าตอนนี้')
  await type('เลข Lot', '')
  await push('บันทึก')
  expect(under('เลข Lot')).toContain('ถ้าไม่ทราบ ให้กด')
  expect(under('เหตุผล')).toContain('ใส่เหตุผลที่แก้')
  await tick('ไม่ทราบเลข Lot')
  await type('วันผลิต', '2026-01-31')
  await type('เหตุผล', 'ดูจากกล่อง')
  expect(sent).toEqual([])
  replies = [saved({ lotNo: null, madeOn: '2026-01-31' })]
  await push('บันทึก')
  expect(sent).toEqual([{ version: 0, reason: 'ดูจากกล่อง', madeOn: '2026-01-31', clear: ['lotNo'] }])
  expect(closed).toEqual(['บันทึก Lot แล้ว: Made-up A'])
})

test('STK-11/S19 a day is shown as the program reads it, and what is wrong stands under its field', async () => {
  await open()
  await type('วันหมดอายุ', '2027-08-31')
  expect(under('วันหมดอายุ')).toContain('31 ส.ค. 2570 บนกล่องคือ 08/70')
  await type('เหตุผล', 'ดูจากกล่อง')
  await type('วันหมดอายุ', '2570-08-31')
  await push('บันทึก')
  expect(under('วันหมดอายุ')).toContain('ค.ศ.')
  expect(sent).toEqual([])
  await type('วันหมดอายุ', '2027-08-31')
  await type('วันผลิต', '2028-01-01')
  await tick('ไม่ทราบเลข Lot')
  replies = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'expiresOn', message: 'วันหมดอายุอยู่ก่อนวันผลิต' }, { field: 'clear.0', message: 'ล้างไม่ได้' }] } }]
  await push('บันทึก')
  expect([under('วันหมดอายุ').includes('อยู่ก่อนวันผลิต'), under('เลข Lot').includes('ล้างไม่ได้')]).toEqual([true, true])
  expect(closed).toEqual([])
})

const over = { ...fresh, expiresOn: '2020-01-31', isExpired: true }
test.each<[string, string, Lot, () => Promise<unknown>, string[], Partial<LotCorrection>]>([
  ['STK-11/S20 a last day that is over', 'lot_expired', fresh, () => type('วันหมดอายุ', '2020-05-31'), ['31 พ.ค. 2563', 'จะขาย Lot นี้ไม่ได้'], { expiresOn: '2020-05-31', expiredSeen: '2020-05-31' }],
  ['STK-11/S21 a lot that would be sold again until another day', 'lot_sellable_again', over, () => type('วันหมดอายุ', '2099-05-31'), ['31 ม.ค. 2563', 'กลับมาขายได้จนถึง 31 พ.ค. 2642'], { expiresOn: '2099-05-31', sellableAgainSeen: '2020-01-31' }],
  ['STK-11/S21 a lot that would be sold again without a last day', 'lot_sellable_again', over, () => tick('ไม่ทราบวันหมดอายุ'), ['31 ม.ค. 2563', 'กลับมาขายได้ โดยโปรแกรมไม่รู้ว่าหมดอายุเมื่อไร'], { clear: ['expiresOn'], sellableAgainSeen: '2020-01-31' }],
])('%s is asked about, and only a person answers', async (_, code, now, fill, says, answered) => {
  lot = now
  await open()
  await fill()
  await type('เหตุผล', 'ดูจากกล่อง')
  replies = [conflict(code), conflict(code), saved({ expiresOn: answered.expiresOn ?? null })]
  await push('บันทึก')
  for (const said of [...says, 'ยังไม่ได้บันทึก']) expect(text()).toContain(said)
  await push('บันทึก')
  expect(sent).toEqual([{ version: 0, reason: 'ดูจากกล่อง', ...answered, expiredSeen: undefined, sellableAgainSeen: undefined }])
  expect(document.activeElement?.getAttribute('role')).toBe('checkbox')
  // What was answered was about other values.
  await tick('ตรวจกับกล่องแล้ว')
  await type('เลข Lot', 'MADE-UP 2')
  expect(labelled('ตรวจกับกล่องแล้ว')).toBeUndefined()
  await push('บันทึก')
  expect(sent[1]).toEqual({ version: 0, reason: 'ดูจากกล่อง', lotNo: 'MADE-UP 2', ...answered, expiredSeen: undefined, sellableAgainSeen: undefined })
  await tick('ตรวจกับกล่องแล้ว')
  await push('บันทึก')
  expect(sent[2]).toEqual({ version: 0, reason: 'ดูจากกล่อง', lotNo: 'MADE-UP 2', ...answered })
  expect(closed).toHaveLength(1)
})

test('STK-11/S22 who takes the last day away is told before it is saved', async () => {
  await open()
  expect(text()).not.toContain('จะไม่รู้')
  await tick('ไม่ทราบวันหมดอายุ')
  expect(text()).toContain('โปรแกรมจะไม่รู้ว่า Lot นี้หมดอายุเมื่อไร')
  expect(text()).toContain('ยังขายได้ต่อ')
  expect(sent).toEqual([])
})

test('STK-11/S23 a lot whose year was wrong before says at once that its day must be put right too', async () => {
  lot = { ...fresh, madeOn: '0026-01-31' }
  await open()
  expect(text()).toContain('ปีของวันผลิตเดิมผิด ต้องแก้ด้วยจึงจะบันทึกได้')
  await type('เลข Lot', 'MADE-UP 2')
  await type('เหตุผล', 'ดูจากกล่อง')
  await push('บันทึก')
  expect([sent.length, under('วันผลิต').includes('ใส่วันจากกล่อง หรือกด “ไม่ทราบวันผลิต”')]).toEqual([0, true])
  await tick('ไม่ทราบวันผลิต')
  replies = [saved({ lotNo: 'MADE-UP 2', madeOn: null })]
  await push('บันทึก')
  expect(sent[0]).toEqual({ version: 0, reason: 'ดูจากกล่อง', lotNo: 'MADE-UP 2', clear: ['madeOn'] })
})

test.each([['409 changed', false], ['200 with what somebody saved after that', true]])('STK-11/S24 %s: what is there now, who did it, and nothing is lost or said to be saved', async (_, isLater) => {
  await open()
  await type('เลข Lot', 'MINE')
  await type('เหตุผล', 'ดูจากกล่อง')
  if (isLater) {
    replies = ['no answer']
    await push('บันทึก')
  }
  const version = isLater ? 2 : 1
  lot = { ...fresh, version, lotNo: 'THEIRS', madeOn: '2026-02-01' }
  pages[''] = { changes: [change(version, { reason: 'ของคนอื่น', after: { ...lot } })] }
  replies = [isLater ? { status: 200, body: { lot, isChanged: true, sameLots: [], hasMoreSameLots: false } } : conflict('changed')]
  await push('บันทึก')
  for (const said of ['THEIRS', 'สมมติ สอง แก้เมื่อ 2 ธ.ค. 2569 10:00']) expect(text()).toContain(said)
  expect([field('เลข Lot').value, field('วันผลิต').value, closed]).toEqual(['MINE', '2026-02-01', []])
  expect(text()).not.toContain('บันทึก Lot แล้ว')
  const before = sent.length
  await push('บันทึก')
  expect(sent).toHaveLength(before)
  await tick('ดูค่าตอนนี้แล้ว')
  replies = [saved({ lotNo: 'MINE' })]
  await push('บันทึก')
  expect(sent.at(-1)).toEqual({ version, reason: 'ดูจากกล่อง', lotNo: 'MINE' })
  expect(closed).toHaveLength(1)
})

test('STK-11/S18 STK-11/S24 a field that is back at what it was takes nothing back from who corrected it meanwhile', async () => {
  await open()
  await type('วันหมดอายุ', '2098-01-31')
  await type('วันหมดอายุ', '2099-12-31')
  await type('วันผลิต', '2026-01-31')
  await type('วันผลิต', '')
  await type('เลข Lot', 'MINE')
  await type('เหตุผล', 'ดูจากกล่อง')
  lot = { ...fresh, version: 1, madeOn: '2026-02-01', expiresOn: '2027-01-31' }
  replies = [conflict('changed'), saved({ lotNo: 'MINE' })]
  await push('บันทึก')
  expect([field('วันผลิต').value, field('วันหมดอายุ').value]).toEqual(['2026-02-01', '2027-01-31'])
  await tick('ดูค่าตอนนี้แล้ว')
  await push('บันทึก')
  expect(sent[1]).toEqual({ version: 1, reason: 'ดูจากกล่อง', lotNo: 'MINE' })
})

test('STK-11/S24 STK-11/S25 who goes back to the old value after a save without an answer still means it', async () => {
  await open()
  await type('วันหมดอายุ', '2098-01-31')
  await type('เลข Lot', 'MINE')
  await type('เหตุผล', 'ดูจากกล่อง')
  await push('บันทึก')
  await type('วันหมดอายุ', '2099-12-31')
  lot = { ...fresh, version: 1, lotNo: 'MINE', expiresOn: '2098-01-31' } // it was saved
  replies = [conflict('changed'), saved({ expiresOn: '2099-12-31' })]
  await push('บันทึก')
  await tick('ดูค่าตอนนี้แล้ว')
  await push('บันทึก')
  expect(sent[2]).toEqual({ version: 1, reason: 'ดูจากกล่อง', expiresOn: '2099-12-31' })
})

test('STK-11/S20 STK-11/S24 who saw what somebody else saved has not answered that the lot is over', async () => {
  await open()
  await type('วันหมดอายุ', '2020-05-31')
  await type('เหตุผล', 'ดูจากกล่อง')
  lot = { ...fresh, version: 1, lotNo: 'THEIRS' }
  replies = [conflict('changed'), conflict('lot_expired')]
  await push('บันทึก')
  await tick('ดูค่าตอนนี้แล้ว')
  await push('บันทึก')
  expect(text()).toContain('ผ่านไปแล้ว ยังไม่ได้บันทึก')
  await push('บันทึก')
  expect(sent).toHaveLength(2)
})

test('STK-11/S18 when the server finds nothing that differs, it is not said to be saved', async () => {
  await open()
  await type('เลข Lot', 'MADE-UP 1 ')
  await type('เหตุผล', 'ดูจากกล่อง')
  replies = [{ status: 200, body: { lot, isChanged: false, sameLots: [], hasMoreSameLots: false } }]
  await push('บันทึก')
  expect(text()).toContain('ไม่มีอะไรเปลี่ยน')
  await push('ไม่ทำ')
  expect(closed).toEqual([undefined])
})

test('STK-11/S25 without an answer nobody knows, and the next press sends the same again', async () => {
  await open()
  await type('เลข Lot', 'MADE-UP 2')
  await type('เหตุผล', 'ดูจากกล่อง')
  await push('บันทึก')
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  replies = [saved({ lotNo: 'MADE-UP 2' })]
  await push('บันทึก')
  expect(sent[1]).toEqual(sent[0])
  expect(closed).toEqual(['บันทึก Lot แล้ว: Made-up A'])
})

test('STK-11/S25 who closes it then is told that nobody knows', async () => {
  await open()
  await type('เลข Lot', 'MADE-UP 2')
  await type('เหตุผล', 'ดูจากกล่อง')
  await push('บันทึก')
  await push('ไม่ทำ')
  expect(closed[0]).toContain('ไม่ทราบว่าบันทึก Lot แล้วหรือยัง')
})

test('STK-11/S26 other lots with the number are told of, and stay apart', async () => {
  await open()
  await type('เลข Lot', 'made-up 1')
  await type('เหตุผล', 'ดูจากกล่อง')
  replies = [saved({ lotNo: 'made-up 1' }, [same(8, { lotNo: 'made-up 1' }), same(9, { expiresOn: '2098-12-31', isExpiryDifferent: true }), same(10, { lotNo: 'made-up 1', expiresOn: null, isExpiryDifferent: null })], true)]
  await push('บันทึก')
  expect(closed).toEqual([])
  expect(text()).toContain('บันทึกแล้ว เลขตรงกับ Lot อื่นของสินค้านี้ ยอดไม่รวมกัน')
  expect(text()).toContain('ยังมีอีก')
  const lines = [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent)
  expect(lines).toEqual([
    'made-up 1 รับเข้า 1 พ.ย. 2569 · หมดอายุ 31 ธ.ค. 2642 เหมือนกัน',
    'MADE-UP 1 รับเข้า 1 พ.ย. 2569 · หมดอายุ 31 ธ.ค. 2641 ต่างกัน อาจมีวันผิด · เขียนเลขไม่เหมือนกัน อาจเป็น Lot เดียวกัน',
    'made-up 1 รับเข้า 1 พ.ย. 2569 · หมดอายุ ไม่ทราบ เทียบกับ Lot นี้ไม่ได้ เพราะไม่ทราบวัน',
  ])
  await push('ปิด')
  expect(closed).toEqual(['บันทึก Lot แล้ว: Made-up A'])
})

test('STK-11/S28 the keyboard does all of it, and neither a scanner nor a held Enter saves or answers', async () => {
  await open()
  expect(document.activeElement).toBe(field('เลข Lot'))
  await type('วันหมดอายุ', '2020-05-31')
  await type('เหตุผล', 'ดูจากกล่อง')
  replies = [conflict('lot_expired'), saved({ expiresOn: '2020-05-31' })]
  field('เหตุผล').focus()
  await scan()
  await press('Enter', { repeat: true })
  expect(sent).toHaveLength(0)
  await press('Enter')
  await settle()
  await press('Enter')
  await settle()
  expect([sent.length, document.activeElement?.getAttribute('role')]).toEqual([1, 'checkbox'])
  await scan()
  await settle()
  expect(sent).toHaveLength(1)
  await tick('ตรวจกับกล่องแล้ว') // Space does it too: ui/S13
  button('บันทึก').focus()
  await press('Enter')
  await settle()
  expect([sent.length, document.activeElement?.textContent]).toEqual([2, 'เปิด'])
})

test.each(['it was cleared', 'it was not', 'nobody can tell'])('BUY-05/S39 the day comes back when it was said to be unknown without an answer: %s', async (what) => {
  await open()
  await tick('ไม่ทราบวันหมดอายุ')
  await type('เหตุผล', 'ดูจากกล่อง')
  await push('บันทึก')
  if (what === 'it was cleared') lot = { ...fresh, version: 1, expiresOn: null }
  if (what === 'nobody can tell') pages = {}
  await tick('ไม่ทราบวันหมดอายุ')
  expect(field('วันหมดอายุ').value).toBe('2099-12-31')
  await push('บันทึก')
  expect([sent.length, field('วันหมดอายุ').value, closed]).toEqual([1, '2099-12-31', []])
  expect(text()).toContain({ 'it was cleared': 'อาจเป็นที่คุณส่งก่อนหน้า', 'it was not': 'ไม่มีอะไรให้บันทึก', 'nobody can tell': 'โหลดค่าตอนนี้ไม่ได้' }[what])
  if (what !== 'it was cleared') return
  await tick('ดูค่าตอนนี้แล้ว')
  replies = [saved({ expiresOn: '2099-12-31' })]
  await push('บันทึก')
  expect(sent[1]).toEqual({ version: 1, reason: 'ดูจากกล่อง', expiresOn: '2099-12-31' })
})
