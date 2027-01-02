// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { setAnswer, setCustomer, setNames, setQuantity, setUnit } from '@/local/cart'
import { openBills, type OpenBill } from '@/local/open-bill'
import { clock, codeOf, drug, goods, lot, people, pharmacy, rightPin, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { SoldDialog } from './pay-dialog'
import { SalePage } from './sale-page'
import type { Sale } from './use-sale'

let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))

// Every name, number and drug is made up. 31 and 32 are specially controlled, 10 is a dangerous drug, and 1 is no drug.
const special = [31, 32].map((id) => thing(id, `Demo Special ${id} (สมมติ)`, { product: { ...drug.product, legalClass: 'special' } }))
const setWith = (takesPrescriptions: boolean | undefined) => {
  const its = setOf([...goods, drug, ...special], [1, 10, 31, 32].map((id) => lot(id, id)))
  return { ...its, settings: { ...its.settings, ...(takesPrescriptions === undefined ? {} : { takesPrescriptions }) } }
}
const till = { shopId: 1, deviceId: 1 }
const onDuty = { ...pharmacy, onDuty: [3] }
type Props = Partial<ComponentProps<typeof SalePage>>
const page = (its: Props = {}) => <SalePage set={setWith(true)} shop={onDuty} person={people[2]!} clock={clock} billId="bill-1" staffName={staffName} onPay={async () => 'back'} {...its} />

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const box = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')].find((each) => each.textContent.includes('ใบสั่งยาของบิลนี้'))
const named = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>('button')].find((each) => (typeof name === 'string' ? each.textContent === name : name.test(each.textContent)))
const field = (label: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent === label); return its && (document.getElementById(its.htmlFor) as HTMLInputElement) }
const radio = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!
const ticks = () => [...box()!.querySelectorAll<HTMLElement>('[role=checkbox]')]
/** The words beside it: happy-dom would press the box twice. */
const tick = (i: number) => click(ticks()[i]!.closest('label')!.lastElementChild as HTMLElement)
const ticked = () => ticks().map((each) => each.getAttribute('aria-checked'))
const row = () => document.querySelector('[aria-label=ใบสั่งยาของบิล]')?.textContent
const write = async (words: string) => { for (const letter of words) await press(letter) }
const cartIn = (bills: ReturnType<typeof openBills>) => (bills.of(till) as OpenBill).cart
const change = (command: Parameters<Sale['run']>[1]) => act(async () => sale.run('ลอง', command))
const customer = (n: number) => ({ key: `00000000-0000-4000-8000-00000000000${n}`, name: `ลูกค้าสมมติ ${n}`, phoneEnd: null })
const waits = () => sale.result.stops.filter((f) => f.gate === 4).length
const noted = () => ({ seal: sale.cart.prescription?.seal, keys: sale.cart.prescription?.keys })
const saved = async () => { await press('Enter'); await until(() => expect(box()).toBeUndefined()) }
const save = async () => { await click(named('บันทึกใบสั่ง')!); await until(() => expect(box()).toBeUndefined()); await pass(50) }
async function fill(more: Record<string, string> = {}, profession = 'แพทย์') {
  await click(named(/^(ใบสั่งยา|มีใบสั่ง)$/)!)
  for (const [label, words] of Object.entries({ ชื่อผู้สั่งยา: 'ผู้สั่งสมมติ', ...more })) await choose(field(label)!, words)
  await click(radio(profession))
}
const gates = async () => { await press('F4'); await pass(1_000); return document.querySelector('[role=dialog]')?.textContent ?? '' }
async function open(its: Props = {}) {
  const bills = openBills()
  const show = await mount(page({ bills, ...its }))
  return { bills, show: (more: Props) => show(page({ bills, ...its, ...more })) }
}

test('POS-07/S120 S123 three presses more and the keyboard alone: name, profession, number, Enter', async () => {
  const { bills } = await open()
  await scan(codeOf(31))
  expect(await gates()).toContain('ยาควบคุมพิเศษต้องมีใบสั่งยา')
  await click(named('ใส่ใบสั่งยา')!)
  expect([document.activeElement === field('ชื่อผู้สั่งยา'), ticked()]).toEqual([true, ['true']])
  await write('Somebody')
  await press('Tab')
  await press(' ')
  expect(radio('แพทย์').getAttribute('aria-checked')).toBe('true')
  for (let i = 0; i < 4 && document.activeElement !== field('เลขใบสั่ง'); i++) await press('Tab')
  await write('12/3456')
  await saved()
  expect(cartIn(bills).prescription).toMatchObject({ prescriberName: 'Somebody', prescriberProfession: 'physician', prescriptionNo: '12/3456', patientName: null, keys: [1] })
  expect(row()).toContain('ใบสั่งยาครอบ Demo Special 31 (สมมติ) 500 mg 1 แผง')
  expect(text()).not.toContain('Somebody')
  expect(await gates()).not.toContain('ยาควบคุมพิเศษต้องมีใบสั่งยา')
})

test('POS-07/S121 without a server that takes one there is no button, and the gate says why', async () => {
  for (const takes of [undefined, false]) {
    const show = await mount(page({ set: setWith(takes), billId: `bill-${takes}` }))
    await scan(codeOf(31))
    expect([named('ใบสั่งยา'), named('พักบิล')]).toEqual([undefined, undefined])
    expect(await gates()).toContain('เซิร์ฟเวอร์ยังรับใบสั่งยาไม่ได้')
    expect(named('ใส่ใบสั่งยา')).toBeUndefined()
    await show(null)
  }
})

test('POS-07/S122 it starts with who takes the drug and their age, and changes neither', async () => {
  await open()
  await scan(codeOf(31))
  await change((its, now) => setNames(its, now, { ...its, receiver: 'คนสมมติ หนึ่ง' }))
  await change((its, now) => setAnswer(its, now, 'age', { is: 'yes', years: 4, months: 5 }))
  await fill()
  expect(['ชื่อผู้ป่วย', 'อายุ (ปี)', 'เดือน'].map((label) => field(label)!.value)).toEqual(['คนสมมติ หนึ่ง', '4', '5'])
  await choose(field('อายุ (ปี)')!, '40')
  await save()
  expect(sale.cart).toMatchObject({ receiver: 'คนสมมติ หนึ่ง', answers: { age: { years: 4, months: 5 } }, prescription: { patientName: 'คนสมมติ หนึ่ง', patientYears: 40, patientMonths: null, patientAddress: null, prescriberPlace: null } })
})
test('POS-07/S122 an age that was asked of another name is not filled in', async () => {
  await open()
  await scan(codeOf(31))
  await change((its, now) => setNames(its, now, { ...its, receiver: 'คนสมมติ หนึ่ง' }))
  await change((its, now) => setAnswer(its, now, 'age', { is: 'yes', years: 4, months: 5 }))
  await change((its, now) => setNames(its, now, { ...its, receiver: 'คนสมมติ สอง' }))
  await fill()
  expect(['ชื่อผู้ป่วย', 'อายุ (ปี)'].map((label) => field(label)!.value)).toEqual(['คนสมมติ สอง', ''])
})

test('POS-07/S123 only what needs one is ticked at first, and what comes later only when somebody says so', async () => {
  await open()
  for (const id of [1, 10, 31]) await scan(codeOf(id))
  await fill()
  // Of what is no drug nobody asks.
  expect([ticks().map((each) => each.closest('label')?.textContent ?? ''), ticked()]).toEqual([[expect.any(String), expect.any(String)], ['false', 'true']])
  await save()
  await scan(codeOf(32))
  expect(sale.cart.prescription!.keys).toEqual([3])
  const seal = noted().seal
  const asked = await gates()
  expect(asked).toContain('กั้น 1 ข้อกั้น: ยาควบคุมพิเศษนี้ไม่อยู่ในใบสั่งยาของบิลDemo Special 32 (สมมติ)')
  await click(named('อยู่ในใบสั่งนี้')!)
  await pass(1_000)
  expect(noted()).toEqual({ seal, keys: [3, 4] })
  expect(document.querySelector('[role=dialog]')!.textContent).not.toContain('ไม่อยู่ในใบสั่งยา')
})
test('POS-07/S123 it opens again with what was said, also of a drug that came since', async () => {
  await open()
  await scan(codeOf(31))
  await fill()
  await save()
  await scan(codeOf(32))
  await click(named('มีใบสั่ง')!)
  expect([field('ชื่อผู้สั่งยา')!.value, ticked()]).toEqual(['ผู้สั่งสมมติ', ['true', 'false']])
})

test('POS-07/S124 without a prescriber, a profession or a drug nothing is kept, and it says where', async () => {
  await open()
  await scan(codeOf(31))
  await click(named('ใบสั่งยา')!)
  await tick(0)
  await click(named('บันทึกใบสั่ง')!)
  await settled()
  expect([box()!.textContent.includes('ไม่มีชื่อถือว่าไม่มีใบสั่ง'), box()!.textContent.includes('เลือกวิชาชีพตามใบสั่ง'), box()!.textContent.includes('กั้น: เลือกยาอย่างน้อย 1 รายการ')]).toEqual([true, true, true])
  expect([document.activeElement === field('ชื่อผู้สั่งยา'), sale.cart.prescription]).toEqual([true, null])
})
test('POS-07/S124 of another profession it says at once that it is not kept, whatever it is for', async () => {
  await open()
  await scan(codeOf(10))
  await fill({}, 'อื่น')
  await tick(0)
  expect([box()!.textContent.includes('โปรแกรมยังไม่เก็บใบสั่งของวิชาชีพอื่น'), box()!.textContent.includes('ใบสั่งนี้จะไม่ไปกับบิล')]).toEqual([true, true])
  await click(named('บันทึกใบสั่ง')!)
  await act(async () => box()!.querySelector('form')!.requestSubmit())
  await settled()
  expect([!!box(), sale.cart.prescription]).toEqual([true, null])
})

test.each([5, 60])('POS-07/S125 a scan over it saves nothing and sells nothing, with %i ms between the keys', async (after) => {
  await open()
  await scan(codeOf(31))
  await fill()
  for (const label of ['เลขใบสั่ง', 'ชื่อผู้สั่งยา', 'ชื่อผู้ป่วย']) {
    await act(async () => field(label)!.focus())
    const before = field(label)!.value
    for (const [i, key] of [...codeOf(1)].entries()) await press(key, { after: i ? after : 600 })
    await press('Enter', { after })
    await settled()
    await pass(600)
    // A fast one the page knows by itself, and takes its digits out again. Those of a slow one stay until somebody does.
    if (after === 5) expect([field(label)!.value, box()!.textContent.includes('กลับมาที่บิลแล้วยิงใหม่')], label).toEqual([before, true])
    else {
      expect(field(label)!.value, label).toContain(codeOf(1))
      await click(named('บันทึกใบสั่ง')!)
      await settled()
      expect(field(label)!.getAttribute('aria-invalid'), label).toBe('true')
    }
    expect([!!box(), sale.cart.lines.length, sale.cart.prescription], label).toEqual([true, 1, null])
    await choose(field(label)!, before)
  }
  await save()
  expect(sale.cart.prescription).toMatchObject({ prescriberName: 'ผู้สั่งสมมติ', prescriptionNo: null })
})
test('POS-07/S125 a long number that is no barcode of the shop is a number of a prescription', async () => {
  await open()
  await scan(codeOf(31))
  await fill({ เลขใบสั่ง: '25690001234' })
  await save()
  expect(sale.cart.prescription!.prescriptionNo).toBe('25690001234')
})

test('POS-07/S126 what is missing is one warning, and filling it in needs no second look', async () => {
  await open()
  await scan(codeOf(31))
  await fill()
  await save()
  const lacks = () => sale.newOf(sale.result).filter((f) => f.gate === 10).length
  const edit = async (more: Record<string, string>) => { await fill(more); await save() }
  expect([sale.result.checked.findings.filter((f) => f.gate === 10).length, lacks()]).toEqual([1, 1])
  expect(await gates()).toContain('ใบสั่งยา')
  await press('Escape')
  await pass(50)
  await act(async () => sale.note(sale.result))
  const isSeen = lacks() === 0
  await edit({ เลขใบสั่ง: '12/3456' })
  const filled = lacks()
  await edit({ ชื่อผู้สั่งยา: 'ผู้สั่งสมมติ สอง' })
  expect([isSeen, filled, lacks()]).toEqual([true, 0, 1])
})

test('POS-07/S127 whoever confirms sees what it is for, and a change after that needs a new PIN', async () => {
  await open({ person: people[0]!, checkPin: rightPin })
  await scan(codeOf(31))
  await fill()
  await save()
  await gates()
  await click(named(/^ใส่ PIN ของ เภสัชกรสมมติ/)!)
  await pass(50)
  const shown = text()!
  expect([shown.includes('บิลนี้มีใบสั่งยา ดูใบสั่งตัวจริงก่อนยืนยัน'), shown.includes('Demo Special 31 (สมมติ) 500 mg 1 แผง'), shown.includes('แก้ใบสั่งหรือเพิ่มยาที่ใบสั่งครอบหลังจากนี้ ต้องยืนยันเรื่องยาใหม่')]).toEqual([true, true, true])
  await write('246810')
  await press('Enter')
  await until(async () => { await pass(50); expect(sale.approvals.length).toBe(1) })
  await pass(1_000)
  await press('Escape')
  await pass(50)
  expect(waits()).toBe(0)
  await click(named('มีใบสั่ง')!)
  expect(box()!.textContent).toContain('เภสัชกรยืนยันบิลนี้แล้ว')
  await save()
  expect(waits(), 'nothing changed').toBe(0)
  await fill({ เลขใบสั่ง: '12/3456' })
  await save()
  expect(waits()).toBe(1)
  expect(await gates()).toContain('ใบสั่งยาหรือยาที่ใบสั่งครอบเปลี่ยน')
})

test('POS-07/S128 the page says what it is for and how much, and never of whom', async () => {
  await open()
  await scan(codeOf(31))
  await fill({ ชื่อผู้ป่วย: 'ผู้ป่วยสมมติ' })
  await save()
  await change((its, now) => setQuantity(its, now, 1, 3))
  expect(row()).toContain('Demo Special 31 (สมมติ) 500 mg 3 แผง')
  expect([text()!.includes('ผู้ป่วยสมมติ'), text()!.includes('ผู้สั่งสมมติ')]).toEqual([false, false])
})

test('POS-07/S129 another name than who takes the drug is a warning, and stops nothing', async () => {
  await open()
  await scan(codeOf(31))
  await fill({ ชื่อผู้ป่วย: 'คนสมมติ หนึ่ง' })
  await save()
  const differs = 'ชื่อผู้ป่วยในใบสั่งไม่ตรงกับผู้รับยาของบิล'
  const stops = sale.result.stops.length
  for (const [receiver, is] of [[null, false], ['คนสมมติ  หนึ่ง', false], ['คนสมมติ สอง', true]] as const) {
    await change((its, now) => setNames(its, now, { ...its, receiver }))
    expect([text()!.includes(differs), !!sale.cart.prescription, sale.result.stops.length], `${receiver}`).toEqual([is, true, stops])
  }
})

test('POS-07/S130 for another customer it is gone, and the page says so until somebody knows', async () => {
  await open()
  await scan(codeOf(31))
  await change((its, now) => setCustomer(its, now, customer(1)))
  await fill()
  await save()
  await change((its, now) => setCustomer(its, now, customer(1)))
  expect(!!sale.cart.prescription).toBe(true)
  await change((its, now) => setCustomer(its, now, customer(2)))
  expect([sale.cart.prescription, text()!.includes('ใบสั่งยาที่กรอกไว้หายแล้ว')]).toEqual([null, true])
  await click(named('กรอกใหม่')!)
  expect([field('ชื่อผู้สั่งยา')!.value, field('ชื่อผู้ป่วย')!.value]).toEqual(['', 'ลูกค้าสมมติ 2'])
  await press('Escape')
  await click(named('รับทราบ')!)
  expect(text()).not.toContain('ใบสั่งยาที่กรอกไว้หายแล้ว')
})

test('POS-07/S131 a product that was merged, or a unit that joins another line, says that it is not covered any more', async () => {
  const { show } = await open()
  await scan(codeOf(10))
  await fill()
  await tick(0)
  await save()
  const its = setWith(true)
  const products = its.products.filter(({ id }) => id !== 10).map((each) => (each.id === 32 ? { ...each, product: drug.product, replaces: [{ productId: 10, tillId: null, unitId: 320, factor: 1 }] } : each))
  await show({ set: { ...its, position: 2, products } as never })
  await pass(50)
  expect([sale.cart.lines.map((l) => l.productId), sale.cart.prescription!.keys]).toEqual([[32], []])
  expect([text()!.includes('ใบสั่งยาไม่ครอบสินค้าที่เปลี่ยนไป'), row()]).toEqual([true, expect.stringContaining('ไม่ครอบรายการใด')])
})
test('POS-07/S131 a unit that joins a line that is not covered', async () => {
  await open()
  await scan(codeOf(31))
  await fill()
  await save()
  await scan(codeOf(31, 2))
  await change((its, now) => setUnit(its, now, 1, 311))
  expect([sale.cart.lines.length, sale.cart.prescription!.keys, text()!.includes('ใบสั่งยาไม่ครอบสินค้าที่เปลี่ยนไป')]).toEqual([1, [], true])
})

test('POS-07/S132 taken out it stops gate 5 again and nobody says that it was lost, and nobody else changes it', async () => {
  const { show } = await open()
  await scan(codeOf(31))
  const stops = () => sale.result.stops.filter((f) => f.gate === 5).length
  await fill()
  await save()
  expect(stops()).toBe(0)
  await show({ person: people[1]! })
  expect([named('มีใบสั่ง'), named('แก้ใบสั่ง')]).toEqual([undefined, undefined])
  await show({ person: people[2]! })
  await click(named('แก้ใบสั่ง')!)
  await click(named('เอาใบสั่งออก')!)
  expect([stops(), sale.cart.prescription, text()!.includes('หายแล้ว')]).toEqual([1, null, false])
})

test('POS-07/S106 what goes on as another bill is without its prescription, and the page says so', async () => {
  const { bills } = await open({ onPay: async (bill) => { bill.renew(); return 'back' } })
  await scan(codeOf(31))
  await fill()
  await save()
  await gates()
  await click(named(/^รับทราบและรับเงิน/)!)
  await until(() => expect(cartIn(bills).id).not.toBe('bill-1'))
  expect([sale.cart.lines.length, sale.cart.prescription, text()!.includes('ใบสั่งยาที่กรอกไว้หายแล้ว')]).toEqual([1, null, true])
})

test('POS-07/S133 a bill that was kept before says which prescription it has, when somebody changed it since', async () => {
  const { bills } = await open()
  for (const id of [31, 32]) await scan(codeOf(id))
  await fill()
  await save()
  const { seal } = sale.cart.prescription!
  const names = ['Demo Special 31 (สมมติ)', 'Demo Special 32 (สมมติ)']
  /** What the box says after the same bill was found. */
  const told = async (prescribed?: { lines: number[]; seal: string }, how: 'again' | 'sold' = 'again') => {
    const bill = { id: 'bill-1', content: { no: 'RX-1', total: 9_000, payments: [], lines: names.map((name, i) => ({ name, unitName: 'แผง', product: 31 + i, unit: 310 + i * 10, factor: 1, qty: 1, total: 4_500 })), ...(prescribed && { prescribed }) } } as unknown as KeptBill
    await act(async () => bills.tellSold(bill, how))
    const show = await mount(<SoldDialog sold={bills.justSold()!} set={null} now={() => 0} by={3} isRefused={false} staffName={staffName} onSeen={() => {}} focusAfter={() => null} />)
    const shown = text()!
    await show(null)
    return [shown.includes('บิลนี้เก็บใบสั่งยาที่ใส่ตอนรับเงินครั้งก่อน'), shown.includes('บิลนี้ไม่มีใบสั่งยา'), /ครั้งก่อนครอบ (.*?) · ที่แก้/.exec(shown)?.[1]]
  }
  const quiet = [false, false, undefined]
  const both = names.join(' · ')
  expect([await told({ lines: [1, 2], seal }), await told({ lines: [1], seal }), await told(), await told(undefined, 'sold')], 'the same, for less, and none').toEqual([quiet, [true, false, names[0]], [false, true, undefined], quiet])
  await fill({ เลขใบสั่ง: '12/3456' })
  await save()
  expect(await told({ lines: [1, 2], seal })).toEqual([true, false, both])
  await click(named('มีใบสั่ง')!)
  await click(named('เอาใบสั่งออก')!)
  expect([await told({ lines: [1, 2], seal }), await told()]).toEqual([[true, false, both], quiet])
})

test('POS-07/S134 when the server takes none any more before the payment, the page says that it does not go with the bill', async () => {
  const { show } = await open()
  await scan(codeOf(10))
  await fill()
  await tick(0)
  await save()
  const words = 'ใบสั่งยาที่กรอกไว้จะไม่ไปกับบิลนี้'
  expect(text()).not.toContain(words)
  await show({ set: setWith(false) })
  expect([text()!.includes(words), named('แก้ใบสั่ง'), !!sale.result.bill.prescription, sale.result.stops.filter((f) => f.gate === 5)]).toEqual([true, undefined, false, []])
})
