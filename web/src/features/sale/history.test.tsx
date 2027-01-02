// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { setAnswer, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { codesOf, lookIn } from '@/local/drug-data'
import { drugSet, made } from '@/local/drug-sample'
import { openBills, type OpenBill } from '@/local/open-bill'
import { catalogueOf } from '@/local/products'
import { firstKeys, saleKeys } from '@/local/sale-keys'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { clock, codeOf, drug, goods, lot, people, pharmacy, setOf, staffName, thing } from '@/samples/sale'
import { cartOf, shopWith, thing as ware } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { HistoryDialog } from './history-dialog'
import { finderOf, partsOf } from './history-words'
import { SalePage } from './sale-page'
import { broughtBack } from './till-words'
import type { Sale } from './use-sale'

// Every name, drug and disease is made up (samples/sale.tsx, local/drug-sample.ts). 10 has the ingredient 1, of 21 not all is known, and of 22 nothing.
const data = drugSet().data!
const inProduct = { id: 10, ingredientsKnown: 'complete' as const, ingredientIds: [1, 3], area: 'systemic', isChecked: true }
const drugs = { ...drugSet({ deviceId: 1 }), data: { ...data, ingredients: [...data.ingredients.slice(0, 2), made(3, { nameEn: 'Fakezolam' }), made(4)], products: [inProduct, { ...inProduct, id: 21, ingredientsKnown: 'partial' as const, ingredientIds: [2] }] } }
const more = [21, 22].map((id) => thing(id, `Demo Part ${id} (สมมติ)`, { product: drug.product }))
const set = { ...setOf([...goods, drug, ...more], [1, 3, 10, 21, 22].map((id) => lot(id, id))), drugs }
const till = { shopId: 1, deviceId: 1 }
type Props = Partial<ComponentProps<typeof SalePage>>
const page = (its: Props = {}) => <SalePage set={set} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} {...its} />

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const box = () => document.querySelector<HTMLElement>('[role=dialog]')
const row = () => find('[aria-label=ซักประวัติของบิล]').firstChild!.textContent
/** Both lines: what was found, and how much of the drugs could be checked (SAF-04/S7). */
const found = () => ['ผลตรวจของบิล', 'สรุปการตรวจยา'].map((name) => document.querySelector(`[aria-label=${name}]`)?.textContent).join(' ')
const ask = () => press('a', { alt: true, code: 'KeyA' })
const group = (label: string) => [...document.querySelectorAll<HTMLElement>('[role=radiogroup]')].find((each) => document.getElementById(each.getAttribute('aria-labelledby')!)?.textContent === label)!
const say = (label: string, answer: string) => click([...group(label).querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === answer)!)
const topics = ['อายุ', 'แพ้ยา', 'โรคหรือภาวะ', 'พร่อง G6PD', 'ตั้งครรภ์', 'ให้นม', 'ยาที่กินอยู่']
const said = () => topics.map((label) => group(label).querySelector('[aria-checked=true]')?.textContent)
const field = (label: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent === label); return its && (document.getElementById(its.htmlFor) as HTMLInputElement) }
const picker = () => find<HTMLInputElement>('[role=dialog] [role=combobox]')
const type = async (words: string) => { await choose(picker(), words); await pass(120) }
const options = () => [...box()!.querySelectorAll<HTMLElement>('[role=option]')]
const pick = (title: string) => click(options().find((each) => each.textContent.startsWith(title))!)
const parts = () => [...box()!.querySelectorAll('ul[aria-label$=ที่ใส่แล้ว] li')].map((each) => each.textContent)
const anew = () => [...document.querySelectorAll<HTMLElement>('button')].find((each) => each.textContent === 'เริ่มถามคนใหม่')
const inr = () => field('ค่า INR')!
const isTold = () => box()!.textContent.includes('คำตอบที่ถามไว้จะใช้กับคนที่เพิ่งเลือก')
const close = async () => { await press('Escape'); await pass(20) }
/** A scan as a browser gives it: every digit goes into the field that has the focus, and the page hears of it. */
const scanInto = async (code: string, after = 5, hasEnter = true) => {
  for (const [i, digit] of [...code].entries()) {
    const its = document.activeElement
    const before = its instanceof HTMLInputElement ? its.value : ''
    await press(digit, { after: i ? after : 300 })
    if (its instanceof HTMLInputElement) await act(async () => {
      its.value = before
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(its, before + digit)
      its.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  if (hasEnter) await press('Enter', { after })
}
const unmatched = 'จับคู่กับตัวยาไม่ได้ เครื่องจะเตือนแต่ตรวจให้ไม่ได้'
const none = 'ยังไม่ได้ถาม'
const answersOf = (bills: ReturnType<typeof openBills>) => (bills.of(till) as OpenBill).cart.answers

test('POS-05/S12 it opens with its key or its button, also with nothing in the bill, and a plain bill needs no press more', async () => {
  const onPay = vi.fn(async () => 'back' as const)
  await mount(page({ onPay }))
  expect(row()).toBe('ซักประวัติ')
  await click(find('[aria-label=ซักประวัติของบิล] button'))
  expect(said()).toEqual(topics.map(() => none))
  await close()
  expect([box(), document.activeElement]).toEqual([null, find('[role=combobox]')])
  await ask()
  expect(box()).toBeTruthy()
  await close()
  await scan(codeOf(1))
  expect(row()).toBe('ซักประวัติ')
  await press('F4')
  expect(onPay).toHaveBeenCalledTimes(1)
})

test('POS-05/S12 keys that were changed before there was one for this still count', () => {
  const { history: _, ...old } = { ...firstKeys, quantity: 'Alt+A' }
  localStorage.setItem('pharmaflow-sale-keys', JSON.stringify({ v: 1, keys: old }))
  expect(saleKeys()).toEqual({ ...old, history: 'Alt+S' })
})

test('POS-05/S13 one press says none of one topic and of no other, and it can be taken back', async () => {
  await mount(page())
  await ask()
  const now = topics.map(() => none)
  for (const [i, topic] of topics.entries()) {
    if (!i) continue
    await say(topic, 'ไม่มี')
    now[i] = 'ไม่มี'
    expect(said(), topic).toEqual(now)
  }
  await say('ตั้งครรภ์', 'ไม่ทราบ')
  await say('ให้นม', none)
  await close()
  expect(row()).toBe('ถามไว้ก่อนเลือกสินค้า · ถามแล้ว 5 จาก 7 เรื่อง · ยังไม่ได้ถาม อายุ, ให้นม · ไม่ทราบ 1 เรื่อง')
  await ask()
  expect(said()).toEqual([none, 'ไม่มี', 'ไม่มี', 'ไม่มี', 'ไม่ทราบ', none, 'ไม่มี'])
  expect(group('อายุ').textContent).toBe('ใส่อายุไม่ทราบยังไม่ได้ถาม')
  expect([...box()!.querySelectorAll('button')].map((each) => each.textContent).filter(Boolean)).toEqual(['เริ่มถามคนใหม่', 'กลับไปขายต่อ'])
})

test('POS-05/S14 an age counts when the field is left, with months for the youngest, and what is no age is not the one before', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  const years = () => field('อายุ (ปี)')!
  const leave = () => act(async () => { years().focus(); years().blur() })
  const age = () => answersOf(bills).age
  await choose(years(), '5')
  expect(age()).toEqual({ is: 'not_asked' })
  await choose(field('เดือน')!, '11')
  await leave()
  expect(age()).toEqual({ is: 'yes', years: 5, months: 11 })
  await choose(years(), '6')
  expect(field('เดือน')).toBeUndefined()
  await leave()
  expect(age()).toEqual({ is: 'yes', years: 6, months: null })
  for (const wrong of ['151', '1.5', '-1', '']) {
    await choose(years(), '30')
    await leave()
    await choose(years(), wrong)
    await leave()
    expect([age(), box()!.textContent.includes('0 ถึง 150')], wrong).toEqual([{ is: 'not_asked' }, wrong !== ''])
  }
  await choose(years(), '2')
  await choose(field('เดือน')!, '12')
  await leave()
  expect([age(), box()!.textContent.includes('0 ถึง 11')]).toEqual([{ is: 'not_asked' }, true])
  await choose(field('เดือน')!, '')
  await close()
  expect(age()).toEqual({ is: 'yes', years: 2, months: null })
  await ask()
  await say('อายุ', 'ไม่ทราบ')
  expect([age(), years().value]).toEqual([{ is: 'unknown' }, ''])
})

test('POS-05/S15 the name may stay empty', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  const who = () => { const { receiver, buyer, isForAnother } = (bills.of(till) as OpenBill).cart; return [receiver, buyer, isForAnother] }
  expect([box()!.textContent.includes('ไม่ใส่ก็ได้ ใส่ตอนพิมพ์ฉลากได้'), box()!.textContent.includes('ไม่ใช่คนที่มาซื้อแทน'), who()]).toEqual([true, true, [null, null, null]])
  await say('แพ้ยา', 'ไม่มี')
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  await choose(field('ชื่อผู้รับยา')!, ' ผู้รับสมมติ ')
  await close()
  expect([who(), row()!.includes('สมมติ'), answersOf(bills).allergies.is]).toEqual([['ผู้รับสมมติ', null, true], false, 'none'])
  await ask()
  await say('ใครใช้ยา', 'คนที่มาซื้อ')
  await choose(field('ชื่อผู้รับยา')!, '  ')
  await close()
  expect(who()).toEqual([null, null, false])
})

test('POS-05/S16 POS-05/S17 an ingredient by its name or that of a product, more than one, each once, and what is not all known stays unmatched', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await say('แพ้ยา', 'มี')
  expect(options().map((each) => each.textContent)).toEqual(['หัวข้อสมมติหัวข้อแพ้ยา'])
  await pick('หัวข้อสมมติ')
  await type('shamsalt')
  await act(async () => picker().focus())
  await press('Enter')
  await type('Drug A')
  expect(options()[0]!.textContent).toContain('สินค้า มีตัวยา Madeupine A · สมมติ ก, Fakezolam')
  await pick('Demo Drug A')
  expect(answersOf(bills).allergies).toEqual({ is: 'yes', these: [{ group: 'madeup_topic' }, { ingredientId: 1 }, { ingredientId: 3 }] })
  // Another letter may be another drug.
  await type('Fakezolan')
  expect(options()[0]!.textContent).toContain('ไม่ใช่ผลตรง')
  await press('Enter')
  expect(parts()).toHaveLength(3)
  await type('')
  await say('แพ้ยา', 'ไม่มี')

  await say('ยาที่กินอยู่', 'มี')
  expect(options()).toEqual([])
  for (const [id, about, these] of [[21, 'ทราบตัวยาไม่ครบ', [{ ingredientId: 2 }, { text: 'Demo Part 21 (สมมติ) 500 mg' }]], [22, 'ไม่ทราบตัวยา', [{ text: 'Demo Part 22 (สมมติ) 500 mg' }]]] as const) {
    await type(`Part ${id}`)
    expect(options()[0]!.textContent).toContain(about)
    await pick(`Demo Part ${id}`)
    expect(answersOf(bills).medicines).toEqual({ is: 'yes', these })
    expect(parts().at(-1)).toContain(unmatched)
    while (parts().length) await click(find('[aria-label^="เอาออก "]'))
  }
})

test('POS-05/S18 POS-05/S19 what is only words is taken and never looks checked, and one that nobody named is not known', async () => {
  const bills = openBills()
  await mount(page({ bills, set: { ...set, drugs: null } }))
  await scan(codeOf(10))
  await ask()
  expect(box()!.textContent).toContain('เครื่องนี้ยังไม่มีข้อมูลตัวยา')
  await say('แพ้ยา', 'มี')
  expect([answersOf(bills).allergies, group('แพ้ยา').querySelector('[aria-checked=true]')!.textContent, box()!.textContent.includes('ระหว่างนี้นับเป็นไม่ทราบ')]).toEqual([{ is: 'unknown' }, 'มี', true])
  await type('90000001')
  expect([options(), box()!.textContent.includes('เหมือน Barcode จึงไม่ใช้')]).toEqual([[], true])
  await type('ยาเม็ดฟ้าสมมติ')
  await act(async () => picker().focus())
  await press('Enter')
  expect(parts()).toEqual([`ยาเม็ดฟ้าสมมติ${unmatched}`])
  await type('ยาน้ำสมมติ')
  await click([...box()!.querySelectorAll('button')].at(-1)!)
  await pass(20)
  expect(answersOf(bills).allergies).toEqual({ is: 'yes', these: [{ text: 'ยาเม็ดฟ้าสมมติ' }, { text: 'ยาน้ำสมมติ' }] })
  expect(row()).toContain('จับคู่ไม่ได้ 2 รายการ')
  await ask()
  for (const _ of [1, 2]) await click(find('[aria-label^="เอาออก "]'))
  expect(answersOf(bills).allergies).toEqual({ is: 'unknown' })
})

const plainDrug = { ...drug, id: 10, product: { ...drug.product, legalClass: 'general' as const } }
const withWarfarin = { ...drugs, data: { ...drugs.data, ingredients: [...drugs.data.ingredients, made(788, { nameEn: 'Warfarin', nameTh: 'วาร์ฟาริน', otherNames: ['warfarin sodium'] })], products: [{ ...inProduct, ingredientIds: [1] }, { ...inProduct, id: 21, ingredientIds: [788] }] } }
const back = async () => { await click([...box()!.querySelectorAll('button')].at(-1)!); await pass(20) }
test.each<[string, words: string, how: string, hasData: boolean, isAsked: boolean]>([
  ['the ingredient from the list', 'warfarin', 'Warfarin', true, true], ['a product of the shop with it', 'Part 21', 'Demo Part 21', true, true],
  ['English words as typed', 'Warfarin 3 mg', 'ใส่ตามที่พิมพ์', true, true], ['Thai words as typed', 'วาร์ฟาริน', 'ใส่ตามที่พิมพ์', true, true], ['words, and then closed', 'warfarin', '', true, true], ['Thai words, and then closed', 'วาร์ฟาริน', '', true, true],
  ['words without data of drugs', 'Warfarin', 'ใส่ตามที่พิมพ์', false, true], ['words without data, and then closed', 'วาร์ฟาริน', '', false, true], ['a brand that matches nothing', 'ยี่ห้อสมมติ', '', true, false],
])('POS-07/S26 POS-07/S30 POS-07/S31 on the page to sell on: %s', async (_, words, how, hasData, isAsked) => {
  const onPay = vi.fn()
  const products = set.products!.map((each) => (each.id === 10 ? plainDrug : each))
  await mount(page({ onPay, set: { ...set, products, drugs: hasData ? withWarfarin : null } }))
  await scan(codeOf(10))
  await ask()
  await say('ยาที่กินอยู่', 'มี')
  await type(words)
  if (how) await pick(how)
  await back()
  expect(row()).not.toContain('ยังไม่ได้ซักประวัติ')
  await ask()
  expect(!!ofTaker()).toBe(isAsked)
  await back()
  await press('F4')
  await pass(800)
  expect([onPay.mock.calls.length, !!box()?.textContent.includes('ยังไม่ได้ถามเรื่องที่ต้องถาม'), !!box()?.textContent.toLowerCase().includes('warfarin')]).toEqual([isAsked ? 0 : 1, isAsked, false])
})
const ofTaker = () => document.querySelector<HTMLElement>('[role=dialog] [data-topic=warfarin]')
test('POS-07/S30 POS-07/S31 POS-07/S33 POS-07/S34 the panel leads to the questions, an INR counts when the field is left, and then one press pays', async () => {
  const [bills, onPay] = [openBills(), vi.fn(async () => 'back' as const)]
  await mount(page({ bills, onPay, set: { ...set, products: set.products!.map((each) => (each.id === 10 ? plainDrug : each)), drugs: withWarfarin } }))
  // Without a drug in the bill nobody is asked more.
  await typeAndClose('ยาที่กินอยู่', 'warfarin')
  await ask()
  expect(ofTaker()).toBeNull()
  await back()
  await scan(codeOf(10))
  await press('F4')
  await pass(800)
  await click([...box()!.querySelectorAll('button')].find((each) => each.textContent === 'ไปถาม')!)
  await pass(20)
  expect([!!ofTaker(), document.activeElement?.closest('[role=radiogroup]') === group('มีเลือดออกหรือไม่')]).toEqual([true, true])
  await say('มีเลือดออกหรือไม่', 'ไม่มี')
  await say('ศีรษะกระแทกหรือไม่', 'ไม่มี')
  const leave = () => act(async () => { inr().focus(); inr().blur() })
  for (const [typed, hundredths] of [['2.5', 250], ['๒,๕', 250], ['3', 300], ['4.05', 405], ['99.99', 9_999], ['0.01', 1]] as const) {
    await choose(inr(), typed)
    await leave()
    expect(answersOf(bills).warfarin?.inr, typed).toEqual({ is: 'yes', hundredths })
    // What is none is not the one before.
    for (const wrong of ['0', '100', '2.555', '-1', 'สอง', '']) {
      await choose(inr(), wrong)
      await leave()
      expect([answersOf(bills).warfarin?.inr, box()!.textContent.includes('0.01 ถึง 99.99')], wrong).toEqual([{ is: 'not_asked' }, wrong !== ''])
    }
  }
  // Unknown does not stay under what cannot be read, and the dialog waits until it is put right or taken away.
  await say('ผล INR ล่าสุด', 'ไม่ทราบ')
  await choose(inr(), '>8')
  await close()
  expect([answersOf(bills).warfarin?.inr, inr().value, box()!.textContent.includes('ล้างช่องนี้ก่อนปิด')]).toEqual([{ is: 'not_asked' }, '>8', true])
  await choose(inr(), codeOf(10))
  await leave()
  expect([answersOf(bills).warfarin?.inr.is, box()!.textContent.includes('มีเลขเหมือน Barcode')]).toEqual(['not_asked', true])
  await choose(inr(), '2.5')
  await close()
  expect(answersOf(bills).warfarin).toEqual({ bleeding: 'none', headInjury: 'none', inr: { is: 'yes', hundredths: 250 } })
  expect([found().includes('ให้เภสัชกรดูยาในบิล'), found().includes('เตือน'), /ปลอดภัย|ไม่พบคำเตือน|อยู่ในช่วง|warfarin|INR/i.test(text())]).toEqual([true, false, false])
  await press('F4')
  await pass(20)
  expect([onPay.mock.calls.length, box()]).toEqual([1, null])
  await ask()
  await click(anew()!)
  expect([answersOf(bills).warfarin, ofTaker()]).toEqual([undefined, null])
})
/** Of somebody new, and closed before anything was found. */
const typeAndClose = async (label: string, words: string) => { await ask(); if (anew()) await click(anew()!); await say(label, 'มี'); await choose(picker(), words); await back() }
test('POS-07/S26 what is taken and begins as a product with warfarin does waits for somebody to choose, also before anything was found, and nothing else does', async () => {
  const bills = openBills()
  let hours = 0
  await mount(page({ bills, set: { ...set, drugs: withWarfarin }, clock: { now: () => ({ ...clock.now(), at: clock.now().at + hours * 3_600_000 }) } }))
  await scan(codeOf(10))
  for (const [typed, option, these] of [['demo  part 21', 'Demo Part 21', [{ ingredientId: 788 }]], ['Demo Part', 'ใส่ตามที่พิมพ์', [{ text: 'Demo Part' }]]] as const) {
    await typeAndClose('ยาที่กินอยู่', typed)
    expect([parts(), box()!.textContent.includes('ยังปิดไม่ได้'), document.activeElement === picker()], typed).toEqual([[], true, true])
    await type(typed)
    await pick(option)
    await back()
    expect([box(), answersOf(bills).medicines]).toEqual([null, { is: 'yes', these }])
  }
  // A wide word, a part of a word, its own name, and the same in the other lists.
  for (const [label, topic, words] of [...['sodium', 'Demo Par', 'Part 21', 'warfarin'].map((each) => ['ยาที่กินอยู่', 'medicines', each] as const), ['แพ้ยา', 'allergies', 'Demo Part 21'], ['โรคหรือภาวะ', 'conditions', 'โรคสมมติ']] as const) {
    await typeAndClose(label, words)
    expect([box(), answersOf(bills)[topic]], words).toEqual([null, { is: 'yes', these: [{ text: words }] }])
  }
  // Answers that become too old meanwhile take the field away, and it comes back, so that nobody is stuck.
  await typeAndClose('ยาที่กินอยู่', 'Demo Part 21')
  hours = 25
  await pass(60_000)
  expect(said().at(-1)).toBe(none)
  await back()
  expect(picker().value).toBe('Demo Part 21')
})
// The names are those of the central data, where only one of them begins so. What is warned against is made up, and says nothing of these drugs.
test.each(['เพนิซิลลิน', 'penicillin', 'penicillin v'])('POS-05/S18 an allergy to %s that was typed and not chosen is no guess at one ingredient, so it is still warned of', async (words) => {
  const [bills, onPay] = [openBills(), vi.fn()]
  const ingredients = [made(1, { nameEn: 'Amoxicillin' }), made(70, { nameEn: 'Benzylpenicillin', nameTh: 'เบนซิลเพนิซิลลิน' }), made(560, { nameEn: 'Phenoxymethylpenicillin', nameTh: 'เพนิซิลลิน วี', otherNames: ['penicillin v', 'penicillin v potassium'] })]
  const its = { ...data, ingredients, products: [{ ...inProduct, ingredientIds: [1] }], allergyTopics: [{ ...data.allergyTopics[0]!, nameTh: 'แพ้เพนิซิลลิน', notCoveredIngredientIds: [] }] }
  await mount(page({ bills, onPay, set: { ...set, products: set.products!.map((each) => (each.id === 10 ? plainDrug : each)), drugs: { ...drugs, data: its } } }))
  await scan(codeOf(10))
  await typeAndClose('แพ้ยา', words)
  expect(answersOf(bills).allergies).toEqual({ is: 'yes', these: [{ text: words }] })
  await press('F4')
  await pass(800)
  expect([onPay.mock.calls.length, box()?.textContent.includes(`ลูกค้าบอกว่า: ${words}`)]).toEqual([0, true])
})
// Names as in the central data, but for Fakefen. What the topics warn against is made up, and of the topic alone.
const named = ([[1, 'Amoxicillin', 'อะม็อกซีซิลลิน'], [51, 'Aspirin', 'แอสไพริน', 'acetylsalicylic acid'], [70, 'Benzylpenicillin', 'เบนซิลเพนิซิลลิน'], [365, 'Ibuprofen', 'ไอบูโพรเฟน'], [560, 'Phenoxymethylpenicillin', 'เพนิซิลลิน วี', 'penicillin v'], [701, 'Tamoxifen', 'ทาม็อกซิเฟน'], [727, 'Tetracycline', 'เตตราไซคลิน'], [782, 'Vitamin D', 'ดี']] as const)
  .map(([id, nameEn, nameTh, ...otherNames]) => made(id, { nameEn, nameTh, otherNames }))
const allergyTopics = ([['allergy_penicillin', 'แพ้เพนิซิลลิน', 1, 70, 560], ['allergy_nsaid', 'แพ้แอสไพรินหรือเอ็นเสด', 51, 365], ['allergy_tetracycline', 'แพ้เตตราไซคลีน', 727], ['allergy_iodine', 'แพ้ไอโอดีน']] as const).map(([code, nameTh, ...ids]) => (
  { code, nameTh, notCoveredIngredientIds: [], warnings: [{ ...data.allergyTopics[0]!.warnings[0]!, warnsAgainst: ids.map((ingredientId) => ({ ingredientId, areas: ['systemic'], isNamedInSource: true })) }] }))
const brands = [[31, 'GOFEN 200', 365], [32, 'GOFEN 400', 365], [33, 'Fakefen 200 (สมมติ)', 365], [34, 'Fakefen Plus (สมมติ)', 365, 1]] as const
const ofNames = { ...data, ingredients: named, allergyTopics, products: [{ ...inProduct, ingredientIds: [1] }, ...brands.map(([id, , ...ingredientIds]) => ({ ...inProduct, id, ingredientIds }))] }
const ofId = (ingredientId: number) => ({ ingredientId })
const g = (word: string) => ({ group: `allergy_${word}` })
/** What stops or warns when each of the drugs is sold: 3 waits for somebody else, 2 the seller has to see, 1 is only told. */
const strengths = (these: object[]) => named.map(({ id }) => {
  const its = { ...ofNames, products: [{ ...inProduct, ingredientIds: [id] }] }
  const around = shopWith({ goods: [ware(10, { kind: 'drug', legalClass: 'general', hasIngredient: true })], drugs: lookIn(its), codes: codesOf(its) })
  const { checked } = checkCart(setAnswer(cartOf(around, [[10, 1]]), around, 'allergies', { is: 'yes', these } as never).cart, around)
  return Math.max(0, ...checked.findings.filter(({ gate, because }) => gate === 6 || because.startsWith('allergy')).map(({ outcome, by }) => (outcome === 'blocked' ? 3 : outcome === 'warning' && by === 'seller' ? 2 : 1)))
})
// before: what Enter took before S37, but for Penicillin, which took one drug by chance. null: nothing.
test.each<[typed: string, added: object[] | null, before: object[]]>([
  ['Aspirin', [ofId(51), g('nsaid')], [ofId(51)]], ['acetylsalicylic acid', [ofId(51), g('nsaid')], [ofId(51)]], ['แอสไพริน', [ofId(51), g('nsaid')], [g('nsaid')]],
  ['Tetracycline', [ofId(727), g('tetracycline')], [ofId(727)]], ['เตตราไซคลิน', [ofId(727), g('tetracycline')], [ofId(727)]], ['ดี', [ofId(782)], [g('iodine')]],
  ['penicillin v', [ofId(560)], [ofId(560)]], ['Benzylpenicillin', [ofId(70)], [ofId(70)]], ['เอ็นเสด', [g('nsaid')], [g('nsaid')]],
  ['เพนิซิลลิน', [g('penicillin')], [g('penicillin')]], ['เพนิซิล', [g('penicillin')], [g('penicillin')]], ['Penicillin', [g('penicillin')], []],
  ['GOFEN', [ofId(365)], [ofId(365)]], ['aspir', [ofId(51), g('nsaid')], [ofId(51)]], ['ไม่มีชื่อนี้', [{ text: 'ไม่มีชื่อนี้' }], [{ text: 'ไม่มีชื่อนี้' }]],
  ['Fakefen', null, []], ['amoxi', null, []], ['cillin', null, []], ['แพ้', null, []],
])('POS-07/S37 Enter of an allergy takes all that has this name, and guesses nothing: %s', async (typed, added, before) => {
  const bills = openBills()
  const products = [...set.products!, ...brands.map(([id, name]) => thing(id, name, { product: drug.product }))]
  await mount(page({ bills, set: { ...set, products, drugs: { ...drugs, data: ofNames } } }))
  await scan(codeOf(10))
  await ask()
  await say('แพ้ยา', 'มี')
  await type(typed)
  const isHinted = box()!.textContent.includes('กด Enter ยังไม่ใส่อะไร')
  await act(async () => picker().focus())
  await press('Enter')
  expect([partsOf(answersOf(bills), 'allergies'), isHinted, picker().value]).toEqual([added ?? [], !added, added ? '' : typed])
  const [now, was] = [strengths(added ?? []), strengths(before)]
  if (added) expect(now.every((each, n) => each >= was[n]!), `${was} ${now}`).toBe(true)
  // Somebody may always choose: one of them with an arrow, or the words as they are.
  await type('cillin')
  await press('ArrowDown')
  expect(box()!.querySelector('[role=option][aria-selected=true]')).toBe(options()[0])
  await pick('ใส่ตามที่พิมพ์')
  expect(partsOf(answersOf(bills), 'allergies')).toEqual([...(added ?? []), { text: 'cillin' }])
})
test('POS-07/S37 of two drugs with the same whole name both are taken, and it says so first', () => {
  const two = { ...ofNames, ingredients: [made(356, { nameEn: 'Hyoscine butylbromide', nameTh: 'ไฮออสซีน' }), made(357, { nameEn: 'Hyoscine hydrobromide', nameTh: 'ไฮออสซีน' })] }
  const { options: [first], first: key } = finderOf(two).find('allergies', 'ไฮออสซีน', { catalogue: catalogueOf([]), around: { drugs: null } as never })
  expect([first!.key, first!.adds, first!.title.includes(' และ ')]).toEqual([key, [ofId(356), ofId(357)], true])
})
test('POS-05/S20 a disease is there without typing, and no gene, and other words are taken', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await say('โรคหรือภาวะ', 'มี')
  expect(options().map((each) => each.textContent)).toEqual(['โรคสมมติ'])
  await pick('โรคสมมติ')
  await type('อาการสมมติ')
  await pick('ใส่ตามที่พิมพ์')
  expect([answersOf(bills).conditions, parts()]).toEqual([{ is: 'yes', these: [{ code: 'madeup_disease' }, { text: 'อาการสมมติ' }] }, ['โรคสมมติ', 'อาการสมมติจับคู่กับรายการโรคไม่ได้ เครื่องจะเตือนแต่ตรวจให้ไม่ได้']])
})

test('POS-05/S21 the page says how much was asked and never what was said, and what was found changes at once', async () => {
  await mount(page())
  await scan(codeOf(10))
  const before = found()
  expect(row()).toBe('ยังไม่ได้ซักประวัติเรื่องใด')
  await ask()
  await say('แพ้ยา', 'มี')
  await type('shamsalt')
  await pick('Madeupine A')
  expect(found()).not.toBe(before)
  const allergic = found()
  await close()
  expect(row()).toBe('ถามแล้ว 1 จาก 7 เรื่อง · ยังไม่ได้ถาม อายุ, โรคหรือภาวะ, พร่อง G6PD, ตั้งครรภ์, ให้นม, ยาที่กินอยู่')
  for (const word of ['Madeupine', 'สมมติ ก', 'ปลอดภัย']) expect(text()).not.toContain(word)
  await scan(codeOf(21))
  expect(found()).not.toBe(allergic)
  for (const _ of [1, 2]) await press('x', { alt: true, code: 'KeyX', after: 400 })
  expect(row()).toBe('คำตอบเดิมถูกล้างแล้ว ให้ซักประวัติใหม่')
})

test('POS-05/S22 nothing that was said or typed is kept by the browser, and none of it is for whoever comes next', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name))
  const opened = openStore()
  const { db } = opened
  onTestFinished(() => db.close())
  const store = saleStore(opened)
  const { drugs: _, ...sold } = set
  await store.take({ ...sold, productCount: set.products.length, lotCount: set.lots.length } as Parameters<typeof store.take>[0], (await store.asking()) as Asked)
  const bills = openBills()
  await bills.bringBack(set, broughtBack)
  const show = await mount(page({ bills }))
  await scan(codeOf(10))
  const fill = async () => {
    await ask()
    await choose(field('ชื่อผู้รับยา')!, 'ความลับหนึ่ง')
    await say('แพ้ยา', 'มี')
    await type('ความลับสอง')
    for (const each of box()!.querySelectorAll('input:not([aria-hidden])')) expect(each.getAttribute('autocomplete')).toBe('off')
    for (const each of [field('ชื่อผู้รับยา')!, picker()]) expect(each.getAttribute('spellcheck')).toBe('false')
  }
  await fill()
  await act(async () => picker().focus())
  await close()
  expect([!!box(), picker().value]).toEqual([true, ''])
  await close()
  await ask()
  await say('แพ้ยา', 'มี')
  await type('ความลับสาม')
  await pick('ใส่ตามที่พิมพ์')
  await type('ความลับสี่')
  await until(async () => { await act(async () => {}); expect(bills.wouldGo()).toBe(false) })
  const rows = await Promise.all(db.tables.map((table) => table.toArray()))
  expect(rows.flat().length).toBeGreaterThan(0)
  const everywhere = JSON.stringify([rows, { ...localStorage }, { ...sessionStorage }, location.href, document.title, logs.map((log) => log.mock.calls)])
  expect([everywhere.includes('ความลับ'), everywhere.includes('unknown')]).toEqual([false, false])

  // The lock takes the page away, and the bill stays with what counted.
  await show(null)
  await show(page({ bills }))
  expect([box(), answersOf(bills).allergies]).toEqual([null, { is: 'yes', these: [{ text: 'ความลับสาม' }] }])
  const next = openBills()
  await next.bringBack(set, broughtBack)
  expect([next.wordOf('bill-1')!.text.includes('การซักประวัติและการยืนยันก่อนหน้านี้ต้องทำใหม่'), answersOf(next).allergies.is]).toEqual([true, 'not_asked'])

  // Another bill takes the place of this one while somebody is asked.
  await ask()
  await type('ความลับห้า')
  await show(page({ bills, billId: 'bill-2' }))
  expect(box()).toBeNull()
  await scan(codeOf(10))
  expect(row()).toBe('ยังไม่ได้ซักประวัติเรื่องใด')
  await ask()
  expect([said(), field('ชื่อผู้รับยา')!.value, box()!.textContent.includes('ความลับ')]).toEqual([topics.map(() => none), '', false])
  await close()
  await act(async () => { await bills.move(bills.of(till) as OpenBill, null, 1, clock.now().at, set.products, 'bill-2') })
  await pass(20)
  await ask()
  expect(said()).toEqual(topics.map(() => none))
})

test('POS-05/S23 a scan while it is open changes no answer, no field and no bill, wherever the focus is', async () => {
  const bills = openBills()
  const show = await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await choose(field('ชื่อผู้รับยา')!, 'ผู้รับสมมติ')
  await choose(field('อายุ (ปี)')!, '30')
  await say('แพ้ยา', 'มี')
  await type('แพ้สมมติ')
  const all = () => [said(), [...box()!.querySelectorAll('input:not([aria-hidden])')].map((each) => (each as HTMLInputElement).value), (bills.of(till) as OpenBill).cart.lines.map((l) => [l.productId, l.quantity])]
  const places = () => [field('ชื่อผู้รับยา')!, field('อายุ (ปี)')!, picker(), group('ให้นม').querySelector<HTMLElement>('[role=radio][tabindex="0"]')!, ...[...box()!.querySelectorAll('button')].filter((each) => each.tabIndex >= 0)]
  for (const i of places().keys()) {
    await act(async () => places()[i]!.focus())
    await pass(20)
    const before = all()
    await scanInto(codeOf(3))
    await pass(120)
    expect(all(), `${i}`).toEqual(before)
    expect(box()!.textContent).toContain('ยังไม่ได้ใส่สินค้าที่ยิง')
  }
  await close()
  await close()
  await show(null)
  await show(page({ bills, person: people[1]! }))
  await ask()
  expect([box()!.textContent.includes('รับช่วงบิลก่อน'), box()!.querySelectorAll('input, [role=radio]').length]).toEqual([true, 0])
})

/** Every answer, a name and somebody else, and what stood in the search. */
const answerAll = async () => {
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  await choose(field('ชื่อผู้รับยา')!, 'ผู้รับสมมติ')
  for (const topic of topics.slice(1)) await say(topic, 'ไม่มี')
  await choose(field('อายุ (ปี)')!, '30')
}

test('POS-05/S24 one press starts with somebody else, in the dialog or beside an empty bill, and keeps what is in the bill', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  expect(anew()).toBeUndefined()
  await ask()
  expect(anew()).toBeUndefined()
  await answerAll()
  await close()
  expect(row()).toBe('ถามไว้ก่อนเลือกสินค้า · ถามแล้ว 7 จาก 7 เรื่อง')
  expect(text()).not.toContain('ผู้รับสมมติ')
  await click(anew()!)
  await pass(20)
  expect([row(), anew(), document.activeElement]).toEqual(['ซักประวัติ', undefined, find('[role=combobox]')])

  await scan(codeOf(10))
  const [notAsked, before] = [found(), (bills.of(till) as OpenBill).cart]
  await ask()
  await answerAll()
  await say('แพ้ยา', 'มี')
  await type('แพ้สมมติ')
  expect(found()).not.toBe(notAsked)
  await click(anew()!)
  const { cart } = bills.of(till) as OpenBill
  expect(cart).toEqual({ ...before, changedAt: cart.changedAt })
  expect([said(), field('ชื่อผู้รับยา')!.value, field('อายุ (ปี)')!.value, found(), box()!.contains(document.activeElement)]).toEqual([topics.map(() => none), '', '', notAsked, true])
  await close()
  expect([row(), anew()]).toEqual(['ยังไม่ได้ซักประวัติเรื่องใด', undefined])
})

test('POS-05/S25 answers from before somebody else was chosen are said to be so, and go only when somebody wants that', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  expect(isTold()).toBe(false)
  await say('แพ้ยา', 'ไม่มี')
  expect(isTold()).toBe(false)
  await say('ใครใช้ยา', 'คนที่มาซื้อ')
  expect([isTold(), said()[1]]).toEqual([true, 'ไม่มี'])
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  expect(isTold()).toBe(false)
  await say('ใครใช้ยา', 'คนที่มาซื้อ')
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  await say('ใครใช้ยา', 'คนที่มาซื้อ')
  await click(anew()!)
  expect([isTold(), said()[1], (bills.of(till) as OpenBill).cart.isForAnother]).toEqual([false, none, false])
})

const name = async (its: string) => { const at = field('ชื่อผู้รับยา')!; await act(async () => at.focus()); await choose(at, its); await act(async () => at.blur()) }
test.each([['who takes it', () => say('ใครใช้ยา', 'ซื้อให้คนอื่น')], ['the name', () => name('สองสมมติ')]])('POS-05/S28 %s changes after an answer was taken away: what the one before had does not come back with “มี”', async (_, change) => {
  await mount(page())
  await scan(codeOf(10))
  await ask()
  await name('หนึ่งสมมติ')
  await say('แพ้ยา', 'มี')
  await type('Fakezolam')
  await pick('Fakezolam')
  await say('แพ้ยา', none)
  await say('แพ้ยา', 'มี')
  expect(parts()).toHaveLength(1)
  await say('แพ้ยา', none)
  await change()
  await say('แพ้ยา', 'มี')
  expect([parts(), isTold()]).toEqual([[], false])
})

/** The dialog with a cart of its own. */
function Alone({ start }: { start: Cart }) {
  const [cart, setCart] = useState(start)
  const around = shopWith({ person: 1 })
  const sale = { cart, around, run: (_: string, command: Parameters<Sale['run']>[1]) => setCart((now) => command(now, around).cart), result: { ...checkCart(cart, around), isSeller: true }, warn: () => {} } as unknown as Sale
  return <HistoryDialog sale={sale} drugs={null} onAnew={() => {}} focusAfter={() => null} onClose={() => {}} />
}
const presses = {
  มี: () => say('แพ้ยา', 'มี'), [none]: () => say('แพ้ยา', none), 'for another': () => say('ใครใช้ยา', 'ซื้อให้คนอื่น'), 'for themselves': () => say('ใครใช้ยา', 'คนที่มาซื้อ'),
  'one name': () => name('หนึ่งสมมติ'), 'another name': () => name('สองสมมติ'), anew: async () => { const its = anew(); if (its) await click(its) },
}
const who = () => `${group('ใครใช้ยา').querySelector('[aria-checked=true]')!.textContent} ${field('ชื่อผู้รับยา')!.value}`
test('POS-04/S55 after all of these in any order “มี” brings back only what was said of whoever takes it now, or the dialog warns', async () => {
  const around = shopWith({ person: 1 })
  const start = setAnswer(cartOf(around, [[1, 1]]), around, 'allergies', { is: 'yes', these: [{ text: 'แพ้สมมติ' }] }).cart
  const show = await mount(null)
  const [wrong, same, all]: [string[], string[], string[][]] = [[], [], [[]]]
  for (const way of all) {
    await show(<Alone key={way.join()} start={start} />)
    /** Of whom it was said, also once they get their first name. null: they are not in the bill any more. */
    let [one, isOne]: [string | null, boolean] = [who(), true]
    let isIdle = false
    for (const what of way as (keyof typeof presses)[]) {
      const [before, was] = [who(), box()!.innerHTML]
      await presses[what]()
      isIdle = box()!.innerHTML === was
      const now = who()
      // Whoever buys for somebody else stays when they have a name (POS-04/S43).
      if (what === 'anew' && !isIdle && (isOne || one?.endsWith(' ') || now.startsWith('คนที่มาซื้อ'))) one = null
      else if (isOne && before.endsWith(' ') && now.startsWith(before)) one = now
      isOne = one === now
    }
    if (isIdle || way.at(-1) === 'มี') continue // the same as without it
    if (way.length < 3) all.push(...Object.keys(presses).map((what) => [...way, what]))
    await presses['มี']()
    if (parts().length && !isOne && !isTold()) wrong.push(way.join(' > '))
    if (parts().length && isOne) same.push(way.join(' > '))
  }
  expect(wrong).toEqual([])
  expect(same).toEqual(expect.arrayContaining([none, `${none} > one name`, `one name > ${none}`, `for another > ${none} > for themselves`]))
  expect(all.length).toBeGreaterThan(150)
}, 240_000) // all of them take 5 s here, and took more than 60 s once on a busy machine of GitHub

test.each([['slow', 60, true], ['without Enter', 5, false]])('POS-05/S26 a scanner that is %s leaves no answer and changes none, and the field says so', async (_, after, hasEnter) => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await choose(field('ชื่อผู้รับยา')!, 'ผู้รับสมมติ')
  await choose(field('อายุ (ปี)')!, '3')
  await choose(field('เดือน')!, '2')
  await say('แพ้ยา', 'มี')
  await type('แพ้สมมติ')
  await pick('ใส่ตามที่พิมพ์')
  await say('โรคหรือภาวะ', 'มี')
  const before = (bills.of(till) as OpenBill).cart
  // There are no months beside what is no age.
  const fields = () => [field('ชื่อผู้รับยา')!, field('อายุ (ปี)')!, field('เดือน')!, ...box()!.querySelectorAll<HTMLInputElement>('[role=combobox]')]
  // The second one as a Thai keyboard gives it, and the third in place of what stood there.
  for (const [i, code] of ['2000000000022', '/จจจจจจจจจจ//'].entries()) for (const at of i ? [0, 1, 3, 4] : [2, 0, 1, 3, 4]) {
    await act(async () => { fields()[at]!.focus() })
    if (i) await choose(fields()[at]!, '')
    await scanInto(code, after, hasEnter)
    await pass(120)
    await act(async () => { fields()[at]!.blur() })
    const words = fields()[at]!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent)
    expect(words[0], `${i} ${at}`).toContain('มีเลขเหมือน Barcode จึงไม่ใช้')
    const { cart } = bills.of(till) as OpenBill
    expect([cart.answers, cart.receiver], `${i} ${at}`).toEqual([before.answers, before.receiver])
  }
  await click([...box()!.querySelectorAll('button')].at(-1)!)
  await pass(20)
  const { cart } = bills.of(till) as OpenBill
  expect([box(), cart.answers, cart.receiver, cart.lines]).toEqual([null, before.answers, before.receiver, before.lines])
  expect(text()).toContain('ไม่ได้ใช้เลขที่อยู่ในช่องซักประวัติ')
  expect(text()).not.toContain('8850')
})

test('POS-05/S26 an age of more digits is not cut to one that could be', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  await choose(field('อายุ (ปี)')!, '0123')
  expect([field('อายุ (ปี)')!.value, field('อายุ (ปี)')!.maxLength > 13]).toEqual(['0123', true])
  await choose(field('อายุ (ปี)')!, '1234')
  await act(async () => { field('อายุ (ปี)')!.focus(); field('อายุ (ปี)')!.blur() })
  expect([answersOf(bills).age.is, box()!.textContent.includes('0 ถึง 150')]).toEqual(['not_asked', true])
})

test('POS-05/S27 what stood in a list comes back with the answer, and not for somebody else', async () => {
  const bills = openBills()
  await mount(page({ bills }))
  await scan(codeOf(10))
  await ask()
  for (const [topic, key] of [['แพ้ยา', 'allergies'], ['โรคหรือภาวะ', 'conditions'], ['ยาที่กินอยู่', 'medicines']] as const) {
    await say(topic, 'มี')
    await type('หนึ่งสมมติ')
    await pick('ใส่ตามที่พิมพ์')
    const its = answersOf(bills)[key]
    for (const other of ['ไม่มี', 'ไม่ทราบ', none]) {
      await say(topic, other)
      expect([answersOf(bills)[key].is, parts()]).toEqual([{ ไม่มี: 'none', ไม่ทราบ: 'unknown', [none]: 'not_asked' }[other], []])
    }
    await say(topic, 'มี')
    expect(answersOf(bills)[key]).toEqual(its)
    await say(topic, 'ไม่มี')
  }
  await click(anew()!)
  await say('แพ้ยา', 'มี')
  expect([answersOf(bills).allergies, parts()]).toEqual([{ is: 'unknown' }, []])
})

test('POS-05/S16 POS-05/S17 the rest of a long list is said to be there, each search has its own name, and what two sets do not agree on is not all known', async () => {
  const bills = openBills()
  const many = Array.from({ length: 10 }, (_, i) => made(i + 50, { nameEn: `Longname ${i}` }))
  const old = thing(10, 'Demo Drug A (สมมติ)', { product: { ...drug.product, hasIngredient: null } })
  await mount(page({ bills, set: { ...set, products: [...set.products.filter(({ id }) => id !== 10), old], drugs: { ...drugs, data: { ...drugs.data, ingredients: [...drugs.data.ingredients, ...many] } } } }))
  await scan(codeOf(10))
  await ask()
  await say('แพ้ยา', 'มี')
  await type('Longname')
  expect(box()!.textContent).toContain('พิมพ์เพิ่มให้แคบลง')
  await type('Fakezolam')
  expect(box()!.textContent).not.toContain('พิมพ์เพิ่มให้แคบลง')
  await type('Drug A')
  expect(options()[0]!.textContent).toContain('ทราบตัวยาไม่ครบ')
  await pick('Demo Drug A')
  expect(answersOf(bills).allergies).toEqual({ is: 'yes', these: [{ ingredientId: 1 }, { ingredientId: 3 }, { text: 'Demo Drug A (สมมติ) 500 mg' }] })
  for (const topic of ['โรคหรือภาวะ', 'ยาที่กินอยู่']) await say(topic, 'มี')
  const names = [...box()!.querySelectorAll('[role=combobox]')].map((each) => box()!.querySelector(`label[for="${each.id}"]`)!.textContent)
  expect([names.length, new Set(names).size]).toEqual([3, 3])
})

test('POS-05/S15 the buyer is asked for only where gate 9 misses the name, and the field stays under whoever types', async () => {
  const bills = openBills()
  const show = await mount(page({ bills }))
  const [buyer, cart] = [() => field('ชื่อผู้ซื้อ (ไม่ใส่ก็ได้)'), () => (bills.of(till) as OpenBill).cart]
  await scan(codeOf(1))
  await ask()
  await say('ใครใช้ยา', 'ซื้อให้คนอื่น')
  expect(buyer()).toBeUndefined()
  await close()
  await scan(codeOf(10))
  await ask()
  await act(async () => buyer()!.focus())
  // Not a drug of the books any more, as the next set says.
  const general = { ...set, products: set.products.map((p) => (p.id === 10 ? { ...p, product: { ...p.product, legalClass: 'general' } } : p)) }
  await show(page({ bills, set: general }))
  expect(document.activeElement).toBe(buyer())
  await choose(buyer()!, 'ผู้ซื้อสมมติ')
  await show(page({ bills }))
  await show(page({ bills, set: general }))
  expect([document.activeElement === buyer(), buyer()!.value]).toEqual([true, 'ผู้ซื้อสมมติ'])
  await act(async () => buyer()!.blur())
  expect([cart().buyer, buyer()!.value]).toEqual(['ผู้ซื้อสมมติ', 'ผู้ซื้อสมมติ'])
  await act(async () => buyer()!.focus())
  await scanInto(codeOf(3), 60, false)
  await act(async () => buyer()!.blur())
  expect([cart().buyer, box()!.textContent.includes('มีเลขเหมือน Barcode จึงไม่ใช้')]).toEqual(['ผู้ซื้อสมมติ', true])
  await click(anew()!)
  // Somebody new takes it, and the same one buys it (POS-04/S43).
  expect([cart().buyer, buyer()?.value, cart().lines.length]).toEqual(['ผู้ซื้อสมมติ', 'ผู้ซื้อสมมติ', 2])
})

const line = () => document.querySelector('[aria-label=สรุปการตรวจยา]')
test('SAF-04/S7 SAF-04/S9 only a bill with a drug has the line under the cart, and its button or the key opens the details', async () => {
  await mount(page())
  await scan(codeOf(1))
  expect([line(), text().includes('ไม่พบคำเตือนจากข้อมูลที่มี')]).toEqual([null, true])
  await scan(codeOf(10))
  await until(() => !!line())
  expect([line()!.textContent, line()!.previousElementSibling!.textContent.includes('Demo')]).toEqual([expect.stringMatching(/ จาก 1 ยา · ยังไม่ได้ตรวจ 4 เรื่อง · ควรถาม 7 ข้อดู$/), true])
  const isOpen = () => [...box()!.querySelectorAll('details')].filter(({ open }) => open).map((each) => each.textContent.includes('ตามเรื่องที่ตรวจ'))
  await click(find('[data-does=coverage]'))
  expect(isOpen()).toEqual([true])
  await close()
  expect(box()).toBeNull()
})
test('SAF-04/S8 SAF-04/S9 with nothing else to tell, the line of what was found does not say that there is none, and its key opens the details', async () => {
  const general = { ...drug, product: { ...drug.product, legalClass: 'general' as const } }
  await mount(page({ set: { ...set, products: [general] } }))
  await scan(codeOf(10))
  await until(() => !!line())
  expect([find('[aria-label=ผลตรวจของบิล]').textContent, text().includes('ไม่พบคำเตือน')]).toEqual(['', false])
  await press('c', { alt: true, code: 'KeyC' })
  expect([box()!.textContent.includes('ตามเรื่องที่ตรวจ'), text().includes('ไม่พบคำเตือน')]).toEqual([true, false])
})
