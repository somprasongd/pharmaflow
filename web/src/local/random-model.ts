// For random-till.test.ts only: what has to become of a till, worked out from what people did (test/scenarios/random.md, from S20 on). It may import nothing of the program, or a mistake
// there would be one here too. Money is in satang, and times are of the clock that the till sells by.

/** What the shop sells: the price of one, by the number of the product. */
export const prices: Record<number, number> = { 1: 1210, 2: 35, 3: 4999 }
/** To what cash is rounded. */
export const step = 50
/** The shifts are cut at each odd hour, which is an even one in Thailand. */
export const cutHours = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]
const [hour, thai] = [3_600_000, 7]
/** The first of those after this time, and never that time itself. */
const nextCut = (at: number) => (2 * Math.floor((at / hour + 1) / 2) + 1) * hour

/** number: of what somebody did, always the same when they press again. staff: who does it. at: when. */
interface By { id: string; staff: number; at: number }
export type Part = [product: number, qty: number]
/** uid, n: the shift that whoever pressed saw, and how much was in it. */
interface Seen { uid: number; n: number }
export type Act = By & (
  | { do: 'sell'; parts: Part[]; transfer: number; isKept: boolean }
  /** back: how many of each line. amount: what the screen says that the customer gets. isThere: the server is, and then it is the one to ask. */
  | { do: 'give'; bill: string; back: number[]; isVoid: boolean; isCash: boolean; amount: number; isThere: boolean }
  | { do: 'open'; amount: number | null }
  | { do: 'cash_in' | 'cash_out' | 'count' | 'close'; amount: number; seen: Seen | null }
  | { do: 'settle'; amount: number; removed: number; isClosing: boolean; seen: Seen | null }
  | { do: 'cut' | 'lock' | 'unlock' | 'opened' } | { do: 'customer'; name: string })
/** back: how many of each line came back. given: for how much. */
export interface Sold { no: string; total: number; cash: number; transfer: number; paid: number; parts: Part[]; back: number[]; given: number; isKept: boolean; staff: number }
/** by: who opened it. Null: the shop cut the one before. float: what was in the drawer at first. Null: nobody knows. last: when the last thing of it happened. Null: nothing did. n: how much did. */
interface Shift { uid: number; at: number; by: number | null; float: number | null; net: number; last: number | null; n: number; cutAt?: number; moved: string[] }
/** What has to be in each place of the order of this till, in satang. */
export interface Placed { event: number; what: string }
/** waits: shifts that were cut and not counted, the first one first. did: what is said when somebody presses the same again. customers: who added them, by name. */
export interface Model { open: Shift | null; waits: Shift[]; log: Placed[]; sold: Map<string, Sold>; did: Map<string, string>; customers: Map<string, number>; period: string; n: number; uids: number }
export const begin = (): Model => ({ open: null, waits: [], log: [], sold: new Map(), did: new Map(), customers: new Map(), period: '', n: 0, uids: 0 })
export const copy = (m: Model): Model => ({ ...m, open: m.open && { ...m.open }, waits: [...m.waits], log: [...m.log], sold: new Map(m.sold), did: new Map(m.did), customers: new Map(m.customers) })

const thaiMonth = (at: number) => { const day = new Date(at + thai * hour); return `${day.getUTCFullYear() + 543}-${String(day.getUTCMonth() + 1).padStart(2, '0')}` }
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)

/** What the customer gets for these: the price of all that came back so far, without what they got before. Cash goes up to a coin, but never over what they paid. */
export function worthOf({ parts, back, given, paid }: Sold, more: number[], isCash: boolean) {
  const now = back.map((n, i) => n + more[i]!)
  const due = sum(parts.map(([product], i) => prices[product]! * now[i]!))
  const worth = Math.max(0, (parts.every(([, qty], i) => now[i] === qty) ? paid : Math.min(due, paid)) - given)
  const off = worth % step
  return { now, worth, amount: isCash && off ? Math.min(worth + step - off, paid - given) : worth }
}

/** What the till has to say, and what is so after it. It changes m. */
export function apply(m: Model, act: Act, event: number): string {
  const note = (what: string) => m.log.push({ event, what })
  const start = (by: number | null, float: number | null, last: number | null) => { m.open = { uid: ++m.uids, at: act.at, by, float, net: 0, last, n: 0, moved: [] } }
  const happened = (cash: number, its = m.open!) => { its.net += cash; its.last = act.at; its.n++ }
  /** Whether the shop cuts the shift before this happens. One that was cut into being and has nothing in it goes on. */
  const cut = () => {
    const its = m.open
    if (!its || its.last === null) return false
    const cutAt = nextCut(Math.max(its.at, its.last))
    if (cutAt > act.at) return false
    m.waits.push({ ...its, cutAt })
    start(null, null, null)
    note('cut')
    return true
  }
  /** What needs a shift opens one. */
  const opens = () => { cut(); if (!m.open) { start(act.staff, null, act.at); note(`open null ${act.staff}`) } }
  const again = m.did.get(act.id)
  if (again !== undefined) return again
  const does = (said: string, then = said) => { m.did.set(act.id, then); return said }
  switch (act.do) {
    case 'sell': {
      opens()
      const total = sum(act.parts.map(([product, qty]) => prices[product]! * qty))
      const owed = total - act.transfer
      const cash = owed < step ? owed : owed - (owed % step)
      const month = thaiMonth(act.at)
      if (month > m.period) [m.period, m.n] = [month, 0]
      const no = `RX-${m.period}-A-${String(++m.n).padStart(6, '0')}`
      m.sold.set(act.id, { no, total, cash, transfer: act.transfer, paid: cash + act.transfer, parts: act.parts, back: act.parts.map(() => 0), given: 0, isKept: act.isKept, staff: act.staff })
      note(`bill ${no} ${total} ${act.staff}`)
      happened(cash)
      return does(`sold ${no}`, `again ${no}`)
    }
    case 'give': {
      const its = m.sold.get(act.bill)
      if (act.isThere) return 'server_there'
      if (!its) return 'needs_server'
      const { now, worth, amount } = worthOf(its, act.back, act.isCash)
      if (now.some((n, i) => n > its.parts[i]![1])) return 'too_many'
      if (act.isVoid && now.some((n, i) => n < its.parts[i]![1])) return 'not_whole'
      if (act.amount !== worth && act.amount !== amount) return 'amount_changed'
      opens()
      m.sold.set(act.bill, { ...its, back: now, given: its.given + act.amount })
      note(`return ${act.id} ${act.amount} ${act.staff}`)
      happened(act.isCash ? -act.amount : 0)
      return does(`returned ${act.amount}`, `again ${act.amount}`)
    }
    case 'open':
      if (m.open) return 'is_open'
      start(act.staff, act.amount, act.at)
      note(`open ${act.amount} ${act.staff}`)
      return does('added')
    case 'cash_in': case 'cash_out': case 'count': case 'close': case 'settle': {
      if (!m.open || m.open.uid !== act.seen?.uid) return 'not_open'
      const [isCut, isMove] = [cut(), act.do === 'cash_in' || act.do === 'cash_out']
      if (!isMove && isCut) return 'not_open'
      if (act.do === 'settle' ? !m.waits.length : !isMove && m.waits.length) return act.do === 'settle' ? 'not_open' : 'waits'
      if ((act.do === 'close' || act.do === 'settle') && m.open.n !== act.seen.n) return 'changed'
      const its = m.open
      const expected = its.float === null ? null : its.float + its.net
      note(`${act.do} ${act.amount} ${act.staff}`)
      if (act.do === 'settle' || (act.do === 'count' && its.float === null)) its.float = act.amount - its.net
      const moved = act.do === 'cash_in' ? act.amount : act.do === 'cash_out' ? -act.amount : act.do === 'settle' ? -act.removed : 0
      if (moved) its.moved = [...its.moved, `${moved}`]
      happened(moved)
      if (act.do === 'settle') m.waits = []
      if (act.do === 'close' || (act.do === 'settle' && act.isClosing)) m.open = null
      return act.do === 'count' ? does(`added ${expected}`, 'added undefined') : does('added')
    }
    case 'cut': return cut() ? 'cut' : 'not yet'
    case 'customer':
      m.customers.set(act.name, act.staff)
      return 'saved'
    default:
      note(`${act.do} ${act.do === 'lock' ? null : act.staff}`)
      return 'kept'
  }
}

/** What the dialog of the shift has to say. cut: how much there should have been at the last cut, from the first count that is known on. */
export function shown({ open, waits, log }: Model) {
  const cut = waits.reduce<number | null>((n, { float, net }) => (n === null && float === null ? null : (n ?? float!) + net), null)
  return {
    place: log.length, open: open && { at: open.at, by: open.by, float: open.float }, net: open?.net, expected: open && (open.float === null ? null : open.float + open.net), moved: open?.moved ?? [],
    uncounted: waits.map(({ at, cutAt }) => [at, cutAt]), cut: open && waits.length ? cut : undefined,
  }
}
/** How many of each product went, by what was sold. */
export const gone = (m: Model, product: number, isIt: (id: string) => boolean = () => true) => sum([...m.sold].flatMap(([id, { parts }]) => (isIt(id) ? parts.flatMap(([p, qty]) => (p === product ? [qty] : [])) : [])))
