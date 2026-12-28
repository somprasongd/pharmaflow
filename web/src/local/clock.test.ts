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
test.each(['', '{', 'null', '{"server":"x","used":null}', `{"server":0,"turn":0,"off":0,"used":${Date.UTC(2569, 0)},"floor":0,"ahead":0}`])('OFF-01/S36 what was kept and is wrong counts as nothing: %s', (kept) => {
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
  b.open().hear(noon)
  b.device = noon - day // and now without the server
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

test.each([10 * minute, day])('OFF-01/S36 OFF-01/S42 %d ms behind and without the server, every tab goes past midnight, also after opening again', (slow) => {
  const b = browser(noon - slow)
  const [first, second, third] = [b.open(), b.open(), b.open()]
  first.hear(noon)
  b.pass(minute)
  second.hear(noon + minute)
  b.pass(13 * 60 * minute)
  const right = { at: noon + 781 * minute, today: '2026-06-16' }
  expect([first, third, b.open(), second].map((clock) => clock.now())).toEqual([right, right, right, right])
})
test('OFF-01/S43 set back without the server the time goes on from the last one, in a new page too, and that is told', () => {
  const b = browser()
  b.open().hear(noon)
  b.pass(2 * day)
  b.open().now()
  b.device = noon + minute
  const clock = b.open()
  expect([clock.off(), clock.now().today]).toEqual([{ is: 'unsure', byMs: 2 * day - minute }, '2026-06-17'])
  b.pass(day)
  expect([clock.now().at, clock.off()?.is]).toEqual([noon + 3 * day, 'unsure'])
  b.pass(day)
  expect([b.open().now().at, b.open().off()?.is]).toEqual([noon + 4 * day, 'unsure'])
  clock.hear(noon + 2 * day + minute) // the clock was right after all
  b.pass(minute)
  expect([b.open().now().at, clock.now().at, clock.off()]).toEqual([noon + 2 * day + 2 * minute, noon + 2 * day + 2 * minute, null])
})
test('OFF-01/S43 a slow clock that was put right without the server is told until the server says the time, and then every tab is right', () => {
  const b = browser(noon - day)
  const [clock, other] = [b.open(), b.open()]
  clock.hear(noon)
  b.device = noon
  expect([clock.now().at, other.now().at, clock.off()]).toEqual([noon + day, noon + day, { is: 'slow', byMs: day }])
  clock.hear(noon)
  expect([other.now().at, clock.now().at, other.off()]).toEqual([noon, noon, null])
})

test('OFF-01/S61 to look at the time keeps nothing, so a clock that was wrong can be put right', () => {
  const b = browser(noon + 400 * day)
  const clock = b.open()
  expect([clock.peek(), b.kept.size]).toEqual([noon + 400 * day, 0])
  b.device = noon
  expect([clock.peek(), clock.now().at]).toEqual([noon, noon])
})

test('OFF-01/S57 how long the server has said nothing goes on in a page that is opened later, and is not known after the clock was set back', () => {
  const b = browser(noon - 10 * minute)
  const clock = b.open()
  expect(clock.silence()).toBeNull()
  clock.hear(noon)
  b.pass(90 * minute)
  expect([clock.silence(), b.open().silence()]).toEqual([90 * minute, 90 * minute])
  b.device -= day
  expect(clock.silence()).toBeNull()
  const right = browser()
  const its = right.open()
  its.hear(noon)
  right.pass(day)
  its.now()
  right.device -= 60 * minute // still after the time that the server said
  expect(its.silence()).toBeNull()
})

test('OFF-01/S60 a server whose time goes back by more than five minutes is told, also in a page that is opened later, until it is past it again', () => {
  const b = browser()
  const clock = b.open()
  clock.hear(noon)
  clock.hear(noon - 5 * minute)
  expect(clock.wentBack()).toBeNull()
  clock.hear(noon - day)
  expect(clock.wentBack()).toBe(day)
  clock.hear(noon - day + minute)
  expect(clock.wentBack()).toBe(day - minute)
  clock.hear(noon + minute)
  expect(clock.wentBack()).toBeNull()
  const later = b.open()
  later.hear(noon - day)
  expect(later.wentBack()).toBe(day + minute)
})

test('OFF-01/S136 a time that was forgotten is gone in every page, which does not put it back, and the next one of the server counts', () => {
  const b = browser(noon + 300 * day)
  const [clock, other] = [b.open(), b.open()]
  for (const each of [clock, other]) { each.hear(noon); each.now() }
  b.kept.clear()
  b.device = noon + day
  expect([clock.off(), other.silence(), other.now().at, clock.now().at]).toEqual([null, null, noon + day, noon + day])
  b.kept.clear()
  clock.hear(noon + day)
  expect([other.now().at, other.wentBack(), clock.wentBack()]).toEqual([noon + day, null, null])
})

test.each([[3 * 60 * minute, 3 * 60 * minute], [-3 * 60 * minute, -3 * 60 * minute], [5 * minute, null], [-5 * minute, null]])('OFF-01/S138 a clock that somebody sets by %d while the page is open: %s, and nothing once the server says the time', (by, told) => {
  const b = browser()
  const [clock, other] = [b.open(), b.open()]
  for (const hears of [false, true]) {
    if (hears) clock.hear(b.device)
    b.pass(day)
    expect([clock.moved(), other.moved()]).toEqual([null, null])
    b.device += by
    expect([clock.moved(), other.moved()]).toEqual([told, told])
    b.pass(minute)
    expect(clock.moved()).toBe(told)
  }
  other.hear(b.device) // Another tab heard it.
  expect([clock.moved(), other.moved()]).toEqual([null, null])
})
test('OFF-01/S138 OFF-01/S139 a slow clock that is put right: it is told, and what both said is of the last time that the server answered', () => {
  const b = browser(noon - day)
  const clock = b.open()
  clock.hear(noon)
  b.device = noon
  expect([clock.moved(), clock.bothSaid()]).toEqual([day, { here: noon - day, server: noon, isNow: false }])
  b.device = noon - 2 * day
  expect(clock.bothSaid()).toEqual({ here: noon - 2 * day, server: noon, isNow: true })
})
