// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, onTestFinished, test, vi } from 'vitest'
import { lot, setOf, thing } from '@/samples/sale'
import { shopWith } from '@/samples/sale-gates'
import { newCart, type Cart } from './cart'
import { openBills } from './open-bill'
import { saleStore, type Asked } from './sale-store'
import { openStore } from './store'

type Plain = string | number | boolean
/** With nothing left out, null or empty, however deep. */
type Whole<T> = T extends Plain ? T : T extends readonly (infer Each)[] ? [Whole<Each>, ...Whole<Each>[]] : { [Field in keyof T]-?: Whole<NonNullable<T[Field]>> }

const [at, yes] = [Date.UTC(2026, 11, 24, 7, 5), { is: 'yes' }] as const
const answers: Whole<Cart['answers']> = {
  age: { ...yes, years: 34, months: 5 }, allergies: { ...yes, these: [{ ingredientId: 7 }, { group: 'demo_group' }, { text: 'ยาสมมติ' }] }, conditions: { ...yes, these: [{ code: 'demo_condition' }, { text: 'โรคสมมติ' }] },
  g6pd: yes, pregnancy: yes, breastfeeding: yes, medicines: { ...yes, these: [{ text: 'ยาสมมติอีกตัว' }] }, warfarin: { bleeding: 'yes', headInjury: 'none', inr: { ...yes, hundredths: 250 } },
}
/** Does not compile once a cart, or a line, a customer or anything else in it, has a field that is not here. Put it here, and the test says whether the bill still comes back with it. */
const whole: Whole<Cart> = {
  version: 1, id: 'demo-bill', sellerId: 2, nextKey: 2, discount: { how: { share: 500 }, by: 2, okBy: 3 },
  lines: [{ key: 1, productId: 1, unitId: 10, quantity: 2, given: { how: { off: 5 }, by: 2, okBy: 3 }, picked: [{ lotId: 1, quantity: 2 }], newLotExpiresOn: '2099-01-31', was: 4, saw: { unitId: 10, quantity: 2, among: 2, satang: 9_000, isOther: true } }],
  seen: [{
    productId: 1, at, today: '2026-12-24', topics: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true },
    product: { kind: 'drug', needsPharmacist: true, namedLikeDrug: true, isInfantFormula: true, legalClass: 'general', hasIngredient: true, isForSale: true, dosageForm: 'tablet', baseUnit: 'เม็ด', bottleMl: 60 },
    units: [{ id: 10, name: 'แผง', factor: 1, retiredAt: at, prices: [{ kind: 'retail', minQty: 1, satang: 4_500, isTotal: true, isCancelled: true, startsAt: at }] }],
    lots: [{ id: 1, productId: 1, expiresOn: '2099-01-31', sellable: 100, quarantined: 1, toDestroy: 1 }],
  }],
  receiver: 'ผู้รับยาสมมติ', buyer: 'ผู้ซื้อสมมติ', isForAnother: true, customer: { key: 'demo-taker', name: 'ผู้รับยาสมมติ' }, buyerCustomer: { key: 'demo-buyer', name: 'ผู้ซื้อสมมติ' },
  answers, askedOf: { key: 'demo-taker', name: 'ผู้รับยาสมมติ', isForAnother: true }, ownAnswers: { answers, askedOf: { key: 'demo-buyer', name: 'ผู้ซื้อสมมติ', isForAnother: false } },
  changedAt: at, areAnswersCleared: true, inDate: { by: 2, on: '2026-12-24', items: [{ productId: 1, quantity: 2, held: [{ lotId: 1, quantity: 1 }], numbers: 'demo' }] },
}

test('POS-02/S191 a bill with every field that there is comes back whole after the screen was locked, and after it was put aside without what has to be confirmed again', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const opened = openStore()
  onTestFinished(() => { opened.db.close(); vi.unstubAllGlobals() })
  const [till, products, names] = [{ shopId: 1, deviceId: 1 }, [thing(1, 'Demo Alpha (สมมติ)')], new Map([[1, 'Demo Alpha (สมมติ)']])]
  const { take, asking } = saleStore(opened)
  expect(await take({ ...setOf(products, [lot(1, 1)]), productCount: 1, lotCount: 1 }, (await asking()) as Asked)).toMatchObject({ is: 'saved' })
  const bills = openBills()
  await bills.bringBack({ ...till, products }, {} as never)
  bills.keep(till, { cart: whole, names })
  expect(bills.of(till)).toEqual({ cart: whole, names })
  const move = (cart: Cart, id: string | null) => bills.move({ cart, names }, id, 2, at, products, 'demo-page')
  expect([await move(whole, null), bills.of(till), await move(newCart('demo-next', shopWith()), whole.id)]).toEqual([null, null, null])
  expect(bills.of(till)).toEqual({ cart: { ...whole, inDate: null }, names })
})
