import { expect, test } from 'vitest'
import { nextCutoff, weekdayOf } from './cutoffs'

const everyDay = [1, 2, 3, 4, 5, 6, 7]
const iso = (at: number | undefined) => at && new Date(at).toISOString()

test('PAY-08/S15 the next time is by the clock of Thailand, over midnight, the week and the year', () => {
  for (const [what, minute, weekdays, after, next] of [
    // 31 Dec 2026 is a Thursday. In the world it is still the day before until 07:00 in Thailand.
    ['later today', 1080, everyDay, '2026-12-31T17:59:59.999+07:00', '2026-12-31T18:00:00+07:00'],
    ['that very time', 1080, everyDay, '2026-12-31T18:00:00+07:00', '2027-01-01T18:00:00+07:00'],
    ['before 07:00', 390, [4], '2026-12-31T06:00:00+07:00', '2026-12-31T06:30:00+07:00'],
    ['before 07:00, on a day that it still is in the world', 390, [3], '2026-12-31T06:00:00+07:00', '2027-01-06T06:30:00+07:00'],
    ['midnight begins the day', 0, [5], '2026-12-31T23:59:00+07:00', '2027-01-01T00:00:00+07:00'],
    ['midnight of today is over', 0, [4], '2026-12-31T00:01:00+07:00', '2027-01-07T00:00:00+07:00'],
    ['the last minute', 1439, [7], '2027-01-03T23:58:00+07:00', '2027-01-03T23:59:00+07:00'],
    ['a week from now', 1080, [4], '2026-12-31T18:00:00+07:00', '2027-01-07T18:00:00+07:00'],
    ['from Sunday to Monday', 540, [1], '2027-01-03T20:00:00+07:00', '2027-01-04T09:00:00+07:00'],
    ['29 February', 60, [2], '2028-02-28T23:00:00+07:00', '2028-02-29T01:00:00+07:00'],
  ] as const) {
    const found = nextCutoff([{ minute, weekdays }], Date.parse(after))
    expect([what, iso(found), weekdays.includes(weekdayOf(found!) as never)]).toEqual([what, iso(Date.parse(next)), true])
  }
  const many = [{ minute: 1080, weekdays: [5] }, { minute: 60, weekdays: [6] }, { minute: 1079, weekdays: [5] }]
  expect(iso(nextCutoff(many, Date.parse('2026-12-31T20:00:00+07:00')))).toBe('2027-01-01T10:59:00.000Z')
  expect([nextCutoff([], 0), nextCutoff([{ minute: NaN, weekdays: everyDay }], 0), nextCutoff([{ minute: 1, weekdays: [] }], 0)]).toEqual([undefined, undefined, undefined])
})
