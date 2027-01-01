import { plainText, withDigits } from '@/ui/answers'

// As digitsOf and phoneOf in internal/modules/customer/customer.go, and customer_test.go and phone.test.ts have the same phones. Only to
// compare, and to ask nothing that the server refuses: the server decides.

const bare = (typed: string) => withDigits(plainText(typed)).replace(/[\s\-–().]/g, '')
const mobile = /^[689]\d{8}$/
const withCountry = /^(?:00)?660?([2-57]\d{7}|[689]\d{8})$/
/** The beginning of a phone of Thailand that lacks some of its end. */
const unfinished = /^(?:0|(?:00)?660?)(?:[689]\d{0,7}|[2-57]\d{0,6})$/

/** Only digits, or nothing that is a phone. */
export const isPhone = (typed: string) => /^\+?\d+$/.test(bare(typed))

export function phoneOf(typed: string) {
  const digits = bare(typed)
  if (digits.startsWith('+66')) return digits.replace(/^\+660*/, '0')
  if (digits.startsWith('+')) return digits.slice(1)
  const [, thai] = withCountry.exec(digits) ?? []
  return thai || mobile.test(digits) ? `0${thai ?? digits}` : digits
}

/** As wholePhone there. */
export const isWhole = (typed: string) => /^\d{9,15}$/.test(phoneOf(typed))

/** What a search needs of a phone: its last 4 digits, typed as they are, or all of it. */
export const canSearch = (typed: string) => /^\d{4}$/.test(bare(typed)) || phoneOf(typed).length >= 9

/** What to look for in the phones that are kept: how one ends, or all of it, also as it was typed. */
export const numbersOf = (typed: string) => (/^\d{4}$/.test(bare(typed)) ? { ending: bare(typed), whole: [] } : { ending: null, whole: [bare(typed), phoneOf(typed)] })

/** More than the last 4 digits and not yet all of it, so that nothing found says nothing. */
export const isUnfinished = (typed: string) => { const phone = phoneOf(typed); return isPhone(typed) && bare(typed).length > 4 && (phone.length < 9 || unfinished.test(phone) || unfinished.test(bare(typed))) }

/** As find there: a word of a name with 2 letters, or what a search needs of a phone. */
export const isEnough = (typed: string) => (isPhone(typed) ? canSearch(typed) : plainText(typed).split(' ').some((word) => [...word].length >= 2))

/** More than the server takes: 100 letters, or 15 digits. */
export const isTooLong = (typed: string) => [...plainText(typed)].length > 100 || (isPhone(typed) && (bare(typed).startsWith('+') ? phoneOf(typed) : bare(typed)).length > 15)
