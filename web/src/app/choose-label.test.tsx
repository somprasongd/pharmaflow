// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DrugLabel, LabelChoice, MadeChoice, OwnRevision, ProductLabels, ProductToSell } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, mount, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// A pharmacist chooses which label a product begins with (test/scenarios/LBL-03.md, from S49 on). Every name and text here is made up, and none is about a real drug.
const label = (code: string, rest: Partial<DrugLabel> = {}): DrugLabel => ({
  code, release: 4, isChecked: false, name: `ฉลากสมมติ ${code}`, audience: 'any', minAgeMonths: null, maxAgeMonths: null, doseSource: 'document', hasDose: true, hasUnsourced: false, note: null,
  lines: [{ field: 'dose', text: `ขนาดสมมติของ ${code}` }], usedFor: null, howToUse: null, warnings: null, notice: null, sources: [], ...rest,
})
const [exact, unsure, ofShop] = [label('LBL-A', { release: 7 }), label('LBL-B', { audience: 'child' }), label('OWN-5', { isChecked: true, release: 2, name: 'ฉลากร้านสมมติ' })]
const made = (rest: Partial<MadeChoice> = {}): MadeChoice => ({ code: 'LBL-A', audience: 'adult', symptom: null, version: 3, name: 'ฉลากสมมติ LBL-A', chosenAt: '2026-12-28T03:00:00Z', chosenBy: 'สมมติ เภสัช', stopped: null, ...rest })
const revision = (rest: Partial<OwnRevision>): OwnRevision => ({ number: 1, drugKey: 'k12', text: { name: 'ฉลากร้านสมมติ', audience: 'any', minAgeMonths: null, maxAgeMonths: null, lines: [] }, isAccepted: true, isWithdrawn: false, copied: null, warned: null, reason: null, writtenAt: '2026-12-27T03:00:00Z', writtenBy: null, decidedAt: '2026-12-27T03:00:00Z', decidedBy: null, ...rest })
const page = (id: number, labels: DrugLabel[], choices: MadeChoice[]): ProductLabels => ({ forVersion: 1, labels, toChoose: [unsure], noneBecause: null, drugKey: `k${id}`, chosen: [], toChooseAgain: [], choices, own: [], ended: [] })
const row = (id: number) => ({ id, version: 1, tradeName: `Made-up ${id}`, nameTh: null, genericName: null, strengthText: null, kind: 'drug', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false }) as unknown as ProductToSell
const details = { kind: 'drug', legalClass: null, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' }
const product = (id: number) => ({ id, version: (id === 12 && change.version) || 1, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, details: { ...details, tradeName: (id === 12 && change.name) || `Made-up ${id}` } })

let pages: Record<number, ProductLabels>
let isDown: boolean
/** What somebody else made of product 12. */
let change: { version?: number; name?: string }
let sent: [path: string, body: LabelChoice][]
/** What comes of a choice. 204 when it is not there, and undefined for no answer. */
let reply: (() => { status: number; code?: string; message?: string; fields?: { field: string; message: string }[] } | undefined) | undefined
let loads: number

beforeEach(() => {
  pages = { 12: page(12, [ofShop, exact], [made()]), 13: page(13, [exact], []) }
  ;[isDown, sent, reply, loads, change] = [false, [], undefined, 0, {}]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit = {}) => {
    const { pathname } = new URL(path, 'http://localhost')
    if (method === 'PUT') {
      sent.push([pathname, JSON.parse(body as string) as LabelChoice])
      const came = reply ? reply() : { status: 204 }
      if (!came) throw new TypeError('Failed to fetch')
      return new Response(came.status === 204 ? null : JSON.stringify(came), { status: came.status })
    }
    const [, id, isLabels] = /^\/api\/products\/(\d+)(\/labels)?$/.exec(pathname) ?? []
    if (isLabels) loads++
    const said = pathname === '/api/products' ? { products: [row(12), row(13)] } : isLabels ? !isDown && { ...pages[Number(id)], forVersion: (id === '12' && change.version) || 1 } : id && product(Number(id))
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
const choosing = () => buttons(part()).filter((name) => name.includes('เลือก'))
const box = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')].slice(1).at(-1)
const wordsOf = (radio: Element) => (radio.closest('label') ?? radio).textContent
const radios = () => [...box()!.querySelectorAll('[role=radio]')].map((each) => [wordsOf(each), each.getAttribute('aria-checked') === 'true'])
const pick = (name: string) => click([...box()!.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => wordsOf(each) === name)!)
const both: Right[] = ['edit-products', 'classify-drugs']
async function open(id = 12, rights = both, search = '') {
  history.replaceState(null, '', `/catalog/products${search}`)
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await push(`Made-up ${id}`)
  if (!search) await push('ดูฉลากจากฐานกลาง')
  await says('ยังยืนยันความแรงไม่ได้')
}
const chooseIt = (name: string) => push(`เลือก ${name} เป็นฉลากตั้งต้น`)

test('LBL-03/S49 LBL-03/S54 what stands in the dialog is what is sent, and what it takes the place of is said first', async () => {
  await open()
  await chooseIt('ฉลากสมมติ LBL-A')
  expect(box()!.textContent).toMatch(/มีผลกับทุกสาขาของนิติบุคคลนี้.*ไม่ได้แยกผู้ใหญ่กับเด็ก · ต้นฉบับไม่บอกอายุ.*ขนาดสมมติของ LBL-A/)
  expect(radios()).toEqual([['ทุกคน', false], ['ผู้ใหญ่', false], ['เด็ก', false]])
  await push('เลือกให้ทุกสาขา')
  expect([sent, box()!.textContent.includes('เลือกว่าสำหรับใครก่อน'), box()!.textContent.includes('แทนฉบับ')]).toEqual([[], true, false])
  await pick('ผู้ใหญ่')
  expect(box()!.textContent).toContain('แทนฉบับที่เลือกไว้ให้ผู้ใหญ่')
  await choose(box()!.querySelector('input[type=text], input:not([type])')!, ' สมมติ  ก ')
  expect(box()!.textContent).not.toContain('แทนฉบับ') // for that symptom nothing was chosen
  pages[12]!.choices.push(made({ symptom: 'สมมติ ก', version: 1 }))
  await push('เลือกให้ทุกสาขา')
  await says('เลือกฉลากให้ผู้ใหญ่ อาการ สมมติ กแล้ว ทุกสาขา', 'ฉลากตั้งต้นให้ผู้ใหญ่ อาการ สมมติ ก')
  expect(sent).toEqual([['/api/products/12/chosen-label', { drugKey: 'k12', forVersion: 1, code: 'LBL-A', release: 7, audience: 'adult', symptom: 'สมมติ ก', version: 0 }]])
})

test('LBL-03/S49 LBL-03/S57 a label for children is offered for nobody else, and one that may be of another strength says so', async () => {
  await open(13)
  await says('ยังไม่ได้เลือกฉลากตั้งต้นให้สินค้านี้')
  await chooseIt('ฉลากสมมติ LBL-B')
  expect(radios()).toEqual([['เด็ก', true]])
  expect(box()!.textContent).toMatch(/ยังไม่ตรวจ.*เทียบกับกล่องยาก่อนเลือก/)
  await push('เลือกให้ทุกสาขา')
  await says('เลือกฉลากให้เด็กแล้ว')
  expect(sent).toEqual([['/api/products/13/chosen-label', { drugKey: 'k13', forVersion: 1, code: 'LBL-B', release: 4, audience: 'child', symptom: null, version: 0 }]])
})

test('LBL-03/S50 LBL-03/S56 who chose which one and when, what nobody knows, and how to stop', async () => {
  pages[12]!.choices.push(made({ code: 'OWN-5', audience: 'any', name: 'ฉลากร้านสมมติ', chosenBy: null, version: 9 }))
  await open()
  await says('ฉลากตั้งต้นให้ผู้ใหญ่: ฉลากสมมติ LBL-Aคนเลือก: สมมติ เภสัช · 28 ธ.ค. 2569 10:00', 'ฉลากตั้งต้นให้ทุกคน: ฉลากร้านสมมติคนเลือก: ไม่ทราบ')
  const [shop, central] = [...part().querySelectorAll('li[aria-labelledby]')].map((each) => each.textContent)
  expect(shop).toMatch(/ร้านไม่ได้ระบุอายุ.*เลือกไว้ให้ทุกคน/)
  expect(shop).not.toMatch(/ต้นฉบับ|ข้อมูลกลางรุ่น/)
  expect(central).toMatch(/ต้นฉบับไม่บอกอายุ.*เลือกไว้ให้ผู้ใหญ่.*ข้อมูลกลางรุ่น 7/)
  await push('เลิกเลือกฉลากให้ทุกคน')
  expect([sent, box()!.textContent]).toEqual([[], expect.stringMatching(/ฉลากร้านสมมติ.*มีผลกับทุกสาขา/)])
  pages[12]!.choices.pop()
  await push('เลิกเลือกทุกสาขา')
  await says('เลิกเลือกฉลากให้ทุกคนแล้ว')
  expect(sent.map(([, body]) => body)).toEqual([{ drugKey: 'k12', code: null, release: null, audience: 'any', symptom: null, version: 9 }])
  expect(part().textContent).not.toContain('ฉลากตั้งต้นให้ทุกคน')
})

test.each([false, true])('LBL-03/S51 who may only edit products sees all of it and can press nothing, and so does who loses the right (lost: %s)', async (isLost) => {
  pages[12]!.choices.push(made({ audience: 'child', stopped: 'label_gone' }))
  await open(12, isLost ? both : ['edit-products'])
  if (isLost) {
    reply = () => ({ status: 403, code: 'forbidden', message: 'x' })
    await push('เลิกเลือกฉลากให้ผู้ใหญ่')
    await push('เลิกเลือกทุกสาขา')
    await says('ยังไม่ได้เลิกเลือกฉลาก คุณไม่มีสิทธิ์ของเภสัชกรในสาขานี้แล้ว', 'ให้เจ้าของปรับสิทธิ์')
  }
  await says('ฉลากตั้งต้นให้ผู้ใหญ่', 'คนเลือก: สมมติ เภสัช', 'ฉลากนี้ถูกเลิกใช้')
  expect(choosing()).toEqual([])
})

test.each([
  ['drug_changed', 'ข้อมูลยาของสินค้านี้เปลี่ยนไปแล้ว'], ['label_changed', 'ฉลากออกฉบับใหม่'], ['phrase_withdrawn', 'ข้อความกลางในฉลากนี้ถูกถอน'], ['label_gone', 'ถูกเลิกใช้ หรือไม่อยู่ในรายการ'],
] as const)('LBL-03/S52 it is not used any more: %s, and a person picks another one', async (stopped, words) => {
  pages[12]!.choices = [made({ code: 'OWN-9', audience: 'any', name: null, symptom: 'อาการสมมติ', stopped })]
  pages[12]!.own = [{ id: 9, version: 1, endedAt: null, endedBy: null, revisions: [revision({ number: 2, isAccepted: null }), revision({ text: { ...revision({}).text, name: 'ฉลากร้านสมมติเก่า' } })] }]
  await open()
  await says('ฉลากตั้งต้นให้ทุกคน อาการ อาการสมมติ หยุดใช้แล้ว ต้องเลือกใหม่', words, 'เดิมคือ ฉลากร้านสมมติเก่า')
  await push('เลือกฉลากใหม่ให้ทุกคน')
  expect(box()!.querySelector('select')!.value).toBe('')
  await push('เลือกให้ทุกสาขา')
  expect([sent, box()!.textContent.includes('เลือกฉลากก่อน')]).toEqual([[], true])
  await choose(box()!.querySelector('select')!, 'LBL-B') // for children only, so what was for all stays
  expect([radios(), box()!.textContent.includes('ฉลากที่เลือกไว้ให้ทุกคน อาการ อาการสมมติ จะไม่ถูกแทน')]).toEqual([[['เด็ก', true]], true])
  await choose(box()!.querySelector('select')!, 'OWN-5')
  expect([radios()[0], box()!.textContent.includes('จะไม่ถูกแทน')]).toEqual([['ทุกคน', true], false])
  await push('เลือกให้ทุกสาขา')
  await says('เลือกฉลากให้ทุกคน อาการ อาการสมมติแล้ว')
  expect(sent.map(([, body]) => body)).toEqual([{ drugKey: 'k12', forVersion: 1, code: 'OWN-5', release: 2, audience: 'any', symptom: 'อาการสมมติ', version: 3 }])
})

test('LBL-03/S52 without any label it can only be stopped, and a label of the shop that nobody chose says why it is not used', async () => {
  pages[12] = { ...page(12, [], [made({ stopped: 'label_gone' })]), toChoose: [], noneBecause: 'no_label', own: [{ id: 5, version: 1, endedAt: null, endedBy: null, revisions: [revision({ drugKey: 'old' })] }, { id: 6, version: 1, endedAt: null, endedBy: null, revisions: [revision({ isWithdrawn: true, text: { ...revision({}).text, name: 'ฉลากร้านสมมติ 6' } })] }] }
  history.replaceState(null, '', '/catalog/products?ids=12')
  await mount(<Round><App rights={new Set(both)} shopId={1} /></Round>)
  await push('Made-up 12')
  await says('ตอนนี้ไม่มีฉลากให้เลือก', 'ฉลากของร้าน ฉลากร้านสมมติ หยุดใช้แล้วข้อมูลยาของสินค้านี้เปลี่ยน', 'ฉลากของร้าน ฉลากร้านสมมติ 6 หยุดใช้แล้วข้อความกลางในฉลากนี้ถูกถอน')
  expect(choosing()).toEqual(['เลิกเลือกฉลากให้ผู้ใหญ่'])
})

test('LBL-03/S53 from the pending work the labels are there at once, and the focus is at them', async () => {
  await open(12, both, '?ids=12&ids=13')
  await until(() => expect(part().contains(document.activeElement)).toBe(true))
  expect([loads, part().textContent.includes('ฉลากตั้งต้นให้ผู้ใหญ่')]).toEqual([1, true])
})

test.each([
  ['drug_changed', 'ข้อมูลของสินค้านี้ถูกแก้ไปก่อน'], ['changed', 'มีคนเลือกหรือเลิกเลือกฉลากให้คนกลุ่มนี้ไปก่อน'], ['label_changed', 'ฉลากนี้มีฉบับใหม่กว่าที่คุณเห็น'],
])('LBL-03/S54 %s: it says so, shows what there is now, and nobody chooses for the person', async (code, words) => {
  await open()
  await chooseIt('ฉลากร้านสมมติ')
  await pick('ทุกคน')
  reply = () => { pages[12] = { ...page(12, [{ ...ofShop, release: 3 }], [made({ audience: 'any', version: 8 })]), drugKey: 'new' }; return { status: 409, code, message: 'x' } }
  await push('เลือกให้ทุกสาขา')
  await says(`ยังไม่ได้เลือกฉลาก ${words}`, 'ฉลากตั้งต้นให้ทุกคน')
  await settled()
  expect([sent.length, box(), part().textContent.includes('แล้ว ทุกสาขา')]).toEqual([1, undefined, false])
  reply = undefined
  await chooseIt('ฉลากร้านสมมติ')
  await pick('ทุกคน')
  await push('เลือกให้ทุกสาขา')
  await until(() => expect(sent[1]?.[1]).toEqual({ drugKey: 'new', forVersion: 1, code: 'OWN-5', release: 3, audience: 'any', symptom: null, version: 8 }))
})

test('LBL-03/S54 what is wrong in a field stands there, and the dialog stays', async () => {
  await open()
  await chooseIt('ฉลากร้านสมมติ')
  await pick('เด็ก')
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'symptom', message: 'อาการสมมติผิด' }] })
  await push('เลือกให้ทุกสาขา')
  await until(() => expect(box()!.textContent).toContain('อาการสมมติผิด'))
})

test('LBL-03/S55 without an answer nobody says that it is done, and nothing is chosen before what is there now came', async () => {
  await open()
  await chooseIt('ฉลากร้านสมมติ')
  await pick('เด็ก')
  reply = () => { isDown = true; return undefined }
  const yes = [...box()!.querySelectorAll('button')].find((each) => each.textContent === 'เลือกให้ทุกสาขา')!
  await act(async () => { yes.click(); yes.click(); await Promise.resolve() })
  await says('ไม่ทราบว่าเลือกฉลากให้เด็กแล้วหรือยัง', 'ยังไม่ได้โหลดค่าตอนนี้', 'อาจเป็นค่าเก่า')
  await until(() => expect(document.activeElement?.getAttribute('role')).toBe('status')) // above the labels, and so it comes into view
  expect([sent.length, part().textContent.includes('แล้ว ทุกสาขา')]).toEqual([1, false])
  const off = [...part().querySelectorAll('button')].filter((each) => nameOf(each).includes('เลือก')).map((each) => each.getAttribute('aria-disabled'))
  expect(off).toEqual(['true', 'true', 'true', 'true'])
  isDown = false
  await push('ลองใหม่')
  await says('ดูก่อนว่าเป็นอย่างที่ต้องการแล้วหรือยัง')
  expect(sent).toHaveLength(1)
})

test('LBL-03/S59 a product that was changed before its labels came is loaded again, and said, before anybody chooses', async () => {
  history.replaceState(null, '', '/catalog/products')
  await mount(<Round><App rights={new Set(both)} shopId={1} /></Round>)
  await push('Made-up 12')
  await until(() => expect(part()).toBeTruthy())
  change = { version: 2, name: 'Made-up 12 แรงกว่า' }
  await push('ดูฉลากจากฐานกลาง')
  await says('สินค้านี้ถูกแก้หลังจากที่คุณเปิดหน้านี้', 'ดูชื่อและความแรงอีกครั้งก่อนเลือกฉลาก', 'ยังยืนยันความแรงไม่ได้')
  expect(document.querySelector('[role=dialog]')!.textContent).toContain('Made-up 12 แรงกว่า')
  await chooseIt('ฉลากสมมติ LBL-B')
  await push('เลือกให้ทุกสาขา')
  await says('เลือกฉลากให้เด็กแล้ว')
  expect([sent[0]![1].forVersion, part().textContent.includes('สินค้านี้ถูกแก้')]).toEqual([2, false]) // and the screen is not held up by it
})

test('LBL-03/S59 a product that was changed after its labels came is loaded again too, and nothing is chosen', async () => {
  await open()
  await chooseIt('ฉลากร้านสมมติ')
  await pick('เด็ก')
  reply = () => { change = { version: 2, name: 'Made-up 12 แรงกว่า' }; return { status: 409, code: 'drug_changed', message: 'x' } }
  await push('เลือกให้ทุกสาขา')
  await says('ยังไม่ได้เลือกฉลาก ข้อมูลของสินค้านี้ถูกแก้ไปก่อน', 'ดูชื่อและความแรงอีกครั้งก่อนเลือกฉลาก')
  expect([document.querySelector('[role=dialog]')!.textContent.includes('แรงกว่า'), sent[0]![1].forVersion, sent.length]).toEqual([true, 1, 1])
})

test('LBL-03/S57 LBL-03/S60 LBL-03/S111 only marks are no symptom, and one that reads the same is the same', async () => {
  pages[12]!.choices.push(made({ audience: 'child', symptom: 'แสบสมมติ', version: 6 }))
  await open()
  await chooseIt('ฉลากร้านสมมติ')
  await pick('เด็ก')
  const field = () => box()!.querySelector<HTMLInputElement>('input[type=text], input:not([type])')!
  await choose(field(), 'ก'.repeat(63))
  await push('เลือกให้ทุกสาขา')
  expect([sent, field().maxLength, box()!.textContent.includes('เกินไป 3')]).toEqual([[], -1, true])
  await choose(field(), ' - ')
  reply = () => ({ status: 422, code: 'invalid', message: 'x', fields: [{ field: 'symptom', message: 'ลบให้ว่างสมมติ' }] })
  await push('เลือกให้ทุกสาขา')
  await until(() => expect(box()!.textContent).toContain('ลบให้ว่างสมมติ'))
  expect(sent[0]![1].symptom).toBe('-')
  reply = undefined
  await choose(field(), 'เเสบสมมติ')
  expect(box()!.textContent).toContain('แทนฉบับที่เลือกไว้ให้เด็ก อาการ แสบสมมติ')
  await push('เลือกให้ทุกสาขา')
  await until(() => expect(sent[1]?.[1]).toMatchObject({ symptom: 'แสบสมมติ', version: 6 }))
})

test('LBL-03/S61 the focus is taken to the labels once, and lost rights stay lost', async () => {
  await open(12, both, '?ids=12')
  await until(() => expect(part().contains(document.activeElement)).toBe(true))
  const elsewhere = part().querySelector('button')!
  elsewhere.focus()
  await push('ซ่อนฉลาก')
  await push('ดูฉลากจากฐานกลาง')
  await says('ฉลากตั้งต้นให้ผู้ใหญ่')
  await settled()
  expect(document.activeElement === elsewhere).toBe(true)
  reply = () => ({ status: 403, code: 'forbidden', message: 'x' })
  await push('เลิกเลือกฉลากให้ผู้ใหญ่')
  await push('เลิกเลือกทุกสาขา')
  await says('ยังไม่ได้เลิกเลือกฉลาก')
  await push('ซ่อนฉลาก')
  await push('ดูฉลากจากฐานกลาง')
  await says('ฉลากตั้งต้นให้ผู้ใหญ่')
  expect(choosing()).toEqual([])
})

async function saysOf(name: string, whom: string) {
  await chooseIt(name)
  await pick(whom)
  const said = box()!.textContent
  await push('ไม่เลือก')
  return said
}

test('LBL-03/S62 the dialog says what the label lacks, and what the till does with it by age', async () => {
  pages[12]!.toChoose = [label('LBL-B', { hasDose: false, hasUnsourced: true, lines: [{ field: 'used_for', text: 'สมมติ' }] })]
  await open()
  expect(await saysOf('ฉลากสมมติ LBL-A', 'เด็ก')).toContain('อายุต่ำกว่า 12 ปี เครื่องขายจะไม่ขึ้นให้เอง')
  expect(await saysOf('ฉลากร้านสมมติ', 'เด็ก')).toContain('อายุต่ำกว่า 12 ปี เครื่องขายจะไม่ขึ้นให้เอง')
  expect(await saysOf('ฉลากร้านสมมติ', 'ผู้ใหญ่')).toContain('เครื่องขายขึ้นให้เองเมื่อใส่อายุ 12 ปีขึ้นไป')
  expect(await saysOf('ฉลากสมมติ LBL-B', 'เด็ก')).toMatch(/ไม่มีขนาดยา.*ไม่มีเอกสารอ้างอิง.*เครื่องขายขึ้นให้เองเมื่อใส่อายุต่ำกว่า 12 ปี/)
})

test('LBL-03/S63 what it was before is the name that somebody chose, or nobody knows it', async () => {
  pages[12]!.choices = [made({ name: null, stopped: 'label_changed' }), made({ code: 'OWN-5', audience: 'child', name: null, stopped: 'label_changed' })]
  pages[12]!.own = [{ id: 5, version: 3, endedAt: null, endedBy: null, revisions: [revision({ number: 2, drugKey: 'k12', decidedAt: '2026-12-29T03:00:00Z', text: { ...revision({}).text, name: 'ฉลากร้านสมมติใหม่' } }), revision({ text: { ...revision({}).text, name: 'ฉลากร้านสมมติเดิม' } })] }]
  await open()
  await says('เดิมคือ ไม่ทราบชื่อฉบับเดิม (เลข LBL-A)', 'เดิมคือ ฉลากร้านสมมติเดิม')
})
