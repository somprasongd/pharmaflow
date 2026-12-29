// @vitest-environment happy-dom
import { nothingAsked, topics as questions, type Answers, type SaleFacts } from '@pharmaflow/rules'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { approversOf } from '@/local/approve'
import { toSend } from '@/local/approval'
import { setAnswer, type Around, type Cart } from '@/local/cart'
import { checkCart, type CheckedCart } from '@/local/cart-check'
import { approveMadeUp, cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, find, mount, pass } from '@/ui/testing'
import { coverageWords, lacksWords } from './gate-coverage'
import { coverageIn, itemsOf, withoutCoverage, type Item } from './gate-items'
import { GatePanel } from './gate-panel'
import { reasons } from './gate-words'

// How much could be checked, at the panel. Every drug and warning here is made up. 1 helps, 3 is the pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

/** 5 is known, a document speaks of more for 6, of 7 and of the herbal 9 nobody knows what is in it, and 8 is a supplement like 6. */
const ids = [5, 6, 7, 8, 9]
const isUnknown = (id: number) => id === 7 || id === 9
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: false })
const topics = [['pregnancy', 'ภาวะสมมติ ก', 'state'], ['kidney', 'โรคสมมติ ค', 'disease'], ['child', 'วัยสมมติ', 'age']].map(([code, nameTh, kind]) => ({ code: code!, nameTh: nameTh!, kind: kind! }))
function shop(more: Partial<SaleFacts> = {}): Around {
  const its = shopWith({
    person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }], lots: [1, ...ids].map((id) => lot(id, id)),
    goods: ids.map((id) => thing(id, { kind: id === 8 ? 'supplement' : id === 9 ? 'herbal' : 'drug', legalClass: id > 7 ? null : 'general', hasIngredient: isUnknown(id) ? null : true })), codes: { ingredients: new Set([5, 6, 8, 66]), groups: new Set(), conditions: new Set(['kidney']) },
  })
  return { ...its, drugs: {
    ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), patientTopics: topics, interactions: { between: () => [], gapsOf: (id) => ({ hasSources: true, notCovered: id === 6 || id === 8 ? ['เรื่องสมมติ ก', 'เรื่องสมมติ ข'] : [] }) },
    inProduct: (id) => ({ known: isUnknown(id) ? 'unknown' : ids.includes(id) ? 'complete' : 'none', ingredients: ids.includes(id) && !isUnknown(id) ? [ingredient(id)] : [], isConfirmed: id !== 5, area: 'systemic' }),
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

test('SAF-04/S7 SAF-04/S8 the line counts each group and says a warning before what is missing, and that there is none only when nothing of that is', () => {
  const its = shop()
  expect(wordsFor(its, {}, 5)).toBe(`ตรวจได้ครบ 1 จาก 1 ยา · ${nothing}`)
  expect(wordsFor(its, {}, 5, 6)).toBe(`ตรวจได้ครบ 1 · ตรวจได้บางเรื่อง 1 จาก 2 ยา · เทียบไม่ได้ 2 ข้อ`)
  expect(wordsFor(its, {}, 5, 6, 7, 8, 1)).toBe(`ตรวจได้บางเรื่อง 2 · ตรวจไม่ได้ 1 จาก 3 ยา · เทียบไม่ได้ 2 ข้อ`)
  expect(wordsFor(its, nothingAsked, 6)).toBe(`ตรวจได้บางเรื่อง 1 จาก 1 ยา · ยังไม่ได้ตรวจ 4 เรื่อง · ควรถาม 7 ข้อ`)
  // Whoever said it in words is told no less than somebody whom nobody asked, and the line does not say what it is about.
  expect(wordsFor(its, { conditions: { is: 'yes', these: [{ text: 'โรคในคำพูด' }] } }, 5)).toBe('ตรวจได้บางเรื่อง 1 จาก 1 ยา · เทียบไม่ได้ 1 ข้อ')
  expect(wordsFor(its, { medicines: { is: 'unknown' }, g6pd: { is: 'not_asked' } }, 5)).toBe(`ตรวจได้ครบ 1 จาก 1 ยา · ยังไม่ได้ตรวจ 2 เรื่อง · ควรถาม 1 ข้อ · ไม่ทราบคำตอบ 1 ข้อ`)
  // The data have a warning about it, and somebody has to ask first.
  expect(wordsFor(its, { conditions: { is: 'not_asked' } }, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา · ควรถาม 1 ข้อ')
  expect(wordsFor(its, { pregnancy: { is: 'not_asked' } }, 5)).toBe(`ตรวจได้ครบ 1 จาก 1 ยา · ควรถาม 1 ข้อ · ${nothing}`)
  // Another gate has a warning of the bill: there is no such lot.
  expect(wordsFor(shop({ lots: [] }), {}, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา')
  expect(wordsFor(its, kidney, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา · พบคำเตือน')
  expect(wordsFor(its, { ...kidney, age: { is: 'not_asked' } }, 5)).toBe('ตรวจได้ครบ 1 จาก 1 ยา · พบคำเตือน · ควรถาม 1 ข้อ')
  expect(wordsFor(its, {}, 7)).toBe('ตรวจไม่ได้ 1 จาก 1 ยา · ยังไม่ได้ตรวจ 4 เรื่อง')
  expect(wordsFor(shop({ drugs: null, codes: null }), {}, 5, 6)).toBe('ตรวจไม่ได้ 2 จาก 2 ยา · ยังไม่ได้ตรวจ 4 เรื่อง')
  expect(wordsFor(its, {}, 8, 1)).toBeNull()
})
test('POS-07/S26 POS-07/S34 of a drug for somebody who takes warfarin not all is checked, and behind the line is why', async () => {
  const taken = { medicines: { is: 'yes', these: [{ ingredientId: 66 }] } } as const
  const its = shop()
  const around = { ...its, drugs: { ...its.drugs!, ingredient: (id: number) => ({ ...ingredient(id), ...(id === 66 && { nameEn: 'Warfarin' }) }) } }
  expect([wordsFor(around, taken, 5), wordsFor(its, taken, 5)]).toEqual(['ตรวจได้บางเรื่อง 1 จาก 1 ยา', `ตรวจได้ครบ 1 จาก 1 ยา · ${nothing}`])
  await open(billOf(around, taken, 5), around)
  expect(fold()!.textContent).toContain('หรือเภสัชกรต้องดูเอง จึงยังไม่นับว่าตรวจครบ')
})
test('SAF-04/S8 a drug that nobody can check is never told as one without a warning', async () => {
  const its = shop({ drugs: null, codes: null })
  const { result } = await open(billOf(its, {}, 5), its)
  expect([result.mayPay, result.checked.findings.map((f) => f.because)]).toEqual([true, ['no_drug_data']])
  expect(fold()!.open).toBe(true) // nothing else is in the panel (S11)
  expect([panel().includes('ตรวจไม่ได้ 1 จาก 1 ยา'), panel().includes('เครื่องนี้ไม่มีข้อมูลตัวยา'), panel().includes('ไม่พบคำเตือน')]).toEqual([true, true, false])
})
test('SAF-04/S9 behind the line is each subject and each drug, with why, and what to ask first', async () => {
  const its = shop()
  const { close } = await open(billOf(its, { conditions: { is: 'not_asked' }, medicines: { is: 'unknown' } }, 5, 6, 7), its, { isForCoverage: true })
  const all = fold()!.textContent
  expect([fold()!.open, folds()[0]]).toEqual([true, fold()])
  for (const words of ['ควรถาม: โรคหรือภาวะ เพราะยาในบิลมีคำเตือนเรื่องนี้', 'แพ้ยา: ตรวจได้บางส่วน', 'ยังไม่ได้ถาม: โรคหรือภาวะ', 'ไม่ทราบหรือไม่ตอบ: ยาที่กินอยู่', 'ข้อมูลยาตีกันยังไม่ครบทุกคู่ · 2 ข้อ', 'เอกสารบอกว่า: เรื่องสมมติ ข', 'เอกสารพูดถึงตัวยา แต่ข้อมูลในโปรแกรมยังไม่ครบ: สินค้าสมมติ 6',
    'สินค้าสมมติ 5: ตรวจได้บางเรื่องข้อมูลไม่ครบเรื่อง ยาซ้ำ · ยาตีกันตัวยาของสินค้านี้ยังไม่ตรวจ', 'สินค้าสมมติ 6: ตรวจได้บางเรื่องข้อมูลไม่ครบเรื่อง ยาซ้ำ · ยาตีกัน · คำเตือนตามคนใช้ยา', 'สินค้าสมมติ 7: ตรวจไม่ได้ไม่ทราบตัวยาของสินค้านี้']) expect(all).toContain(words)
  await close()
  // Folded under what stops the bill, and open when there is nothing else to read.
  for (const isOnCredit of [true, false]) {
    const now = shop({ isOnCredit })
    const page = await open(billOf(now, {}, 5), now)
    expect([fold()!.open, fold(), fold()!.textContent.match(/: ตรวจแล้ว/g)]).toEqual([!isOnCredit, folds().at(-1), Array(4).fill(': ตรวจแล้ว')])
    await page.close()
  }
})
const isFirm = ({ finding }: Item) => finding && (finding.outcome !== 'unknown' || finding.by !== null)
test('SAF-04/S10 SAF-04/S11 what could not be checked of a drug is told once, and what stops the bill or has to be seen stays in the list', async () => {
  const its = shop()
  const { result } = await open(billOf(its, { ...kidney, breastfeeding: { is: 'not_asked' } }, 5, 6, 7, 8), its)
  const [before, after] = [result, withoutCoverage(result)].map((each) => itemsOf(each, { productName, staffName }))
  expect(after!.filter(isFirm)).toEqual(before!.filter(isFirm))
  expect([before!.length - after!.length, after!.some(({ title }) => title.includes('ยาที่ข้อมูลยาให้เลี่ยง'))]).toEqual([4, true])
  for (const words of ['ไม่ทราบตัวยาของสินค้านี้', 'ข้อมูลยาตีกันยังไม่ครบทุกคู่', 'ซักประวัติยังไม่ครบ', 'เอกสารพูดถึงตัวยา']) expect([panel().split(words).length, fold()!.textContent.includes(words)], words).toEqual([2, true])
  // It asks for no press, whether there is something to pay or not.
  expect([...fold()!.querySelectorAll('button')]).toEqual([])
  // Of a supplement alone all is in the list, as before.
  const alone = checkCart(billOf(its, nothingAsked, 8, 1), its)
  expect(withoutCoverage(alone)).toEqual(alone)
})
/** Each thing that the gates could not check, and every product of it, as the gates themselves say it. A place is one part of the list, or one of the summary. */
function expectAllShown({ checked: { findings }, bill }: CheckedCart) {
  const places = [...document.querySelectorAll('[role=dialog] section > div, [role=dialog] section p, [role=dialog] details')].map((each) => each.textContent)
  const its = findings.filter((f) => f.outcome === 'unknown' && f.gate !== null && f.gate >= 6 && f.gate <= 8 && !f.ask && !f.gaps)
  for (const f of its) for (const i of f.lines) {
    const words = [reasons[f.because]![0], productName(bill.lines[i]!.productId), ...(f.notCovered ?? [])]
    expect(places.some((place) => words.every((each) => place.includes(each))), words.join()).toBe(true)
  }
  return new Set(its.map((f) => f.because))
}
test('SAF-04/S10 whatever the gates could not check is on the screen with its reason and every product, also one that is no drug', async () => {
  const its = shop({ codes: { ingredients: new Set([5, 6, 8, 66]), groups: new Set(['madeup_group']), conditions: new Set(['kidney']) } })
  its.drugs = { ...its.drugs!, ofTopic: (_, id) => ({ warnings: [], gaps: id === 6 || id === 8 ? [{ why: 'no_warnings' }, { why: 'area_unknown' }] : [] }), ingredient: (id) => ({ ...ingredient(id), isGroup: id === 6 }), inProduct: (id) => ({ ...shop().drugs!.inProduct(id), ingredients: id === 6 || id === 8 ? [{ ...ingredient(6), isGroup: true }] : id === 5 ? [ingredient(5)] : [] }) }
  const answers = { allergies: { is: 'yes', these: [{ group: 'madeup_group' }, { ingredientId: 66 }] } } as const
  const { result, close } = await open(billOf(its, answers, 5, 6, 7, 8, 9), its)
  expect(expectAllShown(result)).toEqual(new Set(['ingredients_unknown', 'cross_allergy_unknown', 'allergy_no_warnings', 'allergy_area_unknown', 'same_group', 'interaction_not_covered', 'patient_not_covered']))
  // The name alone is in other places too, as nobody may sell a herbal yet.
  expect(fold()!.textContent).toContain(`สินค้าอื่นที่ตรวจไม่ได้หรือตรวจได้ไม่ครบ${productName(9)}ไม่ทราบตัวยาของสินค้านี้`)
  await close()
  const without = shop({ drugs: null, codes: null })
  await open(billOf(without, {}, 5, 8, 9), without)
  for (const id of [8, 9]) expect(fold()!.textContent.split('สินค้าอื่นที่ตรวจไม่ได้')[1]).toContain(`${productName(id)}${reasons.no_drug_data![0]}`)
})
test('SAF-04/S2 SAF-04/S12 a drug beside a herbal of which nobody knows the contents is not all checked, and the PIN box says of what', () => {
  const its = shop()
  const coverage = coverageIn(checkCart(billOf(its, {}, 5, 9), its))!
  expect(lacksWords(coverage)).toEqual(['ตรวจได้บางเรื่อง 1 จาก 1 ยา', 'ยาซ้ำ: ตรวจได้บางส่วน', 'ยาตีกัน: ตรวจได้บางส่วน'])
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
