// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { codeIn, codeOf } from './scan'

// Every code here is made up. The letters are what each key gives with the Thai layout of Windows and of macOS.
test.each([
  ['/จจจจจจจจจจ//', '2000000000022'], ['/จจจจจจจจจจ-ต', '2000000000039'], ['/จจจจจจจจจจ_ต', '2000000000039'],
  ['ญโฤขจจจๅ/-', 'PFA-000123'], ['ญโฤขจจจๅ/_', 'PFA-000123'],
  ['๐"ฎฑธํ๊ณฯญๅ', 'QWERTYUIOP1'], ['ฤฆฏโฌ็๋ษศภถุ', 'ASDFGHJKL456'], ['()ฉฮฺ์?๘ใฝึคต', 'ZXCVBNM_./789'],
])('PRD-05/S19 PRD-05/S21 the scanner typed %s and read %s', (typed, code) => {
  expect(codeOf(typed, true)).toBe(code)
  expect(codeOf(code, true)).toBe(code)
})

test('PRD-05/S19 PRD-05/S20 without a scanner only a right barcode is one', () => {
  expect(codeOf(' /จจจจจจจจจจ// ')).toBe('2000000000022')
  for (const typed of ['/จจจจจจจจจจ/-', '/จจจจจจจจจจ', 'ญโฤขจจจๅ/-', '--------', '2000000000022', '2000 0000 0002 2', '๒๐๐๐๐๐๐๐๐๐๐๒๒']) expect(codeOf(typed)).toBe(typed)
})

test.each(['พาราเซตามอล', 'ยาแก้ไอ', 'ถุงมือ', 'คุณภาพ', 'จุกนม', 'โภชนา', 'ผ้าก๊อซ 3 นิ้ว', 'ยาธาตุ', 'ณ', 'Made-up A', '-', ''])('PRD-05/S20 the word %s stays, however fast it came', (word) => {
  expect([codeOf(word), codeOf(word, true)]).toEqual([word, word])
})

test.each([
  ['2000000000022', '2000000000022'], ['#2000000000022', '2000000000022'], ['๒/จจจจจจจจจจ//', '2000000000022'], [']E02000000000022', '2000000000022'],
  ['ลฎจ/จจจจจจจจจจ//', '2000000000022'], ['F2000000000022', '2000000000022'], ['โ/จจจจจจจจจจ//', '2000000000022'], [' 2000000000022', '2000000000022'],
  ['F2000000000023', 'F2000000000023'], ['PFA-000123', 'PFA-000123'], ['MADE-UP', undefined], ['12345', undefined], ['', undefined],
])('BUY-01/S45 the keys %s have the code %s', (typed, code) => {
  expect(codeIn(typed)).toBe(code)
})
