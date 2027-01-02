// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CustomerMerge, MergedCustomer } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, scan } from '@/ui/testing'
import { Program } from './program'

// Every customer here is made up. The server is as internal/modules/customer/merge.go.
type File = { key: string; version: number; name: string; phone: string | null; bills: number | null; into?: string; mergeId?: number }
type Body = Partial<CustomerMerge> & { q?: string; name?: string; phone?: string | null; version?: number; mergeId?: number }
type Reply = { status: number; code?: string } | 'no answer' | 'done, no answer'
let files: File[]
let [rights, who, merges] = [[] as string[], 1, 0]
/** Instead of what the server would say to the next request that ends so. */
let replies: Record<string, Reply[]>
let asked: { path: string; body: Body }[]
let [held, free] = [undefined as Promise<void> | undefined, undefined as (() => void) | undefined]
/** What the main file says of each that was merged into it. */
let since: Pick<MergedCustomer, 'mainChanged' | 'mainBills'>

const key = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status })
const of = (its?: string) => files.find((each) => each.key === its)!
const merged = (into: string) => files.filter((each) => each.into === into)
const no = (code: string, more = {}) => json(409, { code, message: `คำของ ${code}`, ...more })
function join(one: number, into: number) { Object.assign(of(key(one)), { into: key(into), mergeId: ++merges }) }
function answer(path: string, body: Body): Response {
  const [, id = '', what] = /^\/api\/customers\/([^/]+)\/?(.*)$/.exec(path) ?? []
  if (id === 'search') {
    const like = (main: File) => [main, ...merged(main.key)].find(({ name }) => name.includes(body.q!))
    return json(200, { isMore: false, customers: files.filter((each) => !each.into && like(each)).map((each) => ({ key: each.key, name: each.name, phoneEnd: each.phone?.slice(-4) ?? null, ...(like(each) !== each && { foundAs: like(each)!.name }) })) })
  }
  const [one, main] = [of(id), of(of(id).into ?? id)]
  if (what === 'change') {
    if (one.into) return no('merged', { mainKey: one.into })
    Object.assign(one, { name: body.name, phone: body.phone, version: one.version + 1 })
    return json(204)
  }
  if (what === 'split') {
    if (one.into && one.mergeId !== body.mergeId) return no('changed')
    delete one.into
    return json(204)
  }
  if (what === 'merge') {
    const into = of(body.intoKey)
    if (one.into === into.key) return json(204)
    const code = one.into ? 'merged' : into.into ? 'main_merged' : merged(id).length > 0 ? 'is_main' : undefined
    if (code) return no(code)
    const facts = ({ name, phone, bills }: File, n: number) => ({ name, phone, bills, files: n })
    const seen = JSON.stringify([id, one, into, merges]).length + `${id.at(-1)}${one.version}${into.version}`
    if (body.seen !== seen) return no('confirm_required', { seen, file: facts(one, 0), into: facts(into, merged(into.key).length) })
    Object.assign(one, { into: into.key, mergeId: ++merges })
    return json(204)
  }
  return json(200, {
    key: main.key, version: main.version, name: main.name, phone: main.phone, changes: [], hasOlderChanges: false, addedAt: '2027-01-01T03:00:00Z', addedBy: 'สมมติ หนึ่ง', isMerged: main !== one,
    merged: merged(main.key).map((each) => ({ mergeId: each.mergeId, key: each.key, name: each.name, phone: each.phone, mergedAt: '2026-12-31T17:05:00Z', mergedBy: 'สมมติ เภสัชกร', ...since })),
  })
}

const says = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/customers')
  // As in Chrome. React calls whatever an effect gives back, and the page would be gone.
  Element.prototype.scrollIntoView = () => Promise.resolve() as never
  files = [['ลูกค้าสมมติ ก', '0800000001', 1204], ['ลูกค้าสมมติ ข', '0800000002', 3], ['คนสมมติ ค', null, null]].map(([name, phone, bills], i) => ({ key: key(i + 1), version: 1, name, phone, bills }) as File)
  ;[rights, who, merges, replies, asked, held, free, since] = [['view-customers', 'classify-drugs'], 1, 0, {}, [], undefined, undefined, { mainChanged: false, mainBills: 0 }]
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/me') return !who ? json(401, { code: 'locked', message: 'จอล็อก' }) : json(200, { id: who, name: 'สมมติ หนึ่ง', roles: [], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (!path.startsWith('/api/customers')) return json(503, { code: 'busy', message: 'ไม่ว่าง' })
    if (path.endsWith('/different')) return json(200, { answers: [], isMore: false }) // alike-customers.test.tsx
    const body = (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as Body
    asked.push({ path, body })
    await held
    const reply = replies[path.split('/').at(-1)!]?.shift()
    if (reply === 'done, no answer') answer(path, body)
    if (typeof reply === 'string') throw new TypeError('Failed to fetch')
    return reply ? json(reply.status, { code: reply.code, message: `คำของ ${reply.code}` }) : answer(path, body)
  })
})
afterEach(() => {
  expect([location.href, document.title, ...says.flatMap(({ mock }) => mock.calls.flat().map(String))].filter((text) => /สมมติ [กขค]|%E0|0800000/.test(text)), 'CUS-03/S28').toEqual([])
  vi.unstubAllGlobals()
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
const top = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const box = () => top()?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
/** One after another. */
const push = async (...names: string[]) => { for (const name of names) { const its = button(name) ?? expect.fail(`no button ${name} in ${document.body.textContent}`); its.focus(); await click(its); await settle() } }
const has = (...words: string[]) => { for (const word of words) expect(box()).toContain(word) }
const change = async (name: string) => { await choose(field('ชื่อ'), name); await push('บันทึก') }
const field = (label: string) => find<HTMLInputElement>(`[id="${[...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))?.htmlFor}"]`)
const search = async (q: string) => { await choose(field('ค้นด้วย'), q); await settle(350); await settle() }
/** The file of the first customer, and what to press in it. */
const open = async (...then: string[]) => { await mount(<Program />); await settle(); await search('ลูกค้าสมมติ ก'); await push('ลูกค้าสมมติ ก', ...then) }
const [toMerge, confirm] = ['รวมกับแฟ้มอื่น', 'เป็นคนเดียวกัน รวมแฟ้ม']
/** With the second, until somebody could read what came. */
const pick = async () => { await open(toMerge); await search('ลูกค้าสมมติ ข'); await push('ลูกค้าสมมติ ข'); await settle(650) }
const both = () => [...top()!.querySelectorAll('table[aria-label="เทียบสองแฟ้ม"] tr')].map((row) => [...row.children].map((cell) => cell.textContent.trim()).join(' | '))
const sent = (what = 'merge') => asked.filter(({ path }) => path.endsWith(what))
const confirms = () => sent().filter(({ body }) => body.seen).map(({ path, body }) => [path.split('/')[3]?.at(-1), body.intoKey?.at(-1)].join(' into '))
const comeBack = async () => { await act(async () => { dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) }); await settle() }

test('CUS-03/S18 CUS-03/S19 the two stand next to each other, and the main one can be the other', async () => {
  await open(toMerge)
  await search('ลูกค้าสมมติ')
  expect([box().includes('พบ 1 ราย ไม่นับแฟ้มที่เปิดอยู่'), [...top()!.querySelectorAll('tbody button')].map((each) => each.textContent)]).toEqual([true, ['ลูกค้าสมมติ ข']])
  await push('ลูกค้าสมมติ ข')
  const facts = ['ชื่อ ต่างกัน', 'ลูกค้าสมมติ ก | ลูกค้าสมมติ ข', 'เบอร์ ต่างกัน', '0800000001 | 0800000002', 'บิลที่คุณดูได้', '1,204 ใบ | 3 ใบ', 'แฟ้มที่รวมอยู่แล้ว', 'ไม่มี | ไม่มี']
  expect(both()).toEqual(['แฟ้มที่เปิดอยู่แฟ้มหลัก ใช้ต่อ | แฟ้มที่เลือกรวมเข้าแฟ้มหลัก', ...facts])
  has('รวมแล้วใช้ชื่อ ลูกค้าสมมติ ก เบอร์ 0800000001')
  replies.merge = ['no answer']
  await push('สลับแฟ้มหลัก')
  expect([box().includes('ยังสลับแฟ้มหลักไม่ได้ ที่เห็นยังเป็นแบบเดิม'), box().includes('รวมแล้วใช้ชื่อ ลูกค้าสมมติ ก')]).toEqual([true, true])
  await push('สลับแฟ้มหลัก')
  expect([confirms(), ...both()]).toEqual([[], 'แฟ้มที่เปิดอยู่รวมเข้าแฟ้มหลัก | แฟ้มที่เลือกแฟ้มหลัก ใช้ต่อ', ...facts])
  await settle(650)
  await push(confirm)
  expect([confirms(), find('[role=dialog] h2').textContent, box().includes('รวมแล้ว'), box().includes('แฟ้มที่เปิดรวมอยู่กับแฟ้มนี้แล้ว')]).toEqual([['1 into 2'], 'ลูกค้าสมมติ ข', true, true])
})

test('CUS-03/S18 CUS-03/S19 CUS-03/S29 CUS-03/S32 what nobody knows is no difference, and a file with others in it is the main one', async () => {
  join(2, 3)
  await open(toMerge)
  await search('ลูกค้าสมมติ ข')
  has('พบจากแฟ้ม “ลูกค้าสมมติ ข” ที่รวมอยู่กับแฟ้มนี้')
  await click(top()!.querySelector<HTMLElement>('tbody button')!)
  await settle()
  expect(both().slice(2)).toEqual(['ลูกค้าสมมติ ก | คนสมมติ ค', 'เบอร์', '0800000001 | ไม่ทราบ', 'บิลที่คุณดูได้', '1,204 ใบ | ไม่ทราบ', 'แฟ้มที่รวมอยู่แล้ว', 'ไม่มี | 1 แฟ้ม'])
  expect([box().includes('สลับไม่ได้ เพราะแฟ้มที่เลือก “คนสมมติ ค” มีแฟ้มอื่นรวมอยู่ จึงต้องเป็นแฟ้มหลัก'), button('สลับแฟ้มหลัก')?.hasAttribute('data-disabled')]).toEqual([true, true])
})

test('CUS-03/S20 CUS-03/S28 no Enter and no scan merges, and the keyboard alone does when somebody means it', async () => {
  await open()
  button(toMerge)!.focus()
  await press('Enter')
  expect(document.activeElement).toBe(field('ค้นด้วย'))
  await scan('2000000000022')
  await settle(350)
  await search('ลูกค้าสมมติ ข')
  await press('Enter')
  expect(sent()).toEqual([])
  await push('ลูกค้าสมมติ ข')
  expect([box().includes('รวมเฉพาะเมื่อเป็นคนเดียวกันจริง'), box().includes('รวมผิดคนอันตราย'), top()!.contains(document.activeElement), document.activeElement === button(confirm)]).toEqual([true, true, true, false])
  await press('Enter')
  await scan('2000000000022')
  for (let i = 0; i < 9 && document.activeElement !== button(confirm); i++) await press('Tab')
  expect(document.activeElement).toBe(button(confirm))
  await scan('2000000000022')
  for (const digit of '2000000000022') await press(digit, { after: 90 }) // slower than a person
  await press('Enter', { after: 90 })
  expect(confirms()).toEqual([])
  await settle(600)
  await press('Enter', { after: 900 })
  await settle(600)
  expect([confirms(), box().includes('รวมแล้ว')]).toEqual([['2 into 1'], true])
})

test.each([
  ['a name and a phone', () => Object.assign(of(key(2)), { name: 'คนใหม่สมมติ', phone: null, version: 2 }), ['ชื่อของแฟ้มที่เลือก “ลูกค้าสมมติ ข”: เดิม ลูกค้าสมมติ ข ตอนนี้ คนใหม่สมมติ', 'เบอร์ของแฟ้มที่เลือก “ลูกค้าสมมติ ข”: เดิม 0800000002 ตอนนี้ ไม่ทราบ']],
  ['a bill', () => Object.assign(of(key(1)), { bills: 1205, version: 2 }), ['บิลที่คุณดูได้ของแฟ้มที่เปิดอยู่ “ลูกค้าสมมติ ก”: เดิม 1,204 ใบ ตอนนี้ 1,205 ใบ']],
  ['what shows nowhere', () => Object.assign(of(key(1)), { version: 3 }), ['ที่เห็นยังเหมือนเดิม แต่มีการแก้ รวม หรือแยกระหว่างที่คุณดู']],
  ['which can be the main one', () => join(3, 2), ['แฟ้มหลักเปลี่ยนเป็นแฟ้มที่เลือก “ลูกค้าสมมติ ข” เพราะมีแฟ้มอื่นรวมอยู่']],
])('CUS-03/S21 CUS-03/S29 %s changed meanwhile: it says what, and waits for another press', async (_, happens, lines) => {
  await pick()
  happens()
  await push(confirm, confirm) // the second of two quick presses
  expect([confirms().length, files[0]!.into, files[1]!.into, document.activeElement === button(confirm)]).toEqual([1, undefined, undefined, true])
  has('ครั้งนี้จึงยังไม่ได้รวม', ...lines)
  await press('Enter', { after: 900 }) // before somebody could read that
  await settle(700)
  expect(confirms().length).toBe(1)
  await push(confirm)
  expect([confirms().length, box().includes('รวมแล้ว')]).toEqual([2, true])
})

test.each(['merge', 'split'].flatMap((what) => [5, 90, 400].map((after) => [what, after] as const)))('CUS-03/S20 CUS-03/S24 on the button to %s no key of a code does it, %i ms apart, and one key that somebody means does', async (what, after) => {
  join(3, 1)
  if (what === 'merge') await pick()
  else await open('แยก คนสมมติ ค')
  const [name, done] = what === 'merge' ? [confirm, confirms] : ['แยกแฟ้ม', () => sent('split')]
  button(name)!.focus()
  for (const code of [[...' AB 1234 ', 'Enter'], ['Enter', ...'AB 1234', 'Enter']]) {
    for (const [i, sign] of code.entries()) await press(sign, { after: i ? after : 900, before: 5 })
    await settle(600)
  }
  expect([done().length, document.activeElement === button(name)]).toEqual([0, true])
  has(`เลื่อนไปที่ปุ่ม “${name}” กด Enter หนึ่งครั้ง แล้วรอครู่เดียว`)
  await press(after === 90 ? ' ' : 'Enter', { after: 900 })
  await settle(600)
  expect(done().length).toBe(1)
})

const gone = 'รวมกับแฟ้มอื่นไปแล้ว'
test.each([
  ['the open one into the other', false, [[1, 2]], 'แฟ้มที่เลือก “ลูกค้าสมมติ ข”'],
  ['the other into the open one, after a turn', true, [[2, 1]], 'แฟ้มที่เปิดไว้ “ลูกค้าสมมติ ก”'],
  ['both into a third', false, [[1, 3], [2, 3]], 'แฟ้มอื่น “คนสมมติ ค”'],
] as const)('CUS-03/S22 somebody merged the same two first, %s: it says so and opens the main one', async (_, isTurned, joins, main) => {
  await pick()
  if (isTurned) { await push('สลับแฟ้มหลัก'); await settle(650) }
  for (const [one, into] of joins) join(one, into)
  replies[key(1)] = ['no answer']
  await push(confirm)
  has('ยังไม่ทราบว่ารวมกับแฟ้มใด')
  await push('ลองใหม่')
  has(`มีคนรวมสองแฟ้มนี้ไปก่อนแล้ว แฟ้มหลักคือ${main}`)
  expect([document.querySelectorAll('[role=dialog]').length, main.includes(find('[role=dialog] h2').textContent), confirms().length]).toEqual([1, true, 1])
})

test.each<[string, () => void, string[]]>([
  ['the other one is merged', () => join(2, 3), [`แฟ้มที่เลือก “ลูกค้าสมมติ ข” ${gone}`, 'กด “เลือกแฟ้มอื่น” แล้วค้นชื่อเดิม']],
  ['the open one is merged', () => join(1, 3), [`แฟ้มที่เปิดอยู่${gone}`, 'ไปดูแฟ้มหลักของแฟ้มนี้ก่อน']],
  ['both have others', () => { files.push({ ...files[2]!, key: key(4) }); join(3, 1); join(4, 2) }, ['มีแฟ้มอื่นรวมอยู่ทั้งคู่', 'แยกทุกแฟ้มออกจากอีกแฟ้มก่อน']],
  ['same_customer', () => { replies.merge = [{ status: 409, code: 'same_customer' }] }, ['เป็นแฟ้มเดียวกัน', 'เลือกอีกแฟ้ม']],
  ['customer_not_found', () => { replies.merge = [{ status: 404, code: 'customer_not_found' }] }, ['ไม่พบแฟ้มใดแฟ้มหนึ่งแล้ว', 'ค้นใหม่']],
])('CUS-03/S22 CUS-03/S32 %s: why, and what to do', async (_, happens, words) => {
  await pick()
  happens()
  await push(confirm)
  has(...words)
  expect([button(confirm), box().includes('คำของ'), box().includes('บันทึก')]).toEqual([undefined, false, false])
  await push(button('ไปแฟ้มหลัก') ? 'ไปแฟ้มหลัก' : 'เลือกแฟ้มอื่น')
  has(words[0]!.startsWith('แฟ้มที่เปิดอยู่') ? 'แฟ้มที่เปิดรวมอยู่กับแฟ้มนี้แล้ว' : 'ค้นอีกแฟ้มของลูกค้าคนเดียวกัน')
})

test('CUS-03/S22 CUS-03/S23 somebody merged the two before, and no answer to a look says that nothing was merged', async () => {
  replies.merge = ['no answer']
  await pick()
  expect([box().includes('ยังเทียบสองแฟ้มไม่ได้'), box().includes('ยังไม่ได้รวม'), button(confirm)]).toEqual([true, true, undefined])
  join(2, 1)
  await push('ลองใหม่')
  has('มีคนรวมสองแฟ้มนี้ไปก่อนแล้ว')
})

test.each([['done, no answer', 'again'], ['no answer', 'again'], ['done, no answer', 'close'], ['no answer', 'close']] as const)('CUS-03/S23 %s, then %s: nobody guesses, and it is merged once at most', async (reply, then) => {
  await pick()
  replies.merge = [reply]
  await push(confirm)
  expect([box().includes('ไม่ทราบว่ารวมแล้วหรือยัง'), button('สลับแฟ้มหลัก'), button('เลือกแฟ้มอื่น')]).toEqual([true, undefined, undefined])
  await push(then === 'again' ? 'กดรวมอีกครั้ง' : 'ปิด')
  const isMerged = then === 'again' || reply !== 'no answer'
  expect([merges, new Set(sent().slice(1).map(({ body }) => body.seen)).size, box().includes(then === 'again' ? 'รวมแล้ว' : 'ดูว่ารวมแล้วหรือยัง'), button('แยก ลูกค้าสมมติ ข') !== undefined]).toEqual([isMerged ? 1 : 0, 1, true, isMerged])
})

test.each([
  [{ mainChanged: true, mainBills: 12 }, ['ชื่อหรือเบอร์ที่แก้หลังรวม ตอนนี้คือชื่อ “ลูกค้าสมมติ ก” เบอร์ 0800000001', 'บิลหลังรวมที่ขายด้วยแฟ้มหลัก 12 ใบ']],
  [{ mainChanged: false, mainBills: null }, ['ซึ่งไม่มีการแก้หลังรวม', 'ไม่ทราบว่ามีกี่ใบ']],
  [{ mainChanged: false, mainBills: 0 }, ['ไม่มีบิลหลังรวมที่ขายด้วยแฟ้มหลัก']],
])('CUS-03/S24 the main file tells what is in it, and before a split what stays: %j', async (its, words) => {
  join(2, 1)
  since = its
  await open()
  has('แฟ้มที่รวมอยู่กับแฟ้มนี้ 1 แฟ้มลูกค้าสมมติ ขเบอร์ 0800000002 · รวมเมื่อ 1 ม.ค. 2570 00:05 โดย สมมติ เภสัชกร')
  await push('แยก ลูกค้าสมมติ ข')
  has(...words)
  await press('Enter')
  expect(sent('split')).toEqual([])
  await push('แยกแฟ้ม')
  expect([sent('split').map(({ body }) => body), box().includes('แยกแล้ว'), button('แยก ลูกค้าสมมติ ข'), document.querySelectorAll('tbody tr').length]).toEqual([[{ mergeId: 1 }], true, undefined, 1])
})

test('CUS-03/S25 a split that cannot be, and one without an answer', async () => {
  join(2, 1)
  await open('แยก ลูกค้าสมมติ ข')
  join(2, 1)
  await push('แยกแฟ้ม')
  has('แฟ้มนี้ถูกแยกแล้วรวมใหม่ ครั้งนี้จึงยังไม่ได้แยก')
  replies.split = [{ status: 404, code: 'merge_not_found' }, 'done, no answer', 'done, no answer']
  await push('แยก ลูกค้าสมมติ ข', 'แยกแฟ้ม')
  has('ไม่พบการรวมนี้แล้ว')
  await push('แยก ลูกค้าสมมติ ข', 'แยกแฟ้ม')
  has('ไม่ทราบว่าแยกแล้วหรือยัง')
  await push('กดแยกอีกครั้ง', 'ปิด')
  expect([box().includes('ดูว่าแยกแล้วหรือยัง'), button('แยก ลูกค้าสมมติ ข'), sent('split').map(({ body }) => body.mergeId)]).toEqual([true, undefined, [1, 2, 2, 2]])
})

test('CUS-03/S26 who is no pharmacist sees what is merged, and no button', async () => {
  rights = ['view-customers']
  join(2, 1)
  await open()
  expect([box().includes('แฟ้มที่รวมอยู่กับแฟ้มนี้ 1 แฟ้ม'), box().includes('แยกได้เฉพาะเภสัชกรที่มีเลขใบประกอบ'), button(toMerge), button('แยก ลูกค้าสมมติ ข')]).toEqual([true, true, undefined, undefined])
})

test.each(['merge', 'split'].flatMap((what) => ['classify-drugs', 'view-customers', 'another person', 'the lock', 'pharmacist_only', 'forbidden'].map((how) => [what, how] as const)))('CUS-03/S26 while the box to %s waits for an answer: %s', async (what, how) => {
  join(3, 1)
  if (what === 'merge') await pick()
  else await open('แยก คนสมมติ ค')
  const before = asked.length
  if (how.includes('_') || how === 'forbidden') replies[what] = [{ status: 403, code: how }]
  else held = new Promise((done) => { free = done })
  await push(what === 'merge' ? confirm : 'แยกแฟ้ม')
  if (how === 'another person' || how === 'the lock') who = how === 'the lock' ? 0 : 2
  else rights = rights.filter((each) => each !== how)
  if (how !== 'pharmacist_only' && how !== 'forbidden') await comeBack()
  const isFileLeft = how === 'classify-drugs' || how === 'pharmacist_only'
  const check = () => expect([document.querySelectorAll('[role=dialog]').length, box().includes('คุณรวมหรือแยกแฟ้มไม่ได้แล้ว'), button(confirm), button('แยกแฟ้ม'), button(toMerge), /สมมติ [กขค]|0800000/.test(document.body.textContent)]).toEqual([isFileLeft ? 1 : 0, isFileLeft, undefined, undefined, undefined, isFileLeft])
  check()
  free?.()
  await settle()
  check()
  expect(asked.length).toBe(before + 1)
})

const typed = 'ที่พิมพ์ไว้: ชื่อ “คนใหม่สมมติ” เบอร์ 0800000001'
test.each<[string, Reply | undefined, string]>([
  ['the file was merged first', undefined, 'ที่พิมพ์ไว้ครั้งนี้ยังไม่ได้บันทึก'],
  ['it was saved, and only the answer was lost', 'done, no answer', 'ที่พิมพ์ไว้บันทึกในแฟ้มเดิมแล้ว'],
  ['nobody knows', 'no answer', 'ไม่ทราบว่าที่พิมพ์ไว้บันทึกแล้วหรือยัง'],
])('CUS-03/S27 a change of a file that was merged meanwhile, %s', async (_, reply, words) => {
  await open('แก้ชื่อหรือเบอร์')
  if (!reply) join(1, 2)
  else replies.change = [reply]
  await change('คนใหม่สมมติ')
  if (reply) { join(1, 2); await push('โหลดค่าตอนนี้') }
  expect([document.querySelectorAll('[role=dialog]').length, find('[role=dialog] h2').textContent]).toEqual([1, 'ลูกค้าสมมติ ข'])
  has('แฟ้มที่แก้อยู่รวมกับแฟ้มอื่นแล้ว', words, typed)
  if (reply) expect(box()).not.toContain('ยังไม่ได้บันทึก')
  await push('แก้ชื่อหรือเบอร์')
  expect([field('ชื่อ').value, box().includes(typed)]).toEqual(['ลูกค้าสมมติ ข', true])
  await change('คนใหม่สมมติ')
  expect([files[1]!.name, box().includes('ที่พิมพ์ไว้'), sent('change').at(-1)!.path]).toEqual(['คนใหม่สมมติ', false, `/api/customers/${key(2)}/change`])
})

test('CUS-03/S27 the file that was opened is split from the one in the form: nobody lands in the file of somebody else', async () => {
  await pick()
  await push('สลับแฟ้มหลัก')
  await settle(650)
  await push(confirm, 'แก้ชื่อหรือเบอร์')
  delete files[0]!.into
  replies.change = ['no answer']
  await change('คนใหม่สมมติ')
  await push('โหลดค่าตอนนี้')
  has('“ลูกค้าสมมติ ก” ถูกแยกออกจากแฟ้มนี้แล้ว', 'ฟอร์มนี้แก้แฟ้มของ “ลูกค้าสมมติ ข” เบอร์ 0800000002')
  expect([find('[role=dialog] h2').textContent, field('ชื่อ').value, document.body.textContent.includes('รวมกับแฟ้มอื่นแล้ว')]).toEqual(['ลูกค้าสมมติ ข', 'คนใหม่สมมติ', false])
  await settle(650)
  await push('บันทึก')
  has('บันทึกแล้ว · “ลูกค้าสมมติ ก” ถูกแยกออกจากแฟ้มนี้แล้ว')
  expect([find('[role=dialog] h2').textContent, files[0]!.name, files[1]!.name]).toEqual(['คนใหม่สมมติ', 'ลูกค้าสมมติ ก', 'คนใหม่สมมติ'])
})

test.each(['here', 'by somebody else'])('CUS-03/S27 what was typed for a file that is split %s is not said to be of a merged one', async (where) => {
  await open('แก้ชื่อหรือเบอร์')
  join(1, 2)
  await change('คนใหม่สมมติ')
  if (where !== 'here') { delete files[0]!.into; replies.split = [{ status: 404, code: 'merge_not_found' }] }
  await push('แยก ลูกค้าสมมติ ก', 'แยกแฟ้ม')
  expect([find('[role=dialog] h2').textContent, box().includes('รวมกับแฟ้มอื่นแล้ว'), box().includes(typed), box().includes('แฟ้มที่แก้อยู่ถูกแยกออกไปแล้ว')]).toEqual(['ลูกค้าสมมติ ข', false, where !== 'here', where !== 'here'])
})

test('CUS-03/S30 what was typed for one file stays when another one is split', async () => {
  await open('แก้ชื่อหรือเบอร์')
  join(1, 2)
  join(3, 2)
  await change('คนใหม่สมมติ')
  await push('แยก คนสมมติ ค', 'แยกแฟ้ม')
  has('แยกแล้ว', 'แฟ้มที่แก้อยู่รวมกับแฟ้มอื่นแล้ว', typed)
})

test('CUS-03/S31 they may not see customers any more, and the file to add is the first to know', async () => {
  await open('ปิด', 'เพิ่มลูกค้า')
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ ค')
  replies.customers = [{ status: 403, code: 'forbidden' }]
  await push('เพิ่มลูกค้า')
  expect([document.querySelectorAll('[role=dialog]').length, document.body.textContent.includes('คุณไม่มีสิทธิ์ดูลูกค้าแล้ว'), /สมมติ [กขค]/.test(document.body.textContent)]).toEqual([0, true, false])
})

test.each(['change', 'add'])('CUS-03/S26 they may not see customers any more, and the look for the same phone before a %s is the first to know', async (what) => {
  await open(...(what === 'change' ? ['แก้ชื่อหรือเบอร์'] : ['ปิด', 'เพิ่มลูกค้า']))
  await choose(field('ชื่อ'), 'ลูกค้าสมมติ ค')
  await choose(field('เบอร์'), '0800000009')
  replies.search = [{ status: 403, code: 'forbidden' }]
  await push(what === 'change' ? 'บันทึก' : 'เพิ่มลูกค้า')
  expect([document.querySelectorAll('[role=dialog]').length, document.body.textContent.includes('คุณไม่มีสิทธิ์ดูลูกค้าแล้ว'), /สมมติ [กขค]|0800000/.test(document.body.textContent)]).toEqual([0, true, false])
})
