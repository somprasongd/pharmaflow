// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { readEntry } from './entry'

const one = '2000000000022'
const thai = '/จจจจจจจจจจ//' // the keys of one

test.each([[one, one], [thai, one], [`]E0${one}`, one], [`#${one}`, one], ['PFA-000123', 'PFA-000123'], ['ญโฤขจจจๅ/-', 'PFA-000123']])('POS-01/S10 the scanner sent %s', (typed, code) => {
  expect(readEntry(typed, true)).toEqual({ is: 'code', quantity: 1, code })
})

test.each([
  ['3*', { is: 'words', quantity: 3, words: '' }], ['3*madeup', { is: 'words', quantity: 3, words: 'madeup' }], ['3 * สมมติ', { is: 'words', quantity: 3, words: 'สมมติ' }], ['๓*สมมติ', { is: 'words', quantity: 3, words: 'สมมติ' }],
  [`3*${one}`, { is: 'code', quantity: 3, code: one }], [`3*${thai}`, { is: 'code', quantity: 3, code: one }], ['3*2000 0000 0002 2', { is: 'code', quantity: 3, code: one }],
  [`-๕${thai}`, { is: 'code', quantity: 3, code: one }], [`_๕${thai}`, { is: 'code', quantity: 3, code: one }], ['ๅจ๕', { is: 'words', quantity: 10, words: '' }], ['9999*', { is: 'words', quantity: 9999, words: '' }],
  ['madeup', { is: 'words', quantity: 1, words: 'madeup' }], [one, { is: 'code', quantity: 1, code: one }], ['ผ้าสมมติ 3*3', { is: 'words', quantity: 1, words: 'ผ้าสมมติ 3*3' }], ['2*ผ้าสมมติ 3*3', { is: 'words', quantity: 2, words: 'ผ้าสมมติ 3*3' }],
  ['สมมติ ๕', { is: 'words', quantity: 1, words: 'สมมติ ๕' }], ['3๕สมมติ', { is: 'words', quantity: 3, words: 'สมมติ' }], ['12๕', { is: 'words', quantity: 12, words: '' }], ['๑๕', { is: 'words', quantity: 1, words: '๑๕' }],
])('POS-01/S13 %s', (typed, entry) => {
  expect(readEntry(typed)).toEqual(entry)
})
test('POS-01/S13 a number, and then the scanner', () => {
  for (const typed of [`3*${one}`, `3*]E0${one}`, `3*${thai}`, `-๕${thai}`, `3๕${thai}`, `3๕${one}`]) expect(readEntry(typed, true)).toEqual({ is: 'code', quantity: 3, code: one })
})

test.each(['0*', '-3*', '+3*', '1.5*', '1,5*', '1,000*', '03*', '10000*', '*', '*madeup', '3 4*', '3**', '3*4*madeup', 'จ๕', 'ๅใถ๕', `${one}*`, `${one}*${one}`, `${one}3*${one}`, `${thai}๕`, '2000000*', '99999999999999999999*'])('POS-01/S14 %s is no quantity', (typed) => {
  for (const isScan of [false, true]) expect(readEntry(typed, isScan)).toEqual({ is: 'wrong_quantity', typed })
})
test('POS-01/S14 two scans after each other are one number that nobody knows', () => {
  for (const isScan of [false, true]) expect(readEntry(`3*${one}${one}`, isScan)).toEqual({ is: 'code', quantity: 3, code: one + one })
})
test.each(['๓๕', '๕', '3-๕', '-3๕', '3๕๕', '๑๒๕', '3*๕', '3.5๕', 'สมมติ ๕'])('POS-01/S14 nobody can tell the quantity in %s before a scan', (before) => {
  for (const code of [one, thai]) for (const isScan of [false, true]) expect(readEntry(before + code, isScan)).toEqual({ is: 'wrong_quantity', typed: before + code })
})
