// @vitest-environment happy-dom
import { nothingAsked, topics as questions, type Answers, type SaleFacts } from '@pharmaflow/rules'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { approversOf } from '@/local/approve'
import { toSend } from '@/local/approval'
import { setAnswer, type Around, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { approveMadeUp, cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, find, mount, pass } from '@/ui/testing'
import { coverageWords, lacksWords } from './gate-coverage'
import { coverageIn, itemsOf, withoutCoverage, type Item } from './gate-items'
import { GatePanel } from './gate-panel'

// How much could be checked, at the panel. Every drug and warning here is made up. 1 helps, 3 is the pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

/** 5 is known, a document speaks of more for 6, of 7 nobody knows what is in it, and 8 is a supplement like 6. */
const ids = [5, 6, 7, 8]
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: false })
const topics = [['pregnancy', 'ภาวะสมมติ ก', 'state'], ['kidney', 'โรคสมมติ ค', 'disease'], ['child', 'วัยสมมติ', 'age']].map(([code, nameTh, kind]) => ({ code: code!, nameTh: nameTh!, kind: kind! }))
function shop(more: Partial<SaleFacts> = {}): Around {
  const its = shopWith({
    person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }], lots: [1, ...ids].map((id) => lot(id, id)),
    goods: ids.map((id) => thing(id, { kind: id === 8 ? 'supplement' : 'drug', legalClass: id === 8 ? null : 'general', hasIngredient: id === 7 ? null : true })), codes: { ingredients: new Set([5, 6, 8, 66]), groups: new Set(), conditions: new Set(['kidney']) },
  })
  return { ...its, drugs: {
    ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), patientTopics: topics, interactions: { between: () => [], gapsOf: (id) => ({ hasSources: true, notCovered: id === 6 || id === 8 ? ['เรื่องสมมติ ก', 'เรื่องสมมติ ข'] : [] }) },
    inProduct: (id) => ({ known: id === 7 ? 'unknown' : ids.includes(id) ? 'complete' : 'none', ingredients: ids.includes(id) && id !== 7 ? [ingredient(id)] : [], isConfirmed: id !== 5, area: 'systemic' }),
    ofPatientTopic: (code, id) => ({ gaps: id === 6 || id === 8 ? [{ why: 'not_covered' }] : [], warnings: id === 5 && code === 'kidney' ? [{ ingredientId: 5, warning: { code: 'W1', severity: 'avoid', messageTh: 'ผลสมมติ', adviceTh: 'แนะนำสมมติ', isChecked: true, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false } }] : [] }),
  }, ...more }
}
const none = { ...Object.fromEntries(questions.map((topic) => [topic, { is: 'none' }])), age: { is: 'yes', years: 30, months: null } } as Answers
const billOf = (its: Around, answers: Partial<Answers>, ...of: number[]) => questions.reduce((now, topic) => setAnswer(now, its, topic, ({ ...none, ...answers })[topic]).cart, cartOf(its, of.map((id) => [id, 1])))
const wordsFor = (its: Around, answers: Partial<Answers>, ...of: number[]) => { const coverage = coverageIn(checkCart(billOf(its, answers, ...of), its)); return coverage && coverageWords(coverage) }

const panel = () => find('[role=dialog]').textContent
const folds = () => [...document.querySelectorAll<HTMLDetailsElement>('[role=dialog] details')]
const fold = () => folds().find((each) => each.querySelector('summary')!.textContent.includes('จาก'))
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))
async function open(cart: Cart, its: Around, more: Partial<ComponentProps<typeof GatePanel>> = {}) {
  const result = checkCart(cart, its)
  const close = await mount(<GatePanel person={1} result={result} approvers={approversOf(cart, its, result)} checkPin={async () => ({ proof: null })} onPay={() => {}} productName={productName} staffName={staffName} onAccept={() => null} onClose={() => {}} {...more} />)
  await pass(750)
  return { result, close: () => close(null) }
}
const nothing = 'ไม่พบคำเตือนจากข้อมูลที่มี'
const kidney = { conditions: { is: 'yes', these: [{ code: 'kidney' }] } } as const

test('SAF-04/S7 SAF-04/S8 the line counts each group and says a warning before what is missing, and that there is none after it', () => {
  const its = shop()
  expect(wordsFor(its, {}, 5)).toBe(`ตรวจได้ครบ 1 จาก 1 ยา · ${nothing}`)
  expect(wordsFor(its, {}, 5, 6, 7, 8, 1)).toBe(`ตรวจได้ครบ 1 · ตรวจได้บางเรื่อง 1 · ตรวจไม่ได้ 1 จาก 3 ยา · ${nothing}`)
  expect(wordsFor(its, nothingAsked, 6)).toBe(`ตรวจได้บางเรื่อง 1 จาก 1 ยา · ควรถาม 7 เรื่อง · ${nothing}`)
  expect(wordsFor(its, { medicines: { is: 'unknown' }, g6pd: { is: 'not_asked' } }, 5)).toBe(`ตรวจได้ครบ 1 จาก 1 ยา · ควรถาม 1 เรื่อง · ไม่ทราบคำตอบ 1 เรื่อง · ${nothing}`)
  expect(wordsFor(its, kidney, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา · พบคำเตือน')
  expect(wordsFor(its, { ...kidney, age: { is: 'not_asked' } }, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา · พบคำเตือน · ควรถาม 1 เรื่อง')
  expect(wordsFor(its, {}, 7)).toBe('ตรวจไม่ได้ 1 จาก 1 ยา')
  expect(wordsFor(shop({ drugs: null, codes: null }), {}, 5, 6)).toBe('ตรวจไม่ได้ 2 จาก 2 ยา')
  expect(wordsFor(its, {}, 8, 1)).toBeNull()
})
test('SAF-04/S8 a drug that nobody can check is never told as one without a warning', async () => {
  const its = shop({ drugs: null, codes: null })
  const result = checkCart(billOf(its, {}, 5), its)
  // As it is once every gate has its rules: nothing else is left to tell.
  const built = { ...result, checked: { ...result.checked, findings: result.checked.findings.filter((f) => f.because === 'no_drug_data') }, stops: [], mayPay: true }
  await open(result.cart, its, { result: built })
  expect([panel().includes('ตรวจไม่ได้ 1 จาก 1 ยา'), panel().includes('เครื่องนี้ไม่มีข้อมูลตัวยา'), panel().includes('ไม่พบคำเตือน')]).toEqual([true, true, false])
})
test('SAF-04/S9 behind the line is each subject and each drug, with why, and what to ask first', async () => {
  const its = shop()
  const { close } = await open(billOf(its, { conditions: { is: 'not_asked' }, medicines: { is: 'unknown' } }, 5, 6, 7), its, { isForCoverage: true })
  const all = fold()!.textContent
  expect([fold()!.open, folds()[0]]).toEqual([true, fold()])
  for (const words of ['ควรถาม: โรคหรือภาวะ เพราะยาในบิลมีคำเตือนเรื่องนี้', 'แพ้ยา: ตรวจได้บางส่วน', 'ยังไม่ได้ถาม: โรคหรือภาวะ', 'ไม่ทราบหรือไม่ตอบ: ยาที่กินอยู่', 'ข้อมูลยาตีกันยังไม่ครบทุกคู่ · 2 ข้อ', 'เอกสารบอกว่า: เรื่องสมมติ ข', 'เอกสารพูดถึงตัวยา แต่ข้อมูลในโปรแกรมยังไม่ครบ: สินค้าสมมติ 6',
    'สินค้าสมมติ 5: ตรวจได้ครบตัวยาของสินค้านี้ยังไม่ตรวจ', 'สินค้าสมมติ 6: ตรวจได้บางเรื่องข้อมูลไม่ครบเรื่อง ยาตีกัน · คำเตือนตามคนใช้ยา', 'สินค้าสมมติ 7: ตรวจไม่ได้ไม่ทราบตัวยาของสินค้านี้']) expect(all).toContain(words)
  await close()
  await open(billOf(its, {}, 5), its)
  expect([fold()!.open, fold(), fold()!.textContent.match(/: ตรวจแล้ว/g)]).toEqual([false, folds().at(-1), Array(4).fill(': ตรวจแล้ว')])
})
test('SAF-04/S10 SAF-04/S11 what could not be checked of a drug is told once, and what stops the bill or has to be seen stays in the list', async () => {
  const its = shop()
  const { result } = await open(billOf(its, { ...kidney, breastfeeding: { is: 'not_asked' } }, 5, 6, 7, 8), its)
  const [before, after] = [result, withoutCoverage(result)].map((each) => itemsOf(each, { productName, staffName }))
  const isFirm = ({ finding }: Item) => finding && (finding.outcome !== 'unknown' || finding.by !== null)
  expect(after!.filter(isFirm)).toEqual(before!.filter(isFirm))
  expect([before!.length - after!.length, after!.some(({ title }) => title.includes('ยาที่ข้อมูลยาให้เลี่ยง'))]).toEqual([4, true])
  for (const words of ['ไม่ทราบตัวยาของสินค้านี้', 'ข้อมูลยาตีกันยังไม่ครบทุกคู่', 'ซักประวัติยังไม่ครบ', 'เอกสารพูดถึงตัวยา']) expect([panel().split(words).length, fold()!.textContent.includes(words)], words).toEqual([2, true])
  // It asks for no press, whether there is something to pay or not.
  expect([...fold()!.querySelectorAll('button')]).toEqual([])
  // Of a supplement alone all is in the list, as before.
  const alone = checkCart(billOf(its, nothingAsked, 8, 1), its)
  expect(withoutCoverage(alone)).toEqual(alone)
})
test('SAF-04/S12 whoever confirms with a PIN is told how much could not be checked', async () => {
  const its = shop()
  const cart = billOf(its, { allergies: { is: 'yes', these: [{ ingredientId: 5 }] }, g6pd: { is: 'not_asked' } }, 5, 6)
  const { result } = await open(cart, its)
  await click(button('ใส่ PIN ของ')!)
  for (const words of lacksWords(coverageIn(result)!)) expect(panel()).toContain(words)
  expect(lacksWords(coverageIn(result)!)).toEqual(['ตรวจได้ครบ 1 · ตรวจได้บางเรื่อง 1 จาก 2 ยา', 'แพ้ยา: ตรวจได้บางส่วน', 'ยาตีกัน: ตรวจได้บางส่วน', 'คำเตือนตามคนใช้ยา: ตรวจได้บางส่วน'])
  // SAF-04/S13: nothing of it goes with the approval.
  const { approval } = approveMadeUp(cart, its, 3, result, [], 'เหตุผลสมมติ')
  expect(JSON.stringify(toSend([approval!], result.checked.seal))).not.toMatch(/ตรวจได้|lacks|isWarned|subjects/)
})
test('SAF-04/S13 nothing says that it is safe, and nothing tells an answer', async () => {
  const its = shop()
  await open(billOf(its, { ...kidney, pregnancy: { is: 'yes' }, age: { is: 'yes', years: 71, months: null }, medicines: { is: 'yes', these: [{ ingredientId: 66 }] } }, 5, 6, 7), its, { isForCoverage: true })
  expect(document.documentElement.outerHTML).not.toMatch(/ปลอดภัย|โรคสมมติ|ภาวะสมมติ|วัยสมมติ|ผลสมมติ|71|Madeup 66|ตั้งครรภ์/)
  expect(fold()!.textContent).toContain('พบคำเตือน')
})
