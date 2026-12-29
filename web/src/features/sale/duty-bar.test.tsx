// @vitest-environment happy-dom
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { PinAnswer } from '@/local/approve'
import { openBills } from '@/local/open-bill'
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
const dialog = (its: Duty, more = {}) => <DutyDialog duty={its} staff={staff} at={at} staffName={staffName} now={() => at} checkPin={rightPin} isRefused={false} focusAfter={() => null} onClose={() => {}} {...more} />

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
  expect(buttons()).toEqual(['ปิด', 'ออกเวร เภสัชกรสมมติ ข', 'ลงเวร ใส่ PIN ของ เภสัชกรสมมติ ก', 'กลับไปขายต่อ'])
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
