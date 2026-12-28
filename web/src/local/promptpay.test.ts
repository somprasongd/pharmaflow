import { expect, test } from 'vitest'
import { promptPayText } from './promptpay'

// Every number is made up. The last four letters are of another program that counts CRC-16/CCITT-FALSE (binascii.crc_hqx of Python).
test.each([
  ['0000000000', 422, '00020101021229370016A000000677010111011300660000000005802TH530376454044.226304E469'],
  ['0000000000001', 5, '00020101021229370016A000000677010111021300000000000015802TH530376454040.056304C7E9'],
  ['000000000000002', 1_234_560, '00020101021229390016A00000067701011103150000000000000025802TH5303764540812345.6063049E6C'],
])('PAY-02/S20 the text for %s and %i satang', (promptpayId, satang, text) => {
  expect(promptPayText(promptpayId, satang)).toBe(text)
})
test.each([['0800000000', 0], ['0800000000', -100], ['0800000000', 1.5], ['0800000000', NaN], ['080000000', 100], ['8000000000', 100], ['080-000-0000', 100], ['00000000000001', 100], ['', 100]])('PAY-02/S20 no text for "%s" and %d satang', (promptpayId, satang) => {
  expect(promptPayText(promptpayId, satang)).toBeNull()
})
