// @vitest-environment happy-dom
import { act } from 'react'
import { expect, test } from 'vitest'
import type { ProductInShop } from '@/local/sale-data'
import { clock, codeOf, drug, lot, people, price, setOf, shop, staffName, thing } from '@/samples/sale'
import { Round } from '@/ui/round'
import { click, mount, scan, settled } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up (samples/sale.tsx).
const all = ['edit-products', 'edit-prices', 'receive-goods', 'record-duty-pharmacists']
const name = 'Demo Alpha (สมมติ)'
const noPrice = { units: thing(1, name, {}, []).units.slice(0, 1) }
let went: string[]
/** As the server sends it: without the prices and the lots of what this shop does not sell now (catalog/for_device.go, sale/set.go). */
const isSold = ({ cannotSellBecause }: ProductInShop) => !cannotSellBecause.some((why) => why === 'suspended' || why === 'not_in_shop')
const sent = (products: ProductInShop[], lots: ReturnType<typeof lot>[]) => setOf(
  products.map((its) => (isSold(its) ? its : { ...its, units: its.units.map((unit) => ({ ...unit, prices: [] })) })), lots.filter(({ productId }) => products.some((its) => its.id === productId && isSold(its))))
/** hasPost: what the server says. Null: no answer. */
async function show(products: ProductInShop[], lots = products.map(({ id }) => lot(id, id)), { rights = all, posts = [] as typeof shop.posts | null, isOld = false, hasPost = false as boolean | null } = {}) {
  went = []
  await mount(<Round><SalePage set={sent(products, lots)} shop={{ ...shop, posts }} person={people[0]!} clock={clock} billId="made-up" staffName={staffName} firstSteps={{ rights, onGo: (to) => { went.push(to) }, isOld, hasPost: async () => hasPost ?? Promise.reject(new Error('net')) }} /></Round>)
  await act(settled)
}
const part = () => document.querySelector('section[aria-label=ทำต่อเพื่อเริ่มขาย], section[aria-label=ยังมีขั้นที่ต้องทำ]')
const steps = () => [...(part()?.querySelectorAll('li') ?? [])].map((each) => [...each.children].map(({ textContent }) => textContent).join(' > '))
const press = async () => { for (const each of part()!.querySelectorAll('button')) await click(each) }
const duty = 'บันทึกเภสัชกรผู้มีหน้าที่ ก่อนขายยาอันตรายและยาควบคุมพิเศษ > ไปบันทึก'
const [products, prices, receive] = ['/catalog/products', '/catalog/products?noPrice=true', '/stock/receive']

test.each<[string, ProductInShop[], ReturnType<typeof lot>[], string[], string[]]>([
  ['nothing', [], [], ['เพิ่มสินค้า > ไปเพิ่มสินค้า', 'ตั้งราคาขาย > ต้องมีสินค้าในสาขาก่อน', 'รับสินค้าเข้า > ต้องมีสินค้าในสาขาก่อน'], [products]],
  ['a product alone', [thing(1, name, noPrice)], [], ['ตั้งราคาขาย > ไปตั้งราคา', 'รับสินค้าเข้า > ไปรับเข้า'], [prices, receive]],
  ['no price', [thing(1, name, noPrice)], [lot(1, 1)], ['ตั้งราคาขาย > ไปตั้งราคา'], [prices]],
  ['nothing received', [thing(1, name)], [], ['รับสินค้าเข้า > ไปรับเข้า'], [receive]],
  ['only what has expired', [thing(1, name)], [lot(1, 1, { expiresOn: '2020-01-31' })], ['รับสินค้าเข้า > ไปรับเข้า'], [receive]],
  ['a price for one and the goods of another', [thing(1, name), thing(2, 'Demo Beta (สมมติ)', { units: thing(2, '', {}, []).units.slice(0, 1) })], [lot(2, 2)], ['รับสินค้าเข้า > ไปรับเข้า'], [receive]],
  ['only products that this shop has not opened', [thing(1, name, { ...noPrice, cannotSellBecause: ['not_in_shop'] })], [], ['เปิดขายสินค้าในสาขานี้ > ไปเปิดขาย'], [`${products}?status=not_in_shop`]],
  ['one opened without a price, and one with it that is not', [thing(1, name, noPrice), thing(2, 'Demo Beta (สมมติ)', { cannotSellBecause: ['not_in_shop'] })], [lot(1, 1)], ['ตั้งราคาขาย > ไปตั้งราคา'], [prices]],
  ['one here without a kind and a price, and one with a price that is not', [thing(1, name, { ...noPrice, cannotSellBecause: ['kind_unknown'] }), thing(2, 'Demo Beta (สมมติ)', { cannotSellBecause: ['not_in_shop'] })], [lot(1, 1)], ['สินค้าที่มียังขายไม่ได้สักตัว > ดูว่าขาดอะไร', 'ตั้งราคาขาย > ไปตั้งราคา'], [`${products}?status=cannot_sell`, prices]],
  ['only what is suspended', [thing(1, name, { cannotSellBecause: ['suspended'] })], [lot(1, 1)], ['สินค้าที่มียังขายไม่ได้สักตัว > ดูว่าขาดอะไร'], [`${products}?status=suspended`]],
  ['a price from three on, and nothing received', [thing(1, name, { units: thing(1, name, {}, [price(4_000, { minQty: 3 })]).units.slice(0, 1) })], [], ['รับสินค้าเข้า > ไปรับเข้า'], [receive]],
  ['only what cannot be sold', [thing(1, name, { cannotSellBecause: ['kind_unknown'] })], [lot(1, 1)], ['สินค้าที่มียังขายไม่ได้สักตัว > ดูว่าขาดอะไร'], [`${products}?status=cannot_sell`]],
])('SYS-03/S113 %s: only what is left, each with where it is done', async (_, goods, lots, left, to) => {
  await show(goods, lots)
  expect(steps()).toEqual(left)
  await press()
  expect(went).toEqual(to)
})

test('SYS-03/S114 with a drug that needs a pharmacist somebody in charge has to be there, now or later', async () => {
  await show([thing(1, name), drug])
  expect(steps()).toEqual([duty])
  await press()
  expect(went).toEqual(['/settings/duty-pharmacists'])
})
test.each<[string, Parameters<typeof show>[2]]>([
  ['the server has one that this device was not told of', { hasPost: true }], ['the server gives no answer', { hasPost: null }], ['this person may not record it', { rights: ['sell'] }],
])('SYS-03/S114 SYS-03/S116 nobody is sent to record it when %s', async (_, more) => {
  await show([thing(1, name), drug], undefined, more)
  expect(part()).toBeNull()
})
test.each<[string, ProductInShop[], typeof shop.posts | null]>([
  ['no such drug', [thing(1, name)], []], ['one that cannot be sold', [thing(1, name), { ...drug, cannotSellBecause: ['suspended'] }], []],
  ['somebody in charge', [thing(1, name), drug], [{ staffId: 3, type: 'in_charge', startsOn: '2027-01-01', endsOn: null, notifiedOn: null }] as never], ['it is not known who', [thing(1, name), drug], null],
])('SYS-03/S114 SYS-03/S116 nothing is left with %s', async (_, goods, posts) => {
  await show(goods, undefined, { posts })
  expect(part()).toBeNull()
})

test('SYS-03/S115 each sees what they may do, and of the rest only who does it', async () => {
  await show([thing(1, name, noPrice)], [], { rights: ['sell', 'receive-goods'] })
  expect([steps(), part()!.textContent.includes('ราคา'), part()!.textContent.includes('ขั้นอื่นที่เหลือให้เจ้าของทำ')]).toEqual([['รับสินค้าเข้า > ไปรับเข้า'], false, true])
})
test('SYS-03/S115 who may do nothing of it hears only whom to ask', async () => {
  await show([], [], { rights: ['sell'] })
  expect(part()!.textContent).toBe('ทำต่อเพื่อเริ่มขายร้านยังเตรียมไม่ครบ ให้เจ้าของทำต่อ')
})

test('SYS-03/S116 it goes as soon as something is in the bill', async () => {
  await show([thing(1, name)], [])
  expect(part()).not.toBeNull()
  await scan(codeOf(1))
  expect([part(), document.querySelector('[aria-label=ตะกร้า]')?.textContent.includes(name)]).toEqual([null, true])
})

test('SYS-03/S117 without the newest data nobody says what is done or not', async () => {
  await show([], [], { isOld: true })
  expect([part(), document.body.textContent.includes('ไม่ทราบว่าร้านทำครบก่อนเริ่มขายแล้วหรือยัง'), document.body.textContent.includes('ยังไม่ได้ข้อมูลล่าสุดจากเซิร์ฟเวอร์')]).toEqual([null, true, true])
})
test('SYS-03/S117 a product that this device cannot read may be the one', async () => {
  await show([{ ...thing(1, name), units: null as never }], [])
  expect([part(), document.body.textContent.includes('มีสินค้า 1 ตัวที่เครื่องนี้อ่านไม่ได้')]).toEqual([null, true])
})
test('SYS-03/S117 a shop that can sell hears nothing, also with old data', async () => {
  await show([thing(1, name)], undefined, { isOld: true })
  expect([part(), document.body.textContent.includes('ไม่ทราบว่าร้าน')]).toEqual([null, false])
})
test.each<[string, Parameters<typeof thing>[3], Parameters<typeof lot>[2], string]>([['a lot', undefined, { sellable: -1 }, 'เครื่องนี้ไม่ทราบราคาหรือยอดคงเหลือของสินค้าบางตัว'], ['a price', [price(-1)], {}, 'มีสินค้า 1 ตัวที่เครื่องนี้อ่านไม่ได้']])('SYS-03/S117 %s that cannot be read is not taken for none', async (_, its, more, why) => {
  await show([thing(1, name, { units: thing(1, name, {}, its).units.slice(0, 1) })], [lot(1, 1, more)])
  expect([part(), document.body.textContent.includes(why)]).toEqual([null, true])
})
