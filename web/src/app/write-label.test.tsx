// @vitest-environment happy-dom
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DrugLabel, MadeChoice, OwnLabel, OwnLabelWritten, OwnLine, OwnRevision, OwnText, OwnWarned, ProductLabels, ProductToSell } from '@/api/api.gen.schemas'
import { LabelPreview } from '@/features/sale/label-paper'
import { Round } from '@/ui/round'
import { choose, click, described, mount, press, scan, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// Somebody writes and changes a label of the shop (test/scenarios/LBL-03.md, from S77 on). Every name and text here is made up, and none is about a real drug.
const line = (field: OwnLine['field'], text: string, rest: Partial<OwnLine> = {}): OwnLine => ({ field, text, phrase: null, numbers: [], ...rest })
const phrase = { phrase: 'PHR-1', numbers: [{ mark: 'n', value: '½' }] }
const text = (rest: Partial<OwnText> = {}): OwnText => ({ name: 'ฉลากร้านสมมติ', audience: 'adult', minAgeMonths: 144, maxAgeMonths: null, lines: [line('dose', 'ขนาดสมมติ ½', phrase), line('warning', 'เตือนสมมติ')], ...rest })
const revision = (number: number, rest: Partial<OwnRevision> = {}): OwnRevision => ({ number, drugKey: 'k1', text: text(), isAccepted: true, isWithdrawn: false, copied: null, warned: null, reason: null, writtenAt: '2026-12-27T03:00:00Z', writtenBy: null, decidedAt: '2026-12-28T03:00:00Z', decidedBy: null, ...rest })
const draft = (number: number, rest: Partial<OwnText> = {}) => revision(number, { isAccepted: null, decidedAt: null, text: text(rest) })
const own = (id: number, version: number, ...revisions: OwnRevision[]): OwnLabel => ({ id, version, endedAt: null, endedBy: null, revisions })
const label = (code: string, rest: Partial<DrugLabel> = {}): DrugLabel => ({
  code, release: 4, isChecked: false, name: `ฉลากสมมติ ${code}`, audience: 'child', minAgeMonths: 24, maxAgeMonths: 30, doseSource: 'document', hasDose: true, hasUnsourced: false, note: null,
  lines: [{ field: 'dose', text: 'ขนาดสมมติ ½', ...phrase }, { field: 'warning', text: 'เตือนกลางสมมติ' }], usedFor: null, howToUse: null, warnings: null, notice: null, sources: [], ...rest,
})
const usual = (rest: Partial<MadeChoice> = {}): MadeChoice => ({ code: 'OWN-5', audience: 'adult', symptom: null, version: 3, name: 'ฉลากร้านสมมติ', chosenAt: '2026-12-28T04:00:00Z', chosenBy: null, stopped: null, ...rest })
const row = { id: 12, version: 1, tradeName: 'Made-up 12', nameTh: null, genericName: null, strengthText: null, kind: 'drug', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false } as unknown as ProductToSell
const details = { tradeName: 'Made-up 12', nameTh: null, genericName: 'Made-up generic', strengthText: '7 หน่วยสมมติ', kind: 'drug', legalClass: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' }
const shop = { printed: { name: 'ร้านสมมติ', addressShort: '1 ถนนสมมติ', phone: '000-0000' } }

let has: ProductLabels
let version: number
let isDown: boolean
/** The product itself does not come. */
let hasNoProduct: boolean
/** What the box says of its strength. */
let strength: string
/** What the server says of whoever asks, whatever the page thinks. */
let isPharmacist: boolean
let sent: OwnLabelWritten[]
type Said = { status: number; code?: string; message?: string; fields?: { field: string; message: string }[] }
/** What comes instead of saving. undefined: no answer. */
let reply: ((body: OwnLabelWritten) => Said | undefined) | undefined

/** What the server does with what it takes. */
function keep({ id, text: its, drugKey }: OwnLabelWritten): Said {
  const one = revision(1, { text: its, drugKey, isAccepted: isPharmacist || null })
  const old = has.own.find((each) => each.id === id)
  if (!old) has.own = [...has.own, own(90 + has.own.length, 1, one)]
  else [old.version, old.revisions] = [old.version + 1, [{ ...one, number: old.revisions[0]!.number + 1 }, ...old.revisions]]
  return { status: 204 }
}
beforeEach(() => {
  has = { forVersion: 1, labels: [label('OWN-5', { name: 'ฉลากร้านสมมติ', isChecked: true }), label('LBL-A')], toChoose: [label('LBL-B', { hasUnsourced: true, note: 'หมายเหตุสมมติ' })], noneBecause: null, drugKey: 'k1', chosen: [], toChooseAgain: [], choices: [], own: [own(5, 7, revision(1))], ended: [] }
  ;[version, isDown, hasNoProduct, strength, isPharmacist, sent, reply] = [1, false, false, '7 หน่วยสมมติ', true, [], undefined]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit = {}) => {
    const { pathname } = new URL(path, 'http://localhost')
    let said: unknown
    if (method === 'PUT') {
      const asked = JSON.parse(body as string) as OwnLabelWritten
      sent.push(asked)
      const came = (reply ?? keep)(asked)
      if (!came) throw new TypeError('Failed to fetch')
      return new Response(came.status === 204 ? null : JSON.stringify(came), { status: came.status })
    }
    if (pathname === '/api/products') said = { products: [row] }
    else if (pathname === '/api/shop') said = shop
    else if (pathname === '/api/products/12') said = !hasNoProduct && { id: 12, version, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, details: { ...details, strengthText: strength } }
    else if (pathname === '/api/products/12/labels') said = !isDown && { ...has, forVersion: version }
    return new Response(JSON.stringify(said || { code: 'busy', message: 'ไม่ว่าง' }), { status: said ? 200 : 503 })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const button = (name: string) => until(() => {
  const one = [...document.querySelectorAll('button')].findLast((each) => nameOf(each).startsWith(name))
  if (!one || one.disabled || one.getAttribute('aria-disabled') === 'true') throw new Error(`no button ${name}`)
  return one
})
const push = async (name: string) => click(await button(name))
const boxes = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')]
const form = () => boxes().find((each) => each.querySelector('form') && /^(เขียนฉลากของร้าน|แก้ฉลาก)/.test(each.querySelector('h2')!.textContent))
const says = (...all: string[]) => until(() => { for (const one of all) expect(form()?.textContent).toContain(one) })
const told = (...all: string[]) => until(() => { expect(form()).toBeUndefined(); for (const one of all) expect(boxes()[0]!.textContent).toContain(one) })
const field = <E extends HTMLElement = HTMLInputElement>(name: string) => {
  const its = [...form()!.querySelectorAll('label')].filter((each) => each.textContent === name).map(({ htmlFor }) => document.getElementById(htmlFor))
  return its[0] as unknown as E
}
const words = ['ใช้สำหรับ', 'ขนาด', 'ความถี่', 'มื้ออาหาร', 'คำเตือน']
const filled = () => [field('ชื่อฉลาก (ไม่พิมพ์)').value, form()!.querySelector('[role=radio][aria-checked=true]')?.textContent, field('อายุตั้งแต่').value, field('อายุต่ำกว่า').value, ...words.map((name) => field(name).value)]
const whom = async (name: string) => click([...form()!.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!)
const paper = () => form()!.querySelector('[role=group][aria-label^="ตัวอย่างฉลาก"]')!
/** What the server says of a phrase that is not there any more, as it stands there. */
const gone = /const wrongPhrase = "(.+)"/.exec(readFileSync(`${import.meta.dirname}/../../../internal/modules/label/own.go`, 'utf8'))![1]!
const both: Right[] = ['edit-products', 'classify-drugs']
const [save, saveDraft] = ['บันทึกและใช้ทุกสาขา', 'บันทึกเป็นร่าง']
async function open(by: string, rights = both, before?: () => void) {
  history.replaceState(null, '', '/catalog/products?ids=12')
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await push('Made-up 12')
  await button(by)
  before?.()
  await push(by)
  if (!before) await says('7 หน่วยสมมติ')
}
const [write, edit, copy] = ['เขียนฉลากของร้าน', 'แก้ฉลาก ฉลากร้านสมมติ', 'คัดลอก ฉลากสมมติ LBL-A แล้วแก้']
async function fill() {
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ใบใหม่สมมติ')
  await whom('ทุกคน')
  await choose(field('คำเตือน'), 'เตือนใหม่สมมติ')
}
const fresh = { name: 'ใบใหม่สมมติ', audience: 'any', minAgeMonths: null, maxAgeMonths: null, lines: [line('warning', 'เตือนใหม่สมมติ')] }

test('LBL-03/S77 it begins empty, makes up nothing, and works for a product without any label', async () => {
  Object.assign(has, { labels: [], toChoose: [], own: [], noneBecause: 'no_label' })
  await open(write)
  expect(filled()).toEqual(['', undefined, '', '', '', '', '', '', ''])
  expect([...form()!.querySelectorAll('input')].map((each) => each.getAttribute('placeholder')).filter(Boolean)).toEqual([])
  await fill()
  await push(save)
  await told('บันทึกฉลาก ใบใหม่สมมติ แล้ว')
  expect(sent).toEqual([{ id: null, version: 0, drugKey: 'k1', text: fresh, began: { drugKey: 'k1', version: 1, seenVersion: 1, code: null, release: null } }])
})

test('LBL-03/S78 ages are typed in years or months, and are kept in months', async () => {
  await open(write)
  await fill()
  await choose(field('อายุตั้งแต่'), '2')
  await choose(field('อายุต่ำกว่า'), '30')
  await choose(form()!.querySelector<HTMLSelectElement>('select[aria-label="หน่วยของอายุต่ำกว่า"]')!, 'months')
  await push(save)
  await told('แล้ว')
  expect(sent[0]!.text).toMatchObject({ minAgeMonths: 24, maxAgeMonths: 30 })
  await push(copy)
  expect([filled().slice(2, 4), [...form()!.querySelectorAll('select')].map(({ value }) => value)]).toEqual([['2', '30'], ['years', 'months']])
})

test.each(['0', 'x'])('LBL-03/S78 %s is no age: nothing is sent, and it says so there', async (typed) => {
  await open(write)
  await fill()
  await choose(field('อายุต่ำกว่า'), typed)
  await push(save)
  expect([sent, described(field('อายุต่ำกว่า')), described(field('อายุตั้งแต่')), document.activeElement === field('อายุต่ำกว่า')]).toEqual([[], ['ใส่เลขตั้งแต่ 1 หรือเว้นว่าง'], [], true])
})

test('LBL-03/S79 each field says what comes of leaving it empty, and what has to be there is asked for before anything is sent', async () => {
  await open(write)
  expect(words.map((name) => described(field(name))[0])).toEqual([expect.stringContaining('ที่ให้เขียนมือ'), expect.stringContaining('คนจ่ายต้องใส่ขนาดเอง'), expect.stringContaining('ที่ให้เขียนมือ'), expect.stringContaining('ไม่ขึ้นบนฉลาก'), expect.stringContaining('ที่ให้เขียนมือ')])
  await push(save)
  expect([sent, described(field('ชื่อฉลาก (ไม่พิมพ์)')), described(field('ใช้สำหรับ'))[0], described(form()!.querySelector('[role=radiogroup]')!)[0]]).toEqual([[], ['ใส่ชื่อฉลาก'], 'ใส่ข้อความอย่างน้อยหนึ่งช่อง', 'เลือกว่าฉลากนี้สำหรับใคร'])
})

test.each([[both, true, save, 'รับแล้ว ทุกสาขา'], [both, false, save, 'เป็นร่างรอเภสัชกร'], [['edit-products'] as Right[], false, saveDraft, 'เป็นร่างรอเภสัชกร'], [['edit-products'] as Right[], true, saveDraft, 'รับแล้ว ทุกสาขา']])('LBL-03/S80 it says before what saving does, and after it what the server kept: %s, %s', async (rights, is, by, after) => {
  isPharmacist = is
  await open(write, rights)
  const atOnce = rights === both
  expect([form()!.textContent.includes('ใช้ได้ทันที'), form()!.textContent.includes('เป็นร่างรอเภสัชกรรับ ยังเลือกและพิมพ์ไม่ได้')]).toEqual([atOnce, !atOnce])
  await fill()
  await push(by)
  await told(after)
  expect(boxes()[0]!.textContent.includes('รับแล้ว ทุกสาขา')).toBe(is)
})

test('LBL-03/S81 the label next to the form is the one that is printed, and too much text is told and can still be saved', async () => {
  await open(edit)
  const texts = { used_for: '', dose: 'ขนาดใหม่สมมติ', frequency: '', meal: '', warning: 'เตือนสมมติ' }
  await choose(field('ขนาด'), 'ขนาดใหม่สมมติ')
  await until(() => expect(paper().textContent).toContain('ร้านสมมติ'))
  const [shown, place] = [paper().outerHTML, 'data-printed']
  await mount(<div data-testid={place}><LabelPreview on={{ shop: 'ร้านสมมติ', address: '1 ถนนสมมติ', phone: '000-0000', day: '', taker: '', drug: 'Made-up 12', generic: 'Made-up generic', strength: '7 หน่วยสมมติ', quantity: '', texts, pharmacist: '' }} size={10} onFit={() => undefined} /></div>)
  expect(shown).toBe(document.querySelector(`[data-testid=${place}]`)!.innerHTML)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1)
  await choose(field('ขนาด'), 'ขนาดยาวสมมติ')
  await says('ข้อความยาวเกินดวง')
  await push(save)
  await told('รับแล้ว')
})

test('LBL-03/S82 LBL-03/S83 a copy is a new label, and only words that nobody changed stay a phrase', async () => {
  await open(copy)
  expect(filled()).toEqual(['ฉลากสมมติ LBL-A', 'เด็ก', '2', '30', '', 'ขนาดสมมติ ½', '', '', 'เตือนกลางสมมติ'])
  await says('คัดลอกจาก ฉลากสมมติ LBL-A ของสินค้านี้', 'เลข LBL-A · ข้อมูลกลางรุ่น 4')
  await choose(field('ขนาด'), 'ขนาดสมมติ ½ x')
  await choose(field('ขนาด'), 'ขนาดสมมติ ½')
  await push(save)
  await told('รับแล้ว')
  await push(copy)
  await choose(field('ขนาด'), 'ขนาดสมมติ ¼')
  await push(save)
  await told('รับแล้ว')
  expect(sent.map(({ id, text: { audience, lines } }) => [id, audience, lines])).toEqual([[null, 'child', [line('dose', 'ขนาดสมมติ ½', phrase), line('warning', 'เตือนกลางสมมติ')]], [null, 'child', [line('dose', 'ขนาดสมมติ ¼'), line('warning', 'เตือนกลางสมมติ')]]])
})

test('LBL-03/S82 a copy says what was not sure of what it came from, and one of the shop leaves the other as it is', async () => {
  await open('คัดลอก ฉลากสมมติ LBL-B แล้วแก้')
  await says('ยังยืนยันความแรงไม่ได้', 'ไม่มีเอกสารอ้างอิง', 'หมายเหตุสมมติ')
  await push('ไม่บันทึก')
  await push('คัดลอก ฉลากร้านสมมติ แล้วแก้')
  await says('เลข OWN-5 · ฉบับที่ 4')
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), 'ใบที่สองสมมติ')
  await push(save)
  await told('รับแล้ว')
  expect([sent[0], has.own.map(({ revisions }) => revisions.length)]).toEqual([{ id: null, version: 0, drugKey: 'k1', text: text({ name: 'ใบที่สองสมมติ' }), began: { drugKey: 'k1', version: 1, seenVersion: 1, code: 'OWN-5', release: 4 } }, [1, 1]])
})

test('LBL-03/S85 a change is another revision of the same label, from what is used, from a draft and from what stopped', async () => {
  has.own = [own(5, 7, draft(2, { lines: [line('meal', 'มื้อร่างสมมติ')] }), revision(1)), own(6, 2, revision(3, { drugKey: 'old', text: text({ name: 'หยุดใช้สมมติ' }) }))]
  has.ended = [{ ...own(8, 1, revision(9)), endedAt: '2026-12-29T03:00:00Z' }]
  await open(edit)
  expect(filled()[5]).toBe('ขนาดสมมติ ½')
  await says('บันทึกแล้วแทนร่างฉบับที่ 2')
  await push('ไม่บันทึก')
  expect([...document.querySelectorAll('button')].map(nameOf).filter((name) => name.startsWith('แก้ต่อ'))).toEqual(['แก้ต่อจากฉบับที่ 2 ฉลากร้านสมมติ', 'แก้ต่อจากฉบับที่ 3 หยุดใช้สมมติ'])
  await push('แก้ต่อจากฉบับที่ 2')
  expect(filled()[7]).toBe('มื้อร่างสมมติ')
  await push(save)
  await told('รับแล้ว')
  await push('แก้ต่อจากฉบับที่ 3')
  await push(save) // the same words, for the drug as it is now
  await told('รับแล้ว')
  expect(sent.map(({ id, version: its, drugKey }) => [id, its, drugKey])).toEqual([[5, 7, 'k1'], [6, 2, 'k1']])
})

test('LBL-03/S86 who changes the one that the shops begin with reads first what that does', async () => {
  has.choices = [usual()]
  await open(edit)
  await says('เป็นฉลากตั้งต้นให้ผู้ใหญ่อยู่', 'เครื่องขายทุกสาขาจะเปลี่ยนเป็นของฉบับนี้', 'เครื่องที่เน็ตหลุดยังขึ้นและพิมพ์ฉลากเดิม')
  await choose(field('อายุตั้งแต่'), '15')
  await says('จนกว่าจะเลือกฉลากตั้งต้นใหม่')
})

test('LBL-03/S86 of anybody else the one in use stays until a pharmacist accepts', async () => {
  has.choices = [usual()]
  await open(edit, ['edit-products'])
  await says('ฉบับที่ใช้อยู่ไม่เปลี่ยนจนกว่าเภสัชกรจะรับ')
  expect(form()!.textContent).not.toContain('จะเปลี่ยนเป็นของ')
})

test('LBL-03/S87 LBL-03/S88 what is wrong stands at its field, and a phrase that is gone becomes words of the shop only when somebody saves again', async () => {
  await open(edit)
  await choose(field('ใช้สำหรับ'), 'ใช้สมมติ')
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'text.maxAgeMonths', message: 'อายุผิดสมมติ' }, { field: 'text.lines.1', message: gone }, { field: 'text.lines.2', message: 'บรรทัดผิดสมมติ' }] })
  await push(save)
  await until(() => expect(described(field('คำเตือน'))[0]).toBe('บรรทัดผิดสมมติ'))
  expect([described(field('อายุต่ำกว่า')), described(field('ขนาด'))[0], described(field('ใช้สำหรับ')).length, document.activeElement === field('อายุต่ำกว่า')]).toEqual([['อายุผิดสมมติ'], expect.stringContaining('ข้อความกลางของช่องนี้เปลี่ยนหรือถูกถอนแล้ว'), 1, true])
  expect(filled()).toEqual(['ฉลากร้านสมมติ', 'ผู้ใหญ่', '12', '', 'ใช้สมมติ', 'ขนาดสมมติ ½', '', '', 'เตือนสมมติ'])
  await settled()
  expect(sent.length).toBe(1)
  reply = undefined
  await push(save)
  await told('รับแล้ว')
  expect(sent.map(({ text: { lines } }) => lines[1])).toEqual([line('dose', 'ขนาดสมมติ ½', phrase), line('dose', 'ขนาดสมมติ ½')])
})

test('LBL-03/S89 somebody was first: what they wrote stands next to what is typed, and nothing is sent again by itself', async () => {
  await open(edit)
  await choose(field('ขนาด'), 'ของฉันสมมติ')
  reply = () => { has.own = [own(5, 8, draft(2, { lines: [line('dose', 'ของเขาสมมติ')] }), revision(1))]; return { status: 409, code: 'changed', message: 'x' } }
  await push(save)
  await says('ยังไม่ได้บันทึก มีคนแก้ ตัดสิน หรือเลิกใช้ฉลากนี้ไปก่อน', 'ฉบับที่ 2 ในระบบตอนนี้', 'ของเขาสมมติ')
  await settled()
  expect([sent.length, field('ขนาด').value]).toEqual([1, 'ของฉันสมมติ'])
  reply = undefined
  await push(save)
  await told('รับแล้ว')
  expect([sent[1]!.id, sent[1]!.version]).toEqual([5, 8])
})

test('LBL-03/S89 the drug is another one now: it is loaded, and what is typed stays to be read again', async () => {
  await open(edit)
  await choose(field('ขนาด'), 'ของฉันสมมติ')
  reply = () => { [version, has.drugKey] = [2, 'k2']; return { status: 409, code: 'drug_changed', message: 'x' } }
  await push(save)
  await says('ข้อมูลยาของสินค้านี้ถูกแก้ไปก่อน', 'ตรวจตัวยา ความแรง และขนาดยาใหม่ทั้งหมด')
  await settled()
  expect([sent.length, field('ขนาด').value]).toEqual([1, 'ของฉันสมมติ'])
  reply = undefined
  await push(save)
  await told('รับแล้ว')
  expect(sent[1]!.drugKey).toBe('k2')
})

test('LBL-03/S89 the label was ended: nothing goes before that is known, and then it is a new one', async () => {
  await open(edit)
  await choose(field('ขนาด'), 'ของฉันสมมติ')
  reply = () => { [isDown, has.own] = [true, []]; return { status: 409, code: 'changed', message: 'x' } }
  await push(save)
  await says('โหลดของตอนนี้ไม่ได้')
  field('ขนาด').focus()
  await press('Enter')
  await settled()
  expect(sent.length).toBe(1)
  ;[isDown, reply] = [false, undefined]
  await push('โหลดของตอนนี้')
  await says('ฉลากนี้ถูกเลิกใช้แล้ว กดบันทึกจะเป็นฉลากใหม่')
  await push(save)
  await told('รับแล้ว')
  expect([sent[1]!.id, sent[1]!.version]).toEqual([null, 0])
})

test.each([true, false])('LBL-03/S90 no answer: it is unknown until it was looked up, and pressing twice sends once (kept: %s)', async (isKept) => {
  await open(write)
  await fill()
  reply = (body) => { if (isKept) keep(body); isDown = true; return undefined }
  const yes = await button(save)
  await act(async () => { yes.click(); yes.click(); await Promise.resolve() })
  await says('ไม่ทราบว่าบันทึกแล้วหรือยัง', 'โหลดของตอนนี้ไม่ได้')
  expect(sent.length).toBe(1)
  ;[isDown, reply] = [false, undefined]
  await push('โหลดของตอนนี้')
  if (isKept) return told('บันทึกฉลาก ใบใหม่สมมติ แล้ว', 'รับแล้ว')
  await says('ยังไม่มีที่ส่งไป')
  await push(save)
  await told('รับแล้ว')
  expect([sent.length, has.own.length]).toEqual([2, 2])
})

test('LBL-03/S90 going back to the words of an old revision is not taken for saved because they were there before', async () => {
  has.own = [own(5, 8, revision(2, { text: text({ lines: [line('dose', 'ขนาดสองสมมติ')] }) }), revision(1, { text: text({ lines: [line('dose', 'ขนาดหนึ่งสมมติ')] }) }))]
  await open(edit)
  await choose(field('ขนาด'), 'ขนาดหนึ่งสมมติ')
  reply = () => undefined
  await push(save)
  await says('ยังไม่มีที่ส่งไป', 'ฉบับที่ 2 ในระบบตอนนี้')
})

test('LBL-03/S90 what is typed after no answer changes the label that was made, and what is there already is not sent', async () => {
  await open(write)
  await fill()
  reply = (body) => { keep(body); isDown = true; return undefined }
  await push(save)
  await says('โหลดของตอนนี้ไม่ได้')
  await choose(field('คำเตือน'), 'เตือนต่อสมมติ')
  ;[isDown, reply] = [false, undefined]
  await push('โหลดของตอนนี้')
  await says('ที่ส่งไปบันทึกแล้ว')
  await push(save)
  await told('รับแล้ว')
  expect([sent[1]!.id, sent[1]!.version, has.own.length]).toEqual([91, 1, 2])
  await push(edit)
  await push(save)
  await says('เหมือนที่บันทึกไว้แล้วทุกอย่าง')
  expect(sent.length).toBe(2)
})

test('LBL-03/S107 nothing is saved while the drug on the screen is not the one that the labels are of', async () => {
  await open(edit)
  await choose(field('ขนาด'), 'ของฉันสมมติ')
  reply = () => { [version, has.drugKey, strength, hasNoProduct] = [2, 'k2', '14 หน่วยสมมติ', true]; return { status: 409, code: 'drug_changed', message: 'x' } }
  await push(save)
  await says('ชื่อและความแรงบนจออาจเป็นของเดิม')
  field('ขนาด').focus()
  await press('Enter')
  await push('โหลดของตอนนี้')
  await says('ชื่อและความแรงบนจออาจเป็นของเดิม')
  ;[hasNoProduct, reply] = [false, undefined]
  await push('โหลดของตอนนี้')
  await says('14 หน่วยสมมติ', 'เทียบก่อน')
  expect([sent.length, field('ขนาด').value]).toEqual([1, 'ของฉันสมมติ'])
  await push(save)
  await told('รับแล้ว')
  expect(sent[1]!.drugKey).toBe('k2')
})

test.each([['does not come', () => { hasNoProduct = true }, 'โหลดชื่อและความแรงของยาไม่ได้'], ['is a newer one', () => { version = 2 }, 'สินค้านี้ถูกแก้หลังเปิดฟอร์ม']])('LBL-03/S107 the product %s when the form opens: it saves only after it was loaded', async (_, then, why) => {
  await open(write, both, then)
  await says(why, 'จึงยังบันทึกไม่ได้')
  await fill()
  field('ขนาด').focus()
  await press('Enter')
  hasNoProduct = false
  await push('โหลดของตอนนี้')
  await says('เทียบก่อน')
  expect(sent).toEqual([])
  await push(save)
  await told('รับแล้ว')
})

test('LBL-03/S108 words of the drug as it was before say so until they are saved, and those of now do not', async () => {
  const old = 'ข้อความนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน'
  has.own = [own(5, 7, revision(1)), own(6, 2, revision(3, { drugKey: 'old', isAccepted: false, reason: 'เหตุสมมติ', text: text({ name: 'เก่าสมมติ' }) })), own(7, 1, revision(1, { drugKey: 'old' }))]
  has.labels = [...has.labels, label('OWN-7', { name: 'หยุดสมมติ' })]
  await open(edit)
  expect(form()!.textContent).not.toContain(old)
  await push('ไม่บันทึก')
  await push('คัดลอก หยุดสมมติ แล้วแก้')
  await says(old)
  await push('ไม่บันทึก')
  await push('แก้ต่อจากฉบับที่ 3 เก่าสมมติ')
  await choose(field('ชื่อฉลาก (ไม่พิมพ์)'), '')
  await push(save)
  await says(old, 'ตรวจตัวยา ความแรง และขนาดยาใหม่ทั้งหมด', 'เริ่มจากฉบับที่ 3 ที่เภสัชกรไม่รับ', 'เหตุสมมติ')
})

test.each<[string, (body: OwnLabelWritten) => Said | undefined, string]>([
  ['a draft, next to one of the drug as it was', keep, 'เป็นร่างรอเภสัชกร'],
  ['refused', (body) => { keep(body); has.own[1]!.revisions[0]!.isAccepted = false; return undefined }, 'เภสัชกรไม่รับ จึงไม่ได้ใช้'],
  ['replaced', (body) => { keep(body); has.own[1]!.revisions.unshift(revision(3)); return undefined }, 'ตอนนี้ไม่ได้ใช้ (ไม่มีคนตัดสิน)'],
  ['of another drug now', (body) => { isPharmacist = true; keep(body); has.drugKey = 'k2'; return undefined }, 'ตอนนี้ไม่ได้ใช้ (หยุดใช้)'],
  ['not known', (body) => { isDown = true; return keep(body) }, 'ไม่ทราบว่าใช้ได้แล้วหรือรอเภสัชกร'],
])('LBL-03/S109 it says what came of the very label that was sent: %s', async (_, then, said) => {
  ;[isPharmacist, has.own] = [false, [own(5, 7, revision(1, { drugKey: 'old', text: fresh as OwnText }))]]
  await open(write)
  await fill()
  reply = then
  await push(save)
  await told(said)
  expect(boxes()[0]!.textContent).not.toContain('รับแล้ว ทุกสาขา')
})

test('LBL-03/S109 what came of it is not said any more after another change of the product', async () => {
  await open(edit)
  await choose(field('ขนาด'), 'ใหม่สมมติ')
  await push(save)
  await told('รับแล้ว ทุกสาขา')
  await push('โหลดค่าตอนนี้') // of the units, which loads the product too
  await told('รับแล้ว ทุกสาขา')
  version = 2
  await push('โหลดค่าตอนนี้')
  await until(() => expect(boxes()[0]!.textContent).not.toContain('รับแล้ว ทุกสาขา'))
})

test.each([true, false])('LBL-03/S110 a phrase of it was withdrawn: the same words can be saved as words of the shop (accepted: %s)', async (is) => {
  ;[isPharmacist, has.own] = [is, [own(5, 7, revision(1, { isWithdrawn: true, isAccepted: is || null }))]]
  await open('แก้ต่อจากฉบับที่ 1', is ? both : ['edit-products'])
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'text.lines.0', message: sent[1] ? 'เหตุอื่นสมมติ' : gone }] })
  await push(is ? save : saveDraft)
  await says('ข้อความกลางของช่องนี้เปลี่ยนหรือถูกถอนแล้ว')
  await push(is ? save : saveDraft)
  await says('เหตุอื่นสมมติ')
  expect(sent.map(({ text: { lines } }) => lines[0])).toEqual([line('dose', 'ขนาดสมมติ ½', phrase), line('dose', 'ขนาดสมมติ ½')])
})

test('LBL-03/S110 a line that is wrong for another reason stays the phrase, and too many letters all stay but are not sent', async () => {
  await open(copy)
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'text.lines.0', message: 'เหตุอื่นสมมติ' }] })
  await push(save)
  await until(() => expect(described(field('ขนาด'))[0]).toBe('เหตุอื่นสมมติ'))
  await choose(field('คำเตือน'), 'ก'.repeat(312))
  expect([field('คำเตือน').maxLength, described(field('คำเตือน'))[0]]).toEqual([-1, expect.stringContaining('ยาว 312 ตัวอักษร เกินไป 12')])
  await push(save)
  expect([sent.length, field('คำเตือน').value.length]).toEqual([1, 312])
  await choose(field('คำเตือน'), 'ก'.repeat(300))
  reply = undefined
  await push(save)
  await told('รับแล้ว')
  expect(sent[1]!.text.lines[0]).toEqual(line('dose', 'ขนาดสมมติ ½', phrase))
})

test('LBL-03/S107 a new label that says what was refused: it says so also when that was loaded only later', async () => {
  await open(write)
  await fill()
  reply = () => { isDown = true; return { status: 409, code: 'changed', message: 'x' } }
  await push(save)
  await says('โหลดของตอนนี้ไม่ได้')
  isDown = false
  await push('โหลดของตอนนี้')
  await says('ถ้าจะใช้อีกให้เปลี่ยนชื่อฉลาก')
})

const asksFirst = () => !dispatchEvent(new Event('beforeunload', { cancelable: true }))
test('LBL-03/S91 what is typed does not go without a question, and nothing is asked when nothing was typed', async () => {
  await open(write)
  expect(asksFirst()).toBe(false)
  await push('ไม่บันทึก')
  await until(() => expect(form()).toBeUndefined())
  await push(write)
  await choose(field('ขนาด'), 'ค้างสมมติ')
  expect(asksFirst()).toBe(true)
  await push('ไม่บันทึก')
  await push('กลับไปแก้ต่อ')
  expect(field('ขนาด').value).toBe('ค้างสมมติ')
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  await until(() => expect(form()).toBeUndefined())
  expect(sent).toEqual([])
})

test.each(['2000000000022', '/จจจจจจจจจจ//'])('LBL-03/S92 a scan into a field saves nothing, and saving says at that field why not: %s', async (code) => {
  await open(write)
  await fill()
  field('ขนาด').focus()
  await scan(code)
  await choose(field('ขนาด'), `${code} `) // the made-up keys tell the page nothing
  await settled()
  expect(sent).toEqual([])
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'text.lines.0', message: 'ไม่มีเลขเหมือน Barcode จึงจะพิมพ์ได้' }] })
  await push(save)
  await until(() => expect(described(field('ขนาด'))[0]).toContain('เลขเหมือน Barcode'))
  expect([sent[0]!.text.lines[0], field('ขนาด').value]).toEqual([line('dose', code), `${code} `])
})

const unsure = 'แก้ต่อจากฉบับที่ 2 ฉลากร้านสมมติ'
test.each<[string, string, object, (() => void)?]>([
  ['LBL-05/S30 nothing', write, { code: null, release: null }],
  ['LBL-05/S31 a label of the central data', 'คัดลอก ฉลากสมมติ LBL-B แล้วแก้', { code: 'LBL-B', release: 4 }],
  ['LBL-05/S30 a copy of one of the shop', 'คัดลอก ฉลากร้านสมมติ แล้วแก้', { code: 'OWN-5', release: 4 }],
  ['LBL-05/S30 what is used', edit, { code: 'OWN-5', release: 1 }],
  ['LBL-05/S35 a draft', unsure, { code: 'OWN-5', release: 2 }, () => { has.own = [own(5, 8, draft(2), revision(1))] }],
])('%s: it sends where the words began, and of which drug, also when that changed while somebody typed', async (_, by, want, first) => {
  first?.()
  await open(by)
  await fill()
  reply = () => { [has.drugKey, version] = ['k2', 2]; has.own = []; reply = undefined; return { status: 409, code: 'drug_changed', message: 'เปลี่ยนสมมติ' } }
  await push(save)
  await says('ข้อความนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน')
  await push(save)
  await until(() => expect(sent).toHaveLength(2))
  expect(sent.map(({ drugKey, began }) => [drugKey, began])).toEqual(['k1', 'k2'].map((key, n) => [key, { drugKey: 'k1', version: 1, seenVersion: n + 1, ...want }]))
})

const all: OwnWarned = { isOfOldDrug: true, refused: { number: 1, reason: 'เหตุก่อนสมมติ' }, label: { code: 'LBL-B', name: 'กลางสมมติ', isStrengthUnsure: true, hasUnsourced: true, note: 'หมายเหตุสมมติ' }, here: [], isUnknown: false }
const toRead = ['ข้อความนี้เขียนไว้ก่อนข้อมูลยา', 'เริ่มจากฉบับที่ 1 ที่เภสัชกรไม่รับเหตุผล: เหตุก่อนสมมติ', 'เริ่มจากฉลากกลาง กลางสมมติยังยืนยันความแรงไม่ได้ อ่านเทียบกับกล่องยาก่อนบันทึกมีข้อความที่ไม่มีเอกสารอ้างอิง ตรวจก่อนบันทึกหมายเหตุของผู้ร่าง: หมายเหตุสมมติ', 'เริ่มจากฉบับที่ 2 ที่เภสัชกรไม่รับเหตุผล: เหตุสมมติ', 'ไม่ทราบว่าตอนเขียนมีคำเตือนอะไรตรวจความแรงก่อนบันทึก']
test.each<[string, Partial<OwnRevision>, number[]]>([
  ['LBL-05/S35 a draft with all of them', { warned: all }, [0, 1, 2]],
  ['LBL-05/S34 one that was refused, with others of before', { isAccepted: false, reason: 'เหตุสมมติ', warned: all }, [0, 2, 3]],
  ['LBL-05/S35 one that is accepted', { isAccepted: true, warned: all }, []],
  ['LBL-05/S37 a draft of which nobody knows', { warned: null }, [4]],
  ['LBL-05/S37 a draft of one of which nobody knew', { warned: { ...all, isOfOldDrug: false, refused: null, label: null, isUnknown: true } }, [4]],
])('%s: who goes on from it reads what its writer did', async (_, rest, want) => {
  has.own = [own(5, 8, { ...draft(2), ...rest })]
  await open(unsure)
  expect(toRead.flatMap((one, at) => (form()!.textContent.includes(one) ? [at] : []))).toEqual(want)
})
