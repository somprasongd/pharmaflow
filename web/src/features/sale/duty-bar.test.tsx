// @vitest-environment happy-dom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { PinAnswer } from '@/local/approve'
import { openBills } from '@/local/open-bill'
import css from '@/app/styles.css?raw'
import { clock, codeOf, people, pharmacy, rightPin, staffName, withDrug } from '@/samples/sale'
import { click, find, mount, pass, press, scan } from '@/ui/testing'
import { DutyBar, DutyDialog, type Duty } from './duty-bar'
import { SalePage } from './sale-page'

// Everybody here is made up (samples/sale.tsx): 3 is the pharmacist in charge. Now is 24 Dec 2026, 15:00 in Thailand.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })
const [{ at }, hour] = [clock.now(), 3_600_000]
const only = 'ขายได้เฉพาะสินค้าที่ไม่ต้องมีเภสัชกร'
const charge = { staffId: 3, type: 'in_charge' as const, startsOn: '2026-01-01', endsOn: null, notifiedOn: null }
const staff = [{ id: 3, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }, { id: 4, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: false }]
const on = (staffId: number, since = at - hour, seen = since) => ({ staffId, since, seen })
const duty = (more: Partial<Duty> = {}): Duty => ({ posts: [charge, { ...charge, staffId: 4 }], on: [], pharmacists: [{ id: 3, name: 'เภสัชกรสมมติ ก' }, { id: 4, name: 'เภสัชกรสมมติ ข' }], goOn: async () => null, goOff: async () => null, ...more })
const text = () => document.body.textContent
const buttons = () => [...document.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).startsWith(name))!
const bar = (its: Duty) => <DutyBar duty={its} staff={staff} at={at} staffName={staffName} />
const dialog = (its: Duty, more = {}) => <DutyDialog duty={its} staff={staff} at={at} staffName={staffName} shop="สาขาสมมติ" now={() => at} checkPin={rightPin} isRefused={false} focusAfter={() => null} onClose={() => {}} {...more} />

test.each<[string, Partial<Duty>, string]>([
  ['nobody', {}, only],
  ['unknown who is on duty', { on: null }, `${only} · ไม่ทราบว่าใครลงเวรอยู่`],
  ['unknown who is in charge', { posts: null }, `${only} · ไม่ทราบว่าใครมีหน้าที่ปฏิบัติการของสาขานี้ · ต่อกับเซิร์ฟเวอร์ให้ได้ก่อน`],
  ['two', { on: [on(3), on(4, at - 25 * hour, at)] }, 'เภสัชกรสมมติ ก ลงเวรตั้งแต่ 14:00 น. · เภสัชกรสมมติ ข ลงเวรตั้งแต่ 23 ธ.ค. 2569 14:00'],
  ['one of two who does not count any more', { on: [on(3), on(4)], posts: [charge] }, 'เภสัชกรสมมติ ก ลงเวรตั้งแต่ 14:00 น. · เภสัชกรสมมติ ข ลงเวรตั้งแต่ 14:00 น. แต่ยังไม่นับ: วันนี้ไม่มีชื่อในรายการผู้มีหน้าที่ปฏิบัติการหรือผู้แทนของสาขานี้ · ให้เจ้าของดูรายการเมื่อต่อเซิร์ฟเวอร์ได้'],
  ['since yesterday', { on: [on(3, at - 24 * hour)] }, 'เภสัชกรสมมติ ก ยังอยู่หรือไม่ ลงเวรตั้งแต่ 23 ธ.ค. 2569 15:00'],
])('SYS-04/S30 SYS-04/S36 SYS-04/S38 SYS-04/S39 the bar with %s', async (_, its, words) => {
  await mount(bar(duty(its)))
  expect(find('[role=status]').textContent).toBe(words)
})
test('SYS-04/S35 only who may go on duty has a button, and the others say why and what to do', async () => {
  const pharmacists = [...duty().pharmacists, { id: 5, name: 'เภสัชกรสมมติ ค', why: 'เหตุผลสมมติ' }]
  const show = await mount(dialog(duty({ posts: [charge], on: [on(4)], pharmacists })))
  expect(buttons()).toEqual(['ปิด', 'ออกเวร เภสัชกรสมมติ ข', 'ลงเวร ใส่ PIN ของ เภสัชกรสมมติ ก', 'กลับไปขายต่อ', 'พิมพ์ป้าย'])
  expect(text()).toContain('เภสัชกรสมมติ ค ลงเวรไม่ได้: เหตุผลสมมติ')
  await show(dialog(duty({ on: null, posts: null })))
  expect(buttons()).toEqual(['ปิด', 'กลับไปขายต่อ'])
  expect(text()).toContain(`ไม่ทราบว่าใครลงเวรอยู่ · ${only}`)
  expect(text()).not.toContain('ยังไม่มีเภสัชกรลงเวร')
  await show(dialog(duty({ pharmacists: [], whyNobody: 'เหตุที่ไม่ทราบสมมติ' }), { isRefused: true }))
  expect([text().includes('เหตุที่ไม่ทราบสมมติ'), text().includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual([true, true])
})
test('SYS-04/S35 SYS-04/S33 what goes wrong after the PIN, or when they leave, is told and closes nothing', async () => {
  const onClose = vi.fn()
  const its = duty({ on: [on(3)], goOn: async () => 'เหตุที่ลงไม่ได้สมมติ', goOff: async () => 'เหตุที่ออกไม่ได้สมมติ' })
  await mount(dialog(its, { onClose }))
  await pass(750)
  await click(button('ลงเวร ใส่ PIN ของ เภสัชกรสมมติ ข'))
  await pass(750)
  for (const digit of '246810') await press(digit)
  await pass(300)
  expect(text()).toContain('เภสัชกรสมมติ ข ยังไม่ได้ลงเวรเหตุที่ลงไม่ได้สมมติ')
  await pass(750)
  await click(button('ออกเวร เภสัชกรสมมติ ก'))
  await pass(750)
  await click(button('ให้ เภสัชกรสมมติ ก ออกเวร'))
  expect(text()).toContain('เภสัชกรสมมติ ก ยังอยู่เวรเหตุที่ออกไม่ได้สมมติ')
  expect(onClose).not.toHaveBeenCalled()
})
test.each(['ย้อนกลับ', 'another', 'ปิด'])('SYS-04/S35 the answer to a PIN is only for whoever typed it, after %s it does nothing', async (goes) => {
  const answers: { id: number; is: (its: PinAnswer) => void }[] = []
  const [goOn, onClose] = [vi.fn(async () => null), vi.fn()]
  const checkPin = async (id: number) => new Promise<PinAnswer>((is) => { answers.push({ id, is }) })
  const choose = async (name: string) => { await click(button(`ลงเวร ใส่ PIN ของ ${name}`)); await pass(750); for (const digit of '246810') await press(digit); await pass(300) }
  const show = await mount(dialog(duty({ goOn }), { checkPin, onClose }))
  await pass(750)
  await choose('เภสัชกรสมมติ ก')
  await click(button(goes === 'ปิด' ? 'ปิด' : 'ย้อนกลับ'))
  if (goes === 'ปิด') { expect(onClose).toHaveBeenCalledOnce(); await show(null) }
  await pass(750)
  if (goes === 'another') await click(button('ลงเวร ใส่ PIN ของ เภสัชกรสมมติ ข'))
  answers[0]!.is({ proof: null })
  await pass(750)
  expect([goOn.mock.calls, onClose.mock.calls.length]).toEqual([[], goes === 'ปิด' ? 1 : 0])
  if (goes === 'ปิด') return
  if (goes === 'another') await click(button('ย้อนกลับ'))
  await pass(750)
  await choose('เภสัชกรสมมติ ข')
  answers[1]!.is({ proof: null })
  await pass(50)
  expect([answers.map(({ id }) => id), goOn.mock.calls]).toEqual([[3, 4], [[4, at, true]]])
})
test('SYS-04/S33 whoever is still there keeps the duty when that cannot be written', async () => {
  await mount(dialog(duty({ on: [on(3, at - 24 * hour)], goOn: async () => 'เหตุสมมติ' })))
  await pass(750)
  await click(button('ยังอยู่ ใส่ PIN'))
  await pass(750)
  for (const digit of '246810') await press(digit)
  await pass(300)
  expect(text()).toContain('ยังบันทึกไม่ได้ว่า เภสัชกรสมมติ ก ยังอยู่เหตุสมมติ')
})

const paper = () => [...document.querySelectorAll('body > .paper')].map((its) => its.textContent)
const sign = 'ขณะนี้ไม่มีเภสัชกรปฏิบัติหน้าที่จึงไม่ขายยาอันตรายและยาควบคุมพิเศษ'
const [remind, printer] = ['ถ้าไม่มีเภสัชกรอยู่ที่ร้าน ให้ปิดชั้นยาและติดป้าย', 'พิมพ์ป้าย']
/** Presses at the button to leave, and once more at what stands where it was: two presses that somebody meant as one. */
async function leaves(name = 'เภสัชกรสมมติ ก') {
  await pass(750)
  await click(button(`ออกเวร ${name}`))
  await pass(750)
  await click(button(`ให้ ${name} ออกเวร`))
}
test('SYS-04/S41 SYS-04/S44 SYS-04/S45 the last to leave is told of the shelf and can print the sign, which one press closes and a second press too soon does not', async () => {
  const [onClose, print] = [vi.fn(), vi.fn()]
  vi.stubGlobal('print', print)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const show = await mount(dialog(duty({ on: [on(3)] }), { onClose }))
  expect(paper()).toEqual([])
  await leaves()
  for (const its of ['กลับไปขายต่อ', printer]) await click(button(its))
  expect([onClose.mock.calls, print.mock.calls]).toEqual([[], []])
  for (const words of [remind, 'ด้วยวัสดุทึบ', 'เครื่องนี้ไม่รู้เวรของเครื่องอื่น']) expect(find('[role=dialog]').textContent).toContain(words)
  // Nothing else is on the paper: no name of a person, no number and no law.
  expect(paper()).toEqual([`${sign}สาขาสมมติ`])
  await pass(750)
  await click(button(printer))
  expect([print.mock.calls.length, text().includes('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')]).toEqual([1, true])
  print.mockImplementation(() => { dispatchEvent(new Event('beforeprint')) })
  await click(button(printer))
  expect([print.mock.calls.length, text().includes('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')]).toEqual([2, false])
  await click(button('กลับไปขายต่อ'))
  expect(onClose).toHaveBeenCalledOnce()
  await show(null)
  expect(paper()).toEqual([])
})
test.each<[string, Partial<Duty>, closes: number, isTold: boolean]>([
  ['another one still counts', { on: [on(3), on(4)] }, 1, false],
  ['the other one does not count any more', { on: [on(3), on(4)], posts: [charge] }, 0, true],
  ['leaving could not be kept', { on: [on(3)], goOff: async () => 'เหตุสมมติ' }, 0, false],
  ['the other one is here, but nobody knows who is in charge', { on: [on(3), on(4)], posts: null }, 0, false],
])('SYS-04/S42 whoever leaves is told of the shelf only when nobody counts here: %s', async (_, its, closes, isTold) => {
  const onClose = vi.fn()
  await mount(dialog(duty(its), { onClose }))
  await leaves()
  expect([onClose.mock.calls.length, text().includes(remind), paper().length]).toEqual([closes, isTold, isTold ? 1 : 0])
  expect(text().includes('ไม่ทราบว่ายังมีเภสัชกรที่มีหน้าที่อยู่เวรหรือไม่')).toBe(its.posts === null)
})
test('SYS-04/S43 SYS-04/S44 SYS-04/S45 the sign is there again as long as it is known that nobody counts, without the reminder', async () => {
  const one = { pharmacists: [duty().pharmacists[0]!] }
  const show = await mount(dialog(duty(one), { shop: null }))
  // With one who can go on duty the pad is there at once.
  expect([text().includes('ใส่ PIN เพื่อลงเวร'), buttons().includes(printer), paper(), text().includes(remind)]).toEqual([true, true, [sign], false])
  for (const its of [{ on: [on(3)] }, { on: null }, { posts: null }, { on: [on(3)], posts: null }]) {
    await show(dialog(duty({ ...one, ...its })))
    expect([buttons().includes(printer), paper()]).toEqual([false, []])
  }
})
test('SYS-04/S44 SYS-04/S45 the sign is the only thing on A4 paper, in the light scheme, and gives way to a receipt', async () => {
  const style = document.head.appendChild(document.createElement('style'))
  const { device } = (window as unknown as { happyDOM: { settings: { device: { mediaType: string } } } }).happyDOM.settings
  /** The rules once more: happy-dom keeps what it made of them for the other kind. */
  const onto = (type: string) => { device.mediaType = type; style.textContent = css.slice(css.indexOf('@page paper')) }
  onTestFinished(() => { style.remove(); device.mediaType = 'screen' })
  const show = await mount(dialog(duty()))
  const shown = () => [...document.body.children].filter((its) => getComputedStyle(its).display !== 'none').map((its) => its.className)
  onto('screen')
  expect(shown()).not.toContain('paper')
  onto('print')
  expect(shown()).toEqual(['paper'])
  // happy-dom reads no Canvas or CanvasText, which are dark on light in this scheme.
  expect(getComputedStyle(find('.paper')).colorScheme).toBe('light')
  expect(style.textContent).toMatch(/^@page paper \{\s+size: A4;/)
  await show(dialog(duty(), { isCovered: true }))
  expect(paper()).toEqual([])
})
test('SYS-04/S48 the panel says that money may have come in, and also who is not on duty', async () => {
  const bills = openBills()
  await mount(<SalePage set={withDrug()} shop={{ ...pharmacy, staff, posts: [charge], onDuty: [] }} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} bills={bills} checkPin={rightPin} noDuty={{ title: 'ยังไม่ได้ลงเวรสมมติ', text: 'เหตุสมมติ' }} />)
  await scan(codeOf(10))
  await act(async () => { bills.take('bill-1', people[0]!.id, [{ channel: 'ช่องทางสมมติ', amount: 4_500 } as never]) })
  await click(button('ตรวจก่อนรับเงิน'))
  for (const words of ['เงินที่ลูกค้าโอนหรือรูดแล้ว อย่ารับซ้ำ', 'ยังไม่ได้ลงเวรสมมติ']) expect(find('[role=dialog]').textContent).toContain(words)
})

/** The page to sell on, with a list of who is on duty that somebody else keeps, as the program does. */
test.each([['nobody', [], [true, true]], ['another pharmacist', [4], [true, false]]])('SYS-04/S37 SYS-04/S34 when the pharmacist leaves and %s stays, what they confirmed of drugs is gone, also when they come back, and the goods stay', async (_, others, left) => {
  let set!: (ids: number[]) => void
  const [pins, bills] = [vi.fn(), openBills()]
  function Till() {
    const [onDuty, setOnDuty] = useState<number[]>(others)
    set = setOnDuty
    return <SalePage set={withDrug()} shop={{ ...pharmacy, staff, posts: [charge, { ...charge, staffId: 4 }], onDuty }} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} bills={bills} checkPin={rightPin} onDutyPin={(id, when, isNew) => { pins(id, when, isNew); if (isNew) setOnDuty((all) => [...all, id]) }} />
  }
  const show = async (ids: number[]) => { set(ids); await pass(50) }
  const panel = async () => { await click(button('ตรวจก่อนรับเงิน')); const its = document.querySelector('[role=dialog]')!.textContent; await press('Escape'); await pass(50); return ['รอคนอนุญาต', 'ไม่มีเภสัชกรลงเวร'].map((words) => its.includes(words)) }
  await mount(<Till />)
  await scan(codeOf(10))
  expect(await panel()).toEqual(left)
  await click(button('ตรวจก่อนรับเงิน'))
  await pass(750)
  await click(button('ใส่ PIN ของ เภสัชกรสมมติ'))
  for (const key of '246810') await press(key)
  await pass(300)
  await press('Escape')
  expect([await panel(), pins.mock.calls]).toEqual([[false, false], [[3, at, true]]])
  await show(others)
  expect(await panel()).toEqual(left)
  await show([...others, 3])
  expect([await panel(), document.querySelectorAll('ul[aria-label=ตะกร้า] > li').length]).toEqual([[true, false], 1])
})
test('SYS-04/S34 a pharmacist who sells goes on duty with a PIN that confirms nothing else', async () => {
  const pins = vi.fn()
  function Till() {
    const [onDuty, setOnDuty] = useState<number[]>([])
    return <SalePage set={withDrug()} shop={{ ...pharmacy, staff, posts: [charge], onDuty }} person={people.find(({ id }) => id === 3)!} clock={clock} billId="bill-1" staffName={staffName} checkPin={rightPin} onDutyPin={(...its) => { pins(...its); setOnDuty([its[0]]) }} />
  }
  await mount(<Till />)
  await scan(codeOf(10))
  await click(button('ตรวจก่อนรับเงิน'))
  await pass(750)
  expect(text()).toContain('ไม่มีเภสัชกรลงเวร')
  await click(button('ใส่ PIN ของ เภสัชกรสมมติ'))
  for (const key of '246810') await press(key)
  await pass(300)
  expect([pins.mock.calls, text().includes('ไม่มีเภสัชกรลงเวร')]).toEqual([[[3, at, true]], false])
})
