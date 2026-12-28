import { expect, test } from 'vitest'
import file from '../../../../test/cases/cash-rounding.json'
import { roundCash } from '../index'

test.each(file.cases)('PAY-05/S3 $name', ({ total, others, step, rounding, cash, wrong }) => {
  expect(roundCash({ totalSatang: total, otherSatang: others, stepSatang: step })).toEqual({ cashSatang: cash, roundingSatang: rounding })
  expect([total + rounding, wrong.includes(rounding)]).toEqual([others + cash, false])
})

test.each([1, 10, 75, 200, -25, 0.25, NaN, null, undefined])('PAY-05/S4 a step that nobody knows does not round: %s', (stepSatang) => {
  expect(roundCash({ totalSatang: 10_099, otherSatang: 0, stepSatang })).toEqual({ cashSatang: 10_099, roundingSatang: 0 })
})

test.each([[100.5, 0], [-1, 0], [NaN, 0], [2 ** 53, 0], [100, 0.5], [100, -1], [100, NaN], [100, 101]])('PAY-05/S4 it cannot be told: a total of %s with %s in other ways', (totalSatang, otherSatang) => {
  expect(roundCash({ totalSatang, otherSatang, stepSatang: 25 })).toBeNull()
})
