// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DifferentAnswer, DifferentCustomers } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, scan } from '@/ui/testing'
import { Program } from './program'

// Every customer here is made up. The server is as internal/modules/customer/alike.go, and of a merge it only compares and confirms.
type File = { key: string; version: number; name: string; phone: string | null; into?: string }
type Reply = { status: number; code?: string } | 'no answer' | 'done, no answer' | /** The answer itself, but late. */ Promise<void>
let files: File[]
/** Two keys each, of who was said to be two people. */
let different: Set<string>
/** The numbered answers, and how often the pending work was asked for. */
let [answers, pendings] = [[] as { id: number; two: string; versions: string; more: Partial<DifferentAnswer> }[], 0]
let [rights, who] = [[] as string[], 1]
/** Instead of what the server would say to the next request that ends so. */
let replies: Record<string, Reply[]>
let asked: { path: string; body: Partial<DifferentCustomers> & { answers?: number[]; name?: string; phone?: string; intoKey?: string; seen?: string } }[]
let [held, free] = [undefined as Promise<void> | undefined, undefined as (() => void) | undefined]
let mostInGroup = 20

const family = '0800000077'
const key = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status })
const of = (its?: string) => files.find((each) => each.key === its)!
const pair = (...two: string[]) => two.toSorted().join()
const endOf = ({ phone }: File) => phone?.slice(-4) ?? null

function groups() {
  const all = (['phone', 'name'] as const).flatMap((by) => [...new Set(files.flatMap((each) => each[by] ?? []))].map((value) => {
    const having = files.filter((each) => each[by] === value)
    const mains = [...new Map(having.map((each) => [each.into ?? each.key, each])).entries()].map(([main, found]) => ({ ...of(main), found }))
    const left = ({ key: one }: File) => mains.filter(({ key: other }) => other !== one && !different.has(pair(one, other))).length
    const people = mains.filter((each) => left(each) > 0).toSorted((a, b) => left(b) - left(a))
    const shown = people.slice(0, mostInGroup)
    return { by, ...(by === 'phone' && { phoneEnd: endOf(having[0]!) }), isMore: people.length > shown.length, customers: shown.map((each) => ({
      key: each.key, version: each.version, name: each.name, phoneEnd: endOf(each), ...(each.found.key !== each.key && { foundAs: each.found.name }), differentFrom: shown.filter((other) => different.has(pair(each.key, other.key))).map((other) => other.key),
    })) }
  }))
  return all.filter(({ customers }) => customers.length > 1)
}
const versionsOf = (two: string) => two.split(',').map((each) => of(each).version).join()
const holds = ({ id, two, versions }: (typeof answers)[number]) => different.has(two) && versions === versionsOf(two) && answers.findLast((each) => each.two === two)!.id === id
/** Somebody says it: the number of the new answer, or none. */
function say(two: string, more: Partial<DifferentAnswer> = {}) {
  if (different.has(two)) return []
  different.add(two)
  answers.push({ id: answers.length + 1, two, versions: versionsOf(two), more })
  return [answers.length]
}
function answer(path: string, body: (typeof asked)[number]['body']): Response {
  const [url, id = ''] = [new URL(path, location.origin), path.split('/')[3]]
  if (path.startsWith('/api/customers/alike')) {
    const [from, all] = [Number(url.searchParams.get('after') ?? 0), groups()]
    return json(200, { groups: all.slice(from, from + 20), ...(all.length > from + 20 && { next: from + 20 }) })
  }
  if (path.endsWith('/withdraw')) {
    const all = answers.filter((each) => body.answers!.includes(each.id) && holds(each))
    for (const { two } of all) different.delete(two)
    return json(200, { withdrawn: all.length })
  }
  if (path.endsWith('/search')) return json(200, { isMore: false, customers: files.map((each) => ({ key: each.key, name: each.name, phoneEnd: endOf(each) })) })
  if (path.endsWith('/different') && !body.customers) {
    const its = answers.filter((each) => each.two.includes(id) && holds(each)).toReversed()
    return json(200, { isMore: its.length > 2, answers: its.slice(0, 2).map(({ id: no, two, more }) => { const other = of(two.split(',').find((each) => each !== id)); return { id: no, key: other.key, name: other.name, phoneEnd: endOf(other), saidAt: '2026-12-31T17:05:00Z', saidBy: 'สมมติ เภสัชกร', isBeforeMerge: false, ...more } }) })
  }
  if (path.endsWith('/different')) {
    const all = body.customers!
    if (all.some((each) => of(each.key).into || of(each.key).version !== each.version)) return json(409, { code: 'changed', message: 'คำของ changed' })
    return json(200, { answers: all.flatMap((one, i) => all.slice(i + 1).flatMap((other) => say(pair(one.key, other.key)))) })
  }
  const [one, main] = [of(id), of(of(id).into ?? id)]
  if (path.endsWith('/change')) { Object.assign(one, { name: body.name, phone: body.phone, version: one.version + 1 }); return json(204) }
  if (path.endsWith('/merge')) {
    const facts = ({ name, phone }: File) => ({ name, phone, bills: 0, files: 0 })
    if (!body.seen) return json(409, { code: 'confirm_required', message: 'คำของ confirm_required', seen: 'made up', file: facts(one), into: facts(of(body.intoKey)) })
    one.into = body.intoKey!
    return json(204)
  }
  return json(200, { key: main.key, version: main.version, name: main.name, phone: main.phone, changes: [], hasOlderChanges: false, addedAt: '2027-01-01T03:00:00Z', addedBy: 'สมมติ หนึ่ง', isMerged: main !== one, merged: [] })
}

const says = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/customers?view=alike')
  Element.prototype.scrollIntoView = () => Promise.resolve() as never // as in Chrome
  files = [['แม่สมมติ', family], ['ลูกสมมติ ก', family], ['ลูกสมมติ ข', family], ['ลูกสมมติ ค', family], ['ลูกสมมติ ง', family], ['ลูกสมมติ จ', family], ['คนสมมติ ซ้ำ', null], ['คนสมมติ ซ้ำ', '0800000001']].map(([name, phone], i) => ({ key: key(i + 1), version: 1, name, phone }) as File)
  ;[answers, pendings] = [[], 0]
  ;[different, rights, who, replies, asked, held, free, mostInGroup] = [new Set(), ['view-customers', 'classify-drugs'], 1, {}, [], undefined, undefined, 20]
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/me') return !who ? json(401, { code: 'locked', message: 'จอล็อก' }) : json(200, { id: who, name: 'สมมติ หนึ่ง', roles: [], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (path === '/api/pending') pendings++
    if (path === '/api/pending') return json(200, groups().length ? [{ kind: 'customer.alike', title: 'งานของแฟ้มที่อาจซ้ำ', openAt: '/customers?view=alike', isUrgent: false, count: groups().length }] : [])
    if (!path.startsWith('/api/customers')) return json(503, { code: 'busy', message: 'ไม่ว่าง' })
    const body = (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as (typeof asked)[number]['body']
    asked.push({ path, body })
    await held
    const reply = replies[path.endsWith('withdraw') ? 'withdraw' : path.endsWith('/different') && !body.customers ? 'their' : path.split(/[/?]/)[3]!]?.shift()
    if (reply === 'done, no answer') answer(path, body)
    if (typeof reply === 'string') throw new TypeError('Failed to fetch')
    if (reply instanceof Promise) await reply
    return reply && 'status' in reply ? json(reply.status, { code: reply.code, message: `คำของ ${reply.code}` }) : answer(path, body)
  })
})
afterEach(() => {
  expect([location.href, document.title, ...says.flatMap(({ mock }) => mock.calls.flat().map(String))].filter((text) => /แม่สมมติ|ลูกสมมติ|คนสมมติ|%E0|0800000/.test(text)), 'CUS-03/S67').toEqual([])
  vi.unstubAllGlobals()
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
const page = () => document.querySelector('main')?.textContent ?? document.body.textContent
const box = () => [...document.querySelectorAll('[role=dialog]')].at(-1)?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const isOff = (name: string) => button(name)?.hasAttribute('data-disabled')
const push = async (...names: string[]) => { for (const name of names) { const its = button(name) ?? expect.fail(`no button ${name} in ${document.body.textContent}`); its.focus(); await click(its); await settle() } }
const open = async () => { await mount(<Program />); await settle() }
/** The groups, and the lines of each. */
const shown = () => [...document.querySelectorAll('section[aria-label*=" แฟ้ม"]')].map((each) => [each.getAttribute('aria-label'), ...[...each.querySelectorAll('li')].map((line) => line.textContent)])
const tick = async (...names: string[]) => { for (const name of names) { await click([...document.querySelectorAll('label')].find((each) => each.textContent.includes(name))!.querySelector('input')!); await settle() } } // a click on the box itself counts twice in happy-dom
const sent = (what = 'different') => asked.filter(({ path }) => path.endsWith(what))
const comeBack = async () => { await act(async () => { dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) }); await settle() }
const [all, confirm, compare] = ['ทั้ง 6 แฟ้มเป็นคนละคน', 'เป็นคนละคนทุกแฟ้ม', 'เทียบสองแฟ้ม']
const children = ['ลูกสมมติ ก', 'ลูกสมมติ ข', 'ลูกสมมติ ค', 'ลูกสมมติ ง', 'ลูกสมมติ จ']

test('CUS-03/S61 from the pending work: what each group has in common, and what was said before', async () => {
  history.replaceState(null, '', '/tasks')
  files.push({ key: key(9), version: 1, name: 'แฟ้มเก่าสมมติ', phone: '0800000055' }, { key: key(10), version: 1, name: 'เพื่อนสมมติ', phone: '0800000055' })
  files[8]!.into = key(7)
  different.add(pair(key(1), key(3)))
  await open()
  await click([...document.querySelectorAll('a')].find((each) => each.textContent.includes('งานของแฟ้มที่อาจซ้ำ'))!)
  await settle()
  expect(shown()).toEqual([
    ['เบอร์เดียวกัน ลงท้าย 0077 · 6 แฟ้ม', '1. ลูกสมมติ ก · เบอร์ลงท้าย 0077', '2. ลูกสมมติ ค · เบอร์ลงท้าย 0077', '3. ลูกสมมติ ง · เบอร์ลงท้าย 0077', '4. ลูกสมมติ จ · เบอร์ลงท้าย 0077', '5. แม่สมมติ · เบอร์ลงท้าย 0077ตอบแล้วว่าคนละคนกับแฟ้มที่ 6', '6. ลูกสมมติ ข · เบอร์ลงท้าย 0077ตอบแล้วว่าคนละคนกับแฟ้มที่ 5'],
    ['เบอร์เดียวกัน ลงท้าย 0055 · 2 แฟ้ม', '1. คนสมมติ ซ้ำ · เบอร์ไม่ทราบพบจากแฟ้ม “แฟ้มเก่าสมมติ” ที่รวมอยู่กับแฟ้มนี้', '2. เพื่อนสมมติ · เบอร์ลงท้าย 0055'],
    ['ชื่อเดียวกัน · 2 แฟ้ม', '1. คนสมมติ ซ้ำ · เบอร์ไม่ทราบ', '2. คนสมมติ ซ้ำ · เบอร์ลงท้าย 0001'],
  ])
  expect([page().includes('รวมผิดคนอันตราย'), page().includes('แสดง 3 กลุ่ม ครบแล้ว')]).toEqual([true, true])
})

test('CUS-03/S61 CUS-03/S67 from the customer page and back, with nobody alike, and without an answer', async () => {
  history.replaceState(null, '', '/customers')
  replies.alike = ['no answer']
  await open()
  await push('แฟ้มที่อาจเป็นคนเดียวกัน')
  expect([location.search, document.activeElement?.textContent, page().includes('จึงไม่ทราบว่ามีแฟ้มที่อาจเป็นคนเดียวกันหรือไม่'), page().includes('ไม่มีแฟ้มที่รอดู')]).toEqual(['?view=alike', 'หน้าลูกค้า', true, false])
  files = []
  await push('ลองใหม่')
  expect([page().includes('ไม่มีแฟ้มที่รอดู'), document.activeElement?.getAttribute('role')]).toEqual([true, 'status'])
  await push('หน้าลูกค้า')
  expect([location.search, button('เพิ่มลูกค้า') !== undefined]).toEqual(['', true])
})

test('CUS-03/S62 two of a group are compared where files are merged, and merged only there', async () => {
  await open()
  expect([isOff(compare), page().includes('เลือก 2 แฟ้มก่อนเทียบ')]).toEqual([false, true]) // the last one is of the group of two
  const its = () => [...document.querySelectorAll<HTMLElement>('section[aria-label^="เบอร์เดียวกัน"] button')].find((each) => each.textContent === compare)!
  await tick('ลูกสมมติ ก')
  expect([its().hasAttribute('data-disabled'), isOff('1 แฟ้มที่เลือกเป็นคนละคน')]).toEqual([true, true])
  await tick('ลูกสมมติ ข', 'ลูกสมมติ ค')
  expect(its().hasAttribute('data-disabled')).toBe(true)
  await tick('ลูกสมมติ ค')
  await click(its())
  for (const time of [30, 30, 30, 650]) await settle(time) // the file, then both, and then somebody can read
  expect([box().includes('รวมเฉพาะเมื่อเป็นคนเดียวกันจริง'), box().includes('รวมแล้วใช้ชื่อ ลูกสมมติ ก'), sent('merge').map(({ path, body }) => [path.split('/')[3], body])]).toEqual([true, true, [[key(3), { intoKey: key(2) }]]])
  await push('เป็นคนเดียวกัน รวมแฟ้ม')
  expect([of(key(3)).into, box().includes('รวมแล้วใช้ชื่อ')]).toEqual([key(2), false])
  await push('ปิด')
  expect([shown()[0]![0], document.querySelectorAll('[role=dialog]').length, document.activeElement === document.body]).toEqual(['เบอร์เดียวกัน ลงท้าย 0077 · 5 แฟ้ม', 0, false])
})

/** The group of two with one name, compared, until somebody could read it. */
const compareTwo = async () => { files = files.slice(6); await open(); await push(compare); for (const time of [30, 30, 30, 650]) await settle(time) }
test('CUS-03/S67 the file is closed before the list is new: the focus is not lost', async () => {
  await compareTwo()
  replies.alike = [new Promise((done) => { free = done })]
  await push('เป็นคนเดียวกัน รวมแฟ้ม', 'ปิด')
  expect([shown().length, document.activeElement?.textContent]).toEqual([1, compare])
  free?.()
  await settle()
  expect([shown().length, document.activeElement?.getAttribute('role')]).toEqual([0, 'status'])
})

test.each(['pharmacist_only', 'forbidden'])('CUS-03/S66 a merge is refused with %s: no name stays', async (code) => {
  await compareTwo()
  replies[key(8)] = [{ status: 403, code }]
  await push('เป็นคนเดียวกัน รวมแฟ้ม')
  expect([document.querySelectorAll('[role=dialog]').length, document.body.textContent.includes('คนสมมติ'), page().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง')]).toEqual([0, false, true])
})

test('CUS-03/S63 the one before two groups that look the same goes, and nothing old stays', async () => {
  files = [...files.slice(0, 3), ...[9, 10].flatMap((n) => [{ key: key(n), version: 1, name: `คนสมมติ ${n}`, phone: null }, ...[20, 30].map((other) => ({ key: key(other + n), version: 1, name: 'แฟ้มเก่าสมมติ', phone: `08${other}000055`, into: key(n) }))])]
  await open()
  const before = shown()
  await push('ทั้ง 3 แฟ้มเป็นคนละคน')
  await settle(650)
  await push(confirm)
  expect([before.length, shown()]).toEqual([4, before.slice(1)])
})

test('CUS-03/S62 the first one was merged meanwhile: its main file shows, and nothing is compared', async () => {
  files = files.slice(6)
  await open()
  files.push({ key: key(9), version: 1, name: 'แฟ้มหลักสมมติ', phone: null })
  files[0]!.into = key(9)
  await push(compare)
  await settle(100)
  expect([box().includes('แฟ้มที่เปิดรวมอยู่กับแฟ้มนี้แล้ว'), document.querySelectorAll('[role=dialog]').length, sent('merge')]).toEqual([true, 1, []])
  await push('รวมกับแฟ้มอื่น')
  expect(box()).toContain('ค้นอีกแฟ้มของลูกค้าคนเดียวกัน')
})

test('CUS-03/S63 CUS-03/S67 CUS-03/S80 a mother and five children in two presses, and the second of a double click is none', async () => {
  await open()
  await push(all)
  expect([...document.querySelectorAll('[role=dialog] li')].map((each) => [(each as HTMLLIElement).value, each.textContent])).toEqual(['แม่สมมติ', ...children].map((name, i) => [i + 1, `“${name}” เบอร์ลงท้าย 0077`]))
  expect([box().includes('ถอนได้ทันทีหลังตอบ หรือภายหลังที่แฟ้มลูกค้า'), sent()]).toEqual([true, []])
  await push(confirm)
  expect(sent()).toEqual([])
  await settle(650)
  await push(confirm)
  expect(sent().map(({ body }) => body)).toEqual([{ customers: [1, 2, 3, 4, 5, 6].map((n) => ({ key: key(n), version: 1 })) }])
  expect([different.size, shown().map(([title]) => title), document.activeElement?.getAttribute('role')]).toEqual([15, ['ชื่อเดียวกัน · 2 แฟ้ม'], 'status'])
  expect(document.activeElement?.textContent).toContain('บันทึกคำตอบแล้ว เป็นคนละคน: “แม่สมมติ” เบอร์ลงท้าย 0077 · “ลูกสมมติ ก”')
  expect([page().includes('ถ้าตอบผิด ยังค้นแล้วรวมได้ที่หน้าลูกค้า'), asked.at(-1)!.path]).toEqual([true, '/api/customers/alike'])
})

test('CUS-03/S63 only those that were chosen, and nothing when somebody does not answer', async () => {
  await open()
  await tick('แม่สมมติ', 'ลูกสมมติ ค')
  await push('2 แฟ้มที่เลือกเป็นคนละคน', 'ยังไม่ตอบ')
  expect([sent(), asked.length, document.activeElement === button('2 แฟ้มที่เลือกเป็นคนละคน')]).toEqual([[], 1, true])
  await push('2 แฟ้มที่เลือกเป็นคนละคน')
  await settle(650)
  await push(confirm)
  expect([[...different], page().includes('เป็นคนละคน: “แม่สมมติ” เบอร์ลงท้าย 0077 · “ลูกสมมติ ค” เบอร์ลงท้าย 0077 · ถ้า')]).toEqual([[pair(key(1), key(4))], true])
  expect([shown()[0]!.length, document.querySelectorAll('[role=checkbox][aria-checked=true]').length]).toEqual([7, 0])
})

test.each<[string, () => void, string, number]>([
  ['one was changed', () => Object.assign(of(key(2)), { name: 'คนใหม่สมมติ', version: 2 }), 'มีแฟ้มที่ถูกแก้หรือรวมกับแฟ้มอื่นไปก่อน', 6],
  ['one was merged', () => Object.assign(of(key(2)), { into: key(3) }), 'มีแฟ้มที่ถูกแก้หรือรวมกับแฟ้มอื่นไปก่อน', 5],
  ['one is not there', () => { replies.different = [{ status: 404, code: 'customer_not_found' }] }, 'ไม่พบแฟ้มใดแฟ้มหนึ่งแล้ว', 6],
])('CUS-03/S64 %s meanwhile: nothing is saved, and the list is as it is now', async (_, happens, words, left) => {
  await open()
  await tick('แม่สมมติ', 'ลูกสมมติ ก')
  await push('2 แฟ้มที่เลือกเป็นคนละคน')
  happens()
  await settle(650)
  await push(confirm)
  expect([different.size, page().includes(words), page().includes('ครั้งนี้จึงไม่ได้บันทึกคำตอบของแฟ้มใด'), document.querySelectorAll('[role=dialog]').length, shown()[0]!.length - 1]).toEqual([0, true, true, 0, left])
  if (!replies.different) expect([button('2 แฟ้มที่เลือกเป็นคนละคน'), sent().length]).toEqual([undefined, 1])
})

test.each([['done, no answer', 'again'], ['no answer', 'again'], ['done, no answer', 'close'], ['no answer', 'close']] as const)('CUS-03/S64 %s, then %s: nobody guesses', async (reply, then) => {
  replies.different = [reply]
  await open()
  await push(all)
  await settle(650)
  await push(confirm)
  expect([box().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง'), page().includes('บันทึกคำตอบแล้ว')]).toEqual([true, false])
  await push(then === 'again' ? 'กดตอบอีกครั้ง' : 'ปิด')
  const isSaved = then === 'again' || reply !== 'no answer'
  expect([different.size, page().includes(then === 'again' ? 'บันทึกคำตอบแล้ว' : 'ไม่ทราบว่าบันทึกคำตอบแล้วหรือยัง'), shown().length, asked.at(-1)!.path]).toEqual([isSaved ? 15 : 0, true, isSaved ? 1 : 2, '/api/customers/alike'])
})

test.each<[string, Reply, string]>([
  ['something else', { status: 429, code: 'too_many' }, 'ไม่ทราบว่าคำตอบที่กดครั้งแรกบันทึกแล้วหรือยัง'],
  ['a changed file', { status: 409, code: 'changed' }, 'เพราะมีแฟ้มที่ถูกแก้หรือรวมกับแฟ้มอื่นไปก่อน'],
  ['pharmacist_only', { status: 403, code: 'pharmacist_only' }, 'ไม่ทราบว่าบันทึกแล้วหรือยัง'],
  ['forbidden', { status: 403, code: 'forbidden' }, 'ไม่ทราบว่าบันทึกแล้วหรือยัง'],
])('CUS-03/S64 CUS-03/S66 no answer, and the next press is refused for %s: nobody says that nothing was saved', async (_, second, words) => {
  replies.different = ['done, no answer', second]
  await open()
  await push(all)
  await settle(650)
  await push(confirm, 'กดตอบอีกครั้ง')
  expect([different.size, page().includes(words), /ยังไม่ได้บันทึก|ไม่ได้บันทึกคำตอบ/.test(document.body.textContent), document.querySelectorAll('[role=dialog]').length, document.body.textContent.includes('แม่สมมติ')]).toEqual([15, true, false, 0, false])
})

test('CUS-03/S65 more files than a group shows, and more groups than a page', async () => {
  mostInGroup = 4
  for (let n = 10; n < 50; n++) files.push({ key: key(n), version: 1, name: `คู่สมมติ ${n >> 1}`, phone: null })
  await open()
  expect([shown().length, shown()[0]![0], page().includes('แสดง 4 แฟ้มแรก ยังมีอีก'), page().includes('แสดง 20 กลุ่ม ยังมีอีก')]).toEqual([20, 'เบอร์เดียวกัน ลงท้าย 0077 · มากกว่า 4 แฟ้ม', true, true])
  replies['alike'] = ['no answer']
  await push('ดูเพิ่ม')
  expect([shown().length, page().includes('ยังมีกลุ่มอีก แต่โหลดต่อไม่ได้')]).toEqual([20, true])
  await push('ลองใหม่')
  expect([shown().length, button('ดูเพิ่ม')]).toEqual([22, undefined])
  await push('ทั้ง 4 แฟ้มที่แสดงเป็นคนละคน')
  await settle(650)
  await push(confirm)
  expect([shown().length, shown()[0]!.slice(1, 3)]).toEqual([22, ['1. ลูกสมมติ ง · เบอร์ลงท้าย 0077', '2. ลูกสมมติ จ · เบอร์ลงท้าย 0077']])
})

test('CUS-03/S66 who is no pharmacist has no button, and the address shows no name', async () => {
  rights = ['view-customers']
  await open()
  expect([page().includes('รายการนี้สำหรับเภสัชกร'), asked]).toEqual([true, []])
  await push('หน้าลูกค้า')
  expect(button('แฟ้มที่อาจเป็นคนเดียวกัน')).toBeUndefined()
})

const names = () => /แม่สมมติ|ลูกสมมติ/.test(document.body.textContent)
test.each(['classify-drugs', 'view-customers', 'another person', 'the lock', 'pharmacist_only', 'forbidden'])('CUS-03/S66 while an answer is on its way: %s', async (how) => {
  await open()
  await push(all)
  await settle(650)
  const isSaid = how.includes('_') || how === 'forbidden' // the server says so before the page knows
  if (isSaid) replies.different = [{ status: 403, code: how }]
  else held = new Promise((done) => { free = done })
  await push(confirm)
  held = undefined
  if (how === 'another person' || how === 'the lock') who = how === 'the lock' ? 0 : 2
  else rights = rights.filter((each) => each !== how)
  if (!isSaid) await comeBack()
  const isNew = how === 'another person' // who sees the list, and no box
  const check = () => expect([document.querySelectorAll('[role=dialog]').length, names(), page().includes('บันทึกคำตอบแล้ว')]).toEqual([0, isNew, false])
  check()
  const before = asked.length
  free?.()
  await settle()
  check()
  expect(asked.length).toBe(before)
})

test.each(['pharmacist_only', 'forbidden'])('CUS-03/S66 the list says %s when it is loaded again: no name stays', async (code) => {
  await open()
  await push(all)
  await settle(650)
  replies.alike = [{ status: 403, code }]
  await push(confirm)
  expect([names(), page().includes(code === 'forbidden' ? 'คุณไม่มีสิทธิ์ดูลูกค้าแล้ว' : 'คุณดูหรือตอบรายการนี้ไม่ได้แล้ว')]).toEqual([false, true])
})

test.each([5, 90, 400])('CUS-03/S67 no key of a code answers, %i ms apart, and the keyboard alone does when somebody means it', async (after) => {
  const code = async () => { for (const [i, sign] of [...' AB 1234 ', 'Enter'].entries()) await press(sign, { after: i ? after : 900, before: 5 }); await settle(600) }
  await open()
  button(all)!.focus()
  await scan('2000000000022')
  expect(document.querySelectorAll('[role=dialog]').length).toBe(0)
  await code()
  if (!box()) { button(all)!.focus(); await press('Enter', { after: 900 }) }
  for (let i = 0; i < 9 && document.activeElement !== button(confirm); i++) await press('Tab')
  expect(document.activeElement).toBe(button(confirm))
  await code()
  expect([sent(), box().includes(`เลื่อนไปที่ปุ่ม “${confirm}” กด Enter หนึ่งครั้ง แล้วรอครู่เดียว`)]).toEqual([[], true])
  await press('Enter', { after: 900 })
  await settle(600)
  expect([sent().length, different.size]).toEqual([1, 15])
})

const [undo, take] = ['ถอนคำตอบครั้งนี้', 'ถอนคำตอบ']
const dialogs = () => document.querySelectorAll('[role=dialog]').length
/** All six are different people, and nobody could press too soon. */
const answerAll = async () => { await open(); await push(all); await settle(650); await push(confirm) }
const askToTake = async () => { await push(undo); await settle(650) }

test('CUS-03/S80 CUS-03/S81 CUS-03/S86 only what this press added is withdrawn, and the group is back', async () => {
  say(pair(key(1), key(2)))
  await answerAll()
  expect([different.size, page().includes('ถอนครั้งนี้ได้เฉพาะ 14 คู่ที่เพิ่ม อีก 1 คู่มีคำตอบอยู่ก่อนแล้ว'), shown().length]).toEqual([15, true, 1])
  await push(undo)
  expect([document.querySelectorAll('[role=dialog] li').length, box().includes('ถอนเฉพาะ 14 คู่ที่ครั้งนั้นเพิ่ม อีก 1 คู่')]).toEqual([6, true])
  await push('ไม่ถอน')
  expect([dialogs(), document.activeElement === button(undo), page().includes('บันทึกคำตอบแล้ว')]).toEqual([0, true, true])
  await push(undo, take) // as two quick presses
  expect(sent('withdraw')).toEqual([])
  await settle(650)
  const before = pendings
  await push(take)
  expect(sent('withdraw').map(({ body }) => body)).toEqual([{ answers: answers.slice(1).map(({ id }) => id) }])
  expect([[...different], shown()[0]![0], button(undo), pendings > before]).toEqual([[pair(key(1), key(2))], 'เบอร์เดียวกัน ลงท้าย 0077 · 6 แฟ้ม', undefined, true])
  expect([document.activeElement?.getAttribute('role'), document.activeElement?.textContent.includes('ถอนคำตอบแล้ว')]).toEqual(['status', true])
})

test.each([['somebody else', 'มีคำตอบอยู่ก่อนแล้ว', false], ['the press before', 'ที่กดครั้งหลังไม่ได้เพิ่มคำตอบ', true]] as const)('CUS-03/S80 %s said it all: nothing to withdraw', async (_, words, isOwn) => {
  await open()
  await tick('แม่สมมติ', 'ลูกสมมติ ก')
  await push('2 แฟ้มที่เลือกเป็นคนละคน')
  if (isOwn) replies.different = ['done, no answer']
  else say(pair(key(1), key(2)))
  await settle(650)
  await push(confirm)
  if (isOwn) await push('กดตอบอีกครั้ง')
  expect([page().includes(words), page().includes('มีคำตอบอยู่ก่อนแล้ว'), button(undo)]).toEqual([true, !isOwn, undefined])
})

const notTaken = /ไม่ได้ถอนคำตอบใด|ยังไม่ได้ถอน/
test.each<[string, Reply[], string | undefined, string, boolean]>([
  ['one was withdrawn before', [], undefined, 'ครั้งนี้ถอนได้ 14 จาก 15 คู่', false],
  ['none is there', [{ status: 404, code: 'answer_not_found' }], undefined, 'ไม่พบคำตอบที่จะถอน', true],
  ['no answer, then again', ['done, no answer'], 'กดถอนอีกครั้ง', 'อาจถอนไปตั้งแต่ที่กดครั้งแรก', false],
  ['no answer, then closed', ['done, no answer'], 'ปิด', 'ไม่ทราบว่าถอนคำตอบแล้วหรือยัง', false],
  ['no answer, then not there', ['done, no answer', { status: 404, code: 'answer_not_found' }], 'กดถอนอีกครั้ง', 'เซิร์ฟเวอร์ไม่รับที่กดครั้งหลัง', false],
  ['no answer, then too many', ['done, no answer', { status: 429, code: 'too_many' }], 'กดถอนอีกครั้ง', 'เซิร์ฟเวอร์ไม่รับที่กดครั้งหลัง', false],
])('CUS-03/S84 %s: it says what is known, and the list is as it is now', async (what, its, then, words, isSure) => {
  await answerAll()
  await askToTake()
  if (what.startsWith('one')) different.delete(answers[0]!.two)
  replies.withdraw = its
  await push(take)
  if (then) {
    expect([dialogs(), box().includes('ไม่ทราบว่าถอนคำตอบแล้วหรือยัง'), notTaken.test(document.body.textContent)]).toEqual([1, true, false])
    await push(then)
  }
  expect([page().includes(words), notTaken.test(page()), dialogs(), button(undo), asked.at(-1)!.path]).toEqual([true, isSure, 0, undefined, '/api/customers/alike'])
})

test('CUS-03/S84 the server says why not: the box stays for another try', async () => {
  await answerAll()
  await askToTake()
  replies.withdraw = [{ status: 429, code: 'too_many' }]
  await push(take)
  expect([box().includes('ยังไม่ได้ถอนคำของ too_many'), different.size]).toEqual([true, 15])
  await push(take)
  expect([dialogs(), different.size]).toEqual([0, 0])
})

/** In the file of the mother. */
const openFile = async () => {
  history.replaceState(null, '', '/customers')
  await open()
  await choose(find('input[type=search]'), 'แม่สมมติ')
  for (const time of [400, 30]) await settle(time)
  await push('แม่สมมติ')
}
const lines = () => [...document.querySelectorAll('[role=dialog] section li')].map((each) => each.textContent)
const lineOf = (name: string) => `${name}เบอร์ลงท้าย 0077 · ตอบเมื่อ 1 ม.ค. 2570 00:05 โดย สมมติ เภสัชกรถอนคำตอบ`
const takeWith = (name: string) => `ถอนคำตอบกับ ${name} เบอร์ลงท้าย 0077`

test('CUS-03/S82 CUS-03/S83 the file says of whom it is different, and one answer is withdrawn', async () => {
  say(pair(key(1), key(2)))
  say(pair(key(1), key(3)), { isBeforeMerge: true, phoneEnd: null, saidBy: null })
  say(pair(key(1), key(4)))
  await openFile()
  const second = 'ลูกสมมติ ขเบอร์ไม่ทราบ · ตอบเมื่อ 1 ม.ค. 2570 00:05 โดย ไม่ทราบตอบไว้ก่อนมีแฟ้มอื่นรวมเข้ามาในแฟ้มนี้หรือแฟ้มนั้น คนที่ตอบจึงยังไม่เห็นแฟ้มที่รวมเข้ามาถอนคำตอบ'
  expect([lines(), box().includes('มากกว่า 2 แฟ้ม'), box().includes('แสดง 2 คำตอบล่าสุด ยังมีเก่ากว่านี้')]).toEqual([[lineOf('ลูกสมมติ ค'), second], true, true])
  const [looks, before] = [sent(key(1)).length, pendings]
  await push(takeWith('ลูกสมมติ ค'))
  expect(box()).toContain('“แม่สมมติ” กับ “ลูกสมมติ ค” เบอร์ลงท้าย 0077')
  await settle(650)
  await push(take)
  expect([sent('withdraw').map(({ body }) => body), lines()]).toEqual([[{ answers: [3] }], [second, lineOf('ลูกสมมติ ก')]])
  expect([dialogs(), box().includes('ถอนคำตอบแล้ว'), sent(key(1)).length, pendings > before, document.activeElement?.getAttribute('role')]).toEqual([1, true, looks, true, 'status'])
  await push(takeWith('ลูกสมมติ ก'))
  await settle(650)
  different.delete(pair(key(1), key(2)))
  await push(take)
  expect([lines(), box().includes('มีคนเปลี่ยนคำตอบหรือแก้แฟ้มไปก่อน')]).toEqual([[second], true])
})

test('CUS-03/S82 the answers do not load, and after a new name none holds any more', async () => {
  say(pair(key(1), key(2)))
  replies.their = ['no answer']
  await openFile()
  expect([box().includes('จึงไม่ทราบว่าเคยตอบว่าเป็นคนละคนกับแฟ้มใดหรือไม่'), isOff('แก้ชื่อหรือเบอร์'), lines()]).toEqual([true, false, []])
  await push('โหลดคำตอบใหม่')
  expect(lines().length).toBe(1)
  await push('แก้ชื่อหรือเบอร์')
  await choose(find('[role=dialog] form input'), 'คนใหม่สมมติ')
  await push('บันทึก')
  expect([of(key(1)).name, lines(), box().includes('เป็นคนละคนกับแฟ้มนี้')]).toEqual(['คนใหม่สมมติ', [], false])
})

test('CUS-03/S85 who is no pharmacist sees no answer, and the server is not asked', async () => {
  say(pair(key(1), key(2)))
  rights = ['view-customers']
  await openFile()
  expect([box().includes('0800000077'), box().includes('คนละคน'), sent()]).toEqual([true, false, []])
})

test.each(['classify-drugs', 'view-customers', 'another person', 'the lock', 'pharmacist_only', 'forbidden'].flatMap((how) => [[how, 'the list'], [how, 'the file']] as const))('CUS-03/S85 while a withdrawal is on its way: %s, in %s', async (how, where) => {
  if (where === 'the file') { say(pair(key(1), key(2))); await openFile(); await push(takeWith('ลูกสมมติ ก')); await settle(650) } else { await answerAll(); await askToTake() }
  const isSaid = how.includes('_') || how === 'forbidden'
  if (isSaid) replies.withdraw = [{ status: 403, code: how }]
  else held = new Promise((done) => { free = done })
  await push(take)
  held = undefined
  if (how === 'another person' || how === 'the lock') who = how === 'the lock' ? 0 : 2
  else rights = rights.filter((each) => each !== how)
  if (!isSaid) await comeBack()
  const isNew = how === 'another person' || how === 'the lock' // who must not hear what the one before did
  const words = how === 'view-customers' ? /ไม่มีสิทธิ์เปิดหน้านี้/ : /ไม่ทราบว่า(ถอน|บันทึก)แล้วหรือยัง/
  const check = () => expect([button(take), /ลูกสมมติ ก/.test(where === 'the file' || how === 'another person' ? box() : document.body.textContent), /ถอนคำตอบแล้ว(?!หรือยัง)/.test(document.body.textContent), words.test(document.body.textContent)]).toEqual([undefined, false, false, !isNew])
  check()
  const before = asked.length
  free?.()
  await settle()
  check()
  expect(asked.length).toBe(before)
})

test.each([5, 90, 400])('CUS-03/S86 no key of a code withdraws, %i ms apart, and the keyboard alone does', async (after) => {
  const code = async () => { for (const [i, sign] of [...' AB 1234 ', 'Enter'].entries()) await press(sign, { after: i ? after : 900, before: 5 }); await settle(600) }
  await answerAll()
  button(undo)!.focus()
  await scan('2000000000022')
  expect(dialogs()).toBe(0)
  await press('Enter', { after: 900 })
  await settle(650)
  for (let i = 0; i < 9 && document.activeElement !== button(take); i++) await press('Tab')
  expect(document.activeElement).toBe(button(take))
  await code()
  expect([sent('withdraw'), dialogs()]).toEqual([[], 1])
  await press('Enter', { after: 900 })
  await settle(600)
  expect([sent('withdraw').length, different.size]).toEqual([1, 0])
})
