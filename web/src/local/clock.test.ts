import { afterEach, expect, test } from 'vitest'
import { saleClock } from './clock'

const [minute, day] = [60_000, 86_400_000]
const noon = Date.UTC(2026, 5, 15, 5) // 12:00 in Thailand
/** A browser: what it keeps stays when it is opened again, and its clock can be set. */
function browser(device = noon) {
  const kept = new Map<string, string>()
  const its = { device, tick: 0, pass(ms: number) { its.device += ms; its.tick += ms }, kept, open: () => {
    const start = its.tick // begins at 0 in every page
    return saleClock({ keep: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, device: () => its.device, ticks: () => its.tick - start })
  } }
  return its
}

test('OFF-01/S36 the time never goes before that of the server or one that was used, also after opening again and in another tab', () => {
  const b = browser()
  const [clock, other] = [b.open(), b.open()]
  expect(clock.now()).toEqual({ at: noon, today: '2026-06-15' })
  clock.hear(noon + minute)
  expect([clock.now().at, other.now().at, b.open().now().at]).toEqual([noon + minute, noon + minute, noon + minute])
  b.pass(3 * minute)
  expect(clock.now().at).toBe(noon + 4 * minute) // goes on from the server, though the device is a minute behind
  b.device = Date.UTC(1970, 0, 2)
  expect([other.now().at, b.open().now()]).toEqual([noon + 4 * minute, { at: noon + 4 * minute, today: '2026-06-15' }])
})
test('OFF-01/S36 a page that stays open does not stop at the time of the server when the device is a day behind', () => {
  const b = browser(noon - day)
  const clock = b.open()
  clock.hear(noon)
  b.pass(day)
  expect(clock.now()).toEqual({ at: noon + day, today: '2026-06-16' })
})
test.each(['', '{', 'null', '{"server":"x","used":null}', `{"server":0,"used":${Date.UTC(2569, 0)},"off":0}`])('OFF-01/S36 what was kept and is wrong counts as nothing: %s', (kept) => {
  const b = browser()
  b.kept.set('pharmaflow-sale-clock', kept)
  expect([b.open().now().at, b.open().off()]).toEqual([noon, null])
})
const no = () => { throw new DOMException('', 'SecurityError') }
test('OFF-01/S36 without a place to keep it the time does not go back in this tab', () => {
  let device = noon
  const clock = saleClock({ keep: { getItem: no, setItem: no }, device: () => device, ticks: () => 0 })
  clock.now()
  device -= day
  expect(clock.now().at).toBe(noon)
  expect(saleClock({ device: () => noon }).now().at).toBe(noon) // nothing is there at all, as in this test
})

const zone = process.env.TZ
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })
test.each(['UTC', 'America/Los_Angeles', 'Asia/Bangkok', 'Pacific/Kiritimati'])('OFF-01/S37 the day is the Thai one on a device in %s', (tz) => {
  process.env.TZ = tz
  const midnight = Date.UTC(2026, 11, 31, 17)
  expect([browser(midnight - 1).open().now().today, browser(midnight).open().now().today]).toEqual(['2026-12-31', '2027-01-01'])
})

test('OFF-01/S38 more than five minutes from the server is told, and whether it is fast or slow', () => {
  const b = browser()
  const offWhen = (server: number) => { b.open().hear(server); return b.open().off() }
  expect([noon - 5 * minute, noon + 5 * minute].map(offWhen)).toEqual([null, null])
  expect([noon - 5 * minute - 1, noon + 5 * minute + 1].map(offWhen)).toEqual([{ is: 'fast', byMs: 5 * minute + 1 }, { is: 'slow', byMs: 5 * minute + 1 }])
})
test('OFF-01/S38 without the server a device that is before what the server said is slow', () => {
  const b = browser()
  b.open().hear(noon)
  b.device = noon - day
  expect(b.open().off()).toEqual({ is: 'slow', byMs: day })
})

test('OFF-01/S39 a clock that was far ahead and was put right does not stay ahead once the server says the time', () => {
  const b = browser(noon + 300 * day)
  const clock = b.open()
  expect(clock.now().at).toBe(noon + 300 * day)
  b.device = noon
  expect([clock.now().at, b.open().now().at]).toEqual([noon + 300 * day, noon + 300 * day])
  clock.hear(noon)
  expect([clock.now(), b.open().now().at, clock.off()]).toEqual([{ at: noon, today: '2026-06-15' }, noon, null])
})
test('OFF-01/S39 a little ahead it waits, and what is no time is not taken', () => {
  const b = browser(noon + minute)
  const clock = b.open()
  clock.now()
  b.device = noon
  clock.hear(noon)
  for (const wrong of [0, Number.NaN, noon + 0.5, Date.UTC(2569, 5)]) clock.hear(wrong)
  expect(clock.now().at).toBe(noon + minute)
})
