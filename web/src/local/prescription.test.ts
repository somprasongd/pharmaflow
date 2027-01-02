// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { cartOf, lot, shopWith, thing } from '@/samples/sale-gates'
import file from '../../../test/cases/prescription-seal.json'
import { approvedText } from './approval'
import { contentOf } from './bill'
import { askAnew, removeLine, sellAs, setCustomer, setNames, setPrescription, setUnit, type Cart } from './cart'
import { checkCart } from './cart-check'
import { readCart } from './cart-read'
import { formOf } from './cart-store'
import type { ShopInSet } from './sale-data'
import { forRules, sealed, sealOf, type PrescriptionSaid } from './prescription'

// Every name, place and number here is made up. 5 and 6 are specially controlled, and 1 is none.
const said: PrescriptionSaid = { patientName: 'ผู้ป่วยสมมติ', patientYears: 40, patientMonths: null, patientAddress: 'ที่อยู่ผู้ป่วยสมมติ', prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician', prescriberPlace: 'ที่ทำงานสมมติ', prescriptionNo: 'สมมติ/1234567' }
const around = shopWith({ goods: [5, 6].map((id) => thing(id, { kind: 'drug', legalClass: 'special' })), lots: [1, 5, 6].map((id) => lot(id, id)) })
const empty = cartOf(around, [[1, 1], [5, 1], [6, 1]])
const its = await sealed(empty.id, said)
const withIt = (...keys: number[]) => setPrescription(empty, around, its, keys).cart
const tried = (what: unknown, keys: number[] = [2], who = around) => setPrescription(empty, who, what as never, keys)
const textOf = (cart: Cart) => approvedText(checkCart(cart, around), 3, [4])
/** The bill that is sent, and what it says that the terminal looked at. */
function sent(cart: Cart) {
  const products = new Map([...shopWith().products, ...around.products])
  const { checked, ...rest } = contentOf(checkCart(cart, around), { ...around, products } as never, {} as ShopInSet, 'RX-1', { others: [], cash: { cashSatang: 100_000, roundingSatang: 0 }, tendered: 100_000 }, [null, null, null], [])
  return [JSON.stringify(rest), JSON.stringify(checked)]
}
const gate5 = (cart: Cart) => checkCart(cart, around).checked.findings.filter((f) => f.gate === 5).map((f) => `${f.because} ${f.lines.join()}`)

test('POS-07/S88 the seal is the one of the server, for every case in the file that both read', async () => {
  for (const { name, event, prescription: { lines: _, salt, ...says }, seal } of file.cases) expect([name, await sealOf(event, salt, says)]).toEqual([name, seal])
  expect(file.cases.length).toBeGreaterThan(3)
})

test('POS-07/S88 every field, the bill and the salt make another seal, and the salt is new each time', async () => {
  const salt = '0a'.repeat(32)
  const others = Object.keys(said).flatMap((name) => [null, name.endsWith('Years') || name.endsWith('Months') ? 7 : 'x'].map((to) => ({ ...said, [name]: to }))).filter((each) => JSON.stringify(each) !== JSON.stringify(said))
  const swapped = { ...said, patientName: said.prescriberName, prescriberName: said.patientName }
  const seals = await Promise.all([sealOf('a', salt, said), sealOf('b', salt, said), sealOf('a', '0b'.repeat(32), said), ...[...others, swapped].map((each) => sealOf('a', salt, each))])
  expect([new Set(seals).size, others.length]).toEqual([seals.length, 15])
  const again = await sealed(empty.id, said)
  expect([again.salt, again.seal]).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), await sealOf(empty.id, again.salt, said)])
  expect(new Set([its.salt, again.salt, its.seal, again.seal]).size).toBe(4)
  const blank = await sealed('a', { ...said, prescriptionNo: '', patientAddress: ' \n\t ' })
  expect([blank.prescriptionNo, blank.patientAddress, blank.seal]).toEqual([null, null, await sealOf('a', blank.salt, { ...said, prescriptionNo: null, patientAddress: null })])
})

test('POS-07/S80 POS-07/S83 the rules get what it is for and what it lacks, and nothing that anybody typed', () => {
  expect([gate5(withIt(2, 3)), gate5(withIt(2)), gate5(withIt()), gate5(empty)]).toEqual([[], ['not_on_prescription 2'], ['no_prescription 1,2'], ['no_prescription 1,2']])
  const { bill } = checkCart(withIt(3), around)
  expect([bill.prescription, bill.lines.map((l) => l.isPrescribed)]).toEqual([{ seal: its.seal, missing: [], profession: 'physician' }, [undefined, undefined, true]])
  const missing = (more: Partial<PrescriptionSaid>) => forRules({ ...its, ...more, keys: [] }).missing
  expect([missing({ patientYears: null }), missing({ patientYears: null, patientMonths: 0 }), missing({ prescriberPlace: null, prescriptionNo: null })]).toEqual([['patientAge'], [], ['prescriberPlace', 'prescriptionNo']])
})

test('POS-07/S88 POS-02/S193 one of another bill, for a line that is not there, that is broken or from somebody else is refused', () => {
  for (const wrong of [{ ...its, billId: 'another' }, { ...its, seal: 'x' }, { ...its, salt: '' }, { ...its, patientName: ' ' }, { ...its, patientName: 'ก'.repeat(201) }, { ...its, patientName: undefined }, { ...its, patientYears: 151 }, { ...its, patientMonths: 1.5 }, { ...its, prescriptionNo: 'ก\0' }, 'x']) {
    expect(tried(wrong), JSON.stringify(wrong)).toMatchObject({ refused: 'prescription_wrong', cart: { prescription: null } })
  }
  expect([tried(its, [2, 9]).refused, tried(its, [2], shopWith({ person: 1 })).refused, tried(its).refused]).toEqual(['no_such_line', 'not_the_seller', null])
  const moved: Cart = { ...withIt(2), id: 'another' }
  expect(gate5(moved), 'and one that came there anyhow is for nothing').toEqual(['no_prescription 1,2'])
})

test('POS-02/S193 it goes with whoever takes the drug, and stays without its drugs until others are chosen', () => {
  const cart = withIt(2, 3)
  const [fewer, none] = [removeLine(cart, around, 2).cart, [2, 3].reduce((c, key) => removeLine(c, around, key).cart, cart)]
  expect([fewer.prescription, none.prescription]).toEqual([{ ...its, keys: [3] }, { ...its, keys: [] }])
  expect([checkCart(none, around).bill.prescription, removeLine(none, around, 1).cart.prescription]).toEqual([undefined, null])
  expect(setPrescription(cart, around, null).cart.prescription).toBeNull()
  const [first, other] = ['demo-first', 'demo-other'].map((key) => ({ key, name: `${key} สมมติ` }))
  const chosen = setCustomer(cart, around, first!).cart
  expect([chosen.prescription, setNames(chosen, around, { receiver: null, buyer: 'ผู้ซื้อสมมติ', isForAnother: true }).cart.prescription]).toEqual([cart.prescription, cart.prescription])
  expect([setCustomer(chosen, around, other!).cart.prescription, askAnew(cart, around).cart.prescription]).toEqual([null, null])
  expect(sellAs(cart, shopWith({ person: 3 })).prescription).toEqual(cart.prescription)
})
test('POS-02/S193 two lines that become one are on it only when both were', () => {
  const two = setUnit(cartOf(around, [[5, 1]]), around, 1, 2).cart
  const lines = [...two.lines, { ...two.lines[0]!, key: 2, unitId: 1 }]
  for (const [keys, want] of [[[1, 2], [1]], [[1], []], [[2], []], [[], []]] as const) {
    const did = setUnit({ ...two, lines, nextKey: 3, prescription: { ...its, keys } }, around, 2, 2)
    expect([did.into, did.cart.lines.length, did.cart.prescription?.keys]).toEqual([1, 1, want])
  }
})

test('POS-07/S89 what a pharmacist confirms has the lines and the seal alone, and is as before without one', () => {
  const [before, now] = [textOf(empty), textOf(withIt(2, 3))]
  expect(now).toBe(`${before.slice(0, -1)},"prescribed":{"lines":[2,3],"seal":"${its.seal}"}}`)
  expect([before.includes('prescribed'), textOf(withIt())]).toEqual([false, before])
  for (const secret of [its.salt, ...Object.values(said).filter((x) => typeof x === 'string')]) expect(now).not.toContain(secret)
})

test('POS-02/S192 nothing of it is in what is kept on the device, in the bill that is sent, or in a cart from before', () => {
  const cart = withIt(2)
  const kept = JSON.stringify(formOf(cart))
  for (const secret of [its.salt, its.seal, ...Object.values(said).filter((x) => typeof x === 'string')]) expect(kept).not.toContain(secret)
  const [[bill, looked], [before]] = [sent(cart), sent(empty)]
  expect([bill, looked!.includes(its.seal)]).toEqual([before, false])
  const { prescription: _, ...older } = cart
  expect(readCart(older).cart).toEqual({ ...cart, prescription: null })
  expect(readCart(cart).cart).toEqual(cart)
  for (const wrong of [{ ...its, keys: 'x' }, { ...its, keys: [2], note: 'x' }, { ...its, seal: 'x', keys: [2] }, 'x']) expect(readCart({ ...cart, prescription: wrong }).cart).toBeNull()
})
