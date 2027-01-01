// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DrugLabel, MadeChoice, OwnLabel, OwnLabelDecision, OwnLine, OwnRevision, OwnText, OwnWarned, ProductDetails, ProductLabels, ProductToSell } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, mount, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// A pharmacist decides on what the shop wrote (test/scenarios/LBL-03.md, from S64 on). Every name and text here is made up, and none is about a real drug.
const line = (field: OwnLine['field'], text: string): OwnLine => ({ field, text, phrase: null, numbers: [] })
const text = (rest: Partial<OwnText> = {}): OwnText => ({ name: 'ฉลากร้านสมมติ', audience: 'any', minAgeMonths: null, maxAgeMonths: null, lines: [line('dose', 'ขนาดสมมติเก่า'), line('warning', 'เตือนสมมติ')], ...rest })
const revision = (number: number, rest: Partial<OwnRevision> = {}): OwnRevision => ({ number, drugKey: 'k12', text: text(), isAccepted: true, isWithdrawn: false, copied: null, warned: null, reason: null, writtenAt: '2026-12-27T03:00:00Z', writtenBy: 'สมมติ คนเขียน', decidedAt: '2026-12-28T03:00:00Z', decidedBy: 'สมมติ เภสัช', ...rest })
const draft = (number: number, rest: Partial<OwnRevision> = {}) => revision(number, { isAccepted: null, decidedAt: null, decidedBy: null, ...rest })
const own = (id: number, version: number, revisions: OwnRevision[], rest: Partial<OwnLabel> = {}): OwnLabel => ({ id, version, endedAt: null, endedBy: null, revisions, ...rest })
const label = (code: string, rest: Partial<DrugLabel> = {}): DrugLabel => ({
  code, release: 4, isChecked: false, name: `ฉลากสมมติ ${code}`, audience: 'any', minAgeMonths: null, maxAgeMonths: null, doseSource: 'document', hasDose: true, hasUnsourced: false, note: null,
  lines: [{ field: 'dose', text: `ขนาดสมมติของ ${code}` }], usedFor: null, howToUse: null, warnings: null, notice: null, sources: [], ...rest,
})
const made = (rest: Partial<MadeChoice> = {}): MadeChoice => ({ code: 'OWN-5', audience: 'adult', symptom: null, version: 3, name: 'ฉลากร้านสมมติ', chosenAt: '2026-12-28T03:00:00Z', chosenBy: null, stopped: null, ...rest })
const page = (id: number, owned: OwnLabel[], rest: Partial<ProductLabels> = {}): ProductLabels => ({ forVersion: 1, labels: [label('OWN-5'), label('LBL-A')], toChoose: [label('LBL-B')], noneBecause: null, drugKey: `k${id}`, chosen: [], toChooseAgain: [], choices: [], own: owned, ended: [], ...rest })
const changed = draft(2, { text: text({ lines: [line('used_for', 'ใช้สมมติ'), line('dose', 'ขนาดสมมติใหม่')] }) })
const row = (id: number) => ({ id, version: versions.row, tradeName: `Made-up ${id}`, nameTh: null, genericName: null, strengthText: null, kind: 'drug', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false }) as unknown as ProductToSell
const details = { kind: 'drug', legalClass: null, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' }
const product = (id: number) => ({ id, version: versions.details, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, details: { ...details, tradeName: `Made-up ${id}` } })

let pages: Record<number, ProductLabels>
/** Of a product, in each of the three answers that tell of it. */
let versions: { row: number; details: number; labels: number }
let isDown: boolean
let sent: [path: string, body: OwnLabelDecision][]
/** What comes of a decision. 204 when it is not there, and undefined for no answer. */
let reply: (() => { status: number; code?: string; message?: string } | undefined) | undefined

beforeEach(() => {
  pages = { 12: page(12, [own(5, 7, [changed, revision(1)])], { choices: [made()] }), 13: page(13, [own(6, 1, [draft(1, { drugKey: 'k13', writtenBy: null, text: text({ lines: [line('warning', 'เตือนสมมติ')] }) })])]) }
  ;[versions, isDown, sent, reply] = [{ row: 1, details: 1, labels: 1 }, false, [], undefined]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit = {}) => {
    const { pathname } = new URL(path, 'http://localhost')
    if (method === 'PUT') {
      sent.push([pathname, JSON.parse(body as string) as OwnLabelDecision])
      const came = reply ? reply() : { status: 204 }
      if (!came) throw new TypeError('Failed to fetch')
      return new Response(came.status === 204 ? null : JSON.stringify(came), { status: came.status })
    }
    const [, id, isLabels] = /^\/api\/products\/(\d+)(\/labels)?$/.exec(pathname) ?? []
    const said = pathname === '/api/products' ? { products: [row(12), row(13)] } : isLabels ? !isDown && { ...pages[Number(id)], forVersion: versions.labels } : id && product(Number(id))
    return new Response(JSON.stringify(said || { code: 'busy', message: 'ไม่ว่าง' }), { status: said ? 200 : 503 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const buttons = (within: Element = document.body) => [...within.querySelectorAll('button')].map(nameOf)
const push = async (name: string) => click(await until(() => {
  const one = [...document.querySelectorAll('button')].findLast((each) => nameOf(each).startsWith(name))
  if (!one || one.getAttribute('aria-disabled') === 'true') throw new Error(`no button ${name} in ${buttons().join()}`)
  return one
}))
const part = () => [...document.querySelectorAll('[role=dialog] section')].find((each) => each.querySelector('h3')?.textContent === 'ฉลากยา')!
const says = (...all: string[]) => until(() => { for (const one of all) expect(part().textContent).toContain(one) })
const list = (name: string) => part().querySelector(`ul[aria-label="${name}"]`)?.textContent ?? ''
const box = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')].slice(1).at(-1)
const deciding = () => buttons(part()).filter((name) => /^(รับร่าง|ไม่รับร่าง|เลิกใช้ฉลาก)/.test(name))
const both: Right[] = ['edit-products', 'classify-drugs']
async function open(id = 12, rights = both) {
  history.replaceState(null, '', `/catalog/products?ids=${id}`)
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await push(`Made-up ${id}`)
  await says('ยังยืนยันความแรงไม่ได้')
}
const from = (rest: object = {}) => ({ copied: { productId: 13, version: 4, details: { ...details, tradeName: 'ต้นทางสมมติ', strengthText: '10 สมมติ', ...rest } as ProductDetails } })
const [accept, refuse, end] = ['รับร่าง ฉลากร้านสมมติ', 'ไม่รับร่าง ฉลากร้านสมมติ', 'เลิกใช้ฉลาก ฉลากร้านสมมติ']

test('LBL-03/S64 every revision, who wrote it and who decided, and what was ended stands apart', async () => {
  pages[12] = page(12, [
    own(5, 9, [revision(5, { isAccepted: false, reason: 'เหตุสมมติ', decidedBy: null }), revision(4), draft(3), revision(2), revision(1, { isAccepted: false, reason: 'ก' })]),
    own(7, 1, [revision(1, { isWithdrawn: true })]), own(9, 1, [revision(1, { drugKey: 'old' })]),
  ], { choices: [made({ code: 'OWN-8', name: null, chosenAt: '2026-12-28T04:00:00Z', stopped: 'label_gone' })], ended: [own(8, 3, [draft(2), revision(1)], { endedAt: '2026-12-29T03:00:00Z', endedBy: 'สมมติ คนเลิก' })] })
  await open()
  const states = [...part().querySelectorAll('ul[aria-label="ประวัติฉลากของร้าน"] > li')].map((each) => [...each.querySelectorAll('li > p:first-child')].map((one) => one.textContent.replace('ฉบับที่ ', '')))
  expect(states).toEqual([['5 ไม่รับ', '4 ใช้อยู่', '3 ไม่มีคนตัดสิน', '2 เคยใช้', '1 ไม่รับ'], ['1 หยุดใช้'], ['1 หยุดใช้'], ['2 ไม่มีคนตัดสิน', '1 เคยใช้']])
  await says('เขียน: สมมติ คนเขียน · 27 ธ.ค. 2569 10:00 · ไม่รับ: ไม่ทราบ · 28 ธ.ค. 2569 10:00เหตุผลที่ไม่รับ: เหตุสมมติ', 'รับ: สมมติ เภสัช', 'เลิกใช้แล้ว: ฉลากร้านสมมติคนเลิกใช้: สมมติ คนเลิก · 29 ธ.ค. 2569 10:00')
  await says('ฉลากนี้ถูกเลิกใช้', 'เดิมคือ ฉลากร้านสมมติ ')
  expect([list('ร่างรอเภสัชกร'), deciding()]).toEqual(['', [end, end, end]]) // and none for the one that was ended
})

test('LBL-03/S65 a draft stands above everything else, line by line next to what is used', async () => {
  await open()
  const said = list('ร่างรอเภสัชกร')
  expect(said).toMatch(/ร่างฉบับที่ 2 เทียบกับฉบับที่ 1 ที่รับล่าสุด.*ฉลากร้านสมมติ \(เหมือนเดิม\).*สำหรับ: .*\(เหมือนเดิม\).*ใช้สมมติ เพิ่ม.*ขนาดสมมติใหม่ เปลี่ยนเดิม: ขนาดสมมติเก่า.*ไม่มีในร่าง ตัดออกเดิม: เตือนสมมติ/)
  expect(said).toContain('ร่างนี้มีบรรทัดขนาดยา')
  expect(part().textContent.indexOf('ร่างรอเภสัชกร')).toBeLessThan(part().textContent.indexOf('ฉลากตั้งต้นให้'))
  await until(() => expect(part().contains(document.activeElement)).toBe(true))
})

test('LBL-03/S65 LBL-03/S64 nothing was accepted before, there is no dose, and nobody knows who wrote it', async () => {
  await open(13)
  const said = list('ร่างรอเภสัชกร')
  expect(said).toMatch(/ยังไม่มีฉบับที่รับแล้วให้เทียบ.*ร่างนี้ไม่มีบรรทัดขนาดยา.*เขียน: ไม่ทราบ/)
  expect(said).not.toMatch(/เหมือนเดิม|เพิ่ม|เปลี่ยน/)
})

test('LBL-03/S66 LBL-03/S69 what stands in the dialog is what is accepted, and it says whose default changes in every shop', async () => {
  await open()
  await push(accept)
  expect(box()!.textContent).toMatch(/ทุกสาขาของนิติบุคคล.*ขนาดสมมติใหม่ เปลี่ยนเดิม: ขนาดสมมติเก่า.*เป็นฉลากตั้งต้นให้ผู้ใหญ่อยู่.*เครื่องขายทุกสาขาจะเปลี่ยนเป็นของร่างนี้/)
  pages[12]!.own = [own(5, 9, [draft(3), changed, revision(1)])] // somebody wrote another one since
  await push('รับให้ทุกสาขา')
  await says('รับร่างฉลาก ฉลากร้านสมมติแล้ว ทุกสาขา', 'ร่างฉบับที่ 3')
  expect(sent).toEqual([['/api/products/12/own-label/decision', { id: 5, version: 7, forVersion: 1, decision: 'accept', reason: null }]])
})

test('LBL-03/S66 for others than before the default has to be chosen again', async () => {
  pages[12]!.own = [own(5, 7, [draft(2, { text: text({ audience: 'child', maxAgeMonths: 72 }) }), revision(1)])]
  await open()
  await push(accept)
  expect(box()!.textContent).toContain('จนกว่าจะเลือกฉลากตั้งต้นใหม่')
  expect(box()!.textContent).not.toContain('จะเปลี่ยนเป็นของร่างนี้')
})

test('LBL-03/S66 LBL-03/S111 who refuses says why, and without it nothing is sent', async () => {
  await open()
  await push(refuse)
  expect(box()!.textContent).toContain('ฉบับที่ 1 ที่รับไว้แล้วไม่เปลี่ยน')
  await push('ไม่รับร่างนี้')
  expect([sent, box()!.textContent.includes('ใส่เหตุผลให้คนเขียนรู้')]).toEqual([[], true])
  await choose(box()!.querySelector('input')!, 'ก'.repeat(203))
  await push('ไม่รับร่างนี้')
  expect([sent, box()!.querySelector('input')!.maxLength, box()!.textContent.includes('เกินไป 3')]).toEqual([[], -1, true])
  await choose(box()!.querySelector('input')!, 'เหตุสมมติ')
  await push('ไม่รับร่างนี้')
  await says('ไม่รับร่างฉลาก ฉลากร้านสมมติแล้ว')
  expect(sent[0]![1]).toEqual({ id: 5, version: 7, forVersion: 1, decision: 'refuse', reason: 'เหตุสมมติ' })
})

test('LBL-03/S67 it asks before a label is ended for good, and says for whom it is the default', async () => {
  pages[12]!.choices.push(made({ audience: 'child', symptom: 'สมมติ ก' }), made({ code: 'LBL-A', audience: 'any' }))
  await open()
  await push(end)
  expect([sent, box()!.textContent]).toEqual([[], expect.stringMatching(/ย้อนกลับไม่ได้.*ตั้งต้นให้ผู้ใหญ่, เด็ก อาการ สมมติ กอยู่.*มีร่างที่รอเภสัชกรอยู่/)])
  await push('ไม่ทำ')
  expect(sent).toEqual([])
  pages[12]!.choices = []
  await push('ซ่อนฉลาก')
  await push('ดูฉลากจากฐานกลาง')
  await push(end)
  expect(box()!.textContent).toContain('ตอนนี้ไม่ได้เป็นฉลากตั้งต้นให้ใคร')
  await push('เลิกใช้ทุกสาขา')
  await says('เลิกใช้ฉลาก ฉลากร้านสมมติแล้ว ทุกสาขา')
  expect(sent.map(([, body]) => body)).toEqual([{ id: 5, version: 7, forVersion: 1, decision: 'end', reason: null }])
})

test.each([[{ drugKey: 'old' }, 'เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน'], [{ isWithdrawn: true }, 'ข้อความกลางในร่างนี้ถูกถอนแล้ว']])('LBL-03/S68 a draft that cannot be accepted says why: %o', async (rest, words) => {
  pages[12]!.own = [own(5, 7, [draft(2, rest), revision(1)])]
  await open()
  await says(words, 'จึงรับไม่ได้')
  expect(deciding()).toEqual([refuse, end])
})

test.each([
  ['drug_changed', 'ข้อมูลของสินค้านี้ถูกแก้ไปก่อน'], ['changed', 'มีคนแก้ ตัดสิน หรือเลิกใช้ฉลากนี้ไปก่อน'], ['phrase_changed', 'ข้อความกลางในร่างนี้เปลี่ยนไป'],
])('LBL-03/S69 %s: it says so, shows what there is now, and nobody decides for the person', async (code, words) => {
  await open()
  await push(accept)
  reply = () => { pages[12]!.own = [own(5, 8, [draft(3), changed, revision(1)])]; return { status: 409, code, message: 'x' } }
  await push('รับให้ทุกสาขา')
  await says(`ยังไม่ได้รับร่างฉลาก ฉลากร้านสมมติ ${words}`, 'ร่างฉบับที่ 3')
  await settled()
  expect([sent.length, box(), part().textContent.includes('แล้ว ทุกสาขา')]).toEqual([1, undefined, false])
})

test('LBL-03/S69 without an answer nobody says that it is done, and nothing is decided before what is there now came', async () => {
  await open()
  await push(end)
  reply = () => { isDown = true; return undefined }
  const yes = [...box()!.querySelectorAll('button')].find((each) => each.textContent === 'เลิกใช้ทุกสาขา')!
  await act(async () => { yes.click(); yes.click(); await Promise.resolve() })
  await says('ไม่ทราบว่าเลิกใช้ฉลาก ฉลากร้านสมมติแล้วหรือยัง', 'ยังไม่ได้โหลดค่าตอนนี้')
  expect([sent.length, part().textContent.includes('แล้ว ทุกสาขา')]).toEqual([1, false])
  expect([...part().querySelectorAll('button')].filter((each) => deciding().includes(nameOf(each))).map((each) => each.getAttribute('aria-disabled'))).toEqual(['true', 'true', 'true'])
})

test.each([false, true])('LBL-03/S71 who is no pharmacist sees all of it and can press nothing, and so does who loses the right (lost: %s)', async (isLost) => {
  await open(12, isLost ? both : ['edit-products'])
  if (isLost) {
    reply = () => ({ status: 403, code: 'forbidden', message: 'x' })
    await push(accept)
    await push('รับให้ทุกสาขา')
    await says('ยังไม่ได้รับร่างฉลาก ฉลากร้านสมมติ คุณไม่มีสิทธิ์ของเภสัชกรในสาขานี้แล้ว')
  }
  await says('ร่างฉบับที่ 2 เทียบกับฉบับที่ 1', 'เขียน: สมมติ คนเขียน')
  expect(deciding()).toEqual([])
})

test('LBL-03/S72 the labels are of the product that stands above them, not of a list that came later', async () => {
  versions = { row: 2, details: 1, labels: 2 }
  history.replaceState(null, '', '/catalog/products?ids=12')
  await mount(<Round><App rights={new Set(both)} shopId={1} /></Round>)
  await push('Made-up 12')
  await says('สินค้านี้ถูกแก้หลังจากที่คุณเปิดหน้านี้')
  await settled()
  expect([list('ร่างรอเภสัชกร'), deciding()]).toEqual(['', []])
})

const tillsLater = 'เครื่องที่เน็ตหลุดยังขึ้นและพิมพ์ฉลากเดิมได้จนกว่าจะต่อเน็ตและดึงข้อมูล'

test('LBL-03/S73 what was accepted for the drug before is not said to be the same for the drug of now', async () => {
  pages[12]!.own = [own(5, 7, [draft(2), revision(1, { drugKey: 'old' })])]
  await open()
  await push(accept)
  for (const said of [list('ร่างรอเภสัชกร'), box()!.textContent]) {
    expect(said).toMatch(/ฉบับที่ 1 รับไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน.*ขนาดยาของร่างใหม่ทั้งหมดก่อนรับ.*ขนาดสมมติเก่า \(ข้อความเหมือนฉบับก่อนยาเปลี่ยน\)/)
    expect(said).not.toContain('(เหมือนเดิม)')
  }
  await push('ไม่ทำ')
  pages[12]!.own = [own(5, 7, [draft(2), revision(1)])]
  await push('ซ่อนฉลาก')
  await push('ดูฉลากจากฐานกลาง')
  await says('(เหมือนเดิม)')
  expect(part().textContent).not.toContain('รับไว้ก่อนข้อมูลยา')
})

test.each([[accept, 'รับให้ทุกสาขา', true], [end, 'เลิกใช้ทุกสาขา', true], [end, 'เลิกใช้ทุกสาขา', false]])('LBL-03/S74 a till without a connection goes on with the old one: %s, %s (accepted before: %s)', async (ask, yes, isThere) => {
  if (!isThere) pages[12]!.own = [own(5, 7, [draft(1)])]
  await open()
  await push(ask)
  expect(box()!.textContent.includes(tillsLater)).toBe(isThere)
  await push(yes)
  await says('แล้ว ทุกสาขา')
  expect(part().textContent.includes(tillsLater)).toBe(isThere)
})

const stopped = (rest: Partial<MadeChoice>) => made({ name: null, stopped: 'label_changed', chosenAt: '2026-12-28T04:00:00Z', ...rest })

test('LBL-03/S75 a default that stopped comes back only for whom and for what it was chosen', async () => {
  const forChildren = text({ audience: 'child' })
  pages[12]!.own = [own(5, 7, [draft(3), revision(2, { text: forChildren, decidedAt: '2026-12-29T03:00:00Z' }), revision(1)])]
  pages[12]!.choices = [stopped({}), stopped({ audience: 'any', stopped: 'drug_changed' }), stopped({ audience: 'child', chosenAt: '2026-12-29T04:00:00Z' }), stopped({ code: 'OWN-9', symptom: 'สมมติ ข' })]
  await open()
  await push(accept)
  expect(box()!.textContent).toContain('ฉลากตั้งต้นให้ผู้ใหญ่ที่หยุดใช้อยู่จะกลับมาใช้เอง')
  await push('ไม่ทำ')
  await push(refuse)
  expect(box()!.textContent).not.toContain('กลับมาใช้เอง')
})

test('LBL-03/S76 two labels of one name are told apart, and one that is nobody\'s default may still come up', async () => {
  pages[12] = page(12, [own(5, 7, [revision(1)]), own(7, 2, [revision(3, { text: text({ audience: 'child', lines: [line('dose', 'ขนาดสมมติของใบที่สอง')] }) })])])
  await open()
  await push(end) // the last one
  expect(box()!.textContent).toMatch(/เลข OWN-7 · ฉบับที่ 3 · รับเมื่อ 28 ธ.ค. 2569 10:00.*เด็ก.*ขนาดสมมติของใบที่สอง.*ไม่ได้เป็นฉลากตั้งต้นให้ใคร แต่ถ้าเป็นฉบับเดียวที่ตรงกับสินค้า เครื่องขายอาจขึ้นให้เองอยู่/)
  expect(box()!.textContent).not.toContain('ขนาดสมมติเก่า')
})

test('LBL-03/S116 a draft of another drug says of which one and how it is not this one, on its card and where somebody accepts it', async () => {
  pages[12] = page(12, [own(5, 7, [{ ...changed, ...from({ dosageForm: 'tablet', route: 'oral' }) }, revision(1, from())])])
  const words = ['ร่างนี้คัดลอกจากฉลากของ ต้นทางสมมติ 10 สมมติ', 'เทียบตัวยาและความแรงไม่ได้', 'ก่อนรับ']
  await open()
  await says(...words)
  expect(part().textContent.split('ต้นทางสมมติ')).toHaveLength(2) // not of what is accepted
  await push(accept)
  await until(() => { for (const one of words) expect(box()?.textContent).toContain(one) })
})

test.each<[string, OwnRevision[], number | undefined]>([
  ['the one before', [draft(2), draft(1, { drugKey: 'old' })], 1],
  ['one that was refused', [draft(2), revision(1, { drugKey: 'old', isAccepted: false, reason: 'เหตุผลสมมติ' })], 1],
  ['one before a draft of the drug as it is now', [draft(3), draft(2), draft(1, { drugKey: 'old' })], 1],
  ['one after what is accepted', [draft(3), draft(2, { drugKey: 'old' }), revision(1)], 2],
  ['none', [draft(2), draft(1)], undefined],
  ['one that a pharmacist has accepted another one after', [draft(3), revision(2), draft(1, { drugKey: 'old' })], undefined],
])('LBL-03/S119 a draft goes on from words of the drug as it was, and who accepts it sees that as who wrote it did: %s', async (_, revisions, number) => {
  pages[12] = page(12, [own(5, 7, revisions)])
  await open()
  await says('ร่างฉบับที่')
  const words = 'เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน'
  expect([part().textContent.includes(words), part().textContent.includes(`ฉบับที่ ${number} ${words}`)]).toEqual([!!number, !!number])
  await push(accept)
  await until(() => expect(box()?.textContent).toContain('รับให้ทุกสาขา'))
  expect(box()!.textContent.includes(`ฉบับที่ ${number} ${words}`)).toBe(!!number)
})
test('LBL-03/S119 one that says so itself is told with the number too, and once', async () => {
  pages[12] = page(12, [own(5, 7, [draft(3, { warned: warned({ isOfOldDrug: true }) }), draft(2, { drugKey: 'old' }), revision(1)])])
  await open()
  await says('ฉบับที่ 2 เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน')
  await push(accept)
  await until(() => expect(box()?.textContent).toContain('ฉบับที่ 2 เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน'))
  for (const where of [part(), box()!]) expect(where.textContent.split('เขียนไว้ก่อนข้อมูลยา')).toHaveLength(2)
})

const warned = (rest: Partial<OwnWarned> = {}): OwnWarned => ({ isOfOldDrug: false, refused: null, label: null, here: [], isUnknown: false, ...rest })
const begun = { code: 'LBL-B', name: 'กลางสมมติ', isStrengthUnsure: true, hasUnsourced: true, note: 'หมายเหตุสมมติ' }
const unknown = 'ไม่ทราบว่าตอนเขียนมีคำเตือนอะไรตรวจความแรงก่อนรับ'
const [oldWords, refusedWords, centralWords] = ['ข้อความนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยนตรวจตัวยา ความแรง และขนาดยาใหม่ทั้งหมดก่อนรับ', 'เริ่มจากฉบับที่ 3 ที่เภสัชกรไม่รับเหตุผล: เหตุสมมติ', 'เริ่มจากฉลากกลาง กลางสมมติยังยืนยันความแรงไม่ได้ อ่านเทียบกับกล่องยาก่อนรับมีข้อความที่ไม่มีเอกสารอ้างอิง ตรวจก่อนรับหมายเหตุของผู้ร่าง: หมายเหตุสมมติ']
const warnedIn = (where: Element | undefined) => [unknown, oldWords, refusedWords, centralWords].filter((words) => where?.textContent.includes(words))
test.each<[string, OwnWarned | null, string[]]>([
  ['LBL-05/S37 nobody knows', null, [unknown]],
  ['LBL-05/S37 there may be more', warned({ isOfOldDrug: true, isUnknown: true }), [unknown, oldWords]],
  ['LBL-05/S30 nothing', warned(), []],
  ['LBL-05/S31 from a label of the central data', warned({ label: begun }), [centralWords]],
  ['LBL-05/S32 LBL-05/S33 from words of the drug as it was', warned({ isOfOldDrug: true }), [oldWords]],
  ['LBL-05/S34 from what was refused', warned({ refused: { number: 3, reason: 'เหตุสมมติ' } }), [refusedWords]],
])('%s: the card and both dialogs say it', async (_, its, want) => {
  pages[12] = page(12, [own(5, 7, [draft(5, { warned: its }), revision(1)])])
  await open()
  await says('ร่างฉบับที่ 5')
  expect(warnedIn(part())).toEqual(want)
  for (const [which, yes] of [[accept, 'รับให้ทุกสาขา'], [refuse, 'ไม่รับร่างนี้']] as const) {
    await push(which)
    await until(() => expect(box()?.textContent).toContain(yes))
    expect(warnedIn(box())).toEqual(want)
    await push('ไม่ทำ')
  }
})

test('LBL-05/S36 how the two drugs differed when it was written stays, and what differs now is said as well', async () => {
  const bottle = { dosageForm: 'oral_liquid', route: 'oral', baseUnit: 'ขวด', ingredientsKnown: 'complete', ingredients: [{ code: 'ING-X', name: 'ตัวยาสมมติ', strength: '7', strengthUnit: 'mg', perAmount: null, perUnit: null }] }
  const then = { ...details, ...bottle, tradeName: 'Made-up 12', bottleMl: 60, route: null } as ProductDetails
  pages[12] = page(12, [own(5, 7, [draft(2, { ...from({ ...bottle, bottleMl: 120 }), warned: warned({ here: [then, { ...then, bottleMl: 90 }] }) }), revision(1)])])
  await open()
  await says('ตอนเขียน: ความแรงไม่เหมือนกัน เพราะขนาดบรรจุต่างกัน: สินค้านี้ 1 ขวด มี 60 มล. · ต้นทาง 1 ขวด มี 120 มล.', 'ตอนเขียน: ความแรงไม่เหมือนกัน เพราะขนาดบรรจุต่างกัน: สินค้านี้ 1 ขวด มี 90 มล.', 'ตอนนี้: เทียบตัวยาและความแรงไม่ได้', 'ตอนนี้: รูปแบบยาไม่เหมือนกัน')
  await push(accept)
  await until(() => { for (const one of ['มี 60 มล. · ต้นทาง 1 ขวด มี 120 มล.', 'ตอนนี้: รูปแบบยาไม่เหมือนกัน']) expect(box()?.textContent).toContain(one) })
  expect(box()!.textContent.split('เทียบทางที่ใช้ยาไม่ได้')).toHaveLength(2) // as then, so once
})

test('LBL-05/S36 the drug changed after it was saved: who refuses it reads that too', async () => {
  pages[12] = page(12, [own(5, 7, [draft(2, { drugKey: 'old', warned: warned({ label: begun }) }), revision(1)])])
  await open()
  await push(refuse)
  await until(() => { for (const one of [centralWords, 'ร่างนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน จึงรับไม่ได้']) expect(box()?.textContent).toContain(one) })
  expect([part().textContent.split('จึงรับไม่ได้').length, deciding()]).toEqual([2, [refuse, end]])
})
