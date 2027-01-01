// @vitest-environment happy-dom
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clock, codeOf, goods, lot, people, pharmacy, priced, setOf, staffName } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up (samples/sale.tsx). Today is 24 December 2026.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); localStorage.clear() })
afterEach(() => { vi.useRealTimers() })

type Props = ComponentProps<typeof SalePage>
// 1 has three good lots, one that is held and one that expired. Nobody knows the day of what there is of 3 and 11. 8 has too few.
const lots = [lot(11, 1, { expiresOn: '2027-08-31', sellable: 2 }), lot(12, 1, { expiresOn: '2027-09-30', sellable: 1 }), lot(13, 1, { lotNo: null }), lot(14, 1, { expiresOn: '2028-01-31', sellable: 0, quarantined: 4 }), lot(15, 1, { expiresOn: '2026-12-23' }),
  lot(31, 3, { expiresOn: null }), lot(111, 11, { expiresOn: null }), lot(81, 8, { sellable: 1 })]
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name || each.getAttribute('aria-label')?.startsWith(name))!
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const line = (i = 0) => document.querySelectorAll('ul[aria-label=ตะกร้า] > li')[i]?.textContent ?? ''
const warns = () => document.querySelector('ul[aria-label=ตะกร้า]')!.textContent.split('ไม่ทราบวันหมดอายุของ Lot ที่จะตัด').length - 1
const day = () => document.querySelector<HTMLInputElement>('[role=dialog] input[type=date]')!
const card = (words: string) => [...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')].find((each) => each.textContent?.includes(words))!
const open = async (i = 0) => { await click(document.querySelectorAll<HTMLElement>('[data-does=lot]')[i]!); await pass(20) }
const use = async () => { await click(button('ใช้ตามนี้')); await pass(20) }
const selling = (...ids: number[]) => sellingFrom(lots, ...ids)
async function sellingFrom(all: typeof lots, ...ids: number[]) {
  const onPay = vi.fn<NonNullable<Props['onPay']>>(async () => 'back')
  const show = await mount(<SalePage set={setOf([...goods, ...priced], all)} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} onPay={onPay} />)
  for (const id of ids) await scan(codeOf(id))
  /** What is sold, after one press. */
  const pay = async () => { await click(button('ไปรับเงิน')); return onPay.mock.calls.at(-1)?.[0].checked.bill.lines.map(({ picked, newLotExpiresOn }) => [picked, newLotExpiresOn]) }
  return { onPay, pay, show }
}

test('POS-02/S173 each line says what it takes, by the number on the box, and nothing has to be pressed', async () => {
  const { pay } = await selling(1)
  expect(line()).toContain('Lot DEMO-11 หมดอายุ 08/70')
  for (const id of [1, 1, 8, 8]) await scan(codeOf(id))
  // Nobody can say of 8, as there are too few.
  expect([line().includes('Lot DEMO-11 หมดอายุ 08/70 (2 แผง) · Lot DEMO-12 หมดอายุ 09/70 (1 แผง)'), line(1).includes('DEMO-81'), line(1).includes('ของไม่พอ')]).toEqual([true, false, true])
  await scan(codeOf(1))
  expect(line()).toContain('(1 แผง) · อีก 1 Lot')
  await scan(codeOf(3))
  expect(line(2)).toContain('Lot DEMO-31 หมดอายุ ไม่ทราบ')
  expect(await pay()).toEqual([[null, null], [null, null], [null, null]])
})

test('POS-02/S174 another lot with the keys alone, what may not be sold is told apart, and another quantity takes the choice back', async () => {
  const { pay } = await selling(1)
  await press('l', { code: 'KeyL', alt: true })
  await pass(20)
  expect(document.activeElement).toBe(card('ให้โปรแกรมเลือก'))
  expect([...document.querySelectorAll('[role=dialog] [role=radio]')].map((each) => each.textContent)).toEqual(['ให้โปรแกรมเลือก · หมดอายุก่อนขายก่อน', 'Lot DEMO-11หมดอายุ 31 ส.ค. 2570 · เหลือ 2 แผง', 'Lot DEMO-12หมดอายุ 30 ก.ย. 2570 · เหลือ 1 แผง', expect.stringMatching(/^Lot ไม่ทราบหมดอายุ .* เหลือ 100 แผง$/)])
  expect(dialog()).toMatch(/ห้ามขาย.*Lot DEMO-15 · หมดอายุ 23 ธ\.ค\. 2569 · หมดอายุแล้วLot DEMO-14 · หมดอายุ 31 ม\.ค\. 2571 · กักไว้/)
  await press('ArrowDown')
  await press('ArrowDown')
  await press('Enter')
  await pass(20)
  expect([dialog(), document.activeElement, line().includes('Lot DEMO-12 หมดอายุ 09/70 · เลือกเอง')]).toEqual(['', find('[role=combobox]'), true])
  expect(await pay()).toEqual([[[{ lotId: 12, quantity: 1 }], null]])
  await scan(codeOf(1))
  expect([line().includes('DEMO-12'), line(1).includes('DEMO-11'), line(1).includes('เลือกเอง')]).toEqual([true, true, false])
  await click(button('เพิ่ม Demo Alpha'))
  expect([line().includes('เลือกเอง'), document.body.textContent.includes('ถูกล้างเพราะตะกร้าเปลี่ยน: Lot ที่เลือกไว้')]).toEqual([false, true])
  await open()
  expect(card('DEMO-12').textContent).toContain('น้อยกว่าที่ขาย 1 แผง')
  await click(card('DEMO-11'))
  await use()
  expect(line()).toContain('DEMO-11 หมดอายุ 08/70 · เลือกเอง')
  await open()
  await click(card('ให้โปรแกรมเลือก'))
  await use()
  expect(line()).not.toContain('เลือกเอง')
})

test('POS-02/S175 POS-02/S176 an unknown day is warned of once in the bill and stops nothing, and the day on the box ends it', async () => {
  const { pay } = await selling(1, 3, 11)
  expect([warns(), line(1).includes('ไม่ทราบวันหมดอายุของ Lot ที่จะตัด 2 รายการ')]).toEqual([1, true])
  expect(await pay()).toHaveLength(3)
  await click(button('ใส่วันบนกล่องของ Demo Gamma'))
  await pass(20)
  await choose(day(), '2570-01-31')
  await use()
  expect(dialog()).toContain('ปีในช่องนี้เป็น ค.ศ.')
  await choose(day(), '2028-01-31')
  await use()
  expect([dialog(), line(1).includes('วันบนกล่อง 01/71'), warns(), line(2).includes('ไม่ทราบวันหมดอายุของ Lot ที่จะตัด')]).toEqual(['', true, 1, true])
  await open(2)
  await choose(day(), '2026-12-24')
  await use()
  expect([warns(), await pay()]).toEqual([0, [[null, null], [null, '2028-01-31'], [null, '2026-12-24']]])
  await open(1)
  await choose(day(), '')
  await use()
  expect([warns(), line(1).includes('วันบนกล่อง 01/71')]).toEqual([1, false])
})

test('POS-02/S175 a day that is over is told before it is used, and then stops the bill', async () => {
  const { onPay, pay } = await selling(1)
  await open()
  await choose(day(), '2026-12-23')
  expect(dialog()).toContain('วันนี้ผ่านไปแล้ว อย่าขายกล่องนี้')
  await use()
  await pay()
  expect([onPay.mock.calls.length, dialog().includes('วันบนกล่องหมดอายุแล้ว')]).toEqual([0, true])
})

test('POS-02/S174 whoever does not sell the bill chooses nothing, and a scan over the dialog is told there', async () => {
  const { show } = await selling(1)
  await open()
  await scan(codeOf(3))
  expect([dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), line(1)]).toEqual([true, ''])
  await show(<SalePage set={setOf([...goods, ...priced], lots)} shop={pharmacy} person={people[1]!} clock={clock} billId="bill-1" staffName={staffName} />)
  expect([dialog().includes('จึงเลือก Lot ไม่ได้'), button('ใช้ตามนี้')]).toEqual([true, undefined])
})

test('POS-02/S174 the lots are in the order in which they expire, none that is sold out is called barred, and what other lines chose is taken off', async () => {
  await sellingFrom([lot(11, 1, { expiresOn: null, sellable: 5 }), lot(12, 1, { expiresOn: '2028-01-31', sellable: 3 }), lot(13, 1, { expiresOn: '2027-08-31', sellable: 1 }), lot(14, 1, { sellable: 0 })], 1)
  await open()
  await click(card('DEMO-12'))
  await use()
  for (const id of [1, 1]) await scan(codeOf(id))
  await open(1)
  expect([...document.querySelectorAll('[role=dialog] [role=radio]')].slice(1).map((each) => each.textContent?.match(/DEMO-\d\d|เหลือ.*/g))).toEqual([['DEMO-13', expect.stringMatching(/^เหลือ 1 แผง/)], ['DEMO-12', 'เหลือ 2 แผง'], ['DEMO-11', 'เหลือ 5 แผง']])
  expect([dialog().includes('ห้ามขาย'), dialog().includes('DEMO-14')]).toEqual([false, false])
  // One that has too few is chosen all the same, and the line says which.
  await click(card('DEMO-13'))
  await use()
  expect(line(1)).toContain('Lot DEMO-13 หมดอายุ 08/70 · เลือกเอง')
})

test('POS-02/S175 the line says the lot with the day on the box only when that is the day of the lot, or nobody knows it', async () => {
  const { pay } = await selling(1, 3)
  for (const [i, date, said] of [[0, '2027-08-31', 'Lot DEMO-11 หมดอายุ 08/70 · วันบนกล่อง 08/70'], [1, '2027-08-31', 'Lot DEMO-31 หมดอายุ ไม่ทราบ · วันบนกล่อง 08/70']] as const) {
    await open(i)
    await choose(day(), date)
    await use()
    expect(line(i)).toContain(said)
  }
  await open()
  await choose(day(), '2027-09-30')
  await use()
  expect([line().includes('DEMO-11'), line().includes('วันบนกล่อง 09/70'), (await pay())?.length]).toEqual([false, true, 2])
})
