// @vitest-environment happy-dom
import { nothingAsked, topics as questions, type Answers, type PatientWarning } from '@pharmaflow/rules'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { toSend } from '@/local/approval'
import { approversOf } from '@/local/approve'
import { removeLine, setAnswer, type Around, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { codesOf, lookIn } from '@/local/drug-data'
import { drugSet, patientTopics } from '@/local/drug-sample'
import { newIn, nothingNoted, withNoted } from '@/local/noted'
import { approveMadeUp as approveAs, cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, mount, pass } from '@/ui/testing'
import { GatePanel } from './gate-panel'
import { reasons } from './gate-words'

// Warnings about who takes the drug, at the panel. Every drug, warning and piece of advice here is made up. 1 helps, 2 owns the shop, 3 is the pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const topics = [['pregnancy', 'ภาวะสมมติ ก', 'state'], ['g6pd', 'ภาวะสมมติ ข', 'state'], ['child', 'วัยสมมติ', 'age'], ['kidney', 'โรคสมมติ ค', 'disease']].map(([code, nameTh, kind]) => ({ code: code!, nameTh: nameTh!, kind: kind! }))
interface Rule extends Partial<PatientWarning> { topic: string; on: number[] }
/** 5 and 55 have ingredient 5 and 55, 6 has 6, and 8 is a supplement with 8. */
const ids = [5, 55, 6, 8]
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: false })
function shop(rules: Rule[], gaps: Record<string, string[]> = {}): Around {
  const its = shopWith({
    person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }], goods: ids.map((id) => thing(id, { kind: id === 8 ? 'supplement' : 'drug', legalClass: id === 8 ? null : 'general', hasIngredient: true })),
    lots: [1, ...ids].map((id) => lot(id, id)), codes: { ingredients: new Set(ids), groups: new Set(), conditions: new Set(['kidney']) },
  })
  return { ...its, drugs: {
    ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), inProduct: (id) => ({ known: ids.includes(id) ? 'complete' : 'none', ingredients: ids.includes(id) ? [ingredient(id)] : [], isConfirmed: true }), patientTopics: topics,
    ofPatientTopic: (code, id) => ({ gaps: (gaps[code] ?? []).map((why) => ({ why })), warnings: rules.flatMap(({ topic, on, ...more }, n) => (topic === code && on.includes(id) ? [{ ingredientId: id, warning: { code: `W${n}`, severity: 'avoid', messageTh: `ผลสมมติ ${n}`, adviceTh: `แนะนำสมมติ ${n}`, isChecked: true, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false, ...more } }] : [])) }),
  } }
}
const none = { ...Object.fromEntries(questions.map((topic) => [topic, { is: 'none' }])), age: { is: 'yes', years: 30, months: null } } as Answers
const yes = { is: 'yes' } as const
const told = (cart: Cart, its: Around, answers: Partial<Answers>) => questions.reduce((now, topic) => setAnswer(now, its, topic, ({ ...none, ...answers })[topic]).cart, cart)
const billOf = (its: Around, answers: Partial<Answers>, ...of: number[]) => told(cartOf(its, of.map((id) => [id, 1])), its, answers)
const without = (cart: Cart, its: Around, productId: number) => removeLine(cart, its, cart.lines.find((l) => l.productId === productId)!.key).cart

type Props = ComponentProps<typeof GatePanel>
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
async function open(cart: Cart, its: Around) {
  const onPay = vi.fn()
  const page = (now: Cart, more: Partial<Props> = {}) => {
    const result = checkCart(now, its)
    return <GatePanel person={1} result={result} approvers={approversOf(now, its, result)} checkPin={async () => ({ proof: null })} onPay={onPay} productName={productName} staffName={staffName} onAccept={() => null} onClose={() => {}} {...more} />
  }
  const show = await mount(page(cart))
  await pass(750)
  return { onPay, show: async (now: Cart) => { await show(page(now)); await pass(750) }, close: () => show(null) }
}
/** Three of them: pregnancy in a trimester, an age, and a disease. */
const rules: Rule[] = [{ topic: 'pregnancy', on: [5, 8], severity: 'stop', trimesters: [3] }, { topic: 'child', on: [5, 8], maxAgeMonths: 400 }, { topic: 'kidney', on: [5, 8], severity: 'caution' }]
const all = { pregnancy: yes, conditions: { is: 'yes', these: [{ code: 'kidney' }] } } as const
const secret = [...topics.filter(({ code }) => code !== 'g6pd').map((t) => t.nameTh), 'ผลสมมติ 0', 'ผลสมมติ 1', 'ผลสมมติ 2', 'แนะนำสมมติ', 'ต่ำกว่า 400 เดือน', 'ไตรมาสที่: 3']
const shown = () => secret.filter((words) => document.documentElement.outerHTML.includes(words))
const buttons = () => [...document.querySelectorAll('button')].filter((each) => each.textContent === 'ดูว่าเป็นเรื่องใด')

test('SAF-05/S10 SAF-05/S13 what somebody answered is nowhere on the page before somebody asks for it, and closes with anything new', async () => {
  const its = shop(rules)
  const cart = billOf(its, all, 1, 8)
  const { show, onPay } = await open(cart, its)
  expect([panel().includes('ตัวยา: Madeup 8'), buttons().length, shown()]).toEqual([true, 3, []])
  expect(document.documentElement.outerHTML).not.toMatch(/ตั้งครรภ์|ไตรมาส|อายุ|โรค|ปลอดภัย/)
  for (const each of buttons()) await click(each)
  expect([shown(), button('ซ่อนเรื่องนี้')!.getAttribute('aria-expanded')]).toEqual([secret, 'true'])
  await show(told(cart, its, { ...all, breastfeeding: yes }))
  expect(shown()).toEqual([])
  // Nobody has to ask to go on.
  await show(cart)
  await click(button('รับทราบและรับเงิน')!)
  expect(onPay).toHaveBeenCalledOnce()
})
/** The title, and that nobody checked it. */
const says = (title: string) => [title, 'ข้อมูลที่ใช้ตรวจข้อนี้ยังไม่ตรวจ ให้ตรวจสอบก่อน'].map((words) => panel().includes(words))
test('SAF-05/S13 each that nobody checked says so on the panel and on the page for the PIN, and one that was checked does not', async () => {
  const titles = { stop: 'ยังไม่ตรวจ: ยาที่ข้อมูลยาห้ามใช้', avoid: 'ยาที่ข้อมูลยาให้เลี่ยง', caution: 'ยาที่ข้อมูลยาให้ระวัง' }
  for (const [severity, title] of Object.entries(titles)) for (const isChecked of [false, true]) {
    const its = shop([{ topic: 'g6pd', on: [8], severity, isChecked }])
    const { close } = await open(billOf(its, { g6pd: yes }, 8), its)
    expect(says(title), `${severity} ${isChecked}`).toEqual([severity !== 'stop' || !isChecked, !isChecked])
    await close()
  }
  // Something else stops this one, and the PIN is for that.
  const its = shop([{ topic: 'pregnancy', on: [5], severity: 'stop' }, { topic: 'g6pd', on: [5], severity: 'stop', isChecked: false }])
  await open(billOf(its, { pregnancy: yes, g6pd: yes }, 5), its)
  await click(button('ใส่ PIN ของ เภสัชกรสมมติ')!)
  await pass(750)
  expect(says(titles.stop)).toEqual([true, true])
})
test('SAF-05/S2 a bill without a drug says to ask a pharmacist, and not to have one approve where nobody can', async () => {
  const its = shop([{ topic: 'g6pd', on: [5, 8], severity: 'stop' }])
  const { close } = await open(billOf(its, { g6pd: yes }, 8), its)
  expect([panel().includes('ถามเภสัชกรก่อนส่งยา'), panel().includes('ให้เภสัชกรยืนยัน'), button('ใส่ PIN')]).toEqual([true, false, undefined])
  await close()
  await open(billOf(its, { g6pd: yes }, 5), its)
  expect([panel().includes('ให้เภสัชกรยืนยันพร้อมเหตุผล'), !!button('ใส่ PIN')]).toEqual([true, true])
})
test('SAF-05/S10 what is for anybody who may become pregnant says all without a press, and not that it is about this person', async () => {
  const its = shop([{ topic: 'pregnancy', on: [8], isForFertile: true, severity: 'stop' }])
  await open(billOf(its, {}, 8), its)
  expect(['ยาที่มีคำเตือนของผู้ที่อาจตั้งครรภ์', 'ผลสมมติ 0', 'แนะนำสมมติ 0', 'ภาวะสมมติ ก', 'คำตอบของคนใช้ยา'].map((words) => panel().includes(words))).toEqual([true, true, true, false, false])
  expect([button('ดูว่าเป็นเรื่องใด'), !!button('ไปรับเงิน')]).toEqual([undefined, true])
})
test('SAF-05/S11 the page for the PIN says all of it and what to ask, and nothing of it is in what is sent', async () => {
  const its = shop([...rules, { topic: 'g6pd', on: [5] }], { pregnancy: ['other_area'] })
  const cart = billOf(its, { ...all, g6pd: { is: 'unknown' } }, 5)
  await open(cart, its)
  expect(shown()).toEqual([])
  await click(button('ใส่ PIN ของ เภสัชกรสมมติ')!)
  await pass(750)
  for (const words of ['ภาวะสมมติ ก', 'ไตรมาสที่: 3', 'ผลสมมติ 0', 'แนะนำสมมติ 0', 'วัยสมมติ', 'ต่ำกว่า 400 เดือน', 'ผลสมมติ 1', 'ควรถาม: พร่อง G6PD', 'ตรวจคำเตือนเรื่องอายุ โรค หรือภาวะของคนใช้ยาได้ไม่ครบ', reasons.patient_other_area![0], 'เหตุผลที่ให้ขายได้แม้ข้อมูลห้ามใช้ตามคำตอบของคนใช้ยา']) expect(panel(), words).toContain(words)
  expect(panel()).not.toMatch(/คู่ยาห้ามใช้|ปลอดภัย/)
  const now = checkCart(cart, its)
  expect(approveAs(cart, its, 3, now).refused).toBe('no_reason')
  const { approval } = approveAs(cart, its, 3, now, [], 'เหตุผลสมมติ')
  expect(approval!.gates).toEqual([7])
  expect(JSON.stringify(toSend([approval!], now.checked.seal))).not.toMatch(/สมมติ|Madeup|W0|patient|pregnancy|kidney/)
})
test('SAF-05/S6 SAF-05/S12 what to ask is one line, and all that could not be checked is another with every reason', async () => {
  const its = shop([{ topic: 'child', on: [5] }, { topic: 'kidney', on: [6] }], { g6pd: ['no_sources', 'other_area'], pregnancy: ['not_covered'] })
  await open(billOf(its, { age: { is: 'not_asked' }, conditions: { is: 'unknown' }, g6pd: yes, pregnancy: yes }, 5, 6), its)
  expect(panel().split('ควรถาม: อายุ · โรคหรือภาวะ เพราะยาในบิลมีคำเตือนเรื่องนี้')).toHaveLength(2)
  // Behind the line about how much could be checked (SAF-04/S10).
  const [, rest] = panel().split('คำเตือนตามคนใช้ยา: ตรวจได้บางส่วน')
  for (const why of ['patient_no_sources', 'patient_other_area', 'patient_not_covered']) expect(panel().split(reasons[why]![0]), why).toHaveLength(2)
  expect([rest!.includes('สินค้าสมมติ 5 · สินค้าสมมติ 6'), panel().split('คำเตือนตามคนใช้ยา: ')]).toEqual([true, expect.objectContaining({ length: 2 })])
})
test('SAF-05/S9 less of what was noted is not asked again, and anything worse or another answer is', () => {
  const on = [5, 55, 6]
  const [before, answers] = [shop([{ topic: 'g6pd', on }]), { g6pd: yes }]
  const cart = billOf(before, answers, ...on)
  const asks = (was: Cart, now: Cart, after = before) => newIn(checkCart(now, after), withNoted(checkCart(was, before), nothingNoted)).map((f) => f.because)
  expect(asks(cart, cart)).toEqual([])
  for (const id of on) expect(asks(cart, without(cart, before, id)), `${id}`).toEqual([])
  expect(asks(without(cart, before, 6), cart)).toEqual(['patient_avoid'])
  const now = (more: Partial<Rule>) => asks(cart, cart, shop([{ topic: 'g6pd', on, ...more }]))
  expect([now({ messageTh: 'ผลอื่นสมมติ' }), now({ adviceTh: 'แนะนำอื่นสมมติ' }), now({ code: 'OTHER' }), now({ isChecked: false }), now({ severity: 'stop', isChecked: false }), now({ severity: 'caution' })]).toEqual([['patient_avoid'], ['patient_avoid'], ['patient_avoid'], ['patient_avoid'], ['patient_stop_unchecked'], []])
})
const said = (its: Parameters<typeof lookIn>[0], answers: Partial<Answers>) => {
  const around = { ...shopWith({ goods: [thing(1, { kind: 'drug', legalClass: 'general', hasIngredient: true })], lots: [lot(1, 1)] }), codes: codesOf(its), drugs: lookIn(its) }
  return checkCart(told(cartOf(around, [[1, 1]]), around, { ...nothingAsked, ...answers }), around).checked.findings.filter((f) => f.because.startsWith('patient_')).map((f) => [f.because, f.patient?.code].filter(Boolean).join(' '))
}
test('SAF-05/S14 the set of the server goes into the rules as it is, and a device that kept none says so', () => {
  const { data } = drugSet()
  const its = { ...data!, patientTopics }
  expect(said(its, { age: { is: 'yes', years: 1, months: null } })).toEqual(['patient_stop_unchecked WRN-90013', 'patient_no_question'])
  expect(said(its, {})).toEqual(['patient_ask', 'patient_no_question'])
  expect(said({ ...data!, patientTopics: null }, {})).toEqual(['patient_no_data'])
})
