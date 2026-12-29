// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { PharmacistPost, PharmacistPostInput } from '@/api/api.gen.schemas'
import { choose, click, find, mount } from '@/ui/testing'
import { DutyPage, DutyToday } from './duty-page'

// Everybody here, and every number, is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const [one, two] = [{ id: 1, name: 'สมมติ หนึ่ง' }, { id: 2, name: 'สมมติ สอง' }]
const input = (rest: Partial<PharmacistPostInput> = {}): PharmacistPostInput => ({ staffId: 1, type: 'in_charge', replacesStaffId: null, startsOn: '2026-12-01', endsOn: null, notifiedOn: null, noticeRef: null, ...rest })
const post = (id: number, state: PharmacistPost['state'], staff: string, rest: Partial<PharmacistPostInput> = {}, replacesStaff: string | null = null): PharmacistPost =>
  ({ id, state, staff, replacesStaff, post: input(rest), savedAt: '2026-12-02T03:05:00Z', savedBy: 'สมมติ เจ้าของ', replacesId: null, reason: null })
let posts: PharmacistPost[]
let pharmacists: { id: number; name: string }[]
let sent: PharmacistPostInput[]
/** What was changed or cancelled: the end of the address, and what was sent. */
let changes: [string, unknown][]
/** What came with each of sent after the address. */
let queries: string[]
/** What the server says to the next saves, and to the list from now on. */
let replies: Reply[]
let list: Reply | undefined
/** What it does with a save, also when the answer gets lost. */
let does: (its: PharmacistPostInput) => void
let hold: Promise<void> | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T20:00:00Z') }) // the 29th in Thailand
  posts = []
  pharmacists = [one, two]
  sent = []
  changes = []
  queries = []
  replies = []
  list = undefined
  does = nothing
  hold = undefined
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
    let reply = list ?? { status: 200, body: { posts, pharmacists } }
    if (method === 'POST') {
      const its = JSON.parse(String(body)) as PharmacistPostInput
      const [, change] = /pharmacist-posts\/(.+)$/.exec(url) ?? []
      if (change) changes.push([change, its])
      else { sent.push(its); queries.push(url.split('?')[1] ?? '') }
      await hold
      does(its)
      reply = replies.shift() ?? { status: 204 }
    }
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
  return () => { vi.useRealTimers() }
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
/** After vi.useFakeTimers with setInterval. */
const aMinute = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(60_000) }); await settle() }
const onStaff = vi.fn()
const onRecord = vi.fn()
async function open(page = <DutyPage title="เภสัชกรผู้มีหน้าที่" onStaff={onStaff} />) {
  onStaff.mockClear()
  onRecord.mockClear()
  await mount(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>)
  await settle()
}
const text = () => document.body.textContent
const button = (name: string) => [...document.querySelectorAll<HTMLElement>('button')].filter((each) => each.textContent === name).at(-1)
async function push(name: string) {
  const found = button(name)
  if (!found) throw new Error(`no ${name} in ${text()}`)
  await click(found)
  await settle()
}
const field = (label: string) => {
  const its = [...document.querySelectorAll('label')].find((each) => each.textContent === label)
  if (!its) throw new Error(`no field ${label}`)
  return find<HTMLInputElement>(`[id="${its.htmlFor}"]`)
}
const hears = (label: string) => (field(label).getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent)
const options = (label: string) => [...field(label).querySelectorAll('option')].map((each) => each.textContent)
const isOpen = () => document.querySelector('[role=dialog]') !== null
const table = (label: string) => document.querySelector(`[aria-label="${label}"]`)?.textContent ?? ''
const nothing = () => {}
const nobody = 'วันนี้ยังไม่มีเภสัชกรผู้มีหน้าที่ สาขานี้ขายยาอันตรายและยาควบคุมพิเศษไม่ได้'
const save = 'บันทึกผู้มีหน้าที่'

test('SYS-04/S12 who is in charge now, who begins later and who was, with days in Thai years and nothing made up', async () => {
  posts = [
    post(4, 'later', two.name, { staffId: 2, startsOn: '2027-01-05' }),
    post(3, 'now', two.name, { staffId: 2, type: 'substitute', replacesStaffId: 1, startsOn: '2026-12-20', endsOn: '2027-01-02', notifiedOn: '2026-12-18', noticeRef: 'สมมติ-1' }, one.name),
    post(2, 'now', one.name),
    post(1, 'over', one.name, { startsOn: '2025-01-01', endsOn: '2025-12-31' }),
  ]
  await open()
  const now = table('ผู้มีหน้าที่และผู้แทนตอนนี้')
  expect(now).toContain('ผู้แทน แทน สมมติ หนึ่ง')
  for (const each of ['20 ธ.ค. 2569', '2 ม.ค. 2570', '18 ธ.ค. 2569', 'เลขอ้าง สมมติ-1', 'สมมติ เจ้าของ', '2 ธ.ค. 2569 10:05']) expect(now).toContain(each)
  const row = [...document.querySelectorAll('tbody tr')].find((each) => each.textContent.includes('ผู้มีหน้าที่ปฏิบัติการ'))
  expect(row?.textContent.match(/ไม่ทราบ/g)).toHaveLength(3)
  expect(text()).not.toContain('ไม่มีกำหนด')
  expect(table('ผู้มีหน้าที่และผู้แทนที่จะเริ่ม')).toContain('5 ม.ค. 2570')
  expect(find<HTMLDetailsElement>('details').open).toBe(false)
  expect(find('details').textContent).toContain('ช่วงที่ผ่านมา (1)')
  expect(find('details').textContent).toContain('31 ธ.ค. 2568')
  expect(text()).not.toContain(nobody)
})

test('SYS-04/S13 a post of somebody who may not be in one any more is not in use, and does not count', async () => {
  posts = [post(2, 'later', 'สมมติ สาม', { staffId: 3, startsOn: '2027-01-05' }), post(1, 'now', 'สมมติ สาม', { staffId: 3 })]
  await open()
  for (const label of ['ผู้มีหน้าที่และผู้แทนตอนนี้', 'ผู้มีหน้าที่และผู้แทนที่จะเริ่ม']) expect(table(label)).toContain('ใช้ไม่ได้ไม่ใช่เภสัชกรของสาขานี้ที่ทำงานอยู่และมีเลขใบประกอบ')
  expect(text()).toContain(nobody)
})

test('SYS-04/S14 the only pharmacist is saved with two presses, from today in Thailand', async () => {
  pharmacists = [one]
  does = (its) => { posts = [post(1, 'now', one.name, its)] }
  await open()
  await push(save)
  for (const label of ['วันสิ้นสุด', 'วันที่แจ้ง', 'เลขอ้างการแจ้ง']) expect(hears(label)).toEqual(['เว้นได้ถ้าไม่ทราบ ใส่ภายหลังได้'])
  await push(save)
  expect(sent).toEqual([input({ startsOn: '2026-12-29' })])
  expect(isOpen()).toBe(false)
  expect(text()).toContain('บันทึกแล้ว: สมมติ หนึ่ง เป็นผู้มีหน้าที่ปฏิบัติการ ตั้งแต่ 29 ธ.ค. 2569')
  expect(text()).not.toContain(nobody)
})

test('SYS-04/S14 with more pharmacists nobody is chosen, and only they can be', async () => {
  posts = [post(1, 'over', 'สมมติ สาม', { staffId: 3 })]
  await open()
  await push(save)
  expect(field('เภสัชกร').value).toBe('')
  expect(options('เภสัชกร')).toEqual(['เลือกเภสัชกร', one.name, two.name])
})

test('SYS-04/S15 a substitute is saved with whom they stand in for, the days and the number', async () => {
  posts = [post(2, 'now', one.name), post(1, 'over', 'สมมติ สาม', { staffId: 3 })]
  await open()
  await push('บันทึกผู้แทน')
  expect(field('แทนใคร').value).toBe('1')
  expect(options('แทนใคร')).toEqual(['เลือกคนที่ถูกแทน', one.name, 'สมมติ สาม', two.name])
  await choose(field('ผู้แทน'), '1')
  expect(field('แทนใคร').value).toBe('')
  expect(options('แทนใคร')).not.toContain(one.name)
  await choose(field('ผู้แทน'), '2')
  await choose(field('แทนใคร'), '3')
  await choose(field('วันเริ่ม'), '2027-01-01')
  await choose(field('วันสิ้นสุด'), '2027-01-31')
  await choose(field('วันที่แจ้ง'), '2026-12-28')
  expect(hears('วันสิ้นสุด')).toEqual(['คือ 31 ม.ค. 2570'])
  await choose(field('เลขอ้างการแจ้ง'), ' สมมติ-2 ')
  await push('บันทึกผู้แทน')
  expect(sent).toEqual([input({ staffId: 2, type: 'substitute', replacesStaffId: 3, startsOn: '2027-01-01', endsOn: '2027-01-31', notifiedOn: '2026-12-28', noticeRef: 'สมมติ-2' })])
})

test('SYS-04/S16 what the server says stands at each field, and what was typed stays', async () => {
  const wrong = { staffId: 'เลือกเภสัชกร', replacesStaffId: 'เลือกว่าแทนใคร', startsOn: 'ใส่วันเริ่ม', endsOn: 'ไม่เกิน 60 วัน', notifiedOn: 'ต้องแจ้งก่อนวันเริ่ม', noticeRef: 'ยาวเกิน' }
  replies = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลยังไม่ถูกต้อง', fields: Object.entries(wrong).map(([name, message]) => ({ field: name, message })) } }]
  await open()
  await push('บันทึกผู้แทน')
  await choose(field('วันสิ้นสุด'), '2027-06-30')
  await choose(field('เลขอ้างการแจ้ง'), 'สมมติ-3')
  await push('บันทึกผู้แทน')
  for (const [at, label] of ['ผู้แทน', 'แทนใคร', 'วันเริ่ม', 'วันสิ้นสุด', 'วันที่แจ้ง', 'เลขอ้างการแจ้ง'].entries()) expect(hears(label)[0]).toBe(Object.values(wrong)[at])
  expect(document.activeElement).toBe(field('ผู้แทน'))
  expect([field('วันสิ้นสุด').value, field('เลขอ้างการแจ้ง').value]).toEqual(['2027-06-30', 'สมมติ-3'])
  await push('บันทึกผู้แทน')
  expect(sent).toHaveLength(2)
  expect(isOpen()).toBe(false)
})

test('SYS-04/S17 pressed twice while it is sent, it goes once', async () => {
  pharmacists = [one]
  let go = nothing
  hold = new Promise((done) => { go = done })
  await open()
  await push(save)
  await push(save)
  await click(find('[role=dialog] button[type=submit]'))
  go()
  await settle()
  expect(sent).toHaveLength(1)
  expect(isOpen()).toBe(false)
})

test.each<Reply>(['no answer', { status: 502 }])('SYS-04/S17 the answer %j to a save that is there counts as saved, and to another one nobody knows', async (lost) => {
  pharmacists = [one]
  replies = [lost, lost]
  await open()
  await push(save)
  await push(save)
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  does = (its) => { posts = [post(1, 'now', one.name, its)] }
  await push(save)
  expect(sent[1]).toEqual(sent[0])
  expect(isOpen()).toBe(false)
  expect(text()).toContain('บันทึกแล้ว: สมมติ หนึ่ง')
})

test('SYS-04/S17 what was changed after a lost answer is not sent before it is known what came of the first', async () => {
  pharmacists = [one]
  replies = ['no answer']
  await open()
  await push(save)
  does = (its) => { posts = [post(1, 'now', one.name, its)]; list = 'no answer' }
  await push(save)
  await choose(field('วันเริ่ม'), '2026-12-01')
  await push(save)
  expect(text()).toContain('ยังไม่ทราบว่าครั้งก่อนบันทึกแล้วหรือยัง')
  list = undefined
  await push(save)
  expect(text()).toContain('ครั้งก่อนบันทึกไว้แล้ว ที่กรอกตอนนี้ยังไม่ได้บันทึก')
  expect(field('วันเริ่ม').value).toBe('2026-12-01')
  expect(sent).toHaveLength(1)
  await push(save)
  expect(sent.map(({ startsOn }) => startsOn)).toEqual(['2026-12-29', '2026-12-01'])
})

// As internal/modules/org/text.go keeps them. Made up.
test.each([['that shows nothing', 'กข\u200B-1', 'กข-1'], ['with the vowel am in two parts', 'น\u0E4D\u0E49า-1', 'น้ำ-1'], ['with two e for ae', 'เเก-1', 'แก-1']])('SYS-04/S17 a number %s is found again as the server keeps it', async (_, number, kept) => {
  pharmacists = [one]
  replies = ['no answer']
  await open()
  await push(save)
  await choose(field('เลขอ้างการแจ้ง'), number)
  does = (its) => { posts = [post(1, 'now', one.name, { ...its, noticeRef: kept })]; list = 'no answer' }
  await push(save)
  list = undefined
  await choose(field('วันเริ่ม'), '2026-12-01')
  await push(save)
  expect(text()).toContain('ครั้งก่อนบันทึกไว้แล้ว')
  expect(sent).toHaveLength(1)
})

test.each([save, 'บันทึกผู้แทน'])('SYS-04/S17 closed after a lost answer and opened again with %s, it still looks for the first before it sends', async (again) => {
  replies = ['no answer']
  await open()
  await push(save)
  await choose(field('เภสัชกร'), '1')
  does = (its) => { posts = [post(1, 'now', one.name, its)]; list = 'no answer' }
  await push(save)
  await push('ไม่บันทึก')
  expect(isOpen()).toBe(false)
  await push(again)
  await choose(field(again === save ? 'เภสัชกร' : 'ผู้แทน'), '2')
  await push(again)
  expect(text()).toContain('ยังไม่ทราบว่าครั้งก่อนบันทึกแล้วหรือยัง')
  expect(sent).toHaveLength(1)
  list = undefined
  await push(again)
  expect(text()).toContain('ครั้งก่อนคือ สมมติ หนึ่ง เป็นผู้มีหน้าที่ปฏิบัติการ ตั้งแต่ 29 ธ.ค. 2569')
  expect(sent).toHaveLength(1)
  await push(again)
  expect(sent.map(({ staffId }) => staffId)).toEqual([1, 2])
})

test('SYS-04/S18 a day without anybody is told here and on the page of the shop, with the way to save one', async () => {
  posts = [post(1, 'over', one.name)]
  await open()
  expect(text()).toContain(nobody)
  expect(button(save)).toBeDefined()
  await open(<DutyToday onRecord={onRecord} onStaff={onStaff} />)
  await push('ไปบันทึกผู้มีหน้าที่')
  expect(onRecord).toHaveBeenCalledOnce()
})

test('SYS-04/S18 a shop without a pharmacist with a licence number is sent to the page of the staff', async () => {
  pharmacists = []
  await open()
  expect(text()).toContain('สาขานี้ยังไม่มีเภสัชกรที่ทำงานอยู่และมีเลขใบประกอบวิชาชีพ เพิ่มที่หน้าพนักงานก่อน')
  expect(button(save)).toBeUndefined()
  await push('ไปหน้าพนักงาน')
  expect(onStaff).toHaveBeenCalledOnce()
})

test('SYS-04/S18 who may not open the page of the staff is told whom to ask', async () => {
  pharmacists = []
  await open(<DutyPage title="เภสัชกรผู้มีหน้าที่" />)
  expect(text()).toContain('ให้เจ้าของเพิ่มที่หน้าพนักงานก่อน')
  expect(button('ไปหน้าพนักงาน')).toBeUndefined()
})

test('SYS-04/S18 with somebody in charge the page of the shop says who, and does not warn', async () => {
  posts = [post(1, 'now', one.name)]
  await open(<DutyToday onRecord={onRecord} onStaff={onStaff} />)
  expect(text()).toContain('เภสัชกรผู้มีหน้าที่วันนี้: สมมติ หนึ่ง')
  expect(text()).not.toContain('ไม่ได้')
})

test('SYS-04/S18 left open past midnight, both pages show who is in charge on the new day', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-12-28T16:59:30Z') })
  posts = [post(1, 'now', one.name, { endsOn: '2026-12-28' }), post(2, 'later', two.name, { staffId: 2, startsOn: '2026-12-29', endsOn: '2026-12-29' })]
  await open(<><DutyPage title="เภสัชกรผู้มีหน้าที่" /><DutyToday onRecord={onRecord} onStaff={onStaff} /></>)
  expect(text()).toContain('เภสัชกรผู้มีหน้าที่วันนี้: สมมติ หนึ่ง')
  posts = [{ ...posts[0]!, state: 'over' }, { ...posts[1]!, state: 'now' }]
  await aMinute()
  expect(text()).toContain('เภสัชกรผู้มีหน้าที่วันนี้: สมมติ สอง')
  expect(table('ผู้มีหน้าที่และผู้แทนตอนนี้')).toContain(two.name)
  posts = posts.map((each) => ({ ...each, state: 'over' }))
  await aMinute()
  expect(text().split(nobody)).toHaveLength(3)
})

test('SYS-04/S19 loading again without an answer leaves the warning on both pages', async () => {
  await open(<><DutyPage title="เภสัชกรผู้มีหน้าที่" /><DutyToday onRecord={onRecord} onStaff={onStaff} /></>)
  await push(save)
  replies = ['no answer']
  list = 'no answer'
  await push(save)
  expect(text().split(nobody)).toHaveLength(3)
  expect(text().match(/ที่เห็นอาจไม่ใช่ล่าสุด/g)).toHaveLength(2)
})

test('SYS-04/S19 a list that cannot be loaded says that nobody knows, and never that there is nobody', async () => {
  list = 'no answer'
  await open(<><DutyPage title="เภสัชกรผู้มีหน้าที่" /><DutyToday onRecord={onRecord} onStaff={onStaff} /></>)
  expect(text().match(/ไม่ทราบว่าวันนี้ใครเป็นเภสัชกรผู้มีหน้าที่/g)).toHaveLength(2)
  expect(text()).not.toContain(nobody)
  list = undefined
  posts = [post(1, 'now', one.name)]
  await push('ลองใหม่')
  expect(table('ผู้มีหน้าที่และผู้แทนตอนนี้')).toContain(one.name)
})

test.each<[string, Reply, string, boolean]>([
  ['without an answer keeps what was there', 'no answer', 'ที่เห็นอาจไม่ใช่ล่าสุด', true],
  ['after the right was taken shows nothing more', { status: 403, body: { code: 'forbidden', message: 'ไม่มีสิทธิ์' } }, 'ไม่มีสิทธิ์บันทึกเภสัชกรผู้มีหน้าที่แล้ว', false],
])('SYS-04/S19 loading again %s', async (_, reply, words, isThere) => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  posts = [post(1, 'now', one.name)]
  await open()
  await push(save)
  await choose(field('เภสัชกร'), '1')
  list = reply
  replies = [reply]
  await push(save)
  expect(text()).toContain(words)
  list = 'no answer'
  await aMinute()
  expect(table('ผู้มีหน้าที่และผู้แทนตอนนี้').includes(one.name)).toBe(isThere)
})

const ofRow = (label: string, name: string) => find<HTMLElement>(`[aria-label="${label}"] button[aria-label^="${name} "]`)
const [atNow, atLater] = ['ผู้มีหน้าที่และผู้แทนตอนนี้', 'ผู้มีหน้าที่และผู้แทนที่จะเริ่ม']
async function openRow(name: 'แก้' | 'ยกเลิก', label = atNow!) { await click(ofRow(label, name)); await settle() }
const willBeNobody = 'แล้ววันนี้จะไม่มีเภสัชกรผู้มีหน้าที่ สาขานี้จะขายยาอันตรายและยาควบคุมพิเศษไม่ได้'
/** What the server keeps when 1 is changed to these, or cancelled. */
const replace = (reason: string, rest: Partial<PharmacistPostInput> = {}, state: PharmacistPost['state'] = 'now') => {
  posts = [{ ...post(2, state, one.name, rest), replacesId: 1, reason, savedAt: '2026-12-28T20:00:00Z' }, { ...posts[0]!, state: 'replaced' }]
}

test('SYS-04/S26 an end is added to one that is in use, with why, and it is not lost when the server refuses', async () => {
  posts = [post(1, 'now', one.name, { notifiedOn: '2026-11-30', noticeRef: 'สมมติ-1' }), post(3, 'later', two.name, { staffId: 2, startsOn: '2027-01-05' }), post(4, 'over', one.name, { endsOn: '2026-12-02' })]
  await open()
  expect(document.querySelectorAll('button[aria-label^="แก้ "], button[aria-label^="ยกเลิก "]')).toHaveLength(4)
  expect(ofRow(atLater!, 'แก้')).toBeDefined()
  await openRow('แก้')
  expect(['เภสัชกร', 'วันเริ่ม', 'วันสิ้นสุด', 'วันที่แจ้ง', 'เลขอ้างการแจ้ง', 'เหตุผลที่แก้'].map((label) => field(label).value)).toEqual(['1', '2026-12-01', '', '2026-11-30', 'สมมติ-1', ''])
  const shown = vi.spyOn(Element.prototype, 'scrollIntoView')
  await push('บันทึกที่แก้')
  expect(text()).toContain('ยังไม่ได้แก้อะไร')
  expect((shown.mock.contexts.at(-1) as Element | undefined)?.textContent).toContain('ยังไม่ได้แก้อะไร')
  shown.mockRestore()
  expect(changes).toEqual([])
  await choose(field('วันสิ้นสุด'), '2027-02-28')
  replies = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลยังไม่ถูกต้อง', fields: [{ field: 'reason', message: 'ใส่เหตุผล' }] } }, { status: 422, body: { code: 'invalid', message: 'ข้อมูลยังไม่ถูกต้อง', fields: [{ field: 'details.endsOn', message: 'วันสิ้นสุดผิด' }] } }]
  await push('บันทึกที่แก้')
  expect([hears('เหตุผลที่แก้')[0], document.activeElement]).toEqual(['ใส่เหตุผล', field('เหตุผลที่แก้')])
  await choose(field('เหตุผลที่แก้'), ' รู้วันสิ้นสุด  สมมติ ')
  await push('บันทึกที่แก้')
  expect(hears('วันสิ้นสุด')[0]).toBe('วันสิ้นสุดผิด')
  await push('บันทึกที่แก้')
  expect(changes.at(-1)).toEqual(['1/change', { reason: 'รู้วันสิ้นสุด สมมติ', details: input({ endsOn: '2027-02-28', notifiedOn: '2026-11-30', noticeRef: 'สมมติ-1' }) }])
  expect(isOpen()).toBe(false)
  expect(text()).toContain('แก้แล้ว: สมมติ หนึ่ง เป็นผู้มีหน้าที่ปฏิบัติการ ตั้งแต่ 1 ธ.ค. 2569')
  expect(sent).toEqual([])
})

test('SYS-04/S26 who left stays in the field of their own post', async () => {
  posts = [post(1, 'now', 'สมมติ สาม', { staffId: 3 })]
  await open()
  await openRow('แก้')
  expect(field('เภสัชกร').value).toBe('3')
  expect(options('เภสัชกร')).toEqual(['เลือกเภสัชกร', 'สมมติ สาม', one.name, two.name])
})

test('SYS-04/S27 what was changed or cancelled is folded away with who did it, when and why', async () => {
  const [changed, cancelled] = [{ ...post(5, 'replaced', two.name, { staffId: 2 }), replacesId: 4, reason: 'ผิดวัน สมมติ', savedBy: 'สมมติ ผู้จัดการ' }, { ...post(6, 'cancelled', two.name, { staffId: 2 }), replacesId: 5, reason: 'ผิดคน สมมติ', savedAt: '2026-12-28T20:00:00Z' }]
  posts = [cancelled, changed, post(4, 'replaced', two.name, { staffId: 2, startsOn: '2026-12-03' }), post(1, 'now', one.name)]
  await open()
  expect([...document.querySelectorAll('details summary')].map((each) => each.textContent)).toEqual(['ที่แก้หรือยกเลิกแล้ว (2)'])
  const [last, before] = [...document.querySelectorAll('details tbody tr')].map((each) => each.textContent)
  expect(last).toContain('ยกเลิก: ผิดคน สมมติสมมติ เจ้าของ 29 ธ.ค. 2569 03:00')
  expect(before).toContain('แก้: ผิดวัน สมมติสมมติ ผู้จัดการ 2 ธ.ค. 2569 10:05')
  expect(table(atNow!)).not.toContain(two.name)
})

test('SYS-04/S28 a day that would be without anybody is told before it is pressed', async () => {
  posts = [post(1, 'now', one.name), post(3, 'later', two.name, { staffId: 2, startsOn: '2027-01-05' })]
  await open()
  await openRow('แก้')
  expect(text()).not.toContain(willBeNobody)
  await choose(field('วันสิ้นสุด'), '2026-12-28')
  expect(text()).toContain(`แก้แบบนี้${willBeNobody}`)
  await choose(field('วันสิ้นสุด'), '2026-12-29')
  expect(text()).not.toContain(willBeNobody)
  await choose(field('วันเริ่ม'), '2026-12-30')
  expect(text()).toContain(willBeNobody)
  await push('ไม่บันทึก')
  await openRow('ยกเลิก', atLater)
  expect(text()).not.toContain(willBeNobody)
  await push('ไม่ยกเลิก')
  await openRow('ยกเลิก')
  expect(text()).toContain(`ยกเลิก${willBeNobody}`)
  await choose(field('เหตุผลที่ยกเลิก'), 'ผิดคน สมมติ')
  replace('ผิดคน สมมติ', {}, 'cancelled')
  await push('ยกเลิกรายการ')
  expect(changes).toEqual([['1/cancel', { reason: 'ผิดคน สมมติ' }]])
  expect(text()).toContain('ยกเลิกแล้ว: สมมติ หนึ่ง')
  expect(text()).toContain(nobody)
  await mount(null)
  posts = [post(1, 'now', one.name), post(2, 'now', two.name, { staffId: 2 })]
  await open()
  await openRow('ยกเลิก')
  expect(text()).not.toContain(willBeNobody)
})

test('SYS-04/S29 a change or cancellation without an answer counts when it is there, and is sent as it was when it is not', async () => {
  posts = [post(1, 'now', one.name)]
  replies = ['no answer', 'no answer']
  await open()
  await openRow('ยกเลิก')
  await choose(field('เหตุผลที่ยกเลิก'), 'ผิดคน สมมติ')
  await push('ยกเลิกรายการ')
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  does = () => { replace('ผิดคน สมมติ', {}, 'cancelled') }
  await push('ยกเลิกรายการ')
  expect(changes[1]).toEqual(changes[0])
  expect([isOpen(), text().includes('ยกเลิกแล้ว: สมมติ หนึ่ง')]).toEqual([false, true])
  expect(text()).toContain('เครื่องขายยังนับรายการนี้จนกว่าจะดึงข้อมูลครั้งถัดไป')
})

test.each<[string, PharmacistPost['state'], boolean]>([['is there', 'now', false], ['was cancelled by somebody since', 'replaced', true]])('SYS-04/S29 a change without an answer that %s', async (_, state, isStillOpen) => {
  posts = [post(1, 'now', one.name)]
  replies = ['no answer']
  await open()
  await openRow('แก้')
  await choose(field('วันสิ้นสุด'), '2027-01-31')
  await choose(field('เหตุผลที่แก้'), 'สมมติ')
  does = () => { replace('สมมติ', { endsOn: '2027-01-31' }, state) }
  await push('บันทึกที่แก้')
  expect([isOpen(), text().includes('แก้แล้ว: สมมติ หนึ่ง')]).toEqual([isStillOpen, !isStillOpen])
})

test('SYS-04/S29 what somebody else changed first is told, and what they did does not count as from here', async () => {
  posts = [post(1, 'now', one.name)]
  replies = ['no answer', { status: 409, body: { code: 'changed', message: 'รายการนี้ถูกแก้' } }]
  does = () => { replace('ของคนอื่น สมมติ', { endsOn: '2027-01-31' }) }
  await open()
  await openRow('แก้')
  await choose(field('วันสิ้นสุด'), '2027-01-31')
  await choose(field('เหตุผลที่แก้'), 'สมมติ')
  await push('บันทึกที่แก้')
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  await push('บันทึกที่แก้')
  expect(text()).toContain('ครั้งนี้จึงยังไม่ได้บันทึก')
  expect(text()).toContain('ปิดกล่องนี้แล้วดูรายการล่าสุดก่อน')
  expect(isOpen()).toBe(true)
})

const ended = { status: 409, body: { code: 'ended', message: 'เคยบันทึกไว้แล้ว' } }
test.each<[string, boolean, string]>([['cancelled', false, 'ยกเลิก'], ['cancelled', true, 'ยกเลิก'], ['changed', false, 'แก้']])('SYS-04/S29 a new one that somebody %s after a lost answer comes back only when asked for (opened again: %s)', async (_, isAgain, how) => {
  pharmacists = [one]
  replies = ['no answer', ended, 'no answer', ended]
  await open()
  await push(save)
  list = 'no answer'
  await push(save)
  if (isAgain) { await push('ไม่บันทึก'); await push(save) }
  list = undefined
  posts = [post(1, 'now', one.name, { startsOn: '2026-12-29' })]
  replace('สมมติ ก', { startsOn: '2026-12-29', ...(how === 'แก้' && { endsOn: '2026-12-30' }) }, how === 'แก้' ? 'now' : 'cancelled')
  await push(save)
  expect(text()).toContain(`ถูก${how}ไปแล้ว ครั้งนี้จึงยังไม่ได้บันทึก`)
  expect(text()).toContain(`สมมติ เจ้าของ ${how}เมื่อ 29 ธ.ค. 2569 03:00 เหตุผล: สมมติ ก`)
  await push(save)
  posts = [{ ...post(4, 'cancelled', one.name, { startsOn: '2026-12-29' }), replacesId: 3, reason: 'สมมติ ข' }, post(3, 'replaced', one.name, { startsOn: '2026-12-29' }), ...posts]
  await push(save)
  expect(text()).toContain('เหตุผล: สมมติ ข')
  await push(save)
  expect([queries, isOpen()]).toEqual([['', '', 'seen=2', 'seen=2', 'seen=4'], false])
})

test('SYS-04/S29 another one after a lost answer waits until it is told that the first was cancelled', async () => {
  replies = ['no answer']
  await open()
  await push(save)
  await choose(field('เภสัชกร'), '1')
  await push(save)
  posts = [post(1, 'now', one.name, { startsOn: '2026-12-29' })]
  replace('สมมติ', { startsOn: '2026-12-29' }, 'cancelled')
  await choose(field('เภสัชกร'), '2')
  await push(save)
  expect(text()).toContain('ถูกยกเลิกไปแล้ว ครั้งนี้จึงยังไม่ได้บันทึก')
  expect(sent).toHaveLength(1)
  await push(save)
  expect([sent.map(({ staffId }) => staffId), queries]).toEqual([[1, 2], ['', '']])
})

test('SYS-04/S29 a new one without an answer is not taken for the same one that was cancelled', async () => {
  pharmacists = [one]
  posts = [{ ...post(2, 'cancelled', one.name, { startsOn: '2026-12-29' }), replacesId: 1, reason: 'สมมติ' }, post(1, 'replaced', one.name, { startsOn: '2026-12-29' })]
  replies = ['no answer']
  await open()
  await push(save)
  await push(save)
  expect(isOpen()).toBe(true)
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
})
