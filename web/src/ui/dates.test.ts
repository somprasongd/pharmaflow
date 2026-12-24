import { expect, test, vi } from 'vitest'

// A computer far from Thailand, set before the module makes its formats.
vi.stubEnv('TZ', 'America/New_York')
const { formatDate, formatDateTime, formatExpiry } = await import('./dates')

test('ui/S11 shows Buddhist years in Thai time', () => {
  expect(formatDate('2026-12-24T16:59:59Z')).toBe('24 ธ.ค. 2569')
  // Midnight in Thailand is 17:00 UTC, here on the last day of the year.
  expect(formatDate('2026-12-31T17:00:00Z')).toBe('1 ม.ค. 2570')
  expect(formatDateTime('2026-12-31T17:05:00Z')).toBe('1 ม.ค. 2570 00:05')
})

test('ui/S11 a day without a time stays the same day', () => {
  expect(formatDate('2026-12-24')).toBe('24 ธ.ค. 2569')
  expect(formatExpiry('2027-08-01')).toBe('08/70')
  expect(formatExpiry('2027-08-31')).toBe('08/70')
})

test('ui/S11 a missing or unreadable date is unknown', () => {
  for (const format of [formatDate, formatDateTime, formatExpiry]) {
    expect(format(null)).toBe('ไม่ทราบ')
    expect(format('')).toBe('ไม่ทราบ')
    expect(format('13/70')).toBe('ไม่ทราบ')
  }
})
