// @vitest-environment happy-dom
import { act, useEffect } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import type { Sold } from '@/local/bill-store'
import { openBills } from '@/local/open-bill'
import { mount } from '@/ui/testing'
import { usePayment } from './use-payment'
import type { Payment } from './use-sale'

// A payment while this device stops being one that may sell. The bill is made up.
const bill = { id: 'bill-1', shopId: 1, deviceId: 1, no: 'RX-2569-12-A-000001', content: { lines: [] } } as unknown as KeptBill
const payment = { checked: { bill: { id: bill.id } }, again: () => payment, renew: vi.fn() } as unknown as Payment
let its: ReturnType<typeof usePayment>
let answers: ((sold: Sold) => void)[]
const sell = () => new Promise<Sold>((done) => { answers.push(done) })
function Page({ bills, isOver }: { bills: ReturnType<typeof openBills>; isOver: boolean }) {
  const now = usePayment({ sell, bills, isOver, onKept: () => {} })
  useEffect(() => { its = now })
  return null
}
/** Somebody pressed to take the money, and then the device is over before the store answers. */
async function keeping() {
  const bills = openBills()
  bills.keep(bill, { cart: { id: bill.id, lines: [{}] } as never, names: new Map() })
  const show = await mount(<Page bills={bills} isOver={false} />)
  await act(async () => { void bills.pay(bill.id, () => its.onPay(payment)) })
  await act(async () => { void its.pay(4_500) })
  await act(async () => bills.forget({ gone: bill, but: null }))
  await show(<Page bills={bills} isOver />)
  expect([answers.length, its.paying]).toEqual([1, payment])
  return { bills, show, says: (sold: Sold) => act(async () => answers[0]!(sold)) }
}
beforeEach(() => { answers = [] })

test('PAY-01/S19 a bill that is being kept then is shown once it is kept, and is gone with the page', async () => {
  const { bills, show, says } = await keeping()
  await says({ is: 'sold', bill, isAgain: false })
  expect([bills.justSold()?.bill, its.paying]).toEqual([bill, undefined])
  await show(null)
  expect([bills.justSold(), bills.now()]).toEqual([null, null])
})
test('PAY-01/S19 one that was not kept says that nothing is sold, and cannot be pressed again', async () => {
  const { bills, says } = await keeping()
  await says({ is: 'refused', because: 'data_changed' })
  expect(its.noBill).toMatchObject({ title: 'ยังไม่ได้ขาย อย่าเพิ่งรับเงิน', canRetry: false })
  await act(async () => { await its.pay(4_500) })
  expect(answers).toHaveLength(1)
  await act(async () => its.back())
  expect([its.paying, bills.now()]).toEqual([undefined, null])
})
test('PAY-01/S17 what comes after the page and the device are gone is shown to nobody', async () => {
  const { bills, show, says } = await keeping()
  await show(null)
  await says({ is: 'sold', bill, isAgain: false })
  expect([bills.justSold(), bills.now()]).toEqual([null, null])
})
test('PAY-01/S18 why a bill was not kept is told to nobody at another device, whether it came before or after the change', async () => {
  const { bills, show, says } = await keeping()
  await show(null)
  await says({ is: 'refused', because: 'data_changed' })
  expect(bills.wordOf(bill.id)).toBeNull()

  const others = openBills()
  others.keep(bill, { cart: { id: bill.id, lines: [{}] } as never, names: new Map() })
  others.leaveWord(bill.id, { kind: 'block', title: 'สมมติ', text: 'สมมติ' })
  others.forget({ gone: null, but: bill })
  expect(others.wordOf(bill.id)?.title).toBe('สมมติ')
  others.forget({ gone: null, but: { shopId: 2, deviceId: 5 } })
  expect(others.wordOf(bill.id)).toBeNull()
})
test('PAY-01/S17 a device that changes while the bill is being kept says that nobody knows whether it was sold', async () => {
  const [bills, other] = [openBills(), { shopId: 2, deviceId: 5 }]
  bills.keep(bill, { cart: { id: bill.id, lines: [{}] } as never, names: new Map() })
  void bills.pay(bill.id, () => new Promise(() => {}))
  bills.forget({ gone: null, but: other })
  expect(bills.keep(other, { cart: { id: 'bill-2', lines: [] } as never, names: new Map() })).toEqual({ lines: 1, isUnsure: true })
})
