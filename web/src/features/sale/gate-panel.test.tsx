// @vitest-environment happy-dom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { sellAs, setPrice, type Around, type Cart } from '@/local/cart'
import { acceptChanges, checkCart, type Change, type CheckedCart } from '@/local/cart-check'
import { cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, find, mount, press, scan } from '@/ui/testing'
import { GatePanel } from './gate-panel'
import { reasons, wordsOf } from './gate-words'

// The shop and its people are those of the sample page: 1 helps, 2 owns the shop and sees costs, 3 is a pharmacist.
const text = () => find('[role=dialog]').textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
const under = (title: string) => [...document.querySelectorAll('section')].find((each) => each.querySelector('h3')?.textContent?.startsWith(title))?.textContent ?? ''
/** Long enough to read what is there. */
const read = () => act(async () => { await new Promise((done) => setTimeout(done, 300)) })
const isOff = (name: string) => button(name)?.getAttribute('aria-disabled') === 'true'

async function open(result: CheckedCart, more: Partial<Parameters<typeof GatePanel>[0]> = {}) {
  const did = { onAccept: vi.fn<(shown: readonly Change[]) => null>(() => null), onPay: vi.fn(), onClose: vi.fn() }
  const panel = (its: CheckedCart, person = 2) => <GatePanel person={person} result={its} productName={productName} staffName={staffName} {...did} {...more} />
  const show = await mount(panel(result))
  await read()
  return { ...did, show: (its: CheckedCart, person?: number) => show(panel(its, person)), close: () => show(null) }
}
const manyLines = cartOf(shopWith(), [[1, 1], [2, 3], [3, 1], [4, 5]])

test('POS-02/S52 everything that stops the bill is there at once, in words: what, which, what to do and who may', async () => {
  const over = shopWith({ isShiftOpen: false, person: 1 })
  const cart = setPrice(sellAs(manyLines, over), over, 1, { price: 5_000 }).cart
  await open(checkCart(cart, over))
  expect(text()).toContain('ยังรับเงินไม่ได้ · กั้น 4 ข้อ · รอคนอนุญาต 3 ข้อ · ตรวจไม่ได้ ')
  expect(under('กั้น')).toMatch(/ยังไม่เปิดรอบขายทั้งบิลทางไปต่อ: เปิดรอบขายคนขายทำได้.*สินค้ายังไม่ระบุประเภทDemo New Item \(สมมติ\) 1 ชิ้น.*ไม่มีเภสัชกรลงเวรที่เครื่องนี้Demo Drug A \(สมมติ\) 3 ชิ้น.*มี Lot หมดอายุDemo Drug A \(สมมติ\) 3 ชิ้น · ขาด 3 ชิ้นทางไปต่อ: ดูวันหมดอายุบนกล่อง/)
  expect(under('รอคนอนุญาต')).toMatch(/ต้องให้เภสัชกรยืนยัน.*ผู้แทนที่แจ้งแล้ว.*ส่วนลดเกินเพดานของคนขายDemo Gauze \(สมมติ\) 1 ชิ้น.*เจ้าของหรือเภสัชกรยืนยันได้/)
  expect(under('ตรวจไม่ได้')).toMatch(/ยาที่แพ้.*ข้ามไม่ได้ ต้องแก้ตะกร้า/)
  expect(under('เตือน')).toMatch(/ของไม่พอDemo Sunscreen \(สมมติ\) 5 ชิ้น · ขาด 3 ชิ้นทางไปต่อ: ส่วนที่ขาดเป็นค้างรับเข้าขายต่อได้/)
  expect(button('ไปรับเงิน')).toBeUndefined()
})
test('POS-02/S52 only what the rules take an approval for waits for somebody, and once approved it does not', async () => {
  const around = shopWith({ isShiftOpen: false, person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] })
  const cart = setPrice(sellAs(manyLines, around), around, 1, { price: 5_000 }).cart
  const { checked, stops } = checkCart(cart, around)
  const approved = checkCart(cart, around, [{ seal: checked.seal!, staffId: 3, gates: checked.findings.map((f) => f.gate!) }])
  const released = stops.filter((s) => !approved.stops.some((left) => JSON.stringify(left) === JSON.stringify(s)))
  expect(released.length).toBe(3)
  expect(stops.filter((s) => wordsOf(s, true).group === 'waits')).toEqual(released)
  await open(approved)
  expect([under('รอคนอนุญาต'), under('กั้น').includes('ส่วนลดเกิน'), text()?.match(/มีคนยืนยันข้อนี้ของบิลนี้แล้ว/g)?.length]).toEqual(['', false, 3])
})

test('POS-02/S53 every reason in the rules has words here, and no others do', () => {
  const files = import.meta.glob<string>(['/../packages/rules/src/gates/*.ts', '!/../packages/rules/src/gates/*.test.ts'], { query: '?raw', import: 'default', eager: true })
  // Everything else in quotes there. A new one is a reason that needs words, unless it is put here.
  const others = `-0 at blocked boolean ceiling cost dangerous discount drug drugBillDiscount drugBulkPrice drugItemDiscount general herbal in_charge line lots mayDispense mayExceedDiscount nobody nothing_found
    number outcome owner_or_pharmacist pharmacist prices seller share special staff string substitute supplement today undefined unitRetiredAt unknown warning`.split(/\s+/)
  const quoted = Object.values(files).flatMap((file) => [...file.replace(/^(import|export \{).*$/gm, '').matchAll(/(['"`])([\w-]+)\1/g)].map(([, , word]) => word!))
  expect(Object.keys(files).length).toBeGreaterThan(7)
  // The type of Ask in the rules names these two.
  expect([...new Set([...quoted.filter((word) => !others.includes(word)), 'normal_unknown', 'over_ceiling'])].toSorted()).toEqual(Object.keys(reasons).toSorted())
})
test('POS-02/S53 every gate without rules has a name', async () => {
  const around = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'special' })], isOnCredit: undefined })
  const result = checkCart(cartOf(around, [[5, 1]]), around)
  await open(result)
  const names = under('ตรวจไม่ได้').match(/เรื่องที่ตรวจไม่ได้: .*?ทางไปต่อ/g)!.join(' · ').split(' · ')
  expect([names.length, text()?.includes('ด่าน ')]).toEqual([result.checked.findings.filter((f) => f.because === 'not_built').length, false])
})
test('POS-02/S53 what this page does not know is shown with its code, and still stops', async () => {
  const good = checkCart(cartOf(shopWith(), [[1, 1]]), shopWith())
  const strange = [{ gate: 99, outcome: 'blocked', because: 'made_up', by: 'made_up_role', lines: [0] }, { gate: 98, outcome: 'made_up_outcome', because: 'short', by: 'nobody', lines: [7] }, { gate: 97, outcome: 'unknown', because: 'not_built', by: 'nobody', lines: [] }] as unknown as CheckedCart['stops']
  await open({ ...good, checked: { ...good.checked, findings: strange }, stops: strange, changes: [{ what: 'made_up_change' } as unknown as Change], mayPay: false })
  expect(under('กั้น 2 ข้อ')).toMatch(/made_up ด่าน 99.*Demo Gauze \(สมมติ\) 1 ชิ้น.*made_up_role.*รายการที่ 8/)
  expect([under('ตรวจไม่ได้').includes('ด่าน 97'), under('ข้อมูลเปลี่ยน').includes('made_up_change'), button('ไปรับเงิน')]).toEqual([true, true, undefined])
})

const two = cartOf(shopWith(), [[1, 2]])
const box = (more: object) => ({ ...thing(1), units: [{ ...thing(1).units[0]!, ...more }] })
test.each<[string, Parameters<typeof shopWith>[0], string]>([
  ['a price', { goods: [thing(1, {}, 12_000)] }, 'ราคาปกติของบรรทัดนี้เดิม 200.00 · ตอนนี้ 240.00'],
  ['no price', { goods: [box({ prices: [] })] }, 'เดิม 200.00 · ตอนนี้ ไม่ทราบราคา'],
  ['a kind', { goods: [thing(1, { kind: 'food' })] }, 'ชนิดสินค้าเดิม ของใช้ในบ้าน · ตอนนี้ อาหารและเครื่องดื่ม'],
  ['a class', { goods: [thing(1, { legalClass: 'dangerous' })] }, 'ประเภทตามกฎหมายเดิม ไม่ระบุ · ตอนนี้ ยาอันตราย'],
  ['suspended', { goods: [thing(1, { isForSale: false })] }, 'ร้านเปิดขายเดิม ใช่ · ตอนนี้ ไม่ใช่'],
  ['a field that nobody knows any more', { goods: [thing(1, { hasIngredient: null })] }, 'มีตัวยาเดิม ไม่ใช่ · ตอนนี้ ไม่ทราบ'],
  ['a topic', { drugBillDiscount: true }, 'ร้านเปิดส่วนลดท้ายบิลของยาเดิม ไม่ใช่ · ตอนนี้ ใช่'],
  ['the name of a unit', { goods: [box({ name: 'ห่อ' })] }, 'ชื่อหน่วยเดิม ชิ้น · ตอนนี้ ห่อ'],
  ['the size of a unit', { goods: [box({ factor: 2 })] }, 'จำนวนใน 1 ชิ้นเดิม 1 · ตอนนี้ 2'],
  ['not enough', { lots: [lot(11, 1, { sellable: 1 })] }, 'ของที่มีเดิม พอ · ตอนนี้ ขาด 1 ชิ้น'],
  ['a lot without a day', { lots: [lot(11, 1, { expiresOn: null })] }, 'ของที่มีเดิม พอ · ตอนนี้ พอ แต่ไม่ทราบวันหมดอายุ'],
  ['a day that cannot be read', { today: 'no day' }, 'ของที่มีเดิม พอ · ตอนนี้ อ่านข้อมูล Lot ไม่ได้'],
])('POS-02/S54 %s is said from what to what, and accepted as it is shown', async (_, now, words) => {
  const around = shopWith(now)
  const result = checkCart(two, around)
  const { onAccept, show } = await open(result)
  expect(under('ข้อมูลเปลี่ยน')).toContain(words)
  await click(button('รับทราบ')!)
  expect(onAccept.mock.calls).toEqual([[result.changes]])
  await show(checkCart(acceptChanges(two, around, result.changes).cart, around))
  expect([under('ข้อมูลเปลี่ยน'), text()?.includes('ผลเปลี่ยนไปแล้ว')]).toEqual(['', false])
})
test('POS-02/S54 when it changed again, it says that nothing was accepted', async () => {
  const { show } = await open(checkCart(two, shopWith({ goods: [thing(1, {}, 12_000)] })), { onAccept: () => 'changed_again' })
  await click(button('รับทราบ')!)
  await show(checkCart(two, shopWith({ goods: [thing(1, {}, 15_000)] })))
  expect(text()).toContain('ยังไม่ได้รับทราบ เพราะผลเปลี่ยนไปแล้ว')
  expect(text()).toContain('240.00')
})
test('POS-02/S54 what nobody can accept here says so, and a discount says who gave it', async () => {
  const around = shopWith({ person: 1 })
  const given = sellAs(setPrice(two, shopWith(), 1, { price: 9_000 }).cart, around)
  const helped = setPrice(sellAs(two, around), around, 1, { price: 20_000 }).cart
  const none: Around = { ...shopWith(), products: new Map() }
  for (const [cart, its, group, words, mayAccept] of [
    [given, around, 'ข้อมูลเปลี่ยน', 'Demo Gauze (สมมติ): ราคาหรือส่วนลดที่ให้ไว้เจ้าของสมมติ เป็นคนให้', true],
    [helped, around, 'กั้น', 'แก้ราคาสูงกว่าราคาปกติDemo Gauze (สมมติ)ปกติ 200.00 · บิลนี้ 400.00', false],
    [two, none, 'กั้น', 'ไม่มีสินค้าหรือหน่วยนี้ในเครื่องแล้วDemo Gauze (สมมติ) · ชิ้น', false],
    [two, around, 'กั้น', 'บิลนี้อยู่ในชื่อคนขายคนอื่นเจ้าของสมมติทางไปต่อ: รับช่วงบิลก่อน', false],
  ] as [Cart, Around, string, string, boolean][]) {
    const { close } = await open(checkCart(cart, its))
    expect(under(group)).toContain(words)
    expect([!!button('รับทราบ'), button('ไปรับเงิน')]).toEqual([mayAccept, undefined])
    await close()
  }
})
test('POS-02/S54 lots that are wrong are all listed, whatever is wrong with them', async () => {
  const around = shopWith({ lots: [lot(11, 1, { sellable: -1 }), lot(12, 'x' as unknown as number), null as unknown as ReturnType<typeof lot>] })
  await open(checkCart(two, around))
  expect(under('ตรวจไม่ได้ 3 ข้อ')).toMatch(/Lot เลขที่ในระบบ 11 · Demo Gauze \(สมมติ\) · หมดอายุ 01\/70.*ระบบ 12 · ไม่ทราบว่าเป็นของสินค้าใด.*ระบบ ไม่ทราบ · ไม่ทราบว่าเป็นของสินค้าใด · หมดอายุ ไม่ทราบ/)
})

const costing = (cost: ReturnType<typeof thing>['cost']) => ({ goods: [{ ...thing(1), cost }] })
const [dear, unknown] = [costing({ satang: 50_000, baseUnits: 1 }), costing(null)]
test('POS-02/S55 who does not see costs sees the same panel whatever they are, also when they change', async () => {
  const [helper, seen] = [cartOf(shopWith({ person: 1 }), [[1, 2]]), new Set<string>()]
  const { show } = await open(checkCart(helper, shopWith({ person: 1 })))
  for (const cost of [{}, dear, unknown]) {
    await show(checkCart(helper, shopWith({ ...cost, person: 1 })), 2)
    seen.add(find('[role=dialog]').outerHTML)
  }
  expect([seen.size, text()?.includes('ทุน')]).toEqual([1, false])
})
test('POS-02/S55 what somebody read about costs goes at once with the person, or with the right', async () => {
  for (const [person, seesCost] of [[1, false], [2, false]] as const) {
    const { show, close } = await open(checkCart(two, shopWith(dear)))
    expect(under('เตือน 1 ข้อ')).toContain('ขายต่ำกว่าทุน')
    const now = shopWith({ ...dear, person })
    await show(checkCart(two, { ...now, person: { ...now.person, seesCost } }), person)
    expect(text()).not.toContain('ทุน')
    await close()
  }
})

test('POS-02/S56 nothing found says that no warning was found, never that it is safe', async () => {
  const { onPay } = await open(checkCart(two, shopWith()))
  expect(text()).toContain('รับเงินได้ไม่พบคำเตือนจากข้อมูลที่มี')
  expect(text()).not.toContain('ปลอดภัย')
  await click(button('ไปรับเงิน 200.00')!)
  expect(onPay).toHaveBeenCalledOnce()
})
test('POS-02/S56 what the program has no rules for could not be checked, also when the bill may go on', async () => {
  const around = shopWith({ goods: [thing(6, { kind: 'supplement', hasIngredient: true })], lots: [lot(61, 6)] })
  const { onPay } = await open(checkCart(cartOf(around, [[6, 1]]), around))
  expect(under('ตรวจไม่ได้ 3 ข้อ')).toMatch(/ยาที่แพ้ · คู่ยาห้ามใช้ร่วม · คำเตือนเรื่องยาระดับอื่น.*ขายต่อได้/)
  expect(text()).not.toContain('ไม่พบคำเตือน')
  await click(button('ไปรับเงิน')!)
  expect(onPay).toHaveBeenCalledOnce()
})

test('POS-02/S57 what changes while it is open waits until somebody looks, and nothing old can be pressed', async () => {
  const dearer = checkCart(two, shopWith({ goods: [thing(1, {}, 12_000)] }))
  for (const [name, from, to] of [['ไปรับเงิน', checkCart(two, shopWith()), dearer], ['รับทราบ', dearer, checkCart(two, shopWith({ goods: [thing(1, {}, 15_000)] }))]] as const) {
    const { show, close, onPay, onAccept } = await open(from)
    const before = find('[role=region]').innerHTML.replaceAll(/ (aria-disabled|data-disabled)="\w*"/g, '')
    await show({ ...from, cart: { ...from.cart } }) // the same again, as when only time went on
    expect([isOff(name), text()?.includes('ผลเปลี่ยนไปแล้ว')]).toEqual([false, false])
    await show(to)
    expect(text()).toContain('ผลเปลี่ยนไปแล้ว รายการข้างล่างเป็นของเดิม')
    expect(find('[role=region]').innerHTML.replaceAll(/ (aria-disabled|data-disabled)="\w*"/g, '')).toBe(before)
    await read()
    await click(button(name)!)
    expect([isOff(name), onPay.mock.calls.length, onAccept.mock.calls.length]).toEqual([true, 0, 0])
    await click(button('ดูผลใหม่')!)
    expect([under('ข้อมูลเปลี่ยน').includes('ตอนนี้'), button('ดูผลใหม่')]).toEqual([true, undefined])
    await read()
    await click(button('รับทราบ')!)
    expect(onAccept.mock.calls).toEqual([[to.changes]])
    await close()
  }
})

test('POS-02/S58 a scanner or an Enter that is held down presses nothing', async () => {
  for (const [name, around] of [['ไปรับเงิน', shopWith()], ['รับทราบ', shopWith({ goods: [thing(1, {}, 12_000)] })]] as const) {
    const { onPay, onAccept, close } = await open(checkCart(two, around))
    expect(document.activeElement).toBe(find('[role=dialog]'))
    await scan()
    button(name)!.focus()
    await scan()
    await scan('00 00')
    await press('Enter', { repeat: true })
    expect([onPay.mock.calls.length, onAccept.mock.calls.length]).toEqual([0, 0])
    await press('Enter')
    expect(onPay.mock.calls.length + onAccept.mock.calls.length).toBe(1)
    await close()
  }
})
test('POS-02/S58 a second press does not reach what came in its place, and the focus stays in the panel', async () => {
  const around = shopWith({ goods: [thing(1, {}, 12_000)] })
  const { show, onPay } = await open(checkCart(two, around))
  button('รับทราบ')!.focus()
  await press('Enter')
  await show(checkCart(acceptChanges(two, around, checkCart(two, around).changes).cart, around))
  await click(button('ไปรับเงิน 240.00')!)
  expect([onPay.mock.calls.length, document.activeElement]).toEqual([0, find('[role=region]')])
  await read()
  await click(button('ไปรับเงิน 240.00')!)
  expect(onPay).toHaveBeenCalledOnce()
})
