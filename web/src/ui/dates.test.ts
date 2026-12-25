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
  const notDates = [
    null, '', '13/70', '08/27', '08/07', 'Lot 5', '0', '1', '2027', '2027-08', '27-08-01', '2027-8-1',
    // Days that do not exist.
    '2027-02-31', '2026-02-30', '2027-02-29', '2027-13-01', '2027-00-10', '2027-02-31T10:00:00Z', '2027-08-01T24:30:00Z',
    // A time without a zone is another moment on every computer.
    '2026-12-24T16:59:59', '2026-12-24 16:59:59Z', ' 2026-12-24', '2026-12-24\n',
  ]
  for (const format of [formatDate, formatDateTime, formatExpiry]) {
    expect(notDates.filter((text) => format(text) !== 'ไม่ทราบ')).toEqual([])
  }
})

test('ui/S11 a leap day and every way to write a zone are read', () => {
  expect(formatExpiry('2028-02-29')).toBe('02/71')
  expect(formatDateTime('2026-12-31T17:05:00.123456789Z')).toBe('1 ม.ค. 2570 00:05')
  expect(formatDateTime('2027-01-01T00:05:00+07:00')).toBe('1 ม.ค. 2570 00:05')
})

test('ui/S11 a day without a time does not get a time', () => {
  expect(formatDateTime('2026-12-24')).toBe('24 ธ.ค. 2569')
})
