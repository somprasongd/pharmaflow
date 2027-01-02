// @vitest-environment happy-dom
import { whyLost, type Seal } from '@pharmaflow/rules'
import { expect, test } from 'vitest'
import { cartOf, lot, shopWith, thing } from '@/samples/sale-gates'
import file from '../../../test/cases/prescription-seal.json'
import { approvedText } from './approval'
import { contentOf } from './bill'
import { askAnew, removeLine, renumbered, sellAs, setCustomer, setNames, setPrescription, setUnit, withoutOldAnswers, type Cart } from './cart'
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
const sealIn = (cart: Cart) => checkCart(cart, around).checked.seal!
const ofIn = ({ prescription }: Cart) => prescription?.of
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
test('POS-07/S193 it is held to the name when it came or the first one after, another one that is filled in to that of then, and other lines change nothing', async () => {
  const named = (cart: Cart, receiver: string) => setNames(cart, around, { ...cart, receiver }).cart
  const [one, two, three] = ['คนสมมติ กขคงจฉ', 'คนสมมติ กขคงชซ', 'คนสมมติ กขฌญชซ']
  const later = named(withIt(2), one)
  expect([ofIn(withIt(2)), ofIn(later), ofIn(named(later, two)), ofIn(named(named(later, two), three))]).toEqual([undefined, one, one, undefined])
  const corrected = named(later, two)
  expect(ofIn(setPrescription(corrected, around, corrected.prescription, [2, 3]).cart)).toBe(one)
  const again = setPrescription(corrected, around, await sealed(empty.id, said), [2]).cart
  expect([ofIn(again), !!named(again, three).prescription, readCart(again).cart]).toEqual([two, true, again])
  expect([JSON.stringify(formOf(later)).includes(one), sent(later)[0]!.includes(one), readCart({ ...later, prescription: { ...later.prescription, of: 7 } }).cart]).toEqual([false, false, null])
})
test('POS-07/S191 POS-07/S193 in whatever order, no approval of drugs is left once a second name took the prescription on, and the first one, the discount and a bill without one are as before', () => {
  const [one, two, far] = ['คนสมมติ กขคงจฉ', 'คนสมมติ กขคงชซ', 'อีกคนที่ชื่อไกลสมมติ']
  const acts = [...[one, two].map((receiver) => ({ receiver })), ...[one, two, far].map((buyer) => ({ buyer })), { isForAnother: true }, { isForAnother: false }]
  for (const from of [withIt(2, 3), empty]) {
    const start: { cart: Cart; was: Seal; isHeld: boolean; names: string[] } = { cart: from, was: sealIn(from), isHeld: true, names: [] }
    const all = new Map([['', start]])
    for (const { cart, was, isHeld, names } of all.values()) for (const act of [...acts, null]) {
      const now = act ? setNames(cart, around, { ...cart, ...act }).cart : cart, seal = sealIn(now)
      const next = act ? { cart: now, was, isHeld: isHeld && whyLost(was, seal, 4) === null, names: [...new Set([...names, now.receiver ?? ''])].filter(Boolean).toSorted() } : { cart, was: seal, isHeld: true, names: [cart.receiver ?? ''].filter(Boolean) }
      expect([whyLost(was, seal, 15), next.isHeld && !!now.prescription && next.names.length > 1], JSON.stringify([cart.receiver, cart.buyer, act])).toEqual([null, false])
      if (isHeld && act && 'receiver' in act && !names.length) expect(next.isHeld).toBe(true)
      const key = JSON.stringify([now.receiver, now.buyer, now.isForAnother, { ...now.prescription, renamed: now.prescription?.renamed === next.was.renamed }, next.isHeld, next.names])
      if (!from.prescription === !now.prescription && !all.has(key)) all.set(key, next)
    }
    expect([...new Set([...all.values()].filter((each) => each.isHeld).map(({ cart, names }) => `${!!cart.prescription} ${names.length}`))].toSorted()).toEqual(from.prescription ? ['true 0', 'true 1'] : ['false 0', 'false 1', 'false 2'])
  }
  const turned = (...buyers: (string | null)[]) => [{ receiver: one }, { isForAnother: true }, ...buyers.map((buyer) => ({ buyer })), { isForAnother: false }].reduce<Cart>((cart, act) => setNames(cart, around, { ...cart, ...act }).cart, withIt(2))
  expect([[], [two], [far], [far, one], [null, one]].map((buyers) => { const paper = turned(...buyers).prescription; return paper && [paper.of, paper.renamed] })).toEqual([[one, undefined], [one, 1], null, null, null])
  expect([textOf(turned(two)).includes(`"prescribed":{"lines":[2],"seal":"${its.seal}"}`), readCart(turned(two)).cart]).toEqual([true, turned(two)])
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

test('POS-02/S192 POS-07/S100 nothing of it is in what is kept on the device or in a cart from before, and the bill has its lines and seal alone', () => {
  const cart = withIt(2)
  const kept = JSON.stringify(formOf(cart))
  for (const secret of [its.salt, its.seal, ...Object.values(said).filter((x) => typeof x === 'string')]) expect(kept).not.toContain(secret)
  const [[bill, looked], [before]] = [sent(cart), sent(empty)]
  expect([bill, looked!.includes(its.seal)]).toEqual([`${before!.slice(0, -1)},"prescribed":{"lines":[2],"seal":"${its.seal}"}}`, false])
  expect(sent(withIt())[0], 'one that is for nothing').toBe(before)
  const { prescription: _, ...older } = cart
  expect(readCart(older).cart).toEqual({ ...cart, prescription: null })
  const { isPrescriptionGone: __, ...before106 } = older
  expect(readCart(before106).cart).toEqual({ ...cart, prescription: null })
  expect(readCart(cart).cart).toEqual(cart)
  for (const wrong of [{ ...its, keys: 'x' }, { ...its, keys: [2], note: 'x' }, { ...its, seal: 'x', keys: [2] }, 'x']) expect(readCart({ ...cart, prescription: wrong }).cart).toBeNull()
})

test('POS-07/S107 only what was sealed just now gets in, for other lines without another seal, and one of a profession that the server cannot read never goes with a bill', async () => {
  const cart = withIt(2)
  const { keys: _, ...inCart } = cart.prescription!
  expect([tried({ ...its }).refused, setPrescription(cart, around, inCart, [2, 3]).cart.prescription]).toEqual(['prescription_wrong', { ...its, keys: [2, 3] }])
  for (const name of Object.keys(said)) expect(setPrescription(cart, around, { ...inCart, [name]: null, ...(said[name as keyof PrescriptionSaid] === null && { [name]: 7 }) }, [2]).refused, name).toBe('prescription_wrong')
  expect(() => Object.assign(its, { patientName: 'คนอื่นสมมติ' })).toThrow()
  const other = await sealed(empty.id, { ...said, prescriberProfession: 'nurse' })
  const looked = (keys: number[], more: object = {}) => {
    const { cart: { lines }, refused } = tried(other, keys)
    const products = new Map([...around.products].map(([id, each]) => [id, id === 5 ? { ...each, product: { ...each.product, ...more } } : each]))
    const { bill, mayPay, checked } = checkCart({ ...tried(other, keys).cart, lines }, { ...around, products })
    return [refused, bill.prescription?.profession, mayPay, checked.findings.filter((f) => f.gate === 5 && f.lines.includes(1)).map((f) => f.because)]
  }
  expect([looked([1]), looked([1, 2])]).toEqual([[null, undefined, false, ['no_prescription']], [null, 'nurse', false, ['prescriber_not_allowed']]])
  for (const more of [{ legalClass: 'general' }, { needsPharmacist: true }, { namedLikeDrug: true }]) expect(looked([2], more).slice(0, 2), JSON.stringify(more)).toEqual([null, undefined])
})
test.each([undefined, false])('POS-07/S103 while the server does not say that it takes one (%s) none gets in, one that is there counts for nothing, and it can be taken out', (takesPrescriptions) => {
  const older = { ...around, takesPrescriptions }
  expect([tried(its, [2], older).refused, setPrescription(withIt(2), older, null).cart.prescription]).toEqual(['prescription_not_taken', null])
  const { cart, bill, checked } = checkCart(withIt(2, 3), older)
  expect([bill.prescription, checked.findings.filter((f) => f.gate === 5).map((f) => f.because), cart.prescription]).toEqual([undefined, ['no_prescription'], { ...its, keys: [2, 3] }])
})
test('POS-07/S106 one that went by itself is told until somebody knows or there is another, and one that somebody took out is not', () => {
  const [cart, hour] = [withIt(2), 3_600_000]
  const after = (hours: number, answersHours?: number) => withoutOldAnswers(cart, { at: around.at + hours * hour, ...(answersHours && { answersHours }) })
  expect([after(24), after(2, 2)].every((same) => same === cart)).toBe(true)
  const gone = { ...cart, prescription: null, isPrescriptionGone: true }
  expect([after(24.1), after(2.1, 2)], 'and nobody asked anything that the screen would have to say').toEqual([gone, gone])
  const emptied = [1, 2, 3].reduce((now, key) => removeLine(now, around, key).cart, cart)
  expect([emptied, renumbered(cart, 'another')].map((now) => [now.prescription, now.isPrescriptionGone, now.areAnswersCleared])).toEqual([[null, true, false], [null, true, false]])
  expect([setPrescription(gone, around, null), setPrescription(gone, around, its, [2]), setPrescription(cart, around, null)].map((did) => did.cart.isPrescriptionGone)).toEqual([false, false, false])
  expect([renumbered(empty, 'another'), askAnew(empty, around).cart, askAnew(gone, around).cart, askAnew(cart, around).cart].map((now) => now.isPrescriptionGone), 'POS-07/S130').toEqual([false, false, true, true])
})
