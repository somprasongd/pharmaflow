import { expect, test } from 'vitest'
import { bahtOf, satangOf } from './money'

test('PRD-08/S19 baht that somebody types is the same amount in whole satang', () => {
  const typed = ['1.15', '8.2', '0.07', '1,250.50', '1,000,000', '๑๒๐.๕๐', ' 35 ', '']
  expect(typed.map(satangOf)).toEqual([115, 820, 7, 125_050, 100_000_000, 12_050, 3500, null])
  expect(['-1', '1.234', '12,50', '1.', '.5', '1e3', 'ฟรี', '1 000'].map(satangOf)).toEqual(Array(8).fill(undefined))
  expect([115, 7, 125_050, 100_000_000].map(bahtOf)).toEqual(['1.15', '0.07', '1,250.50', '1,000,000.00'])
})
