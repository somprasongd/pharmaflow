// @vitest-environment happy-dom
import type { OfWarfarin } from '@pharmaflow/rules'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { toSend } from '@/local/approval'
import { approversOf, withoutLeft } from '@/local/approve'
import { addProduct, setAnswer, setQuantity, setWarfarin, type Around, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { newIn, nothingNoted, stillNoted, withNoted } from '@/local/noted'
import { approveMadeUp as approveAs, cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { click, mount, pass } from '@/ui/testing'
import { GatePanel } from './gate-panel'

// Somebody who takes warfarin gets another drug, at the panel (test/scenarios/POS-07.md, from S30 on). The drugs 5 and 6 are made up. 1 helps, 3 is the pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const ingredient = (id: number) => (id === 999 ? null : { id, nameEn: id === 788 ? 'Warfarin' : `Madeup ${id}`, isGroup: false })
function shop(more: Parameters<typeof shopWith>[0] = {}): Around {
  const its = shopWith({
    person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    goods: [5, 6].map((id) => thing(id, { kind: 'drug', legalClass: 'general', hasIngredient: true })), lots: [1, 5, 6].map((id) => lot(id, id)), codes: { ingredients: new Set([5, 6, 788]), groups: new Set(), conditions: new Set() }, ...more,
  })
  return { ...its, drugs: { ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), inProduct: (id) => ({ known: id === 1 ? 'none' : 'complete', ingredients: id === 1 ? [] : [ingredient(id)!], isConfirmed: true, area: 'systemic' }), interactions: { between: () => [], gapsOf: () => ({ hasSources: true, notCovered: [] }) } } }
}
const fine: OfWarfarin = { bleeding: 'none', headInjury: 'none', inr: { is: 'yes', hundredths: 250 } }
function billOf(its: Around, said?: Partial<OfWarfarin>, takes = 788, ...ids: number[]): Cart {
  const { cart } = setAnswer(cartOf(its, (ids.length ? ids : [5]).map((id) => [id, 1])), its, 'medicines', { is: 'yes', these: [{ ingredientId: takes }] })
  return said ? setWarfarin(cart, its, said).cart : cart
}
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
async function open(cart: Cart, its: Around, more: Partial<ComponentProps<typeof GatePanel>> = {}) {
  const result = checkCart(cart, its)
  const [onPay, onAsk] = [vi.fn(), vi.fn()]
  const show = await mount(<GatePanel person={1} result={result} approvers={approversOf(cart, its, result)} checkPin={async () => ({ proof: null })} onApprove={(staffId, shown, why) => approveAs(cart, its, staffId, shown, [], why)} onPay={onPay} onAsk={onAsk} productName={productName} staffName={staffName} onAccept={() => null} onClose={() => {}} {...more} />)
  await pass(750)
  return { result, onPay, onAsk, close: () => show(null) }
}
/** What others see too says neither which medicine it is nor what was answered, and nothing ever says that all is well. */
const isKeptBack = () => !/warfarin|เลือดออก|ศีรษะ|INR/i.test(panel()) && !/ปลอดภัย|ไม่พบคำเตือน|อยู่ในช่วง/.test(panel())

test('POS-07/S31 POS-07/S34 what was not asked is told once, with a way to ask, and the button to pay takes note of it', async () => {
  const its = shop()
  const { result, onPay, onAsk, close } = await open(billOf(its), its)
  expect([result.mayPay, panel().match(/ยังไม่ได้ถามเรื่องที่ต้องถาม/g)?.length, isKeptBack()]).toEqual([true, 1, true])
  await click(button('ไปถาม')!)
  expect(onAsk).toHaveBeenCalledOnce()
  await click(button('ดูว่าเป็นเรื่องใด')!)
  for (const words of ['ยาที่กินอยู่: Warfarin', 'มีเลือดออกหรือไม่: ยังไม่ได้ถาม', 'ผล INR ล่าสุด: ยังไม่ได้ถาม']) expect(panel()).toContain(words)
  await click(button('รับทราบและรับเงิน')!)
  expect(onPay).toHaveBeenCalledOnce()
  await close()
  // Another answer has to be taken note of anew.
  const noted = withNoted(result, nothingNoted)
  const other = checkCart(billOf(its, { bleeding: 'none' }), its)
  expect([newIn(result, noted), newIn(other, stillNoted(noted, other.checked.seal)).map((f) => f.because)]).toEqual([[], ['warfarin_not_asked']])
})
test.each<[string, Partial<OfWarfarin>, string]>([
  ['bleeding', { ...fine, bleeding: 'yes' }, 'ส่งโรงพยาบาลทันที'], ['a high INR', { ...fine, inr: { is: 'yes', hundredths: 500 } }, 'ติดต่อแพทย์วันนี้'], ['a blow, and nothing else was asked', { headInjury: 'yes' }, 'ส่งโรงพยาบาลทันที'],
])('POS-07/S32 POS-07/S34 %s waits for the PIN of a pharmacist, who sees all of it, and it says neither to stop nor to go on', async (_, said, words) => {
  const its = shop()
  const { result, close } = await open(billOf(its, said), its)
  expect([result.mayPay, panel().includes(words), panel().includes('ก่อนกินมื้อถัดไป'), panel().includes('ยังไม่ได้ถามเรื่อง'), isKeptBack(), !!button('ไปรับเงิน'), !!button('รับทราบและ')]).toEqual([false, true, true, !said.inr, true, false, false])
  expect(panel()).not.toMatch(/หยุดยา|หยุดกิน|กินต่อ/)
  await click(button('ใส่ PIN ของ เภสัชกรสมมติ')!)
  await pass(750)
  expect([panel().includes('ยาที่กินอยู่: Warfarin'), panel().includes('ผล INR ล่าสุด: '), panel().includes('เหตุผลที่ให้ขาย')]).toEqual([true, true, false])
  // Whoever only came for the PIN has to say it, and also after that.
  expect(panel()).toMatch(new RegExp(`${words}.*ก่อนกินมื้อถัดไป`))
  await close()
  const cart = billOf(its, said)
  const after = checkCart(cart, its, [approveAs(cart, its, 3, result, []).approval!])
  const again = await open(cart, its, { result: after })
  expect([after.mayPay, panel().includes('ก่อนกินมื้อถัดไป')]).toEqual([true, true])
  await again.close()
})
test('POS-07/S32 POS-07/S36 the note of a pharmacist lasts until an answer, a drug or who is on duty changes, and what is sent has no answer', () => {
  const its = shop()
  const cart = billOf(its, { ...fine, bleeding: 'yes' })
  const shown = checkCart(cart, its)
  expect(approversOf(cart, its, shown).map(({ staffId }) => staffId)).toEqual([3])
  for (const id of [1, 2]) expect(approveAs(cart, its, id, shown, []).approval?.gates ?? [], `${id}`).not.toContain(8)
  const approval = approveAs(cart, its, 3, shown, []).approval!
  const stops = (now: Cart, around = its) => checkCart(now, around, [approval]).stops.map((f) => f.gate)
  expect([approval.gates, stops(cart)]).toEqual([[8], []])
  for (const now of [setWarfarin(cart, its, { headInjury: 'yes' }).cart, addProduct(cart, its, 6, 1).cart, setQuantity(cart, its, cart.lines[0]!.key, 2).cart]) expect(stops(now)).toEqual([8])
  expect([stops(cart, { ...its, onDuty: [] }), withoutLeft([approval], [])]).toEqual([[8], []])
  expect(JSON.stringify(toSend([approval], shown.checked.seal))).not.toMatch(/bleeding|warfarin|788|inr/i)
})
test('POS-07/S34 when all was asked it is only told, and paid with as many presses as before', async () => {
  const its = shop()
  for (const said of [fine, { ...fine, inr: { is: 'unknown' } } as const]) {
    const { result, onPay, close } = await open(billOf(its, said), its)
    expect([result.stops, newIn(result, nothingNoted), panel().includes('ให้เภสัชกรดูยาทุกตัวในบิล'), panel().includes('ตรวจไม่ได้ เพราะไม่ทราบคำตอบ'), isKeptBack()]).toEqual([[], [], true, said !== fine, true])
    await click(button('ไปรับเงิน')!)
    expect(onPay).toHaveBeenCalledOnce()
    await close()
  }
})
test('POS-07/S35 a medicine that the device cannot look up is asked about the same, and it says that it may be this one', async () => {
  const its = shop()
  const { result, close } = await open(billOf(its, undefined, 999), its)
  expect([result.mayPay, isKeptBack()]).toEqual([true, true])
  await click(button('ดูว่าเป็นเรื่องใด')!)
  expect([panel().includes('ยาที่กินอยู่อาจเป็น Warfarin'), panel().includes('ยาที่กินอยู่: Warfarin'), panel().includes('ต่อเน็ตเพื่อรับข้อมูลยา')]).toEqual([true, false, true])
  await close()
  expect(checkCart(billOf(its, { bleeding: 'yes' }, 999), its).stops.map((f) => f.gate)).toEqual([8])
})
