// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { longestApproved, mostAhead, toSend, type Proven } from '@/local/approval'
import { approveAs as approveReally, approversOf, lossesNow, noLosses, openOf, stillHeld, toApprove, withDuty, withPins, type CheckPin, type PinAnswer } from '@/local/approve'
import { addProduct, sellAs, setAnswer, setBillDiscount, setPrice, type Around, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { drugSet } from '@/local/drug-sample'
import { clock, codeOf, madeUp, people, pharmacy, staffName, withDrug } from '@/samples/sale'
import { approveMadeUp as approveAs, cartOf, productName, shopWith, thing } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { discountsOf } from './gate-items'
import { GatePanel } from './gate-panel'
import { SalePage, type SalePageProps } from './sale-page'
import { openBills } from '@/local/open-bill'
import { useSale, type Payment, type Sale, type SaleInput } from './use-sale'

// Every name, price and PIN is made up. 1 helps, 2 owns the shop, 3 is the pharmacist in charge.
const post = (more = {}) => ({ staffId: 3, type: 'in_charge' as const, startsOn: '2026-01-01', endsOn: null, notifiedOn: null, ...more })
const byHelper = (more: Parameters<typeof shopWith>[0] = {}) => shopWith({ person: 1, posts: [post()], ...more })
/** A drug and a lower price than the helper may give. */
const both = (around: Around): Cart => setPrice(cartOf(around, [[1, 1], [2, 3]]), around, 1, { price: 5_000 }).cart
const discount = (around: Around): Cart => setPrice(cartOf(around, [[1, 1]]), around, 1, { price: 5_000 }).cart
const who = (cart: Cart, around: Around) => approversOf(cart, around, checkCart(cart, around)).map(({ staffId, goesOnDuty, confirms }) => [staffId, goesOnDuty, [...new Set(confirms.map((f) => f.gate))]])
/** Also a discount that only the owner sees later. */
const stopsOf = (cart: Cart, around: Around, approvals: Parameters<typeof checkCart>[2] = []) => [...new Set(openOf(checkCart(cart, around, approvals)).filter((f) => f.gate !== 12).map((f) => f.gate))]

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
  expect(did).toEqual({ refused: null, goesOnDuty: true, approval: { seal: checkCart(cart, now).checked.seal, staffId: 3, gates: [4, 15], proof: expect.anything() } })
  expect([stopsOf(cart, around), stopsOf(cart, now, [did.approval!])]).toEqual([[3, 4, 15], []])
  // For a discount alone nobody goes on duty.
  expect(approveAs(discount(around), around, 3, checkCart(discount(around), around))).toMatchObject({ goesOnDuty: false, approval: { gates: [15] } })
})
test('POS-02/S70 one PIN is enough for a pharmacist who sells', () => {
  for (const onDuty of [[], [3]]) {
    const around = shopWith({ person: 3, posts: [post()], onDuty, asksPinAgain: true })
    const cart = cartOf(around, [[2, 3]])
    const { approval, ...did } = approveAs(cart, around, 3, checkCart(cart, around))
    expect([did, approval?.gates]).toEqual([{ refused: null, goesOnDuty: !onDuty.length }, []])
    expect(stopsOf(cart, withPins(withDuty(around, [3]), { 3: around.at }), [approval!])).toEqual([])
  }
})
test('POS-02/S70 when more changes than was seen, the pharmacist goes on duty and has to look again', () => {
  // Before 1970 nobody can tell how old a PIN is, nor what a price is, which nobody can release.
  const around = shopWith({ person: 3, posts: [post()], at: -1, asksPinAgain: true })
  const cart = cartOf(around, [[2, 3]])
  expect(approveAs(cart, around, 3, checkCart(cart, around))).toEqual({ refused: null, goesOnDuty: true, approval: null })
  const now = withDuty(around, [3])
  const { approval } = approveAs(cart, now, 3, checkCart(cart, now))
  expect([stopsOf(cart, now), stopsOf(cart, now, [approval!])]).toEqual([[4, 15], [15]])
})
test('POS-02/S107 a pharmacist on duty who sells is asked for no PIN, unless the shop wants it', () => {
  for (const [asksPinAgain, waits] of [[undefined, []], [false, []], [true, [4]]] as const) {
    const around = shopWith({ person: 3, posts: [post()], onDuty: [3], ...(asksPinAgain !== undefined && { asksPinAgain }) })
    expect(stopsOf(cartOf(around, [[2, 3]]), around)).toEqual(waits)
  }
  for (const more of [{ onDuty: [] }, { posts: [] }]) {
    const around = shopWith({ person: 3, posts: [post()], onDuty: [3], ...more })
    expect(stopsOf(cartOf(around, [[2, 3]]), around)).toEqual([3, 4])
  }
})
/** Two pharmacists on duty: 3 confirms the drug, the price changes, and 4 is asked for the discount alone. */
function byTwo(more: Parameters<typeof shopWith>[0] = {}) {
  const posts = [post(), post({ staffId: 4 })]
  const now = byHelper({ onDuty: [3, 4], posts, staff: [1, 2, 3, 4].map((id) => ({ id, mayDispense: id > 2, mayOverrideSafety: id > 2, mayExceedDiscount: id > 1 })), ...more })
  const [was, cart] = [both(now), setPrice(both(now), now, 1, { price: 4_000 }).cart]
  const { approvals } = stillHeld([approveAs(was, now, 3, checkCart(was, now)).approval!], checkCart(cart, now).checked.seal, noLosses, now.at)
  const shown = checkCart(cart, now, approvals)
  return { now, cart, approvals, shown, without3: { ...now, posts: posts.slice(1) } }
}
test('POS-02/S106 POS-02/S109 a PIN confirms only what the panel says, so one for a discount is not one for the drugs', async () => {
  const { now, cart, approvals, shown, without3 } = byTwo()
  const four = approversOf(cart, now, shown, approvals).find((a) => a.staffId === 4)!
  expect([...new Set(four.confirms.map((f) => f.gate))]).toEqual([15])
  const approval = approveAs(cart, now, 4, shown, approvals).approval!
  expect(approval).toMatchObject({ staffId: 4, gates: [15] })
  const all = [...approvals, approval]
  expect([stopsOf(cart, now, all), stopsOf(cart, without3, all)]).toEqual([[], [4]])
  const left = checkCart(cart, without3, all)
  expect(approveAs(cart, without3, 4, left, all).approval?.gates).toEqual([4])
  // Nothing in the bill changed, so no reason is made up.
  await mount(<GatePanel person={1} result={left} lost={lossesNow(all, noLosses)} productName={productName} staffName={(id) => `คนที่ ${id}`} onAccept={() => null} onClose={() => {}} />)
  expect(panel()).toContain('การยืนยันเรื่องยาใช้ไม่ได้แล้วต้องให้เภสัชกรยืนยันใหม่')
})
test('POS-02/S109 what nobody could confirm is not lost, and nothing is while somebody else confirmed it', () => {
  const staff = [1, 2, 3, 4].map((id) => ({ id, mayDispense: id > 2, mayOverrideSafety: id > 2, mayExceedDiscount: id === 2 }))
  const { now, cart } = byTwo({ staff })
  const by = (id: number, of = cart) => approveAs(of, now, id, checkCart(of, now)).approval!
  expect(by(3).gates, 'may not give so much').toEqual([4])
  const cheaper = checkCart(setPrice(cart, now, 1, { price: 3_000 }).cart, now).checked.seal
  expect(stillHeld([by(3)], cheaper, noLosses, now.at).lost).toEqual(noLosses)
  // 3 saw three of the drug, and 4 saw five.
  const five = addProduct(cart, now, 2, 1, 2).cart
  const held = stillHeld([by(3), by(4, five)], checkCart(five, now).checked.seal, noLosses, now.at)
  expect([held.approvals.map((a) => a.staffId), held.lost]).toEqual([[4], noLosses])
})
test('POS-02/S72 another ingredient while the PIN is typed is something to look at again, also without a new warning', () => {
  const around = byHelper({ goods: [thing(2, { kind: 'drug', legalClass: 'dangerous', hasIngredient: true })] })
  const cart = both(around)
  const drugs = { ...around.drugs!, inProduct: (id: number) => { const its = around.drugs!.inProduct(id); return id === 2 ? { ...its, ingredients: its.ingredients.map((i) => ({ ...i, id: i.id + 5 })) } : its } }
  const [shown, now] = [checkCart(cart, around), checkCart(cart, { ...around, drugs })]
  expect(now.checked.findings).toEqual(shown.checked.findings)
  expect(approveAs(cart, { ...around, drugs }, 3, shown).refused).toBe('changed')
  expect(approveAs(cart, around, 3, shown).refused).toBeNull()
})
test('POS-02/S71 an owner confirms the discount alone, also when the owner sells, and nobody what cannot be skipped', () => {
  const now = byHelper({ onDuty: [3] })
  const { approval } = approveAs(both(now), now, 2, checkCart(both(now), now))
  expect([approval?.gates, stopsOf(both(now), now, [approval!])]).toEqual([[15], [4]])
  const sells = { ...now, person: { ...now.person, id: 2 } }
  const cart = sellAs(both(now), sells)
  expect(stopsOf(cart, sells, [approveAs(cart, sells, 2, checkCart(cart, sells)).approval!])).toEqual([4])
  const onCredit = byHelper({ onDuty: [3], isOnCredit: true })
  const all = approveAs(both(onCredit), onCredit, 3, checkCart(both(onCredit), onCredit)).approval!
  expect(checkCart(both(onCredit), onCredit, [all])).toMatchObject({ mayPay: false, stops: expect.arrayContaining([expect.objectContaining({ gate: 13, by: 'nobody' })]) })
})
test('POS-02/S72 what is not as it was seen is not confirmed, nor by who lost the right', () => {
  const [around, cart] = [byHelper(), both(byHelper())]
  const shown = checkCart(cart, around)
  for (const now of [byHelper({ lots: [] }), byHelper({ goods: [thing(1, {}, 12_000)] }), byHelper({ isShiftOpen: false }), byHelper({ today: '2028-01-01' })]) expect(approveAs(cart, now, 3, shown)).toEqual({ refused: 'changed', goesOnDuty: false, approval: null })
  expect(approveAs(setPrice(cart, around, 1, { price: 4_000 }).cart, around, 3, shown).refused).toBe('changed')
  for (const now of [byHelper({ staff: [] }), byHelper({ staff: around.staff.map((s) => ({ ...s, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: false })) })]) expect(approveAs(cart, now, 3, shown)).toEqual({ refused: 'not_allowed', goesOnDuty: false, approval: null })
})
/** As it goes with a PIN: what it is sealed for, and then what counts of it. */
function proven(cart: Cart, around: Around, id: number) {
  const shown = checkCart(cart, around)
  const proof = madeUp(toApprove(cart, around, id, shown))!
  return { shown, proof, approval: approveAs(cart, around, id, shown, [], '', proof).approval! }
}
test('OFF-01/S283 a PIN for another bill, person or content approves nothing', () => {
  const [around, cart] = [byHelper(), both(byHelper())]
  const { shown, proof, approval } = proven(cart, around, 3)
  expect(approval).toMatchObject({ staffId: 3, gates: [4, 15], proof })
  expect(approveAs(setPrice(cart, around, 1, { price: 4_000 }).cart, around, 3, shown, [], '', proof).refused).toBe('changed')
  const others = [{ ...cart, id: 'bill-2' }, setPrice(cart, around, 1, { price: 4_000 }).cart].map((its) => proven(its, around, 3).proof)
  for (const other of [...others, proven(cart, around, 2).proof, { ...proof, content: '' }]) expect(approveAs(cart, around, 3, shown, [], '', other)).toEqual({ refused: 'changed', goesOnDuty: false, approval: null })
  const own = shopWith({ person: 3, posts: [post()], onDuty: [] })
  expect(toApprove(cartOf(own, [[2, 3]]), own, 3, checkCart(cartOf(own, [[2, 3]]), own)), 'it only puts them on duty').toBeNull()
})
test('POS-02/S151 a PIN without a proof approves nothing', () => {
  // Not to be left out: this does not compile once it may be.
  const isNeeded: [undefined] extends [Proven['proof']] ? false : true = true
  expect(isNeeded).toBe(true)
  const [around, cart] = [byHelper(), both(byHelper())]
  for (const none of [null, undefined as unknown as null]) expect(approveReally(cart, around, 3, checkCart(cart, around), none)).toEqual({ refused: 'changed', goesOnDuty: false, approval: null })
})
test('POS-02/S150 what was approved counts as long as the server lets it', () => {
  const [around, cart] = [byHelper(), both(byHelper())]
  const { approval, shown } = proven(cart, around, 3)
  const after = (ms: number) => { const { approvals, lost } = stillHeld([approval], shown.checked.seal, noLosses, around.at + ms); return [approvals.length, lost.discount] }
  expect([longestApproved, longestApproved + 1, -mostAhead, -mostAhead - 1].map(after)).toEqual([[1, null], [0, 'time'], [1, null], [0, 'time']])
  const [ofApproval, ofBill] = ['approvals', 'record'].map((name) => readFileSync(`${import.meta.dirname}/../../../../internal/modules/sale/${name}.go`, 'utf8'))
  expect([ofApproval, ofBill]).toEqual([expect.stringMatching(/longestApproved = 24 \* time\.Hour/), expect.stringMatching(/fastClock += 5 \* time\.Minute/)])
})
test('OFF-01/S284 one PIN for a drug and a discount: when one of them is lost the bill names the other, with the same text', () => {
  const around = byHelper({ onDuty: [3] })
  const cart = both(around)
  const { proof, approval } = proven(cart, around, 3)
  const sent = (now: Cart) => toSend([approval], checkCart(now, around).checked.seal)
  const its = { event: proof.event, content: proof.content, staff: 3 }
  expect(sent(cart)).toEqual([{ ...its, gates: [4, 15] }])
  expect(sent(setPrice(cart, around, 1, { price: 4_000 }).cart)).toEqual([{ ...its, gates: [4] }])
  expect(sent(addProduct(setPrice(cart, around, 1, { price: 4_000 }).cart, around, 2, 1, 1).cart)).toEqual([])
})
test('OFF-01/S284 the page to sell on gives what is approved to the payment, and nothing of it once it is lost', async () => {
  let sale!: Sale
  const [bills, set, shop] = [openBills(), withDrug(), { ...pharmacy, onDuty: [3] }]
  function Page() { sale = useSale({ set, shop, person: people[0]!, clock, billId: 'bill-1', staffName, bills }); return null }
  await mount(<Page />)
  const price = (satang: number) => act(async () => sale.run('ราคา', (cart, around) => setPrice(cart, around, 2, { price: satang })))
  const toPay = () => act(async () => sale.checkNow().approvals)
  await act(async () => { for (const id of [10, 1]) sale.take({ is: 'code', code: codeOf(id), quantity: 1 }) })
  await price(4_000)
  const { result, around } = sale
  const proof = madeUp(toApprove(result.cart, around, 3, result))!
  await act(async () => { expect(sale.approve(3, result, '', proof).refused).toBeNull() })
  expect(await toPay()).toMatchObject([{ staffId: 3, gates: [4, 15], proof }])
  await price(3_000)
  expect(await toPay()).toMatchObject([{ staffId: 3, gates: [4], proof }])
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
async function selling(more: Partial<SalePageProps> = {}) {
  const waits: ((its: PinAnswer | 'right') => void)[] = []
  const checkPin = vi.fn<CheckPin>((_, __, its) => new Promise((done) => { waits.push((is) => done(is === 'right' ? { proof: madeUp(its) } : is)) }))
  const page = (its: Partial<SaleInput> = {}) => <SalePage set={withDrug()} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} checkPin={checkPin} {...more} {...its} />
  const show = await mount(page())
  await scan(codeOf(10))
  return { checkPin, show: (its?: Partial<SaleInput>) => show(page(its)), close: () => show(null), say: (its: PinAnswer | 'right') => act(async () => waits.at(-1)?.(its)) }
}
async function atPad() { await click(button(open)!); await pass(750); await click(button(enter)!) }
const approved = 'มีคนยืนยันข้อนี้ของบิลนี้แล้ว'
async function confirmed(its: Awaited<ReturnType<typeof selling>>) {
  await atPad()
  await type(pin)
  await its.say('right')
  expect(panel()).toContain(approved)
}

// 1 of 100.00 for 90.00, 2 of 4 at the normal price, and 29.00 off the bill.
const cartIn = (around: Around) => setBillDiscount(setPrice(cartOf(around, [[1, 1], [4, 2]]), around, 1, { price: 9_000 }).cart, around, { satang: 2_900 }).cart
test('POS-02/S117 POS-02/S127 before a PIN for a discount it says what goes off each line and the bill, and what is left', async () => {
  const show = await mount(null)
  async function at(cart: Cart, around: Around, staffId = 3) {
    const result = checkCart(cart, around)
    await show(<GatePanel key={cart.nextKey} person={1} result={result} approvers={approversOf(cart, around, result)} checkPin={async () => ({ proof: null })} productName={productName} staffName={(id) => `คนที่ ${id}`} onAccept={() => null} onClose={() => {}} />)
    await pass(750)
    await click(button(`ใส่ PIN ของ คนที่ ${staffId}`)!)
    const its = panel()
    await show(null)
    return its
  }
  const cheap = (satang: number) => byHelper({ goods: [{ ...thing(1), cost: { satang, baseUnits: 1 } }] })
  const [words, dear] = [await at(cartIn(cheap(1)), cheap(1), 2), await at(cartIn(cheap(9_999)), cheap(9_999), 2)]
  expect(words).toContain('เป็นเงินDemo Gauze (สมมติ) 1 ชิ้น: ลด 10.00 จาก 100.00ส่วนลดท้ายบิล 29.00เหลือยอด 261.00')
  // The same whatever it cost: who sells may not know.
  expect([dear === words, words.includes('ทุน'), words.includes('Demo Sunscreen (สมมติ) 2 ชิ้น: ลด')]).toEqual([true, false, false])
  // Without a normal price nobody can say what goes off.
  const unpriced = byHelper({ goods: [{ ...thing(1), units: [{ ...thing(1).units[0]!, prices: [] }] }] })
  const its = checkCart(setPrice(cartOf(unpriced, [[1, 1]]), unpriced, 1, { price: 5_000 }).cart, unpriced)
  expect(discountsOf(its, productName)).toEqual(['Demo Gauze (สมมติ) 1 ชิ้น: ลด ไม่ทราบ', `เหลือยอด ${its.checked.priced?.totalSatang === null ? 'ไม่ทราบ' : '50.00'}`])
  const drugs = byHelper({ onDuty: [3] })
  expect(await at(cartOf(drugs, [[2, 3]]), drugs)).not.toContain('เหลือยอด')
})
test('POS-02/S69 without anybody who may, or without a check of the PIN, it says why and shows no button', async () => {
  for (const [more, why] of [[{ checkPin: undefined }, 'เครื่องนี้ยังตรวจ PIN ที่หน้าขายไม่ได้'], [{ shop: { ...pharmacy, posts: null } }, 'ไม่พบเภสัชกรที่มีหน้าที่ปฏิบัติการของสาขานี้ในวันนี้']] as const) {
    const { close } = await selling(more)
    await click(button(open)!)
    expect([panel().includes(why), panel().includes('ใส่ PIN ของ')]).toEqual([true, false])
    await close()
  }
})
test('POS-07/S9 the pharmacist sees at the PIN that nobody can tell whether it has tramadol', async () => {
  const { close } = await selling()
  await atPad()
  expect(panel()).toMatch(/ดูก่อนยืนยัน.*ตรวจไม่ได้ว่ายานี้มีทรามาดอล วาร์ฟาริน หรือตัวยาที่จำกัดจำนวนหรือไม่Demo Drug A \(สมมติ\) 500 mg 1 แผง.*PIN 6 หลักของ เภสัชกรสมมติ/)
  await close()
})
test('POS-02/S70 POS-02/S71 it says what is confirmed before the PIN, and one PIN does it all', async () => {
  const its = await selling()
  await atPad()
  expect(panel()).toMatch(/ลงเวรเภสัชกรที่เครื่องนี้.*ต้องให้เภสัชกรยืนยันDemo Drug A \(สมมติ\) 500 mg 1 แผง.*ซักประวัติยังไม่ครบ.*เพิ่มจำนวนยา หรือเปลี่ยนชื่อหรือคำตอบหลังจากนี้ ต้องยืนยันเรื่องยาใหม่.*คำเตือนที่ไม่กั้น 2 ข้อ/)
  expect(panel()).not.toContain('ยังมีเรื่องอื่นที่ทำให้รับเงินไม่ได้')
  expect(panel()).not.toContain('ปลอดภัย')
  await type(pin)
  expect(its.checkPin.mock.calls.map(([id, typed]) => [id, typed])).toEqual([[3, pin]])
  await its.say('right')
  expect([panel().includes(approved), panel().includes('ไม่มีเภสัชกรลงเวร'), panel().includes('ใส่ PIN ของ'), panel().includes('ผลเปลี่ยนไปแล้ว')]).toEqual([true, false, false, false])
  expect(panel()).toContain('รับเงินได้')
  expect(panel()).not.toContain('ยังรับเงินไม่ได้')
})
const seller = (id: number) => ({ person: { ...people[0]!, id } })
/** Whether the panel waits for somebody's PIN now. */
async function asks() {
  await click(button(open)!)
  const isAsked = panel().includes('รอคนอนุญาต')
  await press('Escape')
  return isAsked
}
test('POS-02/S76 where the shop asks again, the PIN of whoever sells counts for half an hour, and for nobody else', async () => {
  let at = clock.now().at
  const two = { ...pharmacy, asksPinAgain: true, onDuty: [3, 4], staff: [...pharmacy.staff, { id: 4, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: false }], posts: [...pharmacy.posts!, post({ staffId: 4 })] }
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
  const its = await selling({ shop: { ...pharmacy, onDuty: [3], asksPinAgain: true }, clock: { now: () => ({ ...clock.now(), at }) }, ...seller(3) })
  await atPad()
  await type(pin)
  await its.say('right')
  await press('Escape')
  at += 31 * 60_000
  await click(find('[aria-label="เพิ่ม Demo Drug A (สมมติ) 500 mg"]'))
  await click(button(open)!)
  expect([panel().includes('รอคนอนุญาต'), panel().includes('ใช้ไม่ได้แล้ว')]).toEqual([true, false])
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
const [more, less, out] = ['เพิ่ม ', 'ลด ', 'เอา '].map((what) => async (name: string) => click(find(`[aria-label^="${what}${name}"]`)))
const [itsDrug, thing1] = ['Demo Drug A', 'Demo Alpha']
/** Whether the drug is confirmed, and what is told of a confirmation that is lost. */
async function told() {
  await click(button(open)!)
  const its = [panel().includes(approved), /การยืนยัน[^ ]+ใช้ไม่ได้แล้ว เพราะ[^ต]*/.exec(panel())?.[0] ?? null]
  await press('Escape')
  return its
}
test('POS-02/S73 POS-02/S103 POS-02/S105 POS-02/S109 a confirmation stays while it holds, and one that is lost does not come back', async () => {
  const its = await selling()
  await more!(itsDrug!)
  await confirmed(its)
  await press('Escape')
  const same = [() => scan(codeOf(1)), () => more!(thing1!), () => out!(thing1!), () => less!(itsDrug!), () => more!(itsDrug!), async () => { await scan(codeOf(1)); await out!(itsDrug!); await scan(codeOf(10)); await more!(itsDrug!); await out!(thing1!) }, () => its.show({ set: withDrug(0) }), () => its.show()]
  for (const [i, change] of same.entries()) {
    await change()
    expect(await told(), `change ${i}`).toEqual([true, null])
  }
  await more!(itsDrug!)
  const lost = [false, expect.stringContaining('การยืนยันเรื่องยาใช้ไม่ได้แล้ว เพราะจำนวนยามากกว่าที่ยืนยันไว้')]
  expect(await told()).toEqual(lost)
  await less!(itsDrug!)
  expect(await told(), 'as it was again').toEqual(lost)
  await confirmed(its)
  await press('Escape')
  expect(await told()).toEqual([true, null])
  await its.show({ shop: { ...pharmacy, posts: [] } })
  expect(await told(), 'nobody is in charge now').toEqual([false, expect.stringContaining('เพราะมีด่านหรือ')])
  await its.show()
  await out!(itsDrug!)
  await scan(codeOf(10))
  expect(await told(), 'a bill that was empty').toEqual([false, null])
})
test('POS-02/S109 an owner who sells confirms a discount, and why the drugs wait is still there', async () => {
  const its = await selling({ shop: { ...pharmacy, blocksOverCeiling: true }, person: { ...people[0]!, id: 2 } })
  await confirmed(its)
  await press('Escape')
  await more!(itsDrug!)
  await scan(codeOf(1))
  await click(find('[aria-label^="แก้ราคาหรือส่วนลด Demo Alpha"]'))
  await choose(find<HTMLInputElement>('[role=dialog] input'), '10')
  await click(button('ใช้ราคานี้')!)
  const owner = 'ใส่ PIN ของ เจ้าของสมมติ'
  await click(button(open)!)
  await pass(750)
  expect(panel()).toContain('เพราะจำนวนยามากกว่า')
  await click(button(owner)!)
  await type(pin)
  await its.say('right')
  expect([panel().includes(approved), panel().includes('เพราะจำนวนยามากกว่า')]).toEqual([true, true])
})
test.each([[false, 'จะลงรายการให้เจ้าของดู เว้นแต่มีคนยืนยันใหม่'], [true, 'ต้องยืนยันใหม่']])('POS-02/S106 POS-02/S109 with one PIN for both, the panel says which one is lost and why (the shop stops it: %s)', async (blocksOverCeiling, words) => {
  const around = byHelper({ onDuty: [3], blocksOverCeiling })
  const cart = both(around)
  const approval = approveAs(cart, around, 3, checkCart(cart, around)).approval!
  const show = await mount(null)
  async function toldOf(now: Cart) {
    const { approvals, lost } = stillHeld([approval], checkCart(now, around).checked.seal, noLosses, around.at)
    const result = checkCart(now, around, approvals)
    await show(<GatePanel key={now.nextKey} person={1} result={result} approvers={approversOf(now, around, result, approvals)} lost={lost} checkPin={async () => ({ proof: null })} productName={productName} staffName={(id) => `คนที่ ${id}`} onAccept={() => null} onClose={() => {}} />)
    const its = [stopsOf(now, around, approvals), panel()] as const
    await show(null)
    return its
  }
  const [ofDrugs, ofDiscount] = ['การยืนยันเรื่องยาใช้ไม่ได้แล้ว เพราะ', 'การยืนยันส่วนลดใช้ไม่ได้แล้ว เพราะราคา ส่วนลด หรือรายการในบิลเปลี่ยน']
  const [gates, same] = await toldOf(cart)
  expect([gates, same.includes('ใช้ไม่ได้แล้ว')]).toEqual([[], false])
  // The buyer takes one more thing and asks for a lower price.
  const [left, cheaper] = await toldOf(setPrice(addProduct(cart, around, 4, 1).cart, around, 1, { price: 4_000 }).cart)
  expect([left, cheaper.includes(ofDiscount! + words), cheaper.includes(ofDrugs!)]).toEqual([[15], true, false])
  const [waits, asked] = await toldOf(setAnswer(cart, around, 'pregnancy', { is: 'yes' }).cart)
  expect([waits, asked.includes(`${ofDrugs}คำตอบซักประวัติเปลี่ยน`), asked.includes(ofDiscount!), asked.includes('ตั้งครรภ์: ')]).toEqual([[4], true, false, false])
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
test('POS-02/S75 POS-02/S149 what was typed goes with the panel and the person, and an answer that comes later counts for nothing', async () => {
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
const owner = 'ใส่ PIN ของ เจ้าของสมมติ'
const seeChecks = async () => { await click(find('[data-does=checks]')); await pass(750) }
/** A discount that only the owner sees later, and the panel with it. */
async function discounted(props: Partial<SalePageProps> = {}) {
  let at = clock.now().at
  const its = await selling({ clock: { now: () => ({ ...clock.now(), at }) }, ...props })
  await out!(itsDrug!)
  await scan(codeOf(1))
  await click(find('[aria-label^="แก้ราคาหรือส่วนลด Demo Alpha"]'))
  await choose(find<HTMLInputElement>('[role=dialog] input'), '10')
  await click(button('ใช้ราคานี้')!)
  const confirm = async () => { await click(button(owner)!); await type(pin); await its.say('right') }
  return { ...its, see: seeChecks, confirm, goOn: (ms: number) => { at += ms } }
}
test.each([['a day later', 24 * 3_600_000 + 1], ['with a time that went back', -5 * 60_000 - 1]])('POS-02/S150 %s a confirmation does not count, also when that happens while somebody pays, and the panel says why', async (_, ms) => {
  const paying: Payment[] = []
  const its = await discounted({ onPay: (bill) => { paying.push(bill); return new Promise(() => {}) } })
  await its.see()
  await its.confirm()
  await pass(750)
  await click([...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('ไปรับเงิน 10.00'))!)
  expect(paying[0]!.again([])?.approvals).toMatchObject([{ staffId: 2, gates: [15] }])
  its.goOn(ms)
  await act(async () => { expect(paying[0]!.again([])).toBeNull() })
  await click(button('ดูผลใหม่')!)
  expect(panel()).toContain('การยืนยันส่วนลดใช้ไม่ได้แล้ว เพราะยืนยันไว้เกิน 24 ชั่วโมงแล้ว หรือเวลาของเครื่องถูกแก้หลังยืนยัน')
  expect(button(owner)).toBeTruthy()
})
test('POS-02/S147 POS-02/S148 nobody is chosen whose PIN this device cannot look at, and the panel says what to do', async () => {
  const its = await discounted({ pins: { of: [2] } })
  await its.see()
  expect([button(owner), button(enter)].map(Boolean)).toEqual([true, false])
  await click(button(owner)!)
  await its.show({ pins: { of: [], whyNobody: 'ทำอย่างนี้สมมติ' } })
  expect(panel()).toContain('ยังไม่ได้ยืนยัน เพราะคนนี้ยืนยันบิลนี้ไม่ได้แล้ว')
  await click(button('ดูผลใหม่')!)
  expect([panel().includes('ยังให้ใครใส่ PIN ยืนยันส่วนลดที่เครื่องนี้ไม่ได้ · ทำอย่างนี้สมมติ'), panel().includes('ใส่ PIN ของ')]).toEqual([true, false])
})
test('POS-02/S152 a PIN goes on when only somebody else can confirm no more', async () => {
  const its = await discounted({ pins: { of: [2, 3] } })
  await its.see()
  await click(button(owner)!)
  await type(pin.slice(0, 3))
  await its.show({ pins: { of: [2] } })
  await type(pin.slice(3))
  await its.say('right')
  expect(panel()).toContain(approved)
})
test('POS-02/S152 a PIN that is looked at for ten seconds is given up, may be entered again, and is not heard after that', async () => {
  const late = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const over = new AbortController(); setTimeout(() => over.abort(), ms); return over.signal })
  onTestFinished(() => late.mockRestore())
  const its = await discounted()
  await its.see()
  await click(button(owner)!)
  await type(pin)
  await pass(9_000)
  expect(panel()).toContain('กำลังตรวจ…')
  await pass(1_000)
  expect(panel()).not.toContain('กำลังตรวจ…')
  await its.say('right')
  expect([its.checkPin.mock.calls.length, panel().includes(approved), panel().includes('PIN 6 หลัก')]).toEqual([1, false, true])
  await type(pin)
  await its.say('right')
  expect([its.checkPin.mock.calls.length, panel().includes(approved)]).toEqual([2, true])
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
