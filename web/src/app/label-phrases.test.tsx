// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DrugLabel, LabelPhrase, LabelWarning, OwnLabel, OwnLabelWritten, OwnLine, ProductDetails, ProductIngredient, ProductLabels, ProductToSell } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, described, mount, press, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// Somebody puts ready phrases on a label of the shop, or takes a label of another drug (test/scenarios/LBL-03.md, from S93 on), or a warning that the shop keeps (LBL-05.md). Every name and text here is made up, and none is about a real drug.
const line = (field: OwnLine['field'], text: string, phrase: string | null = null, ...numbers: [string, string][]): OwnLine => ({ field, text, phrase, numbers: numbers.map(([mark, value]) => ({ mark, value })) })
const phrase = (code: string, part: LabelPhrase['part'], text: string, ...marks: string[]): LabelPhrase => ({ code, part, text, marks })
const [half, times, meal, sleepy, cold] = [line('dose', 'กินสมมติ ½ เม็ด', 'P-DOSE', ['n', '½']), line('frequency', 'สมมติ 4-6 ถึง 8 ครั้ง', 'P-TIMES', ['a', '8'], ['n', '4-6']), line('meal', 'หลังอาหารสมมติ', 'P-MEAL'), line('warning', 'ง่วงสมมติ', 'P-SLEEPY'), line('warning', 'แช่เย็นสมมติ', 'P-COLD')]
const all = [phrase('P-DOSE', 'usage', 'กินสมมติ {n} เม็ด', 'n'), phrase('P-TIMES', 'usage', 'สมมติ {n} ถึง {a} ครั้ง', 'n', 'a'), phrase('P-MEAL', 'time', 'หลังอาหารสมมติ'), phrase('P-SLEEPY', 'warning', 'ง่วงสมมติ'), phrase('P-DRINK', 'warning', 'งดเหล้าสมมติ'), phrase('P-COLD', 'storage', 'แช่เย็นสมมติ'), phrase('P-ACHE', 'indication', 'ปวดสมมติ')]
const label = (code: string, rest: Partial<DrugLabel> = {}): DrugLabel => ({
  code, release: 4, isChecked: false, name: `ฉลากสมมติ ${code}`, audience: 'child', minAgeMonths: 24, maxAgeMonths: null, doseSource: 'document', hasDose: true, hasUnsourced: false, note: null,
  lines: [half, sleepy, cold].map(({ field, text, phrase: its, numbers }) => ({ field, text, phrase: its!, numbers })), usedFor: null, howToUse: null, warnings: null, notice: null, sources: [], ...rest,
})
const own = (id: number, isAccepted: boolean | null, lines: OwnLine[], name = `ใบสมมติ ${id}`): OwnLabel => ({ id, version: 1, endedAt: null, endedBy: null, revisions: [{ number: 1, drugKey: 'k1', text: { name, audience: 'adult', minAgeMonths: null, maxAgeMonths: null, lines }, isAccepted, isWithdrawn: false, reason: null, writtenAt: '2026-12-27T03:00:00Z', writtenBy: null, decidedAt: null, decidedBy: null, copied: null, warned: null }] })
const labels = (rest: Partial<ProductLabels> = {}): ProductLabels => ({ forVersion: 1, labels: [], toChoose: [], noneBecause: 'no_label', drugKey: 'k1', chosen: [], toChooseAgain: [], choices: [], own: [], ended: [], ...rest })
const drug = (strength: string | null, code = 'ING-X'): ProductIngredient => ({ code, name: `ตัวยาสมมติ ${code}`, strength, strengthUnit: 'mg', perAmount: null, perUnit: null }) as ProductIngredient
const details = (tradeName: string, rest: Partial<ProductDetails> = {}) => ({ tradeName, nameTh: null, genericName: null, strengthText: '7 หน่วยสมมติ', kind: 'drug', legalClass: null, dosageForm: 'tablet', bottleMl: null, route: 'oral', isKit: false, ingredientsKnown: 'complete', ingredients: [drug('7')], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด', ...rest }) as ProductDetails
const row = (id: number) => ({ id, version: 1, tradeName: `Made-up ${id}`, nameTh: null, genericName: null, strengthText: null, kind: 'drug', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false }) as unknown as ProductToSell

/** What the server says of a phrase that is not there any more, as it stands there. */
const gone = /const wrongPhrase = "(.+)"/.exec(readFileSync(`${import.meta.dirname}/../../../internal/modules/label/own.go`, 'utf8'))![1]!
let has: Record<number, { version?: number; details: ProductDetails; labels: ProductLabels | undefined }>
let phrases: LabelPhrase[] | undefined
let sent: OwnLabelWritten[]
/** What the shop keeps, what was sent about it, and what comes of that when it is not done. undefined: no answer. */
let warnings: LabelWarning[]
let told: [path: string, body: unknown][]
let fails: { status: number; answer: object | undefined } | undefined
let refused: { status: number; code: string; message: string; fields?: { field: string; message: string }[] } | undefined
beforeEach(() => {
  has = { 12: { details: details('Made-up 12'), labels: labels() }, 13: { details: details('Made-up 13'), labels: labels({ drugKey: 'k13', labels: [label('LBL-A')], noneBecause: null }) } }
  ;[phrases, sent, refused, warnings, told, fails] = [all, [], undefined, [], [], undefined]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost')
    const [, id, isLabels] = /^\/api\/products\/(\d+)(\/labels)?$/.exec(pathname) ?? []
    if (method === 'POST') {
      const typed = JSON.parse(body as string) as { text?: string }
      told.push([pathname, typed])
      if (fails && !fails.answer) throw new TypeError('Failed to fetch')
      if (fails) return new Response(JSON.stringify(fails.answer), { status: fails.status })
      const ended = Number(/^\/api\/label-warnings\/(\d+)\/retire$/.exec(pathname)?.[1])
      warnings = warnings.filter(({ id: each }) => each !== ended)
      if (ended) return new Response(null, { status: 204 })
      const old = warnings.find(({ text }) => text === typed.text)
      const its = old ?? { id: 70 + warnings.length, text: typed.text! }
      if (!old) warnings = [...warnings, its]
      return new Response(JSON.stringify({ ...its, isNew: !old }), { status: 200 })
    }
    if (method === 'PUT') {
      const asked = JSON.parse(body as string) as OwnLabelWritten
      sent.push(asked)
      if (refused) return new Response(JSON.stringify(refused), { status: refused.status })
      const mine = has[12]!.labels!
      mine.own = [...mine.own.filter((each) => each.id !== asked.id), own(asked.id ?? 90, true, asked.text.lines, asked.text.name)]
      return new Response(null, { status: 204 })
    }
    const its = has[Number(id)]
    const said = pathname === '/api/products' ? { products: searchParams.get('status') === 'not_in_shop' ? [] : [row(12), row(13)] } : pathname === '/api/label-phrases' ? phrases && { phrases, warnings } : pathname === '/api/shop' ? { printed: { name: 'ร้านสมมติ', addressShort: '', phone: '' } }
      : isLabels ? its?.labels : its && { id: Number(id), version: its.version ?? 1, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, details: its.details }
    return new Response(JSON.stringify(said ?? { code: 'busy', message: 'ไม่ว่าง' }), { status: said ? 200 : 503 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const button = (name: string) => until(() => {
  const one = [...document.querySelectorAll('button')].findLast((each) => nameOf(each).startsWith(name))
  if (!one || one.disabled || one.getAttribute('aria-disabled') === 'true') throw new Error(`no button ${name}`)
  return one
})
const push = async (name: string) => click(await button(name))
const boxOf = (title: string) => [...document.querySelectorAll<HTMLElement>('[role=dialog]')].find((each) => each.querySelector('h2')!.textContent.startsWith(title))
const form = () => boxOf('เขียนฉลาก') ?? boxOf('แก้ฉลาก')
const picker = () => boxOf('เลือกข้อความ')
const inside = (box: HTMLElement | undefined, name: string) => [...box!.querySelectorAll('label')].filter((each) => each.textContent === name).map(({ htmlFor }) => document.getElementById(htmlFor))[0] as HTMLInputElement
const field = (name: string) => inside(form(), name)
const says = (...words: string[]) => until(() => { for (const one of words) expect(form()?.textContent).toContain(one) })
const offered = () => [...picker()!.querySelectorAll('li label')].map((each) => each.textContent).filter((each) => !each.startsWith('ตัวเลข'))
const tick = async (name: string) => click(await until(() => {
  const its = [...picker()!.querySelectorAll('li')].find((each) => each.querySelector('label')!.textContent === name)
  return its!.querySelector<HTMLElement>('input[type=checkbox]')! // a click on the box itself counts twice in happy-dom
}))
const number = (name: string) => picker()!.querySelector<HTMLInputElement>(`input[aria-label^="${name}"]`)!
const partsIn = (name: string) => [...form()!.querySelectorAll(`ul[aria-label="ข้อความในช่อง ${name}"] li`)].map((each) => each.textContent)
const paper = () => form()!.querySelector('[role=group][aria-label^="ตัวอย่างฉลาก"]')!.textContent
const pick = async (name: string) => { await push(`เลือกข้อความสำเร็จรูป ${name}`); await until(() => expect(picker()?.textContent).not.toContain('กำลังโหลด')) }
const put = async () => { await push('ใส่ในช่อง'); await until(() => expect(picker()).toBeUndefined()) }
const save = async () => { await push('บันทึกและใช้ทุกสาขา'); await until(() => expect(form()).toBeUndefined()) }
async function open(by = 'เขียนฉลากของร้าน', rights: Right[] = ['edit-products', 'classify-drugs']) {
  history.replaceState(null, '', '/catalog/products?ids=12')
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await push('Made-up 12')
  await push(by)
}
async function begin(rights?: Right[]) {
  await open(undefined, rights)
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ใบใหม่สมมติ')
  await click([...form()!.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === 'ทุกคน')!)
}
async function edit(...lines: OwnLine[]) {
  has[12]!.labels = labels({ labels: [label('OWN-5', { name: 'ใบสมมติ 5' })], noneBecause: null, own: [own(5, true, lines)] })
  await open('แก้ฉลาก ใบสมมติ 5')
}

test('LBL-03/S94 each field has the phrases of its own parts, and what is searched for is found by its words', async () => {
  await begin()
  const got: Record<string, string[]> = {}
  for (const name of ['ใช้สำหรับ', 'ขนาด', 'ความถี่', 'มื้ออาหาร', 'คำเตือน']) {
    await pick(name)
    got[name] = offered()
    await push('ไม่ใส่')
  }
  const usage = ['กินสมมติ … เม็ด', 'สมมติ … ถึง … ครั้ง']
  expect(got).toEqual({ ใช้สำหรับ: ['ปวดสมมติ'], ขนาด: usage, ความถี่: usage, มื้ออาหาร: ['หลังอาหารสมมติ'], คำเตือน: ['ง่วงสมมติ', 'งดเหล้าสมมติ', 'แช่เย็นสมมติ'] })
  await pick('คำเตือน')
  await choose(inside(picker(), 'ค้นข้อความสำเร็จรูป'), 'สมมติ  เย็น')
  expect(offered()).toEqual(['แช่เย็นสมมติ'])
  await choose(inside(picker(), 'ค้นข้อความสำเร็จรูป'), 'ไม่มีแน่')
  expect([offered(), picker()!.textContent.includes('ไม่พบข้อความนี้')]).toEqual([[], true])
})

test('LBL-03/S95 LBL-03/S98 LBL-03/S99 LBL-03/S106 a label of ready phrases: the order of ticking is the order in the field, on the label and in what is sent', async () => {
  await begin()
  ;(await button('เลือกข้อความสำเร็จรูป ขนาด')).focus() // as a key or a click does in a browser
  await pick('ขนาด')
  await tick('กินสมมติ … เม็ด')
  await choose(number('ตัวเลข'), '½')
  await put()
  await until(async () => expect(document.activeElement).toBe(await button('เลือกข้อความสำเร็จรูป ขนาด')))
  await pick('ความถี่')
  await tick('สมมติ … ถึง … ครั้ง')
  await choose(number('ตัวเลขที่ 1'), '๔-๖')
  await choose(number('ตัวเลขที่ 2'), ' 8 ')
  await put()
  await pick('มื้ออาหาร')
  await tick('หลังอาหารสมมติ')
  await put()
  await pick('คำเตือน')
  await tick('แช่เย็นสมมติ')
  await choose(inside(picker(), 'ค้นข้อความสำเร็จรูป'), 'ง่วง')
  expect(offered()).toEqual(['ง่วงสมมติ', 'แช่เย็นสมมติ']) // what is ticked does not hide
  await tick('ง่วงสมมติ')
  await put()
  expect([field('ขนาด').value, field('ความถี่').value, field('คำเตือน').value]).toEqual([half.text, times.text, 'แช่เย็นสมมติ ง่วงสมมติ'])
  await until(() => { for (const one of [half.text, times.text, meal.text, 'แช่เย็นสมมติ ง่วงสมมติ']) expect(paper()).toContain(one) })
  await pick('คำเตือน')
  expect(picker()!.textContent).toContain('อยู่ในช่องนี้แล้ว')
  await tick('ง่วงสมมติ')
  await push('ใส่ในช่อง')
  await until(() => expect(described(inside(picker(), 'พิมพ์เอง'))).toContain('ติ๊กหรือพิมพ์ข้อความก่อน'))
  await push('ไม่ใส่')
  expect(sent).toEqual([])
  await save()
  expect(sent.map(({ text }) => text.lines)).toEqual([[half, times, meal, cold, sleepy]])
})

test.each([['', ''], ['4', ''], ['x', '8'], ['4-', '8'], ['1 2', '8']])('LBL-03/S96 without all its numbers a phrase does not go in: "%s" and "%s"', async (first, second) => {
  await begin()
  await pick('ความถี่')
  await tick('สมมติ … ถึง … ครั้ง')
  expect([number('ตัวเลขที่ 1'), number('ตัวเลขที่ 2')].map((each) => [each.value, each.placeholder])).toEqual([['', ''], ['', '']])
  await choose(number('ตัวเลขที่ 1'), first)
  await choose(number('ตัวเลขที่ 2'), second)
  await push('ใส่ในช่อง')
  await settled()
  const wrong = [first === '4' ? [] : ['ใส่ตัวเลข'], second ? [] : ['ใส่ตัวเลข']]
  expect([number('ตัวเลขที่ 1'), number('ตัวเลขที่ 2')].map((each) => described(each).map((its) => its!.slice(0, 9)))).toEqual(wrong)
  expect(field('ความถี่').value).toBe('')
})

test('LBL-03/S97 ready and own words stand in one field in the order they came, and one goes without the others', async () => {
  await begin()
  await choose(field('คำเตือน'), 'พิมพ์ก่อนสมมติ')
  await pick('คำเตือน')
  await tick('ง่วงสมมติ')
  await tick('แช่เย็นสมมติ')
  await choose(inside(picker(), 'พิมพ์เอง'), ' พิมพ์  หลังสมมติ ')
  await put()
  expect([field('คำเตือน').value, partsIn('คำเตือน')]).toEqual(['พิมพ์ก่อนสมมติ ง่วงสมมติ แช่เย็นสมมติ พิมพ์ หลังสมมติ', ['ของร้านพิมพ์ก่อนสมมติ', 'สำเร็จรูปง่วงสมมติ', 'สำเร็จรูปแช่เย็นสมมติ', 'ของร้านพิมพ์ หลังสมมติ']])
  await push('เอา ง่วงสมมติ ออก')
  expect(field('คำเตือน').value).toBe('พิมพ์ก่อนสมมติ แช่เย็นสมมติ พิมพ์ หลังสมมติ')
  await save()
  expect(sent[0]!.text.lines).toEqual([line('warning', 'พิมพ์ก่อนสมมติ'), cold, line('warning', 'พิมพ์ หลังสมมติ')])
})

const [first, middle, last] = [line('warning', 'ก สมมติ', 'P-1'), line('warning', 'ข สมมติ', 'P-2'), line('warning', 'ค สมมติ', 'P-3')]
test.each([
  ['a word in the middle one', 'ก สมมติ ข แก้ ค สมมติ', [first, line('warning', 'ข แก้'), last]],
  ['a word joined to the first', 'ไม่ก สมมติ ข สมมติ ค สมมติ', [line('warning', 'ไม่ก สมมติ'), middle, last]],
  ['a word before the first', 'ห้าม ก สมมติ ข สมมติ ค สมมติ', [line('warning', 'ห้าม ก สมมติ'), middle, last]],
  ['a word after the last', 'ก สมมติ ข สมมติ ค สมมติ ไม่จริง', [first, middle, line('warning', 'ค สมมติ ไม่จริง')]],
  ['a word between two', 'ก สมมติ ไม่ ข สมมติ ค สมมติ', [line('warning', 'ก สมมติ ไม่ ข สมมติ'), last]],
  ['LBL-03/S114 a word joined to the end of the first', 'ก สมมติไม่ ข สมมติ ค สมมติ', [line('warning', 'ก สมมติไม่ ข สมมติ'), last]],
  ['LBL-03/S114 a word joined to the end of the middle one', 'ก สมมติ ข สมมติไม่ ค สมมติ', [first, line('warning', 'ข สมมติไม่ ค สมมติ')]],
  ['the middle one gone', 'ก สมมติ ค สมมติ', [first, last]],
  ['the last one gone', 'ก สมมติ ข สมมติ', [first, middle]],
  ['only spaces', ' ก  สมมติ ข สมมติ ค สมมติ ', [first, middle, last]],
])('LBL-03/S100 only what was changed is of the shop: %s', async (_, typed, lines) => {
  await edit(first, middle, last)
  await says('ค สมมติ')
  await choose(field('คำเตือน'), 'อื่นสมมติ')
  await choose(field('คำเตือน'), typed)
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ชื่อใหม่สมมติ')
  await save()
  expect(sent[0]!.text.lines).toEqual(lines)
  expect(sent[0]!.text.lines.map(({ text }) => text).join(' ')).toBe(typed.trim().replace(/ +/g, ' '))
})

test('LBL-03/S101 the phrases do not come: it says so, can be asked again, and typing works', async () => {
  phrases = undefined
  await begin()
  await pick('คำเตือน')
  await until(() => expect(picker()!.textContent).toContain('โหลดข้อความสำเร็จรูปไม่ได้ ยังพิมพ์เองได้'))
  await choose(inside(picker(), 'พิมพ์เอง'), 'พิมพ์เองสมมติ')
  phrases = all
  await push('ลองใหม่')
  await until(() => expect(offered()).toContain('ง่วงสมมติ'))
  await put()
  await save()
  expect(sent[0]!.text.lines).toEqual([line('warning', 'พิมพ์เองสมมติ')])
})

test('LBL-03/S102 one phrase of a field is gone: only that one becomes words of the shop, and all that was chosen stays', async () => {
  await edit(half, sleepy, cold)
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ชื่อใหม่สมมติ')
  refused = { status: 409, code: 'changed', message: 'x' }
  await push('บันทึกและใช้ทุกสาขา')
  await says('มีคนแก้ ตัดสิน หรือเลิกใช้ฉลากนี้ไปก่อน')
  expect(partsIn('คำเตือน')).toEqual(['สำเร็จรูปง่วงสมมติ', 'สำเร็จรูปแช่เย็นสมมติ'])
  refused = { status: 422, code: 'invalid', message: 'x', fields: [{ field: 'text.lines.1', message: gone }] }
  phrases = all.filter(({ code }) => code !== 'P-SLEEPY')
  await push('บันทึกและใช้ทุกสาขา')
  await says('ข้อความกลางของช่องนี้เปลี่ยนหรือถูกถอนแล้ว')
  expect([partsIn('คำเตือน'), sent.length]).toEqual([['ของร้านง่วงสมมติ', 'สำเร็จรูปแช่เย็นสมมติ'], 2])
  await pick('คำเตือน')
  await until(() => expect(offered()).toEqual(['งดเหล้าสมมติ', 'แช่เย็นสมมติ'])) // nobody can choose it once more
  await push('ไม่ใส่')
  refused = undefined
  await save()
  expect(sent.map(({ text }) => text.lines)).toEqual([[half, sleepy, cold], [half, sleepy, cold], [half, line('warning', 'ง่วงสมมติ'), cold]])
})

test('LBL-03/S103 more than 300 letters in one field do not go, and it says so there', async () => {
  await begin()
  await choose(field('คำเตือน'), 'ก'.repeat(290))
  await pick('คำเตือน')
  await tick('แช่เย็นสมมติ')
  await put()
  await push('บันทึกและใช้ทุกสาขา')
  await until(() => expect(described(field('คำเตือน'))[0]).toContain('เกินไป 3'))
  expect(sent).toEqual([])
})

test('LBL-03/S111 nothing that is typed or pasted is cut off, and each field says how much is too much', async () => {
  await begin()
  await pick('ความถี่')
  await tick('สมมติ … ถึง … ครั้ง')
  const fields = [number('ตัวเลขที่ 1'), field('ชื่อฉลาก (ไม่พิมพ์)'), field('อายุตั้งแต่'), inside(picker(), 'พิมพ์เอง')]
  expect(fields.map((each) => each.maxLength)).toEqual([-1, -1, -1, -1])
  await push('ไม่ใส่')
  await pick('คำเตือน')
  await choose(inside(picker(), 'พิมพ์เอง'), 'ก'.repeat(312))
  await push('ใส่ในช่อง')
  await settled()
  expect([inside(picker(), 'พิมพ์เอง').value.length, described(inside(picker(), 'พิมพ์เอง')).join()]).toEqual([312, expect.stringContaining('ยาว 312 ตัวอักษร เกินไป 12')])
  await choose(inside(picker(), 'พิมพ์เอง'), 'ก'.repeat(300))
  await put()
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ข'.repeat(103))
  await push('บันทึกและใช้ทุกสาขา')
  await until(() => expect(described(field('ชื่อฉลาก (ไม่พิมพ์)')).join()).toContain('เกินไป 3'))
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ข')
  await choose(field('อายุตั้งแต่'), '12345')
  await push('บันทึกและใช้ทุกสาขา')
  await until(() => expect(described(field('อายุตั้งแต่')).join()).toContain('ใส่เลข'))
  expect(sent).toEqual([])
})

test('LBL-03/S113 the phrases say that nobody checked them, and have no mark of what is done', async () => {
  await begin()
  await pick('คำเตือน')
  expect(picker()!.textContent).toContain('ข้อความสำเร็จรูปยังไม่ตรวจ')
  await tick('ง่วงสมมติ')
  await put()
  expect(form()!.querySelectorAll('ul[aria-label^="ข้อความในช่อง"] li > :first-child svg')).toHaveLength(0)
})

const seek = async (id: number) => {
  await choose(inside(boxOf('คัดลอกฉลาก'), 'ค้นยาที่จะคัดลอกฉลาก'), 'Made-up')
  await click(await until(() => [...boxOf('คัดลอกฉลาก')!.querySelectorAll<HTMLElement>('li button')].find((each) => each.textContent.startsWith(`Made-up ${id}`))!.closest('button')!))
}
const other = async (id: number) => { await open('คัดลอกจากยาอื่น'); await seek(id) }
test('LBL-03/S104 of another drug only labels that are used can be taken, and it is a new label of this product', async () => {
  has[13]!.labels = labels({ drugKey: 'k13', labels: [label('LBL-A'), label('OWN-7', { name: 'รับแล้วสมมติ' })], noneBecause: null, own: [own(7, true, [half], 'รับแล้วสมมติ'), own(8, null, [half], 'ร่างสมมติ'), own(9, false, [half], 'ไม่รับสมมติ')], ended: [own(6, true, [half], 'เลิกใช้สมมติ')] })
  await other(12)
  await until(() => expect(boxOf('คัดลอกฉลาก')!.textContent).toContain('เป็นสินค้านี้เอง'))
  await seek(13)
  await button('คัดลอกใบนี้')
  expect([...document.querySelectorAll('button')].map(nameOf).filter((each) => each.startsWith('คัดลอกใบนี้'))).toEqual(['คัดลอกใบนี้ ฉลากสมมติ LBL-A', 'คัดลอกใบนี้ รับแล้วสมมติ'])
  await push('คัดลอกใบนี้ ฉลากสมมติ LBL-A')
  await says('คัดลอกจาก ฉลากสมมติ LBL-A ของ Made-up 13 7 หน่วยสมมติ', 'ตรวจตัวยา ความแรง ขนาดยา และอายุใหม่ทั้งหมดก่อนบันทึก')
  await until(() => expect(form()!.textContent).not.toContain('เทียบ'))
  await save()
  expect(sent).toEqual([{ id: null, version: 0, drugKey: 'k1', text: { name: 'ฉลากสมมติ LBL-A', audience: 'child', minAgeMonths: 24, maxAgeMonths: null, lines: [half, sleepy, cold] }, copied: { productId: 13, version: 1 }, began: { drugKey: 'k1', version: 1, seenVersion: 1, code: 'LBL-A', release: 4 } }])
})

test.each([[undefined, 'โหลดฉลากของยานี้ไม่ได้'], [labels(), 'ยาต้นทาง']])('LBL-03/S104 no label to take: it says why', async (its, why) => {
  has[13]!.labels = its
  await other(13)
  await until(() => expect(boxOf('คัดลอกฉลาก')!.textContent).toContain(why))
})

test('LBL-03/S112 a drug that was changed between its two answers gives no label until both are of one moment', async () => {
  has[13]!.labels!.forVersion = 2
  await other(13)
  await until(() => expect(boxOf('คัดลอกฉลาก')!.textContent).toContain('ยาต้นทางถูกแก้ระหว่างโหลด'))
  expect([...document.querySelectorAll('button')].map(nameOf).filter((each) => each.startsWith('คัดลอกใบนี้'))).toEqual([])
  has[13]!.labels!.forVersion = 1
  await push('ลองใหม่')
  await button('คัดลอกใบนี้')
})

const perBottle = (bottleMl: number | null, rest: Partial<ProductIngredient> = {}) => ({ dosageForm: 'oral_liquid', baseUnit: 'ขวด', bottleMl, ingredients: [{ ...drug('7'), ...rest }] })
const per5 = { perAmount: '5', perUnit: 'mL' }
test.each<[string, Partial<ProductDetails>, Partial<ProductDetails>, string | undefined]>([
  ['bottles of one size', perBottle(60), perBottle(60), undefined],
  ['bottles of two sizes', perBottle(60), perBottle(120), 'ความแรงไม่เหมือนกัน เพราะขนาดบรรจุต่างกัน: สินค้านี้ 1 ขวด มี 60 มล. · ต้นทาง 1 ขวด มี 120 มล.'],
  ['a bottle here that nobody knows', perBottle(null), perBottle(60), 'เทียบความแรงไม่ได้ เพราะไม่ทราบขนาดบรรจุ: สินค้านี้ 1 ขวด มี ไม่ทราบ'],
  ['a bottle there that nobody knows', perBottle(60), perBottle(null), 'เทียบความแรงไม่ได้'],
  ['so much in 5 mL, whatever the bottle', perBottle(60, per5), perBottle(null, per5), undefined],
  ['a percentage', perBottle(60, { strengthUnit: '%' }), perBottle(null, { strengthUnit: '%' }), undefined],
  ['a kit', {}, { isKit: true }, 'เป็นยาชุด จึงเทียบวิธีใช้กันไม่ได้'],
  ['another way in both', { route: 'other' }, { route: 'other' }, 'เทียบทางที่ใช้ยาไม่ได้'],
])('LBL-03/S112 it says what cannot be compared, and never that it is the same: %s', async (_, here, there, want) => {
  ;[has[12]!.details, has[13]!.details] = [details('Made-up 12', here), details('Made-up 13', there)]
  await other(13)
  await push('คัดลอกใบนี้')
  await says('ของ Made-up 13', want ?? 'ตรวจตัวยา', 'แก้ชื่อฉลากที่ยังเป็นของยาต้นทาง')
  await until(() => expect(/ไม่เหมือนกัน|เทียบ/.test(form()!.textContent)).toBe(!!want))
})

test.each<[string, Partial<ProductDetails>, string | undefined]>([
  ['the same', {}, undefined],
  ['another strength', { ingredients: [drug('9')] }, 'ตัวยาหรือความแรงไม่เหมือนกัน: สินค้านี้ ตัวยาสมมติ ING-X 7 mg ต่อ 1 เม็ด · ต้นทาง ตัวยาสมมติ ING-X 9 mg ต่อ 1 เม็ด'],
  ['another ingredient', { ingredients: [drug('7', 'ING-Y')] }, 'ตัวยาหรือความแรงไม่เหมือนกัน'],
  ['one ingredient more', { ingredients: [drug('7'), drug('7', 'ING-Y')] }, 'ตัวยาหรือความแรงไม่เหมือนกัน'],
  ['another base unit', { baseUnit: 'ขวด' }, 'ตัวยาหรือความแรงไม่เหมือนกัน'],
  ['a strength that nobody knows', { ingredients: [drug(null)] }, 'เทียบตัวยาและความแรงไม่ได้'],
  ['not all ingredients known', { ingredientsKnown: 'partial' as ProductDetails['ingredientsKnown'] }, 'เทียบตัวยาและความแรงไม่ได้'],
  ['another form', { dosageForm: 'oral_liquid' }, 'สินค้านี้ ยาเม็ด · ต้นทาง ยาน้ำกิน'],
  ['another route', { route: 'rectal' }, 'ทางที่ใช้ยาไม่เหมือนกัน'],
])('LBL-03/S105 it says how the drug it came from is not this one, for as long as the form is open: %s', async (_, rest, want) => {
  has[13]!.details = details('Made-up 13', rest)
  await other(13)
  await push('คัดลอกใบนี้')
  await says('ของ Made-up 13', want ?? 'ตรวจตัวยา')
  await choose(field('ขนาด'), 'แก้แล้วสมมติ')
  await says('ของ Made-up 13', want ?? 'ตรวจตัวยา')
  await until(() => expect(/ไม่เหมือนกัน|เทียบ/.test(form()!.textContent)).toBe(!!want))
})

test('LBL-03/S106 Enter in the picker puts the phrase in, and does not save the label', async () => {
  await begin()
  await pick('ขนาด')
  await tick('กินสมมติ … เม็ด')
  await choose(number('ตัวเลข'), '2')
  number('ตัวเลข').focus()
  await press('Enter')
  await until(() => expect(picker()).toBeUndefined())
  await settled()
  expect([field('ขนาด').value, sent]).toEqual(['กินสมมติ 2 เม็ด', []])
})

const keep = 'เก็บเป็นคำเตือนของร้าน'
const inList = (name: string) => [...picker()!.querySelectorAll(`ul[aria-label="${name}"] li label`)].map((each) => each.textContent)
const isTicked = (name: string) => [...picker()!.querySelectorAll('li')].find((each) => each.querySelector('label')!.textContent === name)?.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked
const hears = (words: string) => until(() => expect(picker()?.textContent).toContain(words))

test('LBL-05/S1 LBL-05/S2 LBL-05/S3 a pharmacist keeps what they typed: it is ticked, apart from the phrases, and is there the next time', async () => {
  await begin()
  await pick('มื้ออาหาร')
  expect(picker()!.textContent).not.toContain(keep)
  await push('ไม่ใส่')
  await pick('คำเตือน')
  await tick('แช่เย็นสมมติ')
  await choose(inside(picker(), 'พิมพ์เอง'), 'ห้ามขับรถสมมติ')
  await push(keep)
  await hears('เก็บเป็นคำเตือนของร้านแล้ว')
  await until(() => expect(inList('คำเตือนของร้าน')).toEqual(['ห้ามขับรถสมมติ']))
  expect([inList('ข้อความสำเร็จรูป'), isTicked('ห้ามขับรถสมมติ'), inside(picker(), 'พิมพ์เอง').value]).toEqual([['ง่วงสมมติ', 'งดเหล้าสมมติ', 'แช่เย็นสมมติ'], true, ''])
  expect(picker()!.textContent).toMatch(/ยังไม่มีเภสัชกรตรวจ.*เภสัชกรใส่เอง.*ยังไม่ตรวจ/)
  expect(picker()!.querySelector('ul')!.closest('.overflow-y-auto')!.textContent).not.toContain('ยังไม่มีเภสัชกรตรวจ') // so it never scrolls away with the list
  await tick('ง่วงสมมติ')
  await put()
  expect(partsIn('คำเตือน')).toHaveLength(3)
  await pick('คำเตือน')
  expect(picker()!.textContent!.split('อยู่ในช่องนี้แล้ว')).toHaveLength(4)
  await push('ไม่ใส่')
  await save()
  expect(sent[0]!.text.lines).toEqual([cold, line('warning', 'ห้ามขับรถสมมติ'), sleepy])
  expect(told).toEqual([['/api/label-warnings', { text: 'ห้ามขับรถสมมติ' }]])
})

test.each([[true, 'ร้านมีคำเตือนนี้อยู่แล้ว ไม่ได้เพิ่มซ้ำ'], [false, undefined]])('LBL-05/S2 LBL-05/S4 LBL-05/S9 what the shop has is there for all who write, and is ticked once. Only a pharmacist (%s) keeps and ends', async (isPharmacist, came) => {
  warnings = [{ id: 5, text: 'ห้ามขับรถสมมติ' }]
  await begin(isPharmacist ? undefined : ['edit-products'])
  await pick('คำเตือน')
  await tick('ห้ามขับรถสมมติ')
  expect([...picker()!.querySelectorAll('button')].map(nameOf).filter((each) => /เก็บเป็น|เลิกใช้/.test(each!))).toHaveLength(isPharmacist ? 2 : 0)
  if (came) {
    await choose(inside(picker(), 'พิมพ์เอง'), 'ห้ามขับรถสมมติ')
    await push(keep)
    await hears(came)
  }
  await put()
  expect(field('คำเตือน').value).toBe('ห้ามขับรถสมมติ')
})

test('LBL-05/S6 what cannot be kept stays as typed, and it says why at the field', async () => {
  await begin()
  await pick('คำเตือน')
  await push(keep)
  expect(described(inside(picker(), 'พิมพ์เอง')).join()).toContain('พิมพ์คำเตือนก่อน')
  await choose(inside(picker(), 'พิมพ์เอง'), 'ก'.repeat(301))
  await push(keep)
  expect(told).toEqual([])
  fails = { status: 422, answer: { code: 'invalid', message: 'x', fields: [{ field: 'text', message: 'มีข้อความกลางนี้สมมติ' }] } }
  await choose(inside(picker(), 'พิมพ์เอง'), 'ง่วงสมมติ')
  await push(keep)
  await until(() => expect(described(inside(picker(), 'พิมพ์เอง')).join()).toContain('มีข้อความกลางนี้สมมติ'))
  expect(inside(picker(), 'พิมพ์เอง').value).toBe('ง่วงสมมติ')
})

test('LBL-05/S7 LBL-05/S8 LBL-05/S11 a pharmacist ends one: it asks first, says when nobody knows, and what else was ticked and typed stays, also when somebody else ended it', async () => {
  warnings = [{ id: 5, text: 'ห้ามขับรถสมมติ' }, { id: 6, text: 'งดนมสมมติ' }]
  await begin()
  await pick('คำเตือน')
  await tick('งดนมสมมติ')
  await choose(inside(picker(), 'พิมพ์เอง'), 'พิมพ์ค้างสมมติ')
  await push('เลิกใช้คำเตือน ห้ามขับรถสมมติ')
  await until(() => expect(boxOf('เลิกใช้คำเตือน')!.textContent).toContain('ฉลากที่เขียนหรือพิมพ์ไปแล้วไม่เปลี่ยน'))
  expect(told).toEqual([])
  fails = { status: 0, answer: undefined }
  await push('เลิกใช้ทุกสาขา')
  await hears('ไม่ทราบว่าเลิกใช้คำเตือนแล้วหรือยัง')
  ;[fails, warnings] = [undefined, warnings.slice(0, 1)]
  await push('เลิกใช้คำเตือน ห้ามขับรถสมมติ')
  await push('เลิกใช้ทุกสาขา')
  await hears('แล้ว')
  await settled()
  expect([inList('คำเตือนของร้าน'), isTicked('งดนมสมมติ')]).toEqual([['งดนมสมมติ'], true])
  expect(told.map(([path]) => path)).toEqual(['/api/label-warnings/5/retire', '/api/label-warnings/5/retire'])
  await put()
  await save()
  expect(sent[0]!.text.lines).toEqual([line('warning', 'งดนมสมมติ'), line('warning', 'พิมพ์ค้างสมมติ')])
})

test('LBL-05/S8 a warning that was ended and kept again while it was ticked is one, and the same words typed do not go in twice', async () => {
  warnings = [{ id: 5, text: 'งดนมสมมติ' }]
  await begin()
  await pick('คำเตือน')
  await tick('งดนมสมมติ')
  warnings = [{ id: 9, text: 'งดนมสมมติ' }]
  await choose(inside(picker(), 'พิมพ์เอง'), 'ห้ามขับรถสมมติ')
  await push(keep)
  await until(() => expect(inList('คำเตือนของร้าน')).toHaveLength(2))
  expect(isTicked('งดนมสมมติ')).toBe(true)
  await choose(inside(picker(), 'พิมพ์เอง'), 'งดนมสมมติ')
  await push('ใส่ในช่อง')
  await until(() => expect(described(inside(picker(), 'พิมพ์เอง')).join()).toContain('มีข้อความนี้แล้ว'))
  await choose(inside(picker(), 'พิมพ์เอง'), '')
  await put()
  expect(partsIn('คำเตือน')).toHaveLength(2)
})

test('LBL-05/S11 LBL-05/S12 no answer: what was typed stays, the same goes again, and Enter there puts it in the field only', async () => {
  await begin()
  await pick('คำเตือน')
  fails = { status: 0, answer: undefined }
  await choose(inside(picker(), 'พิมพ์เอง'), 'ห้ามขับรถสมมติ')
  await push(keep)
  await hears('ไม่ทราบว่าเก็บคำเตือนแล้วหรือยัง กดอีกครั้งได้')
  expect(inside(picker(), 'พิมพ์เอง').value).toBe('ห้ามขับรถสมมติ')
  inside(picker(), 'พิมพ์เอง').focus()
  await press('Enter')
  await until(() => expect(picker()).toBeUndefined())
  await settled()
  expect([field('คำเตือน').value, told.length, sent]).toEqual(['ห้ามขับรถสมมติ', 1, []])
})

test('LBL-03/S115 LBL-03/S118 a copy says of what it is. That was changed meanwhile: it is not saved, also not when sent again, and still says how the drug was when the words were taken', async () => {
  has[13]!.details = details('Made-up 13', { ingredients: [drug('9')] })
  await other(13)
  await push('คัดลอกใบนี้')
  await says('ของ Made-up 13', 'ต้นทาง ตัวยาสมมติ ING-X 9 mg')
  has[13]!.details = details('ชื่อใหม่สมมติ') // as this product now
  refused = { status: 409, code: 'source_changed', message: 'ถูกแก้สมมติ' }
  for (const count of [1, 2]) {
    await push('บันทึกและใช้ทุกสาขา')
    await until(() => expect(sent).toHaveLength(count))
    await says('ยาต้นทางถูกแก้หลังคัดลอก', 'คัดลอกจากยานั้นใหม่', 'ของ Made-up 13', 'ต้นทาง ตัวยาสมมติ ING-X 9 mg')
    await settled()
  }
  expect(field('ขนาด').value).toBe(half.text)
  expect(sent.map(({ copied }) => copied)).toEqual([{ productId: 13, version: 1 }, { productId: 13, version: 1 }])
})

test('LBL-05/S39 LBL-05/S40 who goes on from a draft of another drug reads how the two differed before, and that there may be more when this one is changed meanwhile', async () => {
  const its = own(5, null, [half])
  const then = [details('Made-up 12', { dosageForm: 'capsule' }), details('Made-up 12', { route: 'rectal' })]
  Object.assign(its.revisions[0]!, { copied: { productId: 13, version: 1, details: details('ต้นทางสมมติ', { route: 'topical' }) }, warned: { isOfOldDrug: false, refused: null, label: null, here: then, isUnknown: false } })
  has[12]!.labels = labels({ own: [its] })
  await open('แก้ต่อจากฉบับที่ 1')
  await says('ตอนเขียนฉบับก่อน: รูปแบบยาไม่เหมือนกัน')
  expect([form()!.textContent.split('ทางที่ใช้ยาไม่เหมือนกัน').length, form()!.textContent.includes('ไม่ทราบว่าตอนเขียน')]).toEqual([2, false])
  Object.assign(has[12]!, { version: 2, labels: labels({ own: [its], forVersion: 2 }) })
  refused = { status: 409, code: 'drug_changed', message: 'ถูกแก้สมมติ' }
  await choose(field('ขนาด'), 'แก้แล้วสมมติ')
  await push('บันทึกและใช้ทุกสาขา')
  await says('ไม่ทราบว่าตอนเขียนมีคำเตือนอะไร', 'ตอนเขียนฉบับก่อน: รูปแบบยาไม่เหมือนกัน')
  expect(field('ขนาด').value).toBe('แก้แล้วสมมติ')
})

test.each<[string, boolean | null, boolean]>([['a draft', null, true], ['one that was refused', false, true], ['one that is used', true, false]])('LBL-03/S117 who goes on from %s', async (_, isAccepted, isSaid) => {
  const its = own(5, isAccepted, [half])
  its.revisions[0]!.copied = { productId: 13, version: 4, details: details('ชื่อเดิมสมมติ', { route: 'rectal' }) }
  has[12]!.labels = labels({ own: [its], ...(isAccepted && { labels: [label('OWN-5', { name: 'ใบสมมติ 5' })], noneBecause: null }) })
  await open(isSaid ? 'แก้ต่อจากฉบับที่ 1' : 'แก้ฉลาก ใบสมมติ 5')
  await until(() => expect(form()).toBeDefined())
  await settled()
  expect([form()!.textContent.includes('คัดลอกจากฉลากของ ชื่อเดิมสมมติ'), form()!.textContent.includes('ทางที่ใช้ยาไม่เหมือนกัน')]).toEqual([isSaid, isSaid])
  await choose(field('ขนาด'), 'แก้แล้วสมมติ')
  await push('บันทึกและใช้ทุกสาขา')
  await until(() => expect(sent).toHaveLength(1))
  expect(sent[0]!.copied).toEqual(isSaid ? { productId: 13, version: 4 } : undefined)
})
