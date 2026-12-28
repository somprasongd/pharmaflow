// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { approveAs, approversOf, openOf, withDuty, withPins, type CheckPin, type PinAnswer } from '@/local/approve'
import { sellAs, setPrice, type Around, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { drugSet } from '@/local/drug-sample'
import { clock, codeOf, people, pharmacy, staffName, withDrug } from '@/samples/sale'
import { cartOf, shopWith, thing } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'
import type { SaleInput } from './use-sale'

// Every name, price and PIN is made up. 1 helps, 2 owns the shop, 3 is the pharmacist in charge.
const post = (more = {}) => ({ staffId: 3, type: 'in_charge' as const, startsOn: '2026-01-01', endsOn: null, notifiedOn: null, ...more })
const byHelper = (more: Parameters<typeof shopWith>[0] = {}) => shopWith({ person: 1, posts: [post()], ...more })
/** A drug and a lower price than the helper may give. */
const both = (around: Around): Cart => setPrice(cartOf(around, [[1, 1], [2, 3]]), around, 1, { price: 5_000 }).cart
const discount = (around: Around): Cart => setPrice(cartOf(around, [[1, 1]]), around, 1, { price: 5_000 }).cart
const who = (cart: Cart, around: Around) => approversOf(cart, around, checkCart(cart, around)).map(({ staffId, goesOnDuty, confirms }) => [staffId, goesOnDuty, [...new Set(confirms.map((f) => f.gate))]])
/** Also a discount that only the owner sees later. */
const stopsOf = (cart: Cart, around: Around, approvals: Parameters<typeof checkCart>[2] = []) => [...new Set(openOf(checkCart(cart, around, approvals)).filter((f) => f.because !== 'not_built' && f.gate !== 12).map((f) => f.gate))]

test('POS-02/S69 only who may release something with a PIN can be chosen', () => {
  const [owner, all] = [[2, false, [15]], [3, true, [3, 4, 15]]]
  expect(who(both(byHelper()), byHelper())).toEqual([owner, all])
  expect(who(both(byHelper()), byHelper({ onDuty: null })), 'nobody knows who is on duty').toEqual([owner, all])
  const over = { type: 'substitute' as const, endsOn: '2026-01-31', notifiedOn: '2025-12-31' }
  for (const more of [{ posts: null }, { posts: [] }, { posts: [post(over)] }, { posts: [post({ staffId: 1 })] }]) expect(who(both(byHelper()), byHelper(more)), JSON.stringify(more)).toEqual([owner, [3, false, [15]]])
  expect(who(both(byHelper()), byHelper({ staff: [] }))).toEqual([])
  expect(who(both(byHelper()), shopWith({ posts: [post()] })), 'the bill is of somebody else').toEqual([])
})
test('POS-02/S70 one PIN puts the pharmacist on duty and confirms, when gate 3 is all that goes', () => {
  const [around, cart] = [byHelper(), both(byHelper())]
  const did = approveAs(cart, around, 3, checkCart(cart, around))
  const now = withDuty(around, [3])
  expect(did).toEqual({ refused: null, goesOnDuty: true, approval: { seal: checkCart(cart, now).checked.seal, staffId: 3, gates: [4, 15] } })
  expect([stopsOf(cart, around), stopsOf(cart, now, [did.approval!])]).toEqual([[3, 4, 15], []])
  // For a discount alone nobody goes on duty.
  expect(approveAs(discount(around), around, 3, checkCart(discount(around), around))).toMatchObject({ goesOnDuty: false, approval: { gates: [15] } })
})
test('POS-02/S70 one PIN is enough for a pharmacist who sells', () => {
  for (const onDuty of [[], [3]]) {
    const around = shopWith({ person: 3, posts: [post()], onDuty })
    const cart = cartOf(around, [[2, 3]])
    const { approval, ...did } = approveAs(cart, around, 3, checkCart(cart, around))
    expect([did, approval?.gates]).toEqual([{ refused: null, goesOnDuty: !onDuty.length }, []])
    expect(stopsOf(cart, withPins(withDuty(around, [3]), { 3: around.at }), [approval!])).toEqual([])
  }
})
test('POS-02/S70 when more changes than was seen, the pharmacist goes on duty and has to look again', () => {
  // Before 1970 nobody can tell how old a PIN is, nor what a price is, which nobody can release.
  const around = shopWith({ person: 3, posts: [post()], at: -1 })
  const cart = cartOf(around, [[2, 3]])
  expect(approveAs(cart, around, 3, checkCart(cart, around))).toEqual({ refused: null, goesOnDuty: true, approval: null })
  const now = withDuty(around, [3])
  const { approval } = approveAs(cart, now, 3, checkCart(cart, now))
  expect([stopsOf(cart, now), stopsOf(cart, now, [approval!])]).toEqual([[4, 15], [15]])
})
test('POS-02/S71 an owner confirms the discount alone, also when the owner sells, and nobody what cannot be skipped', () => {
  const now = byHelper({ onDuty: [3] })
  const { approval } = approveAs(both(now), now, 2, checkCart(both(now), now))
  expect([approval?.gates, stopsOf(both(now), now, [approval!])]).toEqual([[15], [4]])
  const sells = { ...now, person: { ...now.person, id: 2 } }
  const cart = sellAs(both(now), sells)
  expect(stopsOf(cart, sells, [approveAs(cart, sells, 2, checkCart(cart, sells)).approval!])).toEqual([4])
  const all = approveAs(both(now), now, 3, checkCart(both(now), now)).approval!
  expect(checkCart(both(now), now, [all])).toMatchObject({ mayPay: false, stops: expect.arrayContaining([expect.objectContaining({ gate: 6, by: 'nobody' })]) })
})
test('POS-02/S72 what is not as it was seen is not confirmed, nor by who lost the right', () => {
  const [around, cart] = [byHelper(), both(byHelper())]
  const shown = checkCart(cart, around)
  for (const now of [byHelper({ lots: [] }), byHelper({ goods: [thing(1, {}, 12_000)] }), byHelper({ isShiftOpen: false }), byHelper({ today: '2028-01-01' })]) expect(approveAs(cart, now, 3, shown)).toEqual({ refused: 'changed', goesOnDuty: false, approval: null })
  expect(approveAs(setPrice(cart, around, 1, { price: 4_000 }).cart, around, 3, shown).refused).toBe('changed')
  for (const now of [byHelper({ staff: [] }), byHelper({ staff: around.staff.map((s) => ({ ...s, mayDispense: false, mayExceedDiscount: false })) })]) expect(approveAs(cart, now, 3, shown)).toEqual({ refused: 'not_allowed', goesOnDuty: false, approval: null })
})

// Time only goes on when a test says so, so what may not be pressed yet is not a question of how fast the machine is.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const text = () => document.body.textContent
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const digits = () => find('[aria-label^=ใส่แล้ว]').getAttribute('aria-label')
const [pin, open, enter] = ['246810', 'ตรวจก่อนรับเงิน', 'ใส่ PIN ของ เภสัชกรสมมติ']
/** The pad waits a moment after the last digit: it may be the first one of a scan. */
const type = async (keys: string) => { for (const key of keys) await press(key); await pass(120) }

/** The page with one drug, sold by the helper, and a check of the PIN that answers when the test says so. */
async function selling(more: Partial<SaleInput> = {}) {
  const waits: ((its: PinAnswer) => void)[] = []
  const checkPin = vi.fn<CheckPin>(() => new Promise((done) => { waits.push(done) }))
  const page = (its: Partial<SaleInput> = {}) => <SalePage set={withDrug()} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} checkPin={checkPin} {...more} {...its} />
  const show = await mount(page())
  await scan(codeOf(10))
  return { checkPin, show: (its?: Partial<SaleInput>) => show(page(its)), close: () => show(null), say: (its: PinAnswer) => act(async () => waits.at(-1)?.(its)) }
}
async function atPad() { await click(button(open)!); await pass(750); await click(button(enter)!) }
const approved = 'มีคนยืนยันข้อนี้ของบิลนี้แล้ว'
async function confirmed(its: Awaited<ReturnType<typeof selling>>) {
  await atPad()
  await type(pin)
  await its.say('right')
  expect(panel()).toContain(approved)
}

test('POS-02/S69 without anybody who may, or without a check of the PIN, it says why and shows no button', async () => {
  for (const [more, why] of [[{ checkPin: undefined }, 'เครื่องนี้ยังตรวจ PIN ที่หน้าขายไม่ได้'], [{ shop: { ...pharmacy, posts: null } }, 'ไม่พบเภสัชกรที่มีหน้าที่ปฏิบัติการของสาขานี้ในวันนี้']] as const) {
    const { close } = await selling(more)
    await click(button(open)!)
    expect([panel().includes(why), panel().includes('ใส่ PIN ของ')]).toEqual([true, false])
    await close()
  }
})
test('POS-02/S70 POS-02/S71 it says what is confirmed before the PIN, and one PIN does it all', async () => {
  const its = await selling()
  await atPad()
  expect(panel()).toMatch(/ลงเวรเภสัชกรที่เครื่องนี้.*ต้องให้เภสัชกรยืนยันDemo Drug A \(สมมติ\) 500 mg 1 แผง.*ซักประวัติยังไม่ครบ.*ยังมีเรื่องอื่นที่ทำให้รับเงินไม่ได้.*คำเตือนที่ไม่กั้น 1 ข้อ/)
  expect(panel()).not.toContain('ปลอดภัย')
  await type(pin)
  expect(its.checkPin.mock.calls.map(([id, typed]) => [id, typed])).toEqual([[3, pin]])
  await its.say('right')
  expect([panel().includes(approved), panel().includes('ไม่มีเภสัชกรลงเวร'), panel().includes('ใส่ PIN ของ'), panel().includes('ผลเปลี่ยนไปแล้ว')]).toEqual([true, false, false, false])
  expect(panel()).toContain('ยังรับเงินไม่ได้')
})
const seller = (id: number) => ({ person: { ...people[0]!, id } })
/** Whether the panel waits for somebody's PIN now. */
async function asks() {
  await click(button(open)!)
  const isAsked = panel().includes('รอคนอนุญาต')
  await press('Escape')
  return isAsked
}
test('POS-02/S76 the PIN of whoever sells counts for half an hour, and for nobody else', async () => {
  let at = clock.now().at
  const two = { ...pharmacy, onDuty: [3, 4], staff: [...pharmacy.staff, { id: 4, mayDispense: true, mayExceedDiscount: false }], posts: [...pharmacy.posts!, post({ staffId: 4 })] }
  const its = await selling({ shop: two, clock: { now: () => ({ ...clock.now(), at }) }, ...seller(3) })
  const nextBill = async (id: number) => {
    await click(find('[aria-label="เอา Demo Drug A (สมมติ) 500 mg ออก"]'))
    await its.show(seller(id))
    await scan(codeOf(10))
  }
  const confirm = async () => {
    await atPad()
    await type(pin)
    await its.say('right')
    await press('Escape')
  }
  expect(await asks()).toBe(true)
  await confirm()
  expect(await asks()).toBe(false)
  await nextBill(3)
  at += 30 * 60_000
  expect(await asks(), 'the next bill, after exactly half an hour').toBe(false)
  at += 1
  expect(await asks(), 'later').toBe(true)
  await confirm()
  for (const id of [1, 4]) {
    await nextBill(id)
    expect(await asks(), `now ${id} sells`).toBe(true)
  }
  // 3 confirms a bill of 1, long after the last own PIN.
  await nextBill(1)
  at += 31 * 60_000
  await confirm()
  expect(await asks()).toBe(false)
  for (const id of [1, 3]) {
    await nextBill(id)
    expect(await asks(), `${id} after 3 confirmed for 1`).toBe(true)
  }
})
test('POS-02/S73 a pharmacist who sells and gave only their own PIN is not told that a confirmation was lost', async () => {
  let at = clock.now().at
  const its = await selling({ shop: { ...pharmacy, onDuty: [3] }, clock: { now: () => ({ ...clock.now(), at }) }, ...seller(3) })
  await atPad()
  await type(pin)
  await its.say('right')
  await press('Escape')
  at += 31 * 60_000
  await click(find('[aria-label="เพิ่ม Demo Drug A (สมมติ) 500 mg"]'))
  await click(button(open)!)
  expect([panel().includes('รอคนอนุญาต'), panel().includes('การยืนยันเดิม')]).toEqual([true, false])
})
test('POS-02/S72 what changes while the PIN is typed or checked is told, and the answer counts for nothing', async () => {
  const its = await selling()
  for (const isSent of [false, true]) {
    await atPad()
    await type(isSent ? pin : pin.slice(0, 5))
    await its.show({ set: withDrug(0) })
    expect(panel()).toContain('ยังไม่ได้ยืนยัน เพราะ Lot ที่จะตัดเปลี่ยนไป')
    // As it was again, before the answer comes.
    await its.show()
    await its.say('right')
    expect([panel().includes(approved), panel().includes('ไม่มีเภสัชกรลงเวร'), its.checkPin.mock.calls.length]).toEqual([false, true, Number(isSent)])
    await press('Escape')
  }
})
test('POS-02/S73 a bill that changed after it was confirmed has to be confirmed again, also when it is the same again', async () => {
  const its = await selling()
  await confirmed(its)
  await press('Escape')
  for (const [change, why] of [
    [async () => { for (const each of ['เพิ่ม', 'ลด']) await click(find(`[aria-label="${each} Demo Drug A (สมมติ) 500 mg"]`)) }, 'มีการแก้บิล'],
    [async () => { await its.show({ set: withDrug(0) }); await its.show() }, 'Lot ที่จะตัดเปลี่ยนไป'],
  ] as const) {
    await change()
    await click(button(open)!)
    expect([panel().includes(`การยืนยันเดิมใช้ไม่ได้แล้ว เพราะ ${why}`), panel().includes(approved), panel().includes('ไม่มีเภสัชกรลงเวร')], why).toEqual([true, false, false])
    await press('Escape')
    await confirmed(its)
    await press('Escape')
  }
  await click(find('[aria-label="เอา Demo Drug A (สมมติ) 500 mg ออก"]'))
  await scan(codeOf(10))
  await click(button(open)!)
  expect([panel().includes(approved), panel().includes('การยืนยันเดิม')]).toEqual([false, false])
})
test.each<[string, PinAnswer | Error, string]>([
  ['wrong', 'wrong', 'PIN ไม่ถูกต้อง'], ['a pause', { pausedSeconds: 65 }, 'ลองใหม่ได้ในอีก 1:05 นาที'], ['no way to check', 'cannot', 'ตรวจ PIN ไม่ได้'],
  ['a failure', new Error('made up'), 'ตรวจ PIN ไม่ได้'], ['nothing that is known', true as unknown as PinAnswer, 'ตรวจ PIN ไม่ได้'],
])('POS-02/S74 %s puts nobody on duty and confirms nothing', async (_, answer, words) => {
  const checkPin = vi.fn<CheckPin>(async () => { if (answer instanceof Error) throw answer; return answer })
  await selling({ checkPin })
  await atPad()
  await type(pin)
  expect([panel().includes(words), digits()]).toEqual([true, 'ใส่แล้ว 0 หลัก'])
  if (typeof answer === 'object' && 'pausedSeconds' in answer) {
    for (const isBack of [false, true]) {
      if (isBack) { await click(button('ย้อนกลับ')!); await pass(750); await click(button(enter)!) }
      await type(pin)
      expect([checkPin.mock.calls.length, panel().includes('ลองใหม่ได้ในอีก')]).toEqual([1, true])
    }
  }
  await press('Escape')
  await click(button(open)!)
  expect([panel().includes(approved), panel().includes('ไม่มีเภสัชกรลงเวร')]).toEqual([false, true])
})
test('POS-02/S75 a scan sends no PIN and puts nothing in the bill, and says so', async () => {
  const its = await selling()
  await choose(find<HTMLInputElement>('[role=combobox]'), '3*')
  await click(button(open)!)
  await scan(codeOf(1))
  await pass(750)
  await click(button(enter)!)
  await scan(codeOf(1))
  expect([its.checkPin.mock.calls.length, digits(), panel().includes('ใส่ PIN จากเครื่องสแกนไม่ได้')]).toEqual([0, 'ใส่แล้ว 0 หลัก', true])
  await type(pin.slice(0, 5))
  await scan(codeOf(1))
  await pass(120)
  expect([its.checkPin.mock.calls.length, digits()]).toEqual([0, 'ใส่แล้ว 0 หลัก'])
  await press('Escape')
  expect([document.querySelectorAll('ul[aria-label=ตะกร้า] > li').length, text().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), text().includes('ไม่ได้ใช้ "3*" ที่พิมพ์ค้างไว้')]).toEqual([1, true, true])
})
test('POS-02/S75 nothing that is typed in the panel is written in the search behind it', async () => {
  await selling()
  await click(button(open)!)
  // The event with which Chrome writes text, and which React hears.
  const typed = Object.assign(new Event('textInput', { bubbles: true, cancelable: true }), { data: '2' })
  find('[aria-label="ผลตรวจก่อนรับเงิน"]').dispatchEvent(typed)
  expect(typed.defaultPrevented).toBe(true)
})
test('POS-02/S75 a second press gives no digit, and the button for the PIN waits longer than the others', async () => {
  await selling()
  await click(button(open)!)
  await pass(300)
  expect(button(enter)!.getAttribute('aria-disabled')).toBe('true')
  await click(button(enter)!)
  expect(document.querySelector('[aria-label^=ใส่แล้ว]')).toBeNull()
  await pass(450)
  button(enter)!.focus()
  await press('Enter')
  await press('Enter', { repeat: true })
  await press('Enter')
  await click(button('5')!)
  expect(digits()).toBe('ใส่แล้ว 0 หลัก')
  await pass(750)
  await click(button('5')!)
  expect(digits()).toBe('ใส่แล้ว 1 หลัก')
})
test('POS-02/S75 what was typed goes with the panel and the person, and an answer that comes later counts for nothing', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
  onTestFinished(() => { for (const each of logs) each.mockRestore() })
  const its = await selling()
  for (const leave of [() => press('Escape'), () => click(button('ย้อนกลับ')!), () => its.show({ person: people[1]! })]) {
    await atPad()
    await type(pin)
    expect(document.documentElement.outerHTML).not.toContain(pin)
    await leave()
    await its.say('right')
    expect([text().includes(approved), document.querySelector('[aria-label^=ใส่แล้ว]')]).toEqual([false, null])
    await its.show()
    if (panel()) await press('Escape')
    await atPad()
    expect(digits()).toBe('ใส่แล้ว 0 หลัก')
    await type('12')
    await press('Escape')
  }
  await confirmed(its)
  expect([logs.flatMap((each) => each.mock.calls), localStorage.length, sessionStorage.length, /not_asked/.test(document.documentElement.outerHTML)]).toEqual([[], 0, 0, false])
})
test('POS-02/S80 the page checks with the data of drugs that came with the set, and says when there is none', async () => {
  const { version, centralVersion, shopId, deviceId, data } = drugSet({ data: { ...drugSet().data!, products: [{ id: 10, ingredientsKnown: 'unknown', ingredientIds: [], area: null, isChecked: false }] } })
  const seen: boolean[][] = []
  for (const drugs of [null, { version, centralVersion, shopId, deviceId, data: data! }]) {
    const { close } = await selling({ set: { ...withDrug(), drugs } })
    await click(button(open)!)
    seen.push(['เครื่องนี้ไม่มีข้อมูลตัวยา', 'ไม่ทราบตัวยาของสินค้านี้'].map((words) => panel().includes(words)))
    await close()
  }
  expect(seen).toEqual([[true, false], [false, true]])
})
