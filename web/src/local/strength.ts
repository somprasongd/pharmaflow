import { withDigits } from '@/ui/answers'

// Reads the strengths in a name and in what somebody typed, and says whether they are the same. Whoever takes another strength
// takes another drug, so what is not certain is never the same. Shorter than strengths.go, which the server searches with.

const letters = 'a-z\u0e00-\u0e7f'
const names: Record<string, string> = {
  mg: 'mg', มก: 'mg', มิลลิกรัม: 'mg', mcg: 'mcg', ug: 'mcg', มคก: 'mcg', ไมโครกรัม: 'mcg', g: 'g', gm: 'g', gram: 'g', ก: 'g', กรัม: 'g',
  ml: 'ml', cc: 'ml', มล: 'ml', มิลลิลิตร: 'ml', ซีซี: 'ml', l: 'l', ลิตร: 'l', iu: 'iu', unit: 'unit', units: 'unit', ยูนิต: 'unit', meq: 'meq', mmol: 'mmol',
}
/** Only after a /, such as 25 mcg/h. */
const perWords: Record<string, string> = { h: 'h', hr: 'h', hour: 'h', ชม: 'h', dose: 'dose', โดส: 'dose', puff: 'puff', tab: 'tab', tablet: 'tab', เม็ด: 'tab', cap: 'cap', capsule: 'cap', แคปซูล: 'cap' }
/** In mcg and ml. Every other unit is a sort of its own. */
const sizes: Record<string, [sort: string, size: number]> = { mcg: ['weight', 1], mg: ['weight', 1000], g: ['weight', 1_000_000], ml: ['volume', 1], l: ['volume', 1000] }

const number = String.raw`\d[\d.,]*`
const unit = String.raw`(?:(?:${Object.keys(names).join('|')})(?![${letters}])\.?|%(?: ?[wv]\/[wv](?![${letters}]))?)`
/** Everything that belongs to one number, such as 1 1/2, 5-10 mg or 400 mg + 80 mg. A number after a letter is a name, such as b12. */
const run = new RegExp(String.raw`(?<![\d${letters}])\d(?:[\d.,]| ?${unit}| ?[-+/] ?(?=\d)| ?\/ ?${unit}| (?=\d))*(?: ?\/ ?(?:${Object.keys(perWords).join('|')})(?![${letters}])\.?)?(?:(?<=\d)[${letters}]+)?`, 'g')
/** What it is in comes after a /, unless that is another strength, as in 400 mg/80 mg. */
const one = new RegExp(String.raw`(${number}) ?(${unit})?(?: ?\/ ?(${number})? ?((?:ml|cc|มล|มิลลิลิตร|ซีซี|l|ลิตร|g|gm|gram|ก|กรัม|${Object.keys(perWords).join('|')})(?![${letters}])\.?))?(?: ?([+/]) ?| |$)`, 'y')

const before = new RegExp(String.raw`[.,]$|[^\s${letters}\d()[\]+\-/.,;] ?$|\d ?[-+/] ?$|\d[^\n]{0,9} (?:to|ถึง|x) $`)
const after = new RegExp(String.raw`^(?: ?\/ ?[^ ]| ?[^\s${letters}\d()[\]+\-/.,;]| (?:to|ถึง|x) \d)`)

/** Text in one way of writing, so that what looks the same is the same. */
export const plainly = (text: string) => withDigits(text.normalize('NFC')).toLowerCase()
  .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/[µμ]/g, 'u')
  .replace(/[\u00bc-\u00be\u2150-\u215e]/g, (sign) => ` ${sign.normalize('NFKC')}`).replace(/[\u2044\u2215]/g, '/').replace(/[\u2010-\u2015\u2212\u2043]/g, '-')
  .replace(/(?<=\d)[\u00b7\u2219\u22c5](?=\d)/g, '.').replace(/(?<![\d${letters}])\.(?=\d)/g, '0.').replace(/\s+/g, ' ')
  // Thai marks have no order on the screen, but one in the text: the vowel, then the tone, and ำ after both.
  .replace(/เเ/g, 'แ').replace(/\u0e33/g, '\u0e4d\u0e32').replace(/\u0e32([\u0e48-\u0e4b])/g, '$1\u0e32')
  .replace(/[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]{2,}/g, (marks) => [...marks].toSorted().join(''))
  // para500 is two words, and b12 is one.
  .replace(/([a-z]{3,}|[\u0e00-\u0e7f]{2,})(?=\d)/g, '$1 ')

/** value: as it is written. size: in the smallest unit of its sort. unit '': nobody said. per: such as 5 ml, and '' for nothing. */
interface Strength { value: number; unit: string; sort: string; size: number; per: string }
/** all null: it may be more than one number, such as 1/2, 5-10 or 1 500. Then only the same text is the same. */
export interface Strengths { text: string; all: Strength[] | null }

/** Undefined: 1,5 is neither 15 nor 1.5. */
function valueOf(text: string) {
  const plain = text.replace(/[.,]+$/, '')
  const digits = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(plain) ? plain.replaceAll(',', '') : plain
  return /^\d+(\.\d+)?$/.test(digits) && digits.length <= 12 ? Number(digits) : undefined
}
const unitOf = (text = '') => names[text.replace('.', '')] ?? perWords[text.replace('.', '')] ?? text.replaceAll(' ', '')
const sized = (value: number, name: string): [string, number] => {
  const [sort, size] = sizes[name] ?? [name.slice(0, 1) === '%' ? '%' : name, 1]
  return [sort, Number((value * size).toPrecision(12))]
}

/** 1/2 may be a half. 5/10 mg, 10/5 mg and 5/2.5 mg are two strengths. */
const isFraction = (text: string) => [...text.matchAll(/(?<!\d|\d[.,])([1-9]) ?\/ ?([2-9]|10)(?!\d|[.,]\d)/g)].some(([, a, b]) => Number(a) < Number(b) && (a === '1' || Number(b) % Number(a) > 0))

function read(text: string): Strength[] | null {
  if (/\d ?-|\d[.,]? \d/.test(text) || isFraction(text)) return null
  const all: (Strength & { isJoined: boolean })[] = []
  for (one.lastIndex = 0; one.lastIndex < text.length;) {
    const [found, digits = '', name, perDigits = '1', perName, sign] = one.exec(text) ?? []
    const [value, per] = [valueOf(digits), valueOf(perDigits)]
    if (!found || value === undefined || per === undefined) return null
    const [sort, size] = sized(value, unitOf(name))
    all.push({ value, unit: unitOf(name), sort, size, per: perName ? sized(per, unitOf(perName)).toReversed().join(' ') : '', isJoined: !!sign })
  }
  // 400/80 mg is 400 mg and 80 mg.
  for (let i = all.length - 2; i >= 0; i--) {
    const [strength, next] = [all[i], all[i + 1]]
    if (strength?.isJoined && next && !strength.unit && !strength.per) Object.assign(strength, { unit: next.unit, sort: next.sort, per: next.per, size: sized(strength.value, next.unit)[1] })
  }
  return all
}

/** 500 mg as 500mg, and 1 500 as it is. */
export const squeezed = (text: string) => text.replace(/(?<=[^\d.,]) | (?=[^\d.,])/g, '')

/** The strengths in a text of plainly, and the rest of it. */
export function strengthsIn(text: string): { strengths: Strengths[]; rest: string } {
  const strengths: Strengths[] = []
  const rest = text.replace(run, (found, at: number) => {
    // no.5, 10^6, 1:1000, 5 to 10 mg and 5 mg/vial: with another sign beside it nobody can tell what it belongs to.
    const isPart = before.test(text.slice(0, at)) || after.test(text.slice(at + found.length))
    const same = squeezed(found.trim())
    strengths.push({ text: isPart ? '' : same, all: isPart || new RegExp(`\\d(?!${unit})[${letters}]`).test(same) ? null : read(found.trim()) })
    return ' '
  })
  return { strengths, rest }
}

/** part: it has that, but not only that, or it is not known in what. differs: it has another one. */
export type Verdict = 'same' | 'part' | 'unclear' | 'differs'

const numbersOf = (all: Strength[]) => all.flatMap(({ value, per }) => [value, ...(per && !per.startsWith('1 ') ? [Number(per.split(' ')[0])] : [])])
const isUnit = (a: string, b: string) => a === b || (a[0] === '%' && b[0] === '%' && (a === '%' || b === '%'))
const isSame = (a: Strength, b: Strength) => a.sort === b.sort && a.size === b.size && a.per === b.per && (a.sort !== '%' || isUnit(a.unit, b.unit))

/** What a text of a product says about strengths with a unit. Undefined: nothing. */
function verdictOf(typed: Strength[], there: Strengths[]): Verdict | undefined {
  const [isVolume, isMore] = [typed.some(({ sort }) => sort === 'volume'), typed.some(({ sort }) => sort !== 'volume')]
  const all = there.flatMap((each) => each.all ?? []).filter(({ unit: its, sort }) => its && (sort === 'volume' ? isVolume : isMore)) // 60 ml may be the size of the bottle
  if (there.some((each) => !each.all)) return 'unclear'
  if (!all.length) return undefined
  // In their order: 5/10 mg and 10/5 mg are two products.
  if (all.length === typed.length && typed.every((a, i) => all[i] && isSame(a, all[i]))) return 'same'
  if (typed.some((a) => all.some((b) => a.sort === b.sort && a.size === b.size))) return 'part'
  return typed.some((a) => all.some((b) => a.sort === b.sort)) ? 'differs' : 'unclear'
}

/** Compares what was typed with the strength of a product and with its names, each by itself. */
export function compare({ text, all }: Strengths, strength: Strengths[], inNames: Strengths[][]): Verdict {
  const everything = [strength, ...inNames].flat()
  if (!all) return text && everything.some((other) => !other.all && other.text === text) ? 'same' : 'unclear'
  if (all.every(({ unit: its }) => !its)) {
    const numbers = numbersOf(all)
    const [first] = numbers
    const lists = everything.flatMap((each) => (each.all ? [each.all] : []))
    if (numbers.length === 1 ? lists.some((list) => list.some(({ value }) => value === first)) : lists.some((list) => numbersOf(list).join() === numbers.join())) return 'same'
    if (lists.some((list) => numbersOf(list).some((n) => numbers.includes(n)))) return 'part'
    return strength.length && everything.every((each) => each.all) ? 'differs' : 'unclear'
  }
  // The names only count without a strength, or for the size of the bottle.
  const isSize = all.every(({ sort }) => sort === 'volume') && !strength.some((each) => !each.all || each.all.some(({ sort }) => sort === 'volume'))
  if (strength.length && !isSize) return verdictOf(all, strength) ?? 'unclear'
  const verdicts = new Set(inNames.map((each) => verdictOf(all, each)).filter((each) => each !== undefined))
  const [only] = verdicts
  return verdicts.size === 1 && only ? only : verdicts.has('same') || verdicts.has('part') ? 'part' : 'unclear'
}
