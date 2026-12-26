/** 12050 is 120.50. Money is kept in whole satang, so nothing here divides into a fraction. */
export const bahtOf = (satang: number) => `${Math.floor(satang / 100).toLocaleString('en-US')}.${`${satang % 100}`.padStart(2, '0')}`

/** What was typed in baht, in satang. Only whole numbers are counted, because 1.15 * 100 is not 115. Null: left empty. Undefined: no amount. */
export function satangOf(typed: string): number | null | undefined {
  const text = typed.trim().replace(/[๐-๙]/g, (digit) => `${digit.charCodeAt(0) - 0x0e50}`)
  if (!text) return null
  const [, baht, satang = ''] = /^(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d{1,2}))?$/.exec(text) ?? []
  return baht === undefined ? undefined : Number(baht.replaceAll(',', '')) * 100 + Number(satang.padEnd(2, '0'))
}
