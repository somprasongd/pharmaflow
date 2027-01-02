// @vitest-environment happy-dom
import { nothingAsked, topics, type Named } from '@pharmaflow/rules'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { contentOf } from '@/local/bill'
import { addProduct, newCart, removeLine, sellAs, setAnswer, setBillDiscount, setNames, setPrescription, setPrice, type Around, type Cart } from '@/local/cart'
import { approversOf } from '@/local/approve'
import { acceptChanges, checkCart, type Change, type CheckedCart } from '@/local/cart-check'
import type { ShopInSet } from '@/local/sale-data'
import { sealed } from '@/local/prescription'
import { byLaw, cartOf, limitedGoods, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, find, mount, pass, press, scan } from '@/ui/testing'
import { itemsOf } from './gate-items'
import { GatePanel } from './gate-panel'
import { limitWords, reasons, topics as names, wordsOf } from './gate-words'

// Time only goes on when a test says so, so what may not be pressed yet is not a question of how fast the machine is.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

// The shop and its people are those of the sample page: 1 helps, 2 owns the shop and sees costs, 3 is a pharmacist.
const text = () => find('[role=dialog]').textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
/** Also what is folded: a title may be there twice. */
const under = (title: string) => [...document.querySelectorAll('section')].filter((each) => each.querySelector('h3')?.textContent?.startsWith(title)).map((each) => each.textContent).join('')
/** What is behind the line about how much of the drugs could be checked. */
const covered = () => [...document.querySelectorAll('details')].find((each) => / จาก \d+ ยา/.test(each.querySelector('summary')!.textContent))?.textContent ?? ''
/** Long enough to read what is there. */
const read = () => pass(300)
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
  const over = shopWith({ isShiftOpen: false, person: 1, isOnCredit: true })
  const cart = setPrice(sellAs(manyLines, over), over, 1, { price: 5_000 }).cart
  await open(checkCart(cart, over))
  expect(text()).toContain('ยังรับเงินไม่ได้ · กั้น 3 ข้อ · รอคนอนุญาต 1 ข้อ · ตรวจไม่ได้ ')
  expect(under('กั้น')).toMatch(/สินค้ายังไม่ระบุประเภทDemo New Item \(สมมติ\) 1 ชิ้น.*ไม่มีเภสัชกรลงเวรที่เครื่องนี้Demo Drug A \(สมมติ\) 3 ชิ้น.*มี Lot หมดอายุDemo Drug A \(สมมติ\) 3 ชิ้น · ขาด 3 ชิ้นทางไปต่อ: ดูวันหมดอายุบนกล่อง/)
  expect(under('รอคนอนุญาต')).toMatch(/ต้องให้เภสัชกรยืนยัน.*ผู้แทนที่แจ้งแล้ว/)
  expect(under('ตรวจไม่ได้')).toMatch(/วงเงิน Credit.*ข้ามไม่ได้/)
  expect(under('เตือน')).toMatch(/ยังไม่เปิดรอบขายทั้งบิลขายต่อได้/)
  expect(under('เตือน')).toMatch(/ส่วนลดเกินเพดานของคนขายDemo Gauze \(สมมติ\) 1 ชิ้น.*ขายต่อได้ จะลงรายการให้เจ้าของดู/)
  expect(under('เตือน')).toMatch(/ของไม่พอDemo Sunscreen \(สมมติ\) 5 ชิ้น · ขาด 3 ชิ้นทางไปต่อ: ส่วนที่ขาดเป็นค้างรับเข้าขายต่อได้/)
  expect(button('ไปรับเงิน')).toBeUndefined()
})
test('POS-02/S52 only what the rules take an approval for waits for somebody, and once approved it does not', async () => {
  const around = shopWith({ isShiftOpen: false, blocksOverCeiling: true, person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] })
  // Asked everything: what was not asked is POS-05/S3.
  const cart = { ...setPrice(sellAs(manyLines, around), around, 1, { price: 5_000 }).cart, answers: { ...nothingAsked, ...Object.fromEntries(topics.map((topic) => [topic, { is: 'none' }])), age: { is: 'yes' as const, years: 30, months: null } } }
  const { checked, stops } = checkCart(cart, around)
  const approved = checkCart(cart, around, [{ seal: checked.seal!, staffId: 3, gates: checked.findings.map((f) => f.gate!) }])
  const released = stops.filter((s) => !approved.stops.some((left) => JSON.stringify(left) === JSON.stringify(s)))
  expect(released.length).toBe(3)
  expect(stops.filter((s) => wordsOf(s, true).group === 'waits')).toEqual(released)
  await open(approved)
  expect([under('รอคนอนุญาต'), under('กั้น').includes('ส่วนลดเกิน'), text()?.match(/มีคนยืนยันข้อนี้ของบิลนี้แล้ว/g)?.length]).toEqual(['', false, 3])
})

test('POS-02/S53 every reason in the rules has words here, and no others do', () => {
  // seal.ts finds nothing. Why an approval is lost has its words in lostWords, which has to have them all by its type.
  const files = import.meta.glob<string>(['/../packages/rules/src/gates/*.ts', '!/../packages/rules/src/gates/*.test.ts', '!/../packages/rules/src/gates/seal.ts'], { query: '?raw', import: 'default', eager: true })
  // Everything else in quotes there. A new one is a reason that needs words, unless it is put here.
  const others = `-0 at blocked boolean ceiling cost dangerous discount drug drugBillDiscount drugBulkPrice drugItemDiscount general herbal id in_charge line lots mayDispense mayExceedDiscount mayOverrideSafety nobody nothing_found
    number outcome owner_or_pharmacist pharmacist prices seller share special staff string substitute supplement food today undefined unitRetiredAt unknown warning Tramadol Warfarin warfarin NFKC u ingredientId text yes
    stop avoid caution separate inform bill medicine medicines unmatched age allergies breastfeeding conditions disease g6pd pregnancy state all some none not_asked
    Brompheniramine Chlorpheniramine Cyproheptadine Dextromethorphan Dimenhydrinate Diphenhydramine Doxylamine Hydroxyzine Promethazine Triprolidine dextromethorphan antihistamine
    physician dentist veterinarian prescriberName prescriberProfession prescriberPlace patientName patientAge patientAddress prescriptionNo`.split(/\s+/)
  const quoted = Object.values(files).flatMap((file) => [...file.replace(/^(import|export \{).*$/gm, '').matchAll(/(['"`])([\w-]+)\1/g)].map(([, , word]) => word!))
  expect(Object.keys(files).length).toBeGreaterThan(7)
  // The type of Ask in the rules names these two.
  expect([...new Set([...quoted.filter((word) => !others.includes(word)), 'normal_unknown', 'over_ceiling'])].toSorted()).toEqual(Object.keys(reasons).toSorted())
})
test('POS-02/S53 every gate without rules has a name', async () => {
  // With tramadol and warfarin in it, for somebody who takes warfarin, so that every gate without rules is there.
  const both = [752, 788].map((id) => byLaw!.drugs!.ingredient(id)!)
  const around = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'special', hasIngredient: true })], isOnCredit: undefined, sellsTramadol: true, codes: { ingredients: new Set([788]), groups: new Set(), conditions: new Set() }, drugs: { ...byLaw!.drugs!, inProduct: () => ({ known: 'complete', ingredients: both, isConfirmed: true }) } })
  const result = checkCart(setAnswer(cartOf(around, [[5, 1]]), around, 'medicines', { is: 'yes', these: [{ ingredientId: 788 }] }).cart, around)
  expect(result.checked.findings.filter((f) => f.because === 'not_built').map((f) => f.gate)).toEqual(Object.keys(names).map(Number))
  await open(result)
  const said = under('ตรวจไม่ได้').match(/เรื่องที่ตรวจไม่ได้: .*?ทางไปต่อ/g)!.join(' · ').split(' · ')
  expect([said.length, text()?.includes('ด่าน ')]).toEqual([result.checked.findings.filter((f) => f.because === 'not_built').length, false])
})
test('POS-07/S9 a specially controlled drug and tramadol say what to do, and that nobody can skip them', async () => {
  for (const [sellsTramadol, words] of [[undefined, 'เครื่องนี้ยังขายยาที่มีทรามาดอลไม่ได้'], [false, 'ร้านนี้ตั้งไว้ว่าไม่ขายทรามาดอล']] as const) {
    const around = shopWith({ ...byLaw, sellsTramadol })
    const { close } = await open(checkCart(cartOf(around, [[5, 1], [6, 1], [7, 1]]), around))
    expect(under('กั้น')).toMatch(new RegExp(`ต้องมีใบสั่งยา.*สินค้าสมมติ 5 1 ชิ้นทางไปต่อ: ใส่ใบสั่งยาตามใบสั่งตัวจริง หรือเอายานี้ออกจากบิลข้ามไม่ได้.*${words}สินค้าสมมติ 6 1 ชิ้นทางไปต่อ: เอายานี้ออกจากบิลข้ามไม่ได้`))
    expect(under('เตือน')).toMatch(/ตรวจไม่ได้ว่ายานี้มีทรามาดอล วาร์ฟาริน หรือตัวยาที่จำกัดจำนวนหรือไม่สินค้าสมมติ 7 1 ชิ้นทางไปต่อ: ให้เภสัชกรดูตัวยาบนกล่อง.*รับทราบพร้อมการรับเงิน/)
    expect([text()?.includes('ปลอดภัย'), button('ไปรับเงิน')]).toEqual([false, undefined])
    await close()
  }
})
test('POS-07/S20 POS-07/S40 a limited drug says how much is too much, and what to fill in when nobody can count it', async () => {
  const around = shopWith(limitedGoods)
  await open(checkCart(cartOf(around, [[5, 21], [6, 1], [7, 1]]), around))
  expect(under('กั้น')).toMatch(/เกินจำนวนที่กฎหมายให้ขายต่อคนต่อครั้งสินค้าสมมติ 5 21 ชิ้นยาเม็ดหรือแคปซูลที่มีเดกซ์โตรเมธอร์แฟน: รวม 21 เม็ด เกิน 1 เม็ดลดให้เหลือรวมไม่เกิน 20 เม็ดทางไปต่อ: ลดจำนวนในตะกร้าตามที่บอกข้ามไม่ได้/)
  expect(under('กั้น')).toMatch(/ไม่ทราบรูปแบบยา จึงนับไม่ได้สินค้าสมมติ 7 1 ชิ้นทางไปต่อ: ให้เภสัชกรเติมรูปแบบยาในรายการสินค้า/)
  expect(under('กั้น')).toMatch(/ไม่ทราบมิลลิลิตรต่อขวด หรือหน่วยฐานไม่ใช่ขวด จึงนับไม่ได้สินค้าสมมติ 6 1 ชิ้นทางไปต่อ: ให้เภสัชกรใส่มิลลิลิตรต่อขวดในรายการสินค้า และดูว่าหน่วยฐานเป็นขวด ถ้าแก้หน่วยฐานไม่ได้ให้เพิ่มเป็นสินค้าใหม่ หรือเอายานี้ออกจากบิลข้ามไม่ได้/)
  expect(under('ตรวจไม่ได้')).toMatch(/ยังไม่ได้ดูว่าซื้อยาที่จำกัดจำนวนกลุ่มนี้ไปแล้วในวันนี้หรือไม่สินค้าสมมติ 5 21 ชิ้นขายต่อได้/)
  expect([text()?.includes('ปลอดภัย'), button('ไปรับเงิน')]).toEqual([false, undefined])
  expect(limitWords({ of: 'antihistamine', count: 4, most: 3, liquid: { ml: 240, mostMl: 180 } })).toEqual(['ยาน้ำที่มียาแก้แพ้ในบัญชีของประกาศ: รวม 4 ขวด 240 มล. เกิน 1 ขวด และ 60 มล.', 'ลดให้เหลือไม่เกิน 3 ขวด และรวมไม่เกิน 180 มล.'])
  expect(limitWords({ of: 'antihistamine', count: 2, most: 3, liquid: { ml: 200, mostMl: 180 } })[0]).toMatch(/เกิน 20 มล\.$/)
})
test('POS-07/S92 what gates 5 and 10 say of a prescription, with what is missing and no word that was typed', async () => {
  const around = shopWith({ ...byLaw, goods: [5, 6].map((id) => thing(id, { kind: 'drug', legalClass: 'special' })), lots: [5, 6].map((id) => lot(id, id)) })
  const said = { patientName: 'ผู้ป่วยสมมติ', patientYears: null, patientMonths: null, patientAddress: null, prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician', prescriberPlace: 'ที่ทำงานสมมติ', prescriptionNo: null }
  for (const [more, words] of [
    [{}, /ไม่อยู่ในใบสั่งยาของบิลสินค้าสมมติ 6 1 ชิ้นทางไปต่อ: ดูใบสั่งตัวจริง/], [{ prescriberName: null, prescriberProfession: null }, /ใบสั่งยาขาดเรื่องผู้สั่ง.*สินค้าสมมติ 5 1 ชิ้นขาด: ชื่อผู้สั่ง · วิชาชีพผู้สั่งทางไปต่อ/], [{ prescriberProfession: 'nurse' }, /ต้องมีใบสั่งของแพทย์ ทันตแพทย์ หรือสัตวแพทย์ชั้นหนึ่งสินค้าสมมติ 5 1 ชิ้นทางไปต่อ/],
  ] as const) {
    const cart = cartOf(around, [[5, 1], [6, 1]])
    const did = setPrescription(cart, around, await sealed(cart.id, { ...said, ...more }), [1])
    const { close } = await open(checkCart(did.cart, around))
    expect([did.refused, under('กั้น')]).toEqual([null, expect.stringMatching(words)])
    expect(under('เตือน')).toMatch(/ใบสั่งยายังขาดช่องสินค้าสมมติ 5 1 ชิ้นขาด: อายุผู้ป่วย · ที่อยู่ผู้ป่วย · เลขใบสั่งทางไปต่อ: .*รับทราบพร้อมการรับเงิน/)
    expect(text()).not.toMatch(/ปลอดภัย|ผู้ป่วยสมมติ|ผู้สั่งสมมติ|ที่ทำงานสมมติ|nurse|ข้อที่หน้านี้ยังไม่มีคำอธิบาย/)
    await close()
  }
})
/** What gate 25 says of one drug. */
function ofGate25(drugs: Around['drugs']) {
  const around = shopWith({ ...limitedGoods, drugs })
  return itemsOf(checkCart(cartOf(around, [[5, 1]]), around), { productName, staffName }).filter(({ finding }) => finding?.gate === 25)
}
test('POS-07/S22 a device without data of drugs says to get them, and not to fill in the product', async () => {
  const [none, partial] = [ofGate25(null), ofGate25({ ...limitedGoods!.drugs!, inProduct: () => ({ known: 'partial', ingredients: [], isConfirmed: false }) })]
  expect([none.length, none[0]!.next]).toEqual([1, 'ให้ต่อเน็ตเพื่อรับข้อมูลยา ระหว่างนี้ให้เภสัชกรดูตัวยาบนกล่อง'])
  expect([partial.length, partial[0]!.next?.startsWith('ให้เภสัชกรดูตัวยาบนกล่อง'), partial[0]!.next?.includes('เติม')]).toEqual([1, true, false])
  expect([none, partial].map(([one]) => one!.finding!.outcome)).toEqual(['warning', 'warning'])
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
/** 1 at half of what it cost, as this person sees it. */
async function seenBy(person: number, more: Parameters<typeof shopWith>[0]) {
  const around = shopWith({ ...more, person })
  const result = checkCart(setPrice(cartOf(around, [[1, 1]]), around, 1, { price: 3_500 }).cart, around)
  const { close } = await open(result)
  const said = text()!
  await close()
  return { said, because: result.checked.findings.map((f) => f.because) }
}
const noCosts = { goods: [1, 2, 3, 4].map((id) => ({ ...shopWith().products.get(id)!, cost: null })) }
test('POS-02/S130 POS-02/S131 POS-02/S132 what this device cannot know of any bill is not told, and is as soon as it knows', async () => {
  const quiet = await seenBy(2, { ...noCosts, isShiftOpen: null })
  expect(quiet.because).toEqual(['shift_unknown', 'cost_unknown'])
  expect(quiet.said).toContain('ไม่พบคำเตือนจากข้อมูลที่มี')
  expect(quiet.said).not.toMatch(/ตรวจไม่ได้|เปิดรอบ|ทุน|ปลอดภัย/)
  const closed = (await seenBy(2, { ...noCosts, isShiftOpen: false })).said
  expect([closed.includes('เตือน 1'), closed.includes('ยังไม่เปิดรอบขาย'), closed.includes('โปรแกรมจะเปิดรอบ')]).toEqual([true, true, false])
  expect((await seenBy(2, unknown)).said).toContain('ไม่ทราบต้นทุน')
  expect((await seenBy(2, {})).said).toContain('ขายต่ำกว่าทุน')
  expect((await seenBy(1, noCosts)).said).toBe((await seenBy(1, {})).said)
})
test('POS-02/S132 what nobody could check of a drug is all told, beside what the device cannot know', async () => {
  const around = shopWith({ ...noCosts, isShiftOpen: null, drugs: null })
  const result = checkCart(cartOf(around, [[1, 1], [2, 1]]), around)
  const { findings } = result.checked
  const told = itemsOf(result, { productName, staffName }).filter(({ finding }) => finding)
  const ofDrug = findings.filter(({ because }) => because !== 'shift_unknown' && because !== 'cost_unknown')
  expect([findings.length - ofDrug.length, told.reduce((n, { count }) => n + count, 0)]).toEqual([2, ofDrug.length])
  await open(result)
  expect([covered().includes(reasons.no_drug_data![0]), text()!.includes('ปลอดภัย')]).toEqual([true, false])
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
test('POS-02/S56 POS-07/S26 POS-07/S30 a supplement for somebody who takes warfarin is only told of, and the bill may go on', async () => {
  const around = shopWith({ goods: [thing(6, { kind: 'supplement', hasIngredient: true })], lots: [lot(61, 6)], codes: { ingredients: new Set([788]), groups: new Set(), conditions: new Set() } })
  const { onPay } = await open(checkCart(setAnswer(cartOf(around, [[6, 1]]), around, 'medicines', { is: 'yes', these: [{ ingredientId: 788 }] }).cart, around))
  expect(under('เตือน')).toMatch(/ให้เภสัชกรดูยาทุกตัวในบิล เพราะยาที่คนใช้ยากินอยู่.*ขายต่อได้/)
  // POS-07/S26: which one is not on the screen that others see.
  expect(text()).not.toContain('Warfarin')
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

test('POS-02/S59 who may put it right is said for each gate, as in the documents', async () => {
  const [kinds, here] = ['เภสัชกรที่มีสิทธิ์กำหนดประเภทยา ไม่ต้องลงเวรที่สาขานี้', 'ต้องเป็นเภสัชกรผู้มีหน้าที่ปฏิบัติการของสาขานี้ หรือผู้แทนที่แจ้งแล้ว']
  const around = shopWith({ goods: [thing(5, { kind: null, namedLikeDrug: true }), thing(6, { needsPharmacist: true }), thing(7, { kind: 'drug' })] })
  const result = checkCart(cartOf(around, [[5, 1], [6, 1], [7, 1]]), around)
  const said = result.stops.filter((s) => s.by === 'pharmacist').map((s) => [s.gate, s.because, wordsOf(s, true).who])
  expect(said).toEqual([...['kind_unknown', 'named_like_drug', 'waits_for_pharmacist', 'class_unknown'].map((why) => [2, why, kinds]), [3, 'nobody_on_duty', here], [4, 'needs_pharmacist', here]])
  await open(result)
  expect(under('กั้น')).toContain(`สินค้ายังไม่ระบุประเภทสินค้าสมมติ 5 1 ชิ้นทางไปต่อ: ให้เภสัชกรเลือกประเภท${kinds}`)
})

test.each<[string, Parameters<typeof thing>[1], Parameters<typeof thing>[1], string]>([
  ['a drug that gets a class', { kind: 'drug' }, { kind: 'drug', legalClass: 'dangerous' }, 'เดิม ไม่ทราบ · ตอนนี้ ยาอันตราย'],
  ['a drug that loses its class', { kind: 'drug', legalClass: 'general' }, { kind: 'drug' }, 'ยาควบคุมพิเศษ · ตอนนี้ ไม่ทราบ'],
  ['what has no kind', { kind: null }, { kind: 'drug', legalClass: 'special' }, 'เดิม ไม่ทราบ · ตอนนี้ ยาควบคุมพิเศษ'],
  ['what still waits for a pharmacist', { needsPharmacist: true }, { kind: 'drug', legalClass: 'special' }, 'เดิม ไม่ทราบ · ตอนนี้ ยาควบคุมพิเศษ'],
  ['a drug that turns out to be none', { kind: 'drug', legalClass: 'general' }, { kind: 'food' }, 'ยาควบคุมพิเศษ · ตอนนี้ ไม่ระบุ'],
])('POS-02/S60 the class of %s', async (_, was, is, words) => {
  await open(checkCart(cartOf(shopWith({ goods: [thing(1, was)] }), [[1, 1]]), shopWith({ goods: [thing(1, is)] })))
  expect(under('ข้อมูลเปลี่ยน')).toMatch(new RegExp(`ประเภทตามกฎหมายเดิม [^·]*${words.replace('เดิม ', '')}`))
})

const shop = shopWith()
const both = cartOf(shop, [[1, 1], [4, 1]])
const cheap = (more: Parameters<typeof thing>[1], now = shopWith({ goods: [thing(5, more)], lots: [lot(51, 5)] })): [Cart, Around] => [setPrice(cartOf(now, [[5, 1]]), now, 1, { price: 5_000 }).cart, now]
const normal = (cart: Cart, now: Around): [Cart, Around] => [setPrice(cart, now, 1, null).cart, now]
const without = (cart: Cart, now: Around): [Cart, Around] => [removeLine(cart, now, 1).cart, now]
const off = (satang: number | null) => (cart: Cart, now: Around): [Cart, Around] => [setBillDiscount(cart, now, satang === null ? null : { satang }).cart, now]
const inOrder = (cart: Cart): [Cart, Around] => [cart, shop]
const drugOnly = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'general' })] })
const rich = shopWith({ goods: [1, 4].map((id) => thing(id, {}, 900_000_000_000)) })
const cannot = 'ข้ามไม่ได้ ต้องแก้ตะกร้า'
/** The last one does what the panel says. */
test.each<[string, [Cart, Around], string, (cart: Cart, now: Around) => [Cart, Around]]>([
  ['a drug of which the shop opened no discount', cheap({ kind: 'drug', legalClass: 'general' }), `ร้านไม่ได้เปิดส่วนลดรายการของยาสินค้าสมมติ 5 1 ชิ้นทางไปต่อ: ใช้ราคาปกติ${cannot}`, normal],
  ['formula for infants', cheap({ kind: 'food', isInfantFormula: true }), 'นมผงทารกลดราคาไม่ได้', normal],
  ['what may be such formula', cheap({ kind: 'food', isInfantFormula: null }), 'ไม่ทราบว่าเป็นนมผงทารกหรือไม่ จึงลดราคาไม่ได้', normal],
  ['no price', [both, shopWith({ goods: [box({ prices: [] })] })], 'หน่วยนี้ไม่มีราคาขายDemo Gauze (สมมติ) 1 ชิ้นทางไปต่อ: เลือกหน่วยอื่นที่มีราคา หรือเอา', without],
  ['a lower price of a drug that has no price', [cheap({ kind: 'drug' })[0], shopWith({ goods: [{ ...thing(5, { kind: 'drug' }), units: box({ prices: [] }).units }] })], 'หน่วยนี้ไม่มีราคาขาย', without],
  ['a price that cannot be read', [both, shopWith({ goods: [box({ prices: 'x' })] })], 'อ่านราคาหรือข้อมูลของสินค้านี้ในเครื่องไม่ได้', without],
  ['a discount of more than there is', off(90_000)(both, shop), 'ส่วนลดท้ายบิลมากเกินไปทั้งบิลลดได้มากสุด 200.00ทางไปต่อ: ลดส่วนลดท้ายบิลให้ไม่เกินยอดนี้', off(20_000)],
  ['a discount where nothing may cost less', off(100)(cartOf(drugOnly, [[5, 1]]), drugOnly), 'บิลนี้ไม่มีรายการที่ลดท้ายบิลได้', off(null)],
  ['a ceiling that cannot be read', [both, { ...shop, person: { ...shop.person, ceiling: -1 } }], 'อ่านเพดานส่วนลดของคนขาย', inOrder],
  ['an amount that is too large', [cartOf(rich, [[1, 9_999], [4, 9_999]]), rich], 'ยอดของบิลมากเกินที่โปรแกรมคิดได้', without],
  ['no day', [both, shopWith({ today: 'no day' })], 'อ่านวันของเครื่องหรือรายการ Lot ไม่ได้ทั้งบิลทางไปต่อ: ตั้งวันและเวลาของเครื่องนี้ให้ถูก ถ้าถูกแล้ว ให้ต่อเน็ตเพื่อรับข้อมูลของสาขาใหม่ข้ามไม่ได้', inOrder],
  ['on credit', [both, shopWith({ isOnCredit: true })], 'โปรแกรมยังไม่มีกติกาของเรื่องเหล่านี้ทั้งบิลเรื่องที่ตรวจไม่ได้: วงเงิน Creditทางไปต่อ: ไม่ขายบิลนี้เป็น Creditข้ามไม่ได้', inOrder],
  ['an empty bill', [newCart('demo-bill', shop), shop], `ยังไม่มีสินค้าในบิลทั้งบิลทางไปต่อ: ใส่สินค้าในตะกร้า${cannot}`, () => [both, shop]],
  ['a bill without a number', [{ ...both, id: '' }, shop], 'อ่านข้อมูลของบิลไม่ได้ทั้งบิลทางไปต่อ: เริ่มบิลใหม่ข้ามไม่ได้', () => [both, shop]],
])('POS-02/S61 %s: it says why, and what it says to do helps', async (_, [cart, now], words, doIt) => {
  const result = checkCart(cart, now)
  await open(result)
  expect(under('ตรวจไม่ได้')).toContain(words)
  expect(under('ตรวจไม่ได้')).not.toContain(`${words} ต้องแก้ตะกร้า`)
  const why = result.checked.findings.find((f) => ['no_total', 'wrong_input'].includes(f.because) || f.gate === 13)!
  expect(checkCart(...doIt(cart, now)).checked.findings.filter((f) => f.because === why.because && f.gate === why.gate)).toEqual([])
})

test('POS-02/S62 what changed beside a unit that is gone cannot be accepted, and says what to do first', async () => {
  const gone = { ...thing(1, { kind: 'food' }), units: [thing(1).units[1]!] }
  const words = 'Demo Gauze (สมมติ): ชนิดสินค้าเดิม ของใช้ในบ้าน · ตอนนี้ อาหารและเครื่องดื่มทางไปต่อ: เอาบรรทัดที่ไม่มีหน่วยนี้แล้วออกจากบิลก่อน'
  const only = await open(checkCart(both, shopWith({ goods: [gone] })))
  expect([under('กั้น').includes(words), under('ข้อมูลเปลี่ยน'), button('รับทราบ')]).toEqual([true, '', undefined])
  await only.close()
  const now = shopWith({ goods: [gone, thing(4, {}, 12_000)] })
  const result = checkCart(both, now)
  const { show, onAccept } = await open(result)
  await click(button('รับทราบ 1 ข้อที่เปลี่ยน')!)
  expect(onAccept.mock.calls).toEqual([[result.changes]])
  const { cart } = acceptChanges(both, now, result.changes)
  await show(checkCart(cart, now))
  expect([under('กั้น').includes(words), button('รับทราบ'), button('ดูผลใหม่')]).toEqual([true, undefined, undefined])
  await show(checkCart(cart, { ...now, isShiftOpen: false }))
  expect([text()?.includes('ผลเปลี่ยนไปแล้ว'), text()?.includes('ยังไม่เปิดรอบขาย')]).toEqual([true, false])
})
test('POS-02/S62 when it is the same after it was accepted, what comes later still waits until somebody looks', async () => {
  const now = shopWith({ goods: [thing(1, {}, 12_000)] })
  const { show } = await open(checkCart(two, now))
  await click(button('รับทราบ')!)
  await show(checkCart(two, now))
  await show(checkCart(two, { ...now, isShiftOpen: false }))
  expect([text()?.includes('ผลเปลี่ยนไปแล้ว'), text()?.includes('ยังไม่เปิดรอบขาย')]).toEqual([true, false])
})

test('POS-02/S63 what somebody else gave is said with its line and its amounts', async () => {
  let cart = addProduct(two, shop, 1, 2).cart
  cart = setPrice(setPrice(cart, shop, 1, { price: 9_000 }).cart, shop, 2, { share: 1_000 }).cart
  const helper = shopWith({ person: 1 })
  const { show } = await open(checkCart(sellAs(setBillDiscount(cart, shop, { share: 750 }).cart, helper), helper), { person: 1 })
  const all = under('ข้อมูลเปลี่ยน 3 ข้อ')
  expect(all).toContain('เจ้าของสมมติ เป็นคนให้รายการที่ 1: Demo Gauze (สมมติ) 2 ชิ้นราคา 90.00 ต่อ 1 ชิ้น · ปกติ 200.00 · บิลนี้ 180.00')
  expect(all).toContain('รายการที่ 2: Demo Gauze (สมมติ) 1 กล่องลด 10% · ปกติ 900.00 · บิลนี้ 810.00')
  expect(all).toContain('ส่วนลดท้ายบิลเจ้าของสมมติ เป็นคนให้ลด 7.5% · เป็นเงิน 74.25')
  await show(checkCart(sellAs(setBillDiscount(setPrice(cart, shop, 2, { off: 5_000 }).cart, shop, { satang: 9_000_000 }).cart, helper), helper))
  await click(button('ดูผลใหม่')!)
  expect(under('ข้อมูลเปลี่ยน 3 ข้อ')).toMatch(/ลด 50\.00 ทั้งบรรทัด · ปกติ 900\.00 · บิลนี้ 850\.00.*ลด 90,000\.00$|ลด 90,000\.00รับทราบ/)
})

test('POS-05/S7 answers that were too old are said to be gone, only for a bill with a drug', async () => {
  const around = shopWith({ goods: [thing(1), thing(5, { kind: 'drug', legalClass: 'general', hasIngredient: false })], lots: [lot(11, 1), lot(51, 5)] })
  const seen = []
  for (const id of [1, 5]) {
    const { cart } = setAnswer(cartOf(around, [[id, 1]]), around, 'g6pd', { is: 'none' })
    for (const hours of [0, 25]) {
      const { close } = await open(checkCart(cart, { ...around, at: around.at + hours * 3_600_000 }))
      seen.push(text()!.includes('คำตอบซักประวัติเดิมถูกล้างแล้ว'))
      await close()
    }
  }
  expect(seen).toEqual([false, false, false, true])
})
test('POS-05/S10 what was not asked and a missing name are in words that say what to do, without the answers', async () => {
  const now = shopWith({ lots: [lot(21, 2)] })
  const bought = setNames(cartOf(now, [[2, 1]]), now, { receiver: 'ชื่อสมมติที่ไม่ต้องแสดง', buyer: ' ', isForAnother: true }).cart
  const words = setAnswer(setAnswer(setAnswer(bought, now, 'g6pd', { is: 'none' }).cart, now, 'medicines', { is: 'unknown' }).cart, now, 'allergies', { is: 'yes', these: [{ text: 'ยาสมมติที่จำชื่อไม่ได้' }] }).cart
  const result = checkCart(words, now)
  const { show } = await open(result)
  // With a drug in the bill it is behind the line about how much could be checked (SAF-04/S10).
  expect(covered()).toMatch(/ซักประวัติยังไม่ครบ.*?ทางไปต่อ: ถามคนใช้ยา.*?ไม่ได้คำตอบก็ขายต่อได้/)
  for (const said of ['ยังไม่ได้ถาม: อายุ · โรคหรือภาวะ · ตั้งครรภ์ · ให้นม', 'ไม่ทราบหรือไม่ตอบ: ยาที่กินอยู่', 'มีคำตอบที่เครื่องนี้เทียบกับข้อมูลยาไม่ได้: แพ้ยา', 'Demo Drug A (สมมติ): ']) expect(covered()).toContain(said)
  expect(under('เตือน')).toMatch(/ซื้อแทน แต่ยังไม่มีชื่อผู้ซื้อ.*ทางไปต่อ: ถามชื่อคนที่มาซื้อ.*ขายต่อได้/)
  // POS-02/S99: the one answer that is shown.
  expect(under('เตือน')).toMatch(/ลูกค้าบอกว่า: ยาสมมติที่จำชื่อไม่ได้.*รับทราบพร้อมการรับเงิน/)
  expect(['ไม่ต้องแสดง', 'ปลอดภัย', 'G6PD'].filter((word) => text()?.includes(word))).toEqual([])

  await show(checkCart(setNames(words, now, { receiver: null, buyer: null, isForAnother: null }).cart, now))
  await click(button('ดูผลใหม่')!)
  expect(under('เตือน')).toMatch(/ยังไม่มีชื่อผู้รับยา.*ใส่ตอนพิมพ์ฉลาก ไม่ใส่ก็ได้/)
})
test('POS-05/S10 with herbs alone it says what was not asked, and that nobody has to press anything', async () => {
  const now = shopWith({ goods: [thing(5, { kind: 'herbal' })], lots: [lot(51, 5)] })
  await open(checkCart(cartOf(now, [[5, 1]]), now))
  expect(under('ตรวจไม่ได้')).toMatch(/ซักประวัติยังไม่ครบ.*ยังไม่ได้ถาม: อายุ · แพ้ยา.*ทางไปต่อ: ถามคนใช้ยาหรือคนที่มาซื้อแทน ไม่ได้คำตอบก็ขายต่อได้/)
})
const ingredientOf = (id: number) => ({ id, nameEn: `Demo Ingredient ${id}`, isGroup: false })
test('POS-02/S77 POS-02/S79 what an allergy and the same drug twice say, without naming the allergy', async () => {
  const now = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'general' })], lots: [lot(21, 2), lot(51, 5)], codes: { ingredients: new Set([1, 2]), groups: new Set(), conditions: new Set() } })
  const around: Around = { ...now, drugs: { ...now.drugs!, ingredient: ingredientOf, inProduct: (id) => ({ known: 'complete', ingredients: (id === 2 ? [1, 2] : [2]).map(ingredientOf), isConfirmed: false }) } }
  const cart = setAnswer(cartOf(around, [[2, 1], [5, 1]]), around, 'allergies', { is: 'yes', these: [{ ingredientId: 1 }] }).cart
  const result = checkCart(cart, around)
  await open(result)
  expect(under('รอคนอนุญาต')).toMatch(/มีตัวยาที่คนใช้ยาบอกว่าแพ้Demo Drug A \(สมมติ\) 1 ชิ้นข้อมูลที่ใช้ตรวจข้อนี้ยังไม่ตรวจ.*พร้อมเหตุผล.*ต้องเป็นเภสัชกร/)
  expect(under('เตือน')).toMatch(/สินค้าคนละตัวในบิลมีตัวยาเดียวกันDemo Drug A.*สินค้าสมมติ 5 1 ชิ้นตัวยา: Demo Ingredient 2.*รับทราบพร้อมการรับเงิน/)
  expect(['Demo Ingredient 1', 'ปลอดภัย', 'ไม่พบคำเตือน'].filter((word) => text()?.includes(word))).toEqual([])
})
test('SAF-03/S11 an interaction says what the data say and what to do, and never names what somebody takes', async () => {
  const drug = { kind: 'drug', legalClass: 'general', hasIngredient: true } as const
  const now = shopWith({ goods: [thing(5, drug), thing(6, drug)], lots: [lot(51, 5), lot(61, 6)], codes: { ingredients: new Set([5, 6, 7]), groups: new Set(), conditions: new Set() } })
  const rule = { code: 'R', severity: 'stop', effect: 'ผลสมมติ', management: 'วิธีจัดการสมมติ', applies: 'รูปแบบสมมติ', isChecked: true, sides: [] }
  const around = (more: object): Around => ({ ...now, drugs: { ...now.drugs!, ingredient: ingredientOf, inProduct: (id) => ({ known: 'complete', ingredients: [ingredientOf(id)], isConfirmed: true, area: 'systemic' }), interactions: { between: () => [{ ...rule, ...more }], gapsOf: () => ({ hasSources: true, notCovered: ['ก', 'ข', 'ค', 'ง', 'จ'].map((x) => `เรื่องสมมติ ${x}`) }) } } })
  const inBill = around({})
  const first = await open(checkCart(cartOf(inBill, [[5, 1], [6, 1]]), inBill))
  expect(under('รอคนอนุญาต')).toMatch(/ห้ามใช้ร่วมกันสินค้าสมมติ 5 1 ชิ้นสินค้าสมมติ 6 1 ชิ้นตัวยา: Demo Ingredient 5 กับ Demo Ingredient 6ผล: ผลสมมติวิธีจัดการ: วิธีจัดการสมมติข้อมูลนี้ใช้กับ: รูปแบบสมมติทางไปต่อ: เอายานี้ออกจากบิล หรือให้เภสัชกรยืนยันพร้อมเหตุผล/)
  expect(covered()).toMatch(/ยังไม่ครบทุกคู่.*เอกสารบอกว่า: เรื่องสมมติ ก.*เรื่องสมมติ จ.*ถามเภสัชกรก่อนส่งยา/)
  await first.close()
  const taken = around({ isChecked: false })
  await open(checkCart(setAnswer(cartOf(taken, [[5, 1]]), taken, 'medicines', { is: 'yes', these: [{ ingredientId: 7 }] }).cart, taken))
  expect(under('เตือน')).toMatch(/ยังไม่ตรวจ: คู่ยาที่ข้อมูลยาห้ามใช้ร่วมกัน.*ตัวยา: Demo Ingredient 5 กับยาที่คนใช้ยากินอยู่.*ยังไม่ตรวจ ให้ตรวจสอบก่อน.*ถามเภสัชกรก่อนส่งยา.*รับทราบพร้อมการรับเงิน/)
  expect(['Demo Ingredient 7', 'ปลอดภัย', 'ไม่พบคำเตือน'].filter((word) => text()?.includes(word))).toEqual([])
})
test('SAF-03/S9 nothing of an interaction gets into what is kept or sent', () => {
  const now = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'general', hasIngredient: true })], lots: [lot(51, 5)], codes: { ingredients: new Set([5, 7]), groups: new Set(), conditions: new Set() } })
  const rule = { code: 'RULE-1', severity: 'stop', effect: 'ผลสมมติ', management: 'วิธีจัดการสมมติ', applies: null, isChecked: true, sides: [] }
  const around: Around = { ...now, drugs: { ...now.drugs!, ingredient: ingredientOf, inProduct: (id) => ({ known: 'complete', ingredients: [ingredientOf(id)], isConfirmed: true }), interactions: { between: () => [rule], gapsOf: () => ({ hasSources: true, notCovered: ['เรื่องสมมติ'] }) } } }
  const checked = checkCart(setAnswer(cartOf(around, [[5, 1]]), around, 'medicines', { is: 'yes', these: [{ ingredientId: 7 }] }).cart, around)
  const found = JSON.stringify(checked.checked.findings)
  const products = new Map([[5, { ...thing(5, {}), tradeName: 'สินค้าสมมติ 5' }]])
  const bill = JSON.stringify(contentOf(checked, { ...around, products }, {} as ShopInSet, 'RX-1', { others: [], cash: { cashSatang: 100_000, roundingSatang: 0 }, tendered: 100_000 }, [null, null], []))
  const secrets = ['interaction', 'RULE-1', 'Demo Ingredient 7', 'ผลสมมติ', 'วิธีจัดการสมมติ', 'เรื่องสมมติ']
  expect([secrets.filter((word) => !found.includes(word)), secrets.filter((word) => bill.includes(word)), bill.includes('สินค้าสมมติ 5')]).toEqual([[], [], true])
})
test('POS-02/S71 POS-02/S99 whoever confirms the drugs reads before the PIN what was said, what was not asked and what is there twice', async () => {
  const drug = { kind: 'drug', legalClass: 'dangerous', hasIngredient: true } as const
  const now = shopWith({ person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }], goods: [thing(5, drug), thing(6, drug)], lots: [lot(51, 5), lot(61, 6)], codes: { ingredients: new Set([2]), groups: new Set(['demo_topic']), conditions: new Set() } })
  const around: Around = { ...now, drugs: { ingredient: ingredientOf, inProduct: () => ({ known: 'complete', ingredients: [2].map(ingredientOf), isConfirmed: true }), ofTopic: () => ({ warnings: [{ warning: { isChecked: false }, ingredientId: 2 }], gaps: [] }) } }
  const atPin = async (...these: Named[]) => {
    const cart = setAnswer(cartOf(around, [[5, 1], [6, 1]]), around, 'allergies', { is: 'yes', these }).cart
    const result = checkCart(cart, around)
    const { close } = await open(result, { approvers: approversOf(cart, around, result), checkPin: async () => ({ proof: null }) })
    await pass(750)
    await click(button('ใส่ PIN ของ เภสัชกรสมมติ')!)
    const words = text()!
    await close()
    return words
  }
  const unread = 'มีคำตอบที่เครื่องนี้ไม่รู้จักหรืออ่านไม่ได้ ถามชื่อยาที่แพ้อีกครั้ง'
  const words = await atPin({ text: 'ยาสมมติที่จำชื่อไม่ได้' }, { group: 'demo_topic' })
  expect(words).toMatch(/กำลังยืนยันบิลนี้ตามที่เห็น.*ต้องให้เภสัชกรยืนยัน.*ดูก่อนยืนยัน/)
  for (const one of ['ลูกค้าบอกว่า: ยาสมมติที่จำชื่อไม่ได้', 'ยังไม่ได้ถาม: อายุ', 'สินค้าคนละตัวในบิลมีตัวยาเดียวกัน', 'ยังไม่ตรวจ: มีตัวยาที่ข้อมูลยาให้เลี่ยง']) expect(words).toContain(one)
  expect([words.includes(unread), words.includes('ปลอดภัย')]).toEqual([false, false])
  expect(await atPin({ ingredientId: 999 })).toContain(unread)
})
test('POS-02/S78 POS-02/S99 an allergy that this device cannot look up waits for a pharmacist, and what was said beside it only warns', async () => {
  const now = shopWith({ goods: [thing(5, { kind: 'drug', legalClass: 'general' })], lots: [lot(51, 5)] })
  await open(checkCart(setAnswer(cartOf(now, [[5, 1]]), now, 'allergies', { is: 'yes', these: [{ ingredientId: 999 }, { text: 'ยาสมมติที่จำชื่อไม่ได้' }] }).cart, now))
  expect(under('รอคนอนุญาต')).toMatch(/จับคู่กับตัวยาไม่ได้.*มีคำตอบที่เครื่องนี้ไม่รู้จักหรืออ่านไม่ได้.*พร้อมเหตุผล.*ต้องเป็นเภสัชกร/)
  expect(under('เตือน')).toMatch(/จับคู่กับตัวยาไม่ได้.*ลูกค้าบอกว่า: ยาสมมติที่จำชื่อไม่ได้.*ถามเภสัชกรก่อนส่งยา.*รับทราบพร้อมการรับเงิน/)
})

test('POS-02/S98 one button says that a warning was seen, and what may be folded does not ask for it', async () => {
  const pays = shopWith({ goods: [thing(6, { kind: 'drug', legalClass: 'general' })], lots: [lot(11, 1), lot(61, 6)] })
  const result = checkCart(cartOf(pays, [[1, 1]]), shopWith({ isShiftOpen: null }))
  expect([result.mayPay, result.checked.findings.map((f) => f.because)]).toEqual([true, ['shift_unknown']])
  const { show } = await open(result, { onPay: () => {} })
  expect([!!button('ไปรับเงิน 100.00'), text()?.includes('รับทราบ')]).toEqual([true, false])
  // The warning of another bill is put in here, as one that comes while the panel is open.
  const seen = checkCart(setAnswer(cartOf(pays, [[6, 1]]), pays, 'allergies', { is: 'yes', these: [{ text: 'ยาสมมติ' }] }).cart, pays).checked.findings.filter((f) => f.because === 'allergy_unmatched')
  await show({ ...result, checked: { ...result.checked, findings: seen } })
  await click(button('ดูผลใหม่')!)
  expect([!!button('รับทราบและรับเงิน 100.00'), !!button('ไปรับเงิน 100.00')]).toEqual([true, false])
})

test.each([['with', {}, []], ['without', { drugs: null, codes: null }, ['no_drug_data']]])('POS-07/S24 POS-02/S137 POS-02/S138 what stops a drug is said as for anything else, and all of it, %s data of drugs', async (_, more, noData) => {
  const around = shopWith({ person: 1, ...more })
  const plain = setPrice(cartOf(around, [[2, 3], [1, 1]]), around, 2, { price: 20_000 }).cart
  const result = checkCart(plain, around)
  await open(result)
  expect([text()!.includes('ยังไม่เปิดให้ขาย'), text()!.includes('ปลอดภัย'), text()!.includes('ยังรับเงินไม่ได้')]).toEqual([false, false, true])
  // Each thing that the gates say is either in the list or behind the line about how much could be checked (SAF-04/S10).
  const all = itemsOf(result, { productName, staffName }).filter(({ finding }) => finding)
  const [told, listed] = [all.filter(({ title }) => covered().includes(title)), all.filter(({ title }) => !covered().includes(title))]
  expect([told.map(({ finding }) => finding!.because), listed.length > 3]).toEqual([[...noData, 'history_incomplete'], true])
  for (const { title, lines, finding } of listed) {
    const its = [...document.querySelectorAll('[role=dialog] section')].find((each) => each.textContent.includes(title))!
    for (const words of lines) expect(its.textContent).toContain(words)
    // What stops the bill is never folded, of a drug neither.
    if (result.stops.some((f) => JSON.stringify(f) === JSON.stringify(finding))) expect(its.closest('details'), title).toBeNull()
  }
})
