import { expect, test } from 'vitest'
import { canSearch, isPhone, isUnfinished, phoneOf } from './phone'

// The same as in TestOnePhone in internal/modules/customer/customer_test.go. All are made up.
test.each([
  ['080-000-0000', '0800000000'], ['+66 80 000 0000', '0800000000'], ['+66 (0)80 000 0000', '0800000000'], ['66800000000', '0800000000'], ['660800000000', '0800000000'],
  ['0066 80 000 0000', '0800000000'], ['๘๐๐๐๐๐๐๐๐', '0800000000'], ['6620000000', '020000000'], ['006620000000', '020000000'], ['660000000', '0660000000'],
  ['66100000000', '66100000000'], ['6680000000', '6680000000'], ['200000000', '200000000'], ['080000000', '080000000'], ['+1 200 000 0000', '12000000000'], ['+685 000000', '685000000'],
])('CUS-01/S23 %s is %s', (typed, kept) => { expect(phoneOf(typed)).toBe(kept) })

test.each([
  ['0000', true, false], ['000', false, false], ['00000', false, true], ['00000000', false, true], ['000000001', true, false], ['080000000', true, true], ['0800000000', true, false],
  ['6680000000', true, true], ['668000000', true, true], ['020000000', true, false], ['+66 80 000 000', true, true], ['+66 80 000 0000', true, false],
  ['+66800', false, true], ['+1200', false, true], ['+668', false, false],
])('CUS-01/S24 %s: it can be asked %s, and lacks some %s', (typed, asks, lacks) => { expect([canSearch(typed), isUnfinished(typed)]).toEqual([asks, lacks]) })

test.each([['080\u00a0000\u00a00000', '0800000000'], ['\u200b080-000-0000\u2060', '0800000000'], ['\ufeff+66\u00a080 000 0000', '0800000000'], ['+685\u00a0000000\u200b', '685000000']])('CUS-01/S29 %j, as it was pasted, is %s', (pasted, phone) => {
  expect([isPhone(pasted), phoneOf(pasted), canSearch(pasted)]).toEqual([true, phone, true])
})
