/**
 * Any data in writing. Two values that differ never look the same, as with JSON alone, for which NaN is null and undefined
 * is nothing. null: something in it cannot be written.
 */
export function written(x: unknown): string | null {
  if (typeof x === 'number') return Object.is(x, -0) ? '-0' : String(x)
  if (x === undefined) return 'undefined'
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return JSON.stringify(x)
  if (Array.isArray(x)) return joined(Array.from(x, written), '[', ']')
  if (Object.prototype.toString.call(x) !== '[object Object]') return null
  const fields = Object.entries(x).toSorted(([a], [b]) => (a < b ? -1 : 1))
  return joined(fields.map(([name, value]) => joined([JSON.stringify(name), written(value)], '', '', ':')), '{', '}')
}

const joined = (all: (string | null)[], start: string, end: string, between = ',') => (all.includes(null) ? null : start + all.join(between) + end)
