import type { Cutoffs } from './sale-data'

// When a shop wants its shifts cut, on the clock of the world (test/scenarios/PAY-08.md S15). The time zone of the device does not count.

const [aDay, thai] = [86_400_000, 7 * 3_600_000] // Thailand has no summer time
const dayOf = (at: number) => Math.floor((at + thai) / aDay)
const weekday = (day: number) => (day + 3) % 7 + 1 // day 0 was a Thursday

/** The day of the week in Thailand: 1 is Monday and 7 is Sunday. */
export const weekdayOf = (at: number) => weekday(dayOf(at))

/** The first of these times later than after, never after itself. Undefined: there is none. It does not look at since. */
export function nextCutoff(times: readonly Pick<Cutoffs['times'][number], 'minute' | 'weekdays'>[], after: number) {
  const all = times.flatMap(({ minute, weekdays }) => Array.from({ length: 8 }, (_, ahead) => dayOf(after) + ahead)
    .filter((day) => weekdays.includes(weekday(day))).map((day) => day * aDay + minute * 60_000 - thai))
  return all.filter((at) => at > after).toSorted((a, b) => a - b)[0]
}
