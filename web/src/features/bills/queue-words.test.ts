import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { CannotSell } from '@/api/api.gen.schemas'
import { isUnchecked, known, wordsOf } from './queue-words'

const said = (path: string, rule: RegExp) => [...readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8').matchAll(rule)].map(([, why = '']) => why)
/** In price.go, and never why somebody has to look: a line without a total says why itself, and the rest is why a product gets no discount. */
const others = ['override', 'line', 'infant_formula', 'drug', 'infant_formula_unknown']

test('BIL-01/S92 every reason that the server has is told in Thai, and none that it has not', () => {
  const sale = said('internal/modules/sale/sale.go', /^(?:const |\t)\w+ += "(\w+)"/gm)
  const stock = said('internal/modules/stock/take.go', /^\t\w+ +(?:Look|Why) = "(\w+)"/gm)
  const price = said('internal/modules/sale/price.go', /^\t\w+ += "(\w+)"/gm)
  expect([sale.length > 60, stock.length > 10, others.filter((each) => !price.includes(each))]).toEqual([true, true, []])
  const all = [...sale, ...stock, ...price.filter((each) => !others.includes(each)), ...said('internal/modules/catalog/line_price.go', /^\t(?:NoPrice|WrongInput) += "(\w+)"/gm), ...Object.values(CannotSell), 'class_without_rule']
  expect(known.toSorted()).toEqual([...new Set(all)].toSorted())
  expect(known.flatMap(wordsOf).filter((each) => !/[ก-๙]/.test(each) || /ปลอดภัย|undefined/.test(each))).toEqual([])
})

test('BIL-01/S92 what nobody looked at is not told as wrong, and an unknown reason is told', () => {
  const unchecked = known.filter((each) => each.endsWith('_unchecked'))
  expect([unchecked.length, unchecked.filter((each) => !isUnchecked(each) || !wordsOf(each)[0].startsWith('ยังไม่ได้ตรวจ'))]).toEqual([4, []])
  expect(wordsOf('sold_at_wrong')[0]).toContain('ยังไม่ได้ตรวจคน สินค้า ราคา และด่าน')
  for (const why of ['sold_at_wrong', 'check_failed']) expect(wordsOf(why)[0]).toContain('ยังไม่ได้เทียบการปัดเศษ')
  expect(['made_up', 'constructor', 'made_up_unchecked'].map((each) => [wordsOf(each)[0].includes(each), isUnchecked(each)])).toEqual([[true, false], [true, false], [true, false]])
})

test('BIL-01/S260 each reason of a product that was added during a sale says what was not done and what to do', () => {
  for (const why of ['new_name_wrong', 'new_unit_wrong', 'new_price_wrong']) expect(wordsOf(why).join(), why).toMatch(/จึงยังไม่ได้เพิ่ม.*เพิ่มสินค้านี้เอง.*ปรับยอดเอง/)
  expect(wordsOf('new_barcode_taken').join()).toMatch(/ไม่ได้เพิ่มซ้ำ.*เปิดบิลดูชื่อสินค้า/)
  for (const why of ['new_product_differs', 'new_product_wrong']) expect(wordsOf(why).join(), why).toMatch(/ไม่ตรง/)
})

// Of a line, of the bill, or of what was only kept. Of these the server has no *_unchecked (ofGates in internal/modules/sale/gates.go, look in check.go and send.go).
test.each(['product_unknown', 'goods_other', 'product_changed', 'sold_at_wrong', 'check_failed', 'unreadable', 'unreadable_cut', 'too_much', 'event_wrong', 'failed', 'other_content'])('BIL-01/S104 %s says that nobody looked at it as a drug', (why) => {
  expect(wordsOf(why)[1]).toMatch(/ยังไม่ได้ตรวจเรื่องแพ้ยา ยาตีกัน .*ใบสั่งยา.*เภสัชกรที่อยู่เวร.* ถ้าเป็นยาให้เภสัชกรดู/)
})

test('POS-07/S74 what was cut off because of a prescription is told as not kept', () => {
  expect(wordsOf('unreadable_cut')[0]).toMatch(/อ่าน.*ไม่ได้.*ใบสั่งยา.*ถูกตัดออกและไม่ได้เก็บไว้/)
})

test('SYS-04/S71 whether a pharmacist was on duty is told in two ways, and neither says anything of a PIN', () => {
  const [nobody, unsure] = [wordsOf('no_pharmacist_on_duty'), wordsOf('duty_unproven')]
  expect([nobody[0], unsure[0]]).toEqual([expect.stringContaining('ไม่พบเภสัชกร'), expect.stringMatching(/^ยังไม่ทราบ.*ไม่ได้แปลว่าผิด$/)])
  expect([...nobody, ...unsure].filter((each) => /PIN|ปลอดภัย/.test(each))).toEqual([])
})

test('BIL-01/S285 whether who confirmed or sold was on duty is told in two ways, and neither says anything of a PIN', () => {
  const [away, unsure] = [wordsOf('pharmacist_not_on_duty'), wordsOf('pharmacist_duty_unproven')]
  expect([away[0], unsure[0]]).toEqual([expect.stringContaining('ไม่ได้อยู่เวร'), expect.stringMatching(/^ยังไม่ทราบ.*ไม่ได้แปลว่าผิด$/)])
  expect([...away, ...unsure].filter((each) => /PIN|ปลอดภัย/.test(each))).toEqual([])
})

test('POS-07/S50 what the server found to be wrong is told apart from what nobody looked at, with what to do', () => {
  const wrong = ['no_prescription', 'tramadol_sold', 'over_limit', 'limit_uncountable']
  expect(wrong.filter((each) => !known.includes(each) || isUnchecked(each))).toEqual([])
  for (const [what, next] of wrong.map(wordsOf)) {
    expect(what).toMatch(/^เซิร์ฟเวอร์ตรวจแล้วพบว่าขาย/)
    expect(next).toContain('ให้เภสัชกรผู้มีหน้าที่ดูบิลนี้')
    expect(what + next).not.toMatch(/ยังไม่ได้ตรวจ|ปลอดภัย|แพ้ยา|โรค|ตั้งครรภ์/)
  }
})

test('BIL-01/S310 a prescription that did not come, or is another one, is told as neither none nor unchecked, with what to do', () => {
  for (const why of ['prescription_missing', 'prescription_other']) {
    const [what, next] = wordsOf(why)
    expect([known.includes(why), isUnchecked(why), what.includes('ใบสั่ง')]).toEqual([true, false, true])
    expect(next).toMatch(/ขอดูใบสั่งยาตัวจริง.*ให้เภสัชกรผู้มีหน้าที่ดูบิลนี้.*ไม่หายเองแม้ข้อมูลมาทีหลัง.*ปิดพร้อมเหตุผล/)
    expect(what + next).not.toMatch(/ไม่มีใบสั่ง|ยังไม่ได้ตรวจ|ปลอดภัย/)
  }
})

test.each(['new_class_no_right', 'new_class_unproven'])('POS-03/S103 what to do about %s holds whether the product is there or not', (why) => {
  expect(wordsOf(why)[1]).toMatch(/เปิดบิล ดูประเภทที่ระบุ.*ถ้าสินค้านี้อยู่ในรายการสินค้าแล้ว/)
  expect(wordsOf('new_class_unproven')[0]).toContain('PIN')
})

test('BUY-04/S9 what waits is counted already, but maybe not all of it, and only what never was in the stock is corrected by hand', () => {
  expect(wordsOf('return_no_lot')[1]).toMatch(/ขายก่อนรับเข้าไม่ต้องปรับยอด.*อาจไม่ได้ลดครบ.*ไม่เคยตัดสต็อก .*ปรับยอดเอง/)
})
