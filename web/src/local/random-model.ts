// For random-till.test.ts only: what has to become of a till, worked out from what people did (test/scenarios/random.md, from S20 on). It may import nothing of the program, or a mistake
// there would be one here too. Money is in satang, and times are of the clock that the till sells by.

/** What the shop sells: the price of one, by the number of the product. */
export const prices: Record<number, number> = { 1: 1210, 2: 35, 3: 4999 }
export const step = 50 // to what cash is rounded
export const cutHours = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22] // in Thailand. Elsewhere that is each odd hour.
/** What is typed or given each time. */
export const typed = { reason: 'เหตุผลสมมติ', channel: 'โอนสมมติ', tendered: 10_000_000 }
export const nameOf = (product: number) => `ของสมมติ ${product}`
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
/** What has to come to the server, and all of it. 'ours', 'new', 'sealed': see plain in random-till.test.ts. */
export interface Placed { event: number; kind: 'bill' | 'return' | 'shift' | 'screen'; its: Record<string, unknown> }
/** log: what has to be in each place of the order of this till. waits: shifts that were cut and not counted, the first one first. did: what is said when somebody presses the same again. customers: what was added, by name. setAt: when the server gave the data that is sold with. nets: what came into the drawer, by the uid of the shift. */
export interface Model { open: Shift | null; waits: Shift[]; log: Placed[]; sold: Map<string, Sold>; did: Map<string, string>; customers: Map<string, object>; period: string; n: number; uids: number; setAt: number; nets: number[] }
export const begin = (): Model => ({ open: null, waits: [], log: [], sold: new Map(), did: new Map(), customers: new Map(), period: '', n: 0, uids: 0, setAt: 0, nets: [0] })
export const copy = (m: Model): Model => ({ ...m, open: m.open && { ...m.open }, waits: [...m.waits], log: [...m.log], sold: new Map(m.sold), did: new Map(m.did), customers: new Map(m.customers), nets: [...m.nets] })
export const thaiTime = (at: number) => new Date(at + thai * hour).toISOString().replace('Z', '+07:00')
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
  const note = (kind: Placed['kind'], its: object) => m.log.push({ event, kind, its: { series: 'A', at: thaiTime(act.at), ...(kind !== 'screen' && { epoch: 'a', setAt: new Date(m.setAt).toISOString() }), ...its } })
  const ofShift = (kind: string, more: object) => note('shift', { eventId: act.id, shiftId: m.open!.uid, kind, staffId: act.staff, ...more })
  const start = (by: number | null, float: number | null, last: number | null) => { m.open = { uid: ++m.uids, at: act.at, by, float, net: 0, last, n: 0, moved: [] }; m.nets.push(0) }
  const happened = (cash: number, its = m.open!) => { its.net += cash; m.nets[its.uid] = its.net; its.last = act.at; its.n++ }
  /** Whether the shop cuts the shift before this happens. One that was cut into being and has nothing in it goes on. */
  const cut = () => {
    const its = m.open
    if (!its || its.last === null) return false
    const cutAt = nextCut(Math.max(its.at, its.last))
    if (cutAt > act.at) return false
    m.waits.push({ ...its, cutAt }); start(null, null, null)
    ofShift('cut', { eventId: 'new', shiftId: its.uid, nextShiftId: m.open!.uid, staffId: undefined, cutAt: thaiTime(cutAt), isByProgram: true })
    return true
  }
  /** What needs a shift opens one. */
  const opens = () => { cut(); if (!m.open) { start(act.staff, null, act.at); ofShift('open', { eventId: 'new', amountSatang: null, isByProgram: true }) } }
  if (m.did.has(act.id)) return m.did.get(act.id)!
  const does = (said: string, then = said) => { m.did.set(act.id, then); return said }
  switch (act.do) {
    case 'sell': {
      opens()
      const [total, month] = [sum(act.parts.map(([product, qty]) => prices[product]! * qty)), thaiMonth(act.at)]
      const cash = total - act.transfer - (total - act.transfer < step ? 0 : (total - act.transfer) % step)
      if (month > m.period) [m.period, m.n] = [month, 0]
      const no = `RX-${m.period}-A-${String(++m.n).padStart(6, '0')}`
      m.sold.set(act.id, { no, total, cash, transfer: act.transfer, paid: cash + act.transfer, parts: act.parts, back: act.parts.map(() => 0), given: 0, isKept: act.isKept, staff: act.staff })
      const paid = { reference: null, confirmedBy: null, tendered: null, change: null }
      note('bill', {
        event: act.id, clock: 'now', at: undefined, no, soldAt: thaiTime(act.at), seller: act.staff, rulesVersion: 'ours', shop: 'ours', discount: null, total, rounding: cash + act.transfer - total, approvals: [],
        payments: [...(act.transfer ? [{ ...paid, method: 'transfer', channel: typed.channel, amount: act.transfer, confirmedBy: act.staff }] : []), ...(cash ? [{ ...paid, method: 'cash', channel: 'เงินสด', amount: cash, tendered: typed.tendered, change: typed.tendered - cash }] : [])],
        lines: act.parts.map(([product, qty]) => ({ product, unit: product, name: nameOf(product), unitName: 'ชิ้น', factor: 1, qty, from: 'retail', normal: prices[product]! * qty, override: null, overrideBy: null, total: prices[product]! * qty, discount: null, picked: [{ lot: product, qty }], onBox: null })),
      })
      happened(cash)
      return does(`sold ${no}`, `again ${no}`)
    }
    case 'give': {
      const its = m.sold.get(act.bill)
      if (act.isThere || !its) return act.isThere ? 'server_there' : 'needs_server'
      const { now, worth, amount } = worthOf(its, act.back, act.isCash)
      if (now.some((n, i) => n > its.parts[i]![1] || (act.isVoid && n < its.parts[i]![1]))) return now.some((n, i) => n > its.parts[i]![1]) ? 'too_many' : 'not_whole'
      if (act.amount !== worth && act.amount !== amount) return 'amount_changed'
      opens()
      m.sold.set(act.bill, { ...its, back: now, given: its.given + act.amount })
      note('return', {
        eventId: act.id, billEventId: act.bill, billNo: its.no, staffId: act.staff, reason: typed.reason, amountSatang: act.amount, isVoid: act.isVoid, lines: act.back.flatMap((qty, i) => (qty ? [{ line: i + 1, lotId: its.parts[i]![0], qty, condition: 'unchecked' }] : [])),
        payments: act.amount ? [{ method: act.isCash ? 'cash' : 'transfer', channel: act.isCash ? null : typed.channel, amountSatang: act.amount }] : [],
      })
      happened(act.isCash ? -act.amount : 0)
      return does(`returned ${act.amount}`, `again ${act.amount}`)
    }
    case 'open':
      if (m.open) return 'is_open'
      start(act.staff, act.amount, act.at); ofShift('open', { amountSatang: act.amount })
      return does('added')
    case 'cash_in': case 'cash_out': case 'count': case 'close': case 'settle': {
      if (!m.open || m.open.uid !== act.seen?.uid) return 'not_open'
      const [isCut, isMove] = [cut(), act.do === 'cash_in' || act.do === 'cash_out']
      if (!isMove && isCut) return 'not_open'
      if (act.do === 'settle' ? !m.waits.length : !isMove && m.waits.length) return act.do === 'settle' ? 'not_open' : 'waits'
      if ((act.do === 'close' || act.do === 'settle') && m.open.n !== act.seen.n) return 'changed'
      const [its, expected] = [m.open, m.open.float === null ? null : m.open.float + m.open.net]
      const more = act.do === 'settle' ? { isClosing: act.isClosing, removedSatang: act.removed, settles: m.waits.map(({ uid }) => uid) } : act.do === 'close' ? { shownExpectedSatang: expected, shownCashSatang: its.net } : {}
      ofShift(act.do, { amountSatang: act.amount, ...(act.do !== 'count' && { reason: typed.reason }), ...more })
      if (act.do === 'settle' || (act.do === 'count' && its.float === null)) its.float = act.amount - its.net
      const moved = act.do === 'cash_in' ? act.amount : act.do === 'cash_out' ? -act.amount : act.do === 'settle' ? -act.removed : 0
      if (moved) its.moved = [...its.moved, `${moved}`]
      happened(moved)
      if (act.do === 'settle') m.waits = []
      if (act.do === 'close' || (act.do === 'settle' && act.isClosing)) m.open = null
      return act.do === 'count' ? does(`added ${expected}`, 'added undefined') : does('added')
    }
    case 'cut': return cut() ? 'cut' : 'not yet'
    case 'customer': m.customers.set(act.name, { key: 'new', name: act.name, phone: null, staffId: act.staff, at: thaiTime(act.at) }); return 'saved'
    default: note('screen', { eventId: 'new', kind: act.do, ...(act.do !== 'lock' && { staffId: act.staff }), ...(act.do === 'unlock' && { keyId: 'ours', sealedPin: 'sealed' }) }); return 'kept'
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
/** How many of each product went, by what was sold. And how many of those came back. */
export const gone = (m: Model, product: number, isIt: (id: string) => boolean = () => true) => sum([...m.sold].flatMap(([id, { parts }]) => (isIt(id) ? parts.flatMap(([p, qty]) => (p === product ? [qty] : [])) : [])))
export const cameBack = (m: Model, product: number) => sum([...m.sold.values()].flatMap(({ parts, back }) => parts.map(([p], i) => (p === product ? back[i]! : 0))))
