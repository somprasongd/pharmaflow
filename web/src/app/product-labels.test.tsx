// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NoLabel, type DrugLabel, type Product, type ProductLabels, type ProductToSell } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { click, find, mount, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// The labels in the details of a product, as in the program. Every name and text here is made up, and none is about a real drug.
const label: DrugLabel = {
  code: 'LBL-MADE-UP-1', release: 9, isChecked: false, name: 'ฉลากสมมติ ก 1 สมมติ', audience: 'child', minAgeMonths: 24, maxAgeMonths: 78, doseSource: 'document', hasDose: true, hasUnsourced: false, note: null,
  lines: [{ field: 'used_for', text: 'อาการสมมติ' }, { field: 'dose', text: 'ครั้งละ ½ หน่วยสมมติ' }], usedFor: 'อาการสมมติเต็ม', howToUse: 'วิธีสมมติ  1\nวิธีสมมติ 2', warnings: null, notice: 'ประกาศสมมติ',
  sources: [{ kind: 'เอกสารสมมติ', title: 'สมมติ https', url: 'https://made-up.test/a', section: 'ข้อสมมติ' }, { kind: 'เอกสารสมมติ', title: 'สมมติ http', url: 'http://made-up.test/b', section: null }, { kind: 'เอกสารสมมติ', title: 'สมมติ script', url: 'javascript:void 0', section: null }],
}
const other = (rest: Partial<DrugLabel>): DrugLabel => ({ ...label, code: 'LBL-MADE-UP-2', name: 'ฉลากสมมติ ข', audience: 'any', minAgeMonths: null, maxAgeMonths: null, sources: [], ...rest })
const ofShop = (n: number) => other({ code: `OWN-${n}`, name: `ฉลากร้านสมมติ ${n}`, isChecked: true, hasDose: false, sources: [] })
const row: ProductToSell = { id: 12, version: 1, tradeName: 'Made-up A', nameTh: null, genericName: null, strengthText: null, kind: 'drug', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, pictureId: null, pictureToCheck: false }
const details = { kind: 'drug', legalClass: null, tradeName: 'Made-up A', nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' } as const
const product = (): Product => ({ id: 12, version, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, details: { ...details, ingredients: [] } })
let version: number
/** Holds the answer about the product itself. */
let wait: Promise<void> | undefined
let isProductBusy: boolean
/** Undefined: the server is busy. */
let answer: ProductLabels | undefined
let asked: string[]
const nothingChosen = { forVersion: 1, drugKey: 'k', chosen: [], toChooseAgain: [], choices: [], own: [], ended: [] }

beforeEach(() => {
  version = 1
  wait = undefined
  isProductBusy = false
  answer = { labels: [label], toChoose: [], noneBecause: null, ...nothingChosen }
  asked = []
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    const { pathname } = new URL(path, 'http://localhost')
    if (pathname === '/api/products/12') await wait
    const body = { '/api/products': { products: [row] }, '/api/products/12': isProductBusy ? undefined : product(), '/api/products/12/labels': answer && { ...answer, forVersion: version } }[pathname]
    return new Response(JSON.stringify(body ?? { code: 'busy', message: 'ไม่ว่าง' }), { status: body ? 200 : 503 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const labelsAsked = () => asked.filter((path) => path.endsWith('/labels')).length
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name))
const push = async (name: string) => click(await until(() => { const one = button(name); if (!one) throw new Error(`no button ${name}`); return one }))
const part = () => [...document.querySelectorAll('[role=dialog] section')].find((each) => each.querySelector('h3')?.textContent === 'ฉลากยา')
const says = (...all: string[]) => until(() => { for (const one of all) expect(part()!.textContent).toContain(one) })
const cards = () => [...part()!.querySelectorAll('li[aria-labelledby]')]
async function open(rights: Right[] = ['edit-products']) {
  history.replaceState(null, '', '/catalog/products')
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await push('Made-up A')
  await until(() => find('[role=dialog]'))
}
const look = async () => { await open(); await push('ดูฉลากจากฐานกลาง') }

test('LBL-03/S10 nothing is asked before somebody opens it, and then a label is there word for word', async () => {
  await open()
  await until(() => expect(part()).toBeTruthy())
  expect(labelsAsked()).toBe(0)
  answer!.labels.push(other({}))
  await push('ดูฉลากจากฐานกลาง')
  await says('2 ฉบับ โปรแกรมไม่เลือกให้')
  const [first, second] = cards()
  for (const said of ['ฉลากสมมติ ก 1 สมมติ', 'ยังไม่ตรวจ', 'สำหรับเด็ก · อายุตั้งแต่ 2 ปี และต่ำกว่า 6 ปี 6 เดือน', 'ขนาด: ครั้งละ ½ หน่วยสมมติ', 'วิธีสมมติ  1\nวิธีสมมติ 2', 'ประกาศสมมติ', 'เลขเนื้อหา LBL-MADE-UP-1 · ข้อมูลกลางรุ่น 9']) expect(first!.textContent).toContain(said)
  expect(first!.textContent).not.toContain('ใส่เอง')
  expect(second!.textContent).toContain('ไม่ได้แยกผู้ใหญ่กับเด็ก · ต้นฉบับไม่บอกอายุ')
  expect(part()!.textContent).not.toContain('ปลอดภัย')
})

test.each(['document', 'prescriber', 'registered_label'] as const)('LBL-03/S11 no line has the dose, and it comes from %s', async (doseSource) => {
  answer!.labels = [other({ doseSource, hasDose: false, lines: [], hasUnsourced: true, note: 'หมายเหตุสมมติ', notice: null })]
  await look()
  await says('บรรทัดที่พิมพ์ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'อ่านข้อความเต็ม', 'คำเตือน: ต้นฉบับไม่บอก', 'มีข้อความที่ไม่มีเอกสารอ้างอิง', 'หมายเหตุสมมติ')
  expect(part()!.textContent).not.toContain('ประกาศที่ให้มีคำเตือน')
})

test('LBL-03/S37 the labels of the shop are counted apart, and one without a dose does not send anybody to a text that is not there', async () => {
  answer!.labels = [ofShop(1), ofShop(2), label]
  await look()
  await says('ฉลากของร้าน 2 ฉบับ · ตรงตัวยา รูปแบบ ทางที่ใช้ และความแรง 1 ฉบับ โปรแกรมไม่เลือกให้')
  for (const each of cards().slice(0, 2)) {
    expect(each.textContent).toContain('คนจ่ายต้องใส่เองร้านเขียนฉลากนี้ไว้โดยไม่มีบรรทัดขนาด')
    expect(each.textContent).not.toContain('อ้างอิง')
  }
})

test('LBL-03/S12 the ones to choose from are apart, with their whole names, and none is recommended', async () => {
  answer = { labels: [label], toChoose: [other({ name: 'ฉลากสมมติ ข 5 สมมติ' }), other({ code: 'LBL-MADE-UP-3', name: 'ฉลากสมมติ ข 10 สมมติ' })], noneBecause: null, ...nothingChosen }
  await look()
  await says('ยังยืนยันความแรงไม่ได้ 2 ฉบับ', 'เทียบกับกล่องแล้วเลือกเอง', 'ไม่ได้แนะนำฉบับใด', 'อาจมีฉบับอื่น')
  expect(cards().map((each) => [each.querySelector('h4')!.textContent, each.textContent!.includes('ยังยืนยันความแรงไม่ได้')])).toEqual([['ฉลากสมมติ ก 1 สมมติ', false], ['ฉลากสมมติ ข 5 สมมติ', true], ['ฉลากสมมติ ข 10 สมมติ', true]])
})

const mayFill: NoLabel[] = ['not_drug', 'no_ingredient', 'ingredients_unknown', 'form_unknown', 'strength_unknown', 'strength_not_compared', 'other_strength']
test.each(Object.values(NoLabel))('LBL-03/S12 why none fits: %s', async (noneBecause) => {
  answer = { labels: [], toChoose: [], noneBecause, ...nothingChosen }
  await look()
  const said = await until(() => { const one = part()!.querySelector('[role=status].border-dashed'); expect(one).toBeTruthy(); return one!.textContent! })
  expect(said.includes('แก้ข้อมูลสินค้า')).toBe(mayFill.includes(noneBecause))
  expect(said.includes('ไม่มีฉลาก')).toBe(['not_drug', 'other_strength', 'no_label'].includes(noneBecause)) // the others do not know that
  if (noneBecause === 'strength_not_compared') expect(said).toContain('เทียบความแรงไม่ได้')
  if (noneBecause === 'other_strength') expect(said).toContain('ความแรงอื่น')
})

test('LBL-03/S13 only https can be opened, in a tab of its own, and nothing is loaded from there', async () => {
  answer!.labels.push(other({}))
  await look()
  await says('สมมติ http', 'สมมติ script', 'ฉลากนี้ไม่มีแหล่งอ้างอิง')
  expect([...part()!.querySelectorAll('a')].map((each) => [each.getAttribute('href'), each.target, each.rel])).toEqual([['https://made-up.test/a', '_blank', 'noreferrer']])
  expect(part()!.querySelector('img, iframe, link, script')).toBeNull()
  expect(asked.filter((path) => !path.startsWith('/api/'))).toEqual([])
})

test('LBL-03/S14 without an answer nobody says that there is no label, and it can be tried again', async () => {
  const there = answer
  answer = undefined
  await look()
  await says('ยังไม่รู้ว่ายานี้มีฉลากหรือไม่')
  expect(part()!.textContent).not.toContain('ไม่มีฉลาก')
  answer = there
  await push('ลองใหม่')
  await says('ฉลากสมมติ ก')
})

test('LBL-03/S15 after a change of the product the labels are asked for again, and those of before are gone', async () => {
  await look()
  await says('ฉลากสมมติ ก')
  version = 2
  answer = undefined
  await push('โหลดค่าตอนนี้') // of the units, which loads the product too
  await until(() => expect(labelsAsked()).toBe(2))
  await says('ยังไม่รู้ว่ายานี้มีฉลากหรือไม่')
  expect(cards()).toEqual([])
})

test('LBL-03/S15 while nobody knows how the product is now, no label of before is there', async () => {
  await look()
  await says('ฉลากสมมติ ก')
  version = 2
  isProductBusy = true
  const waiting: (() => void)[] = []
  wait = new Promise((done) => { waiting.push(done) })
  await push('โหลดค่าตอนนี้')
  await says('ยังไม่รู้ว่าฉลากใดตรงกับสินค้านี้') // still loading
  expect(cards()).toEqual([])
  waiting[0]!()
  await until(() => expect(find('[role=dialog]').textContent).toContain('ที่เห็นด้านบนอาจเป็นค่าเก่า')) // and it did not come
  await says('ยังไม่รู้ว่าฉลากใดตรงกับสินค้านี้')
  expect([cards(), labelsAsked()]).toEqual([[], 1])
  isProductBusy = false
  await push('โหลดค่าตอนนี้')
  await says('ฉลากสมมติ ก')
  expect(labelsAsked()).toBe(2)
})

test('LBL-03/S15 without the right to edit products the part is not there', async () => {
  await open(['classify-drugs'])
  expect(part()).toBeUndefined()
  expect(button('ดูฉลากจากฐานกลาง')).toBeUndefined()
})
