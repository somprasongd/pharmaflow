// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { setImmediate as soon } from 'node:timers'
import { env, nextTick } from 'node:process'
import { afterEach, expect, test, vi } from 'vitest'
import { getAddCustomersFromTillUrl } from '@/api/customer'
import { getSendDeviceEventsUrl } from '@/api/org'
import { getSendOfflineReturnsUrl, getSendShiftEventsUrl } from '@/api/sale'
import pins from '../../../test/cases/sealed-pin.json'
import file from '../../../test/cases/sent-bill.json'
import { keepSending } from './bill-send'
import { billStore } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { cartKeeper, type LeftCarts } from './cart-store'
import { saleClock } from './clock'
import { keepSendingCustomers, keepSendingEvents, keepSendingReturns, keepSendingShifts } from './event-send'
import { newCustomerStore } from './new-customer'
import { apply, begin, copy, cutHours, gone, prices, shown, step, worthOf, type Act, type Part } from './random-model'
import { returnHereStore } from './return-here'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { shiftStore, type ShiftView } from './shift-store'
import { openStore } from './store'
import { unlockStore } from './unlock-store'

// A till with two tabs, and a server that is away, slow or in trouble, or whose answers are lost. Tabs are closed in the middle of anything (test/scenarios/random.md, from S20 on). Every name
// and number is made up. Each seed gives the same events again: the clock, the net and the turns of the store are all made here. What has to come of them is in random-model.ts.

const [second, minute, hour] = [1000, 60_000, 3_600_000]
const start = Date.parse('2026-11-30T20:00:00+07:00') // four hours before the month is over
const here = { shopId: 1, deviceId: 7, installation: 'one', deviceAddedAt: 50 }
const [me, rights, staff, reason] = [{ shopId: 1, code: 'A' }, ['sell', 'refund', 'view-customers'], [3, 4], 'เหตุผลสมมติ']
const [ids, stock] = [Object.keys(prices).map(Number), 1_000_000] // stock: of each product, at first. It never runs out.
const products = ids.map((id) => ({ id, fingerprint: 'made-up', tradeName: `ของสมมติ ${id}`, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: prices[id], isTotal: false, isCancelled: false, startsAt: 0 }] }] }))
const times = cutHours.map((h) => ({ minute: h * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: '2026-01-01T00:00:00Z' }))

/** The same numbers again for the same seed. */
function dice(seed: number) {
  let s = seed
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
  const int = (n: number) => Math.floor(next() * n)
  const hex = (n: number) => Array.from({ length: n }, () => int(16).toString(16)).join('')
  return { int, one: <T>(all: readonly T[]) => all[int(all.length)]!, is: (share: number) => next() < share, id: () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` }
}

/** What is kept here is never more than this. The one of Node takes three times as long as all the rest. */
const clone = (x: unknown): unknown => (Array.isArray(x) ? x.map(clone) : typeof x === 'object' && x ? Object.fromEntries(Object.entries(x).map(([key, its]) => [key, clone(its)])) : x)
const says = (status: number, its: object) => ({ status, text: () => Promise.resolve(JSON.stringify(its)) })
const nets = ['on', 'on', 'on', 'off', 'off', 'lost', 'busy', 'slow', 'slow', 'shaky'] as const
type Net = (typeof nets)[number]
/** All of these have to happen, or this looks at less than it says. */
const kinds = ['sell', 'give', 'open', 'cash_in', 'cash_out', 'count', 'close', 'settle', 'cut', 'customer', 'lock', 'unlock', 'opened', 'void', 'kept bill', 'pressed again', 'two at once', 'closed before it was kept', 'closed after it was kept', 'closed before the sale was seen', 'both closed', 'sent again', 'late answer', 'pull', 'clock', ...new Set(nets)]
interface Got { kind: 'bill' | 'shift' | 'screen' | 'return' | 'customer'; text: string; seq?: number } // seq: only of a bill, which does not say it itself
type Pressed = { act: Act; view: ShiftView }
const pageOf = (opened: ReturnType<typeof openStore>) => ({ opened, staff: null as number | null, clock: saleClock(), sale: saleStore(opened), bills: billStore(opened), shifts: shiftStore(opened), returns: returnHereStore(opened), unlocks: unlockStore(opened), series: seriesStore(opened), customers: newCustomerStore(opened) })
interface Tab extends ReturnType<typeof pageOf> { conns: IDBDatabase[]; txs: Set<IDBTransaction>; locks: string[]; isGone: Promise<'gone'>; goes: () => void; keeper: ReturnType<typeof cartKeeper>; left: LeftCarts; stops: (() => void)[] }
const running: (() => void)[] = [] // what still sends, also of a till that failed. The next one stops it first.

/** The browser of one till, the time, and its server. */
function world(seed: number, nth: number) {
  // luck: of each request, and uuids: of each number that the program makes. So how many there are changes nothing else.
  const [chance, luck, uuids] = [1, 2, 3].map((which) => dice(seed * 1000 + nth * 10 + which)) as [ReturnType<typeof dice>, ReturnType<typeof dice>, ReturnType<typeof dice>]
  const [said, done, wrong] = [[] as string[], new Set<string>(), [] as string[]]
  let [event, right] = [0, 0]
  const does = (kind: string) => done.add(kind)
  function fail(why: string): never {
    throw new Error(`random/S25 seed ${seed}, till ${nth}, event ${event}: ${why}\nsince all was right:\n${said.slice(Math.max(0, right - 3)).join('\n')}\nagain: cd web && TZ=UTC PF_TEST_RANDOM=${seed} ../node_modules/.bin/vitest run src/local/random-till.test.ts`)
  }
  // The time. Nothing waits for that of the machine.
  let [tick, off, last] = [0, 0, 0]
  const timers = new Map<number, { at: number; every?: number; act: () => void }>()
  const begins = (every?: true) => (act: (...its: unknown[]) => void, ms = 0, ...its: unknown[]) => { timers.set(++last, { at: tick + ms, act: () => act(...its), ...(every && { every: ms }) }); return last }
  const ends = (id?: number) => void timers.delete(id ?? 0)
  const fakes = { setTimeout: begins(), setInterval: begins(true), clearTimeout: ends, clearInterval: ends }
  // The turns of the store and of the net. A tab may be closed at any of them.
  let kill = null as { tabs: Tab[]; left: number } | null
  const turns: (() => void)[] = []
  const goOn = () => queueMicrotask(() => nextTick(() => { if (kill && !kill.left--) close(); turns[0]!(); turns.shift(); if (turns.length) goOn() }))
  const turn = (act: () => void) => { if (turns.push(act) === 1) goOn() }
  const oneTurn = () => new Promise<void>((next) => turn(next))
  /** Until nothing goes on any more but what waits for the time or for an answer. */
  async function idle() { for (let quiet = 0; quiet < 3; quiet = turns.length ? 0 : quiet + 1) await new Promise<void>((next) => soon(next)) }
  async function pass(ms: number, end = tick + ms) {
    for (let next; (next = [...timers].filter(([, { at }]) => at <= end).toSorted(([, a], [, b]) => a.at - b.at)[0]);) {
      const [id, its] = next
      tick = Math.max(tick, its.at)
      if (its.every) its.at = tick + its.every; else timers.delete(id)
      its.act(); await idle()
    }
    tick = end
  }
  // The server. It has each thing once, by its number, and the same again gets the same answer.
  const [got, kept] = [new Map<string, Got>(), new Set<string>()]
  let [net, held]: [Net, { go: () => void; path: string }[]] = ['on', []]
  const isThere = () => net === 'on' || net === 'slow' || net === 'shaky'
  function take(kind: Got['kind'], id: string, text: string, seq?: number) {
    const was = got.get(id)
    if (was && was.text !== text) wrong.push(`${kind} ${id} came with something else: ${text}`)
    if (was) does('sent again'); else got.set(id, { kind, text, ...(seq && { seq }) })
    return !!was
  }
  function hear(path: string, body: string, query: URLSearchParams): object {
    if (path === '/api/bills') {
      const [id, isSame] = [query.get('event')!, take('bill', query.get('event')!, body, Number(query.get('seq')))]
      if (kept.has(id)) does('kept bill')
      return kept.has(id) ? { result: 'kept', billId: null, checks: 1 } : { result: isSame ? 'same' : 'recorded', billId: 1, checks: 0 }
    }
    const its = JSON.parse(body) as { events?: string[]; returns?: string[]; customers?: string[] }
    return { results: (its.events ?? its.returns ?? its.customers)!.map((text) => {
      const { eventId, billEventId, key } = JSON.parse(text) as { eventId: string; billEventId: string; key: string }
      if (net === 'shaky' && luck.is(0.1)) return its.customers ? 'failed' : 'not_kept'
      if (its.returns && !got.has(billEventId)) return 'no_bill'
      take(its.returns ? 'return' : its.customers ? 'customer' : path === getSendShiftEventsUrl() ? 'shift' : 'screen', key ?? eventId, text)
      return its.returns && kept.has(billEventId) ? 'kept' : 'ok'
    }) }
  }
  async function serve(url: string, { body, signal }: RequestInit) {
    const [path, query] = url.split('?') as [string, string?]
    const text = body instanceof Blob ? await body.text() : body as string
    await oneTurn()
    const how = net === 'shaky' && path !== '/api/me' ? luck.one(['on', 'on', 'off', 'lost', 'busy'] as const) : net
    if (signal?.aborted || how === 'off') throw new TypeError('net')
    if (path !== '/api/me' && ![ '/api/bills', getSendShiftEventsUrl(), getSendDeviceEventsUrl(), getSendOfflineReturnsUrl(), getAddCustomersFromTillUrl()].includes(path)) wrong.push(`asked for ${path}`)
    // It may fail after it kept what came.
    const its = path === '/api/me' || (how === 'busy' && luck.is(0.5)) ? {} : hear(path, text, new URLSearchParams(query))
    await oneTurn()
    if (how === 'lost') throw new TypeError('net')
    if (how === 'busy') return says(luck.one([500, 503]), { code: 'internal' })
    if (how === 'slow' && path !== '/api/me') await new Promise<void>((go, no) => {
      held.push({ go, path })
      signal!.addEventListener('abort', () => { held = held.filter((each) => each.go !== go); no(new TypeError('net')) })
    })
    return says(200, its)
  }
  const answer = async (n = held.length) => { for (const { go } of held.splice(0, n)) go(); await idle() }
  // The browser. What belongs to a tab goes with it, and what it was writing is not kept.
  let opening: Pick<Tab, 'conns' | 'txs' | 'locks'> | null = null
  const factory = new IDBFactory()
  function openDb(name: string, version: number) {
    if (!opening) throw new DOMException('', 'AbortError') // only a tab that was closed asks for it later
    const [{ conns, txs }, request] = [opening, factory.open(name, version)]
    request.addEventListener('success', () => {
      const [db, starts] = [request.result, request.result.transaction.bind(request.result)]
      db.transaction = (...how: Parameters<typeof starts>) => { const tx = starts(...how); txs.add(tx); for (const end of ['complete', 'abort']) tx.addEventListener(end, () => txs.delete(tx)); return tx }
      conns.push(db)
    })
    return request
  }
  const [locked, queued] = [new Set<string>(), [] as { name: string; go: () => void }[]]
  const free = (name: string) => { locked.delete(name); const next = queued.findIndex((each) => each.name === name); if (next >= 0) queued.splice(next, 1)[0]!.go() }
  function ask(name: string, ...[a, b]: [{ signal: AbortSignal }, () => Promise<unknown>] | [() => Promise<unknown>]) {
    const [signal, act] = typeof a === 'function' ? [undefined, a] : [a.signal, b!]
    if (!signal) opening?.locks.push(name)
    return new Promise((over, no) => {
      const mine = { name, go: () => { locked.add(name); void act().then((its) => { free(name); over(its) }) } }
      signal?.addEventListener('abort', () => { const at = queued.indexOf(mine); if (at >= 0) { queued.splice(at, 1); no(new DOMException('', 'AbortError')) } })
      if (locked.has(name)) queued.push(mine); else mine.go()
    })
  }
  const locks = { query: async () => ({ held: [...locked].map((name) => ({ name })) }), request: ask }
  async function open(): Promise<Tab> {
    const its = { conns: [] as IDBDatabase[], txs: new Set<IDBTransaction>(), locks: [] as string[] }
    opening = its
    const [page, keeper] = [pageOf(openStore()), cartKeeper(() => {})]
    const left = await keeper.open(here)
    await page.sale.read(here)
    opening = null
    if ('is' in left) return fail('what was left cannot be read')
    for (const { bill } of left.sold) await keeper.drop(bill.id) // somebody saw it
    let goes!: () => void
    const isGone = new Promise<'gone'>((go) => { goes = () => go('gone') })
    return { ...page, ...its, isGone, goes, left, keeper, stops: [keepSending, keepSendingEvents, keepSendingShifts, keepSendingReturns, keepSendingCustomers].map((keep) => { const stop = keep({ opened: page.opened }); running.push(stop); return stop }) }
  }
  function close(tabs = kill?.tabs ?? []) {
    kill = null
    for (const { goes, txs, conns, stops, locks: names } of tabs) {
      goes()
      for (const tx of txs) try { tx.abort() } catch { /* It is kept. */ }
      for (const end of [...conns.map((db) => () => db.close()), ...stops, ...names.map((name) => () => free(name))]) end()
    }
  }
  const secure = (is: boolean) => { Object.defineProperty(navigator, 'locks', { value: is ? locks : undefined, configurable: true }) }
  vi.restoreAllMocks(); for (const stop of running.splice(0)) stop()
  for (const [name, its] of Object.entries({ ...fakes, structuredClone: clone, setImmediate: turn, fetch: serve, indexedDB: { open: openDb } })) vi.stubGlobal(name, its)
  vi.spyOn(console, 'warn').mockImplementation(() => {}) // Dexie says so when it cannot open a store again
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((to) => (to as Uint8Array).map(() => uuids.int(256)) as typeof to)
  vi.spyOn(Date, 'now').mockImplementation(() => start + tick + off)
  vi.spyOn(performance, 'now').mockImplementation(() => tick)
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const its = new AbortController(); fakes.setTimeout(() => its.abort(new DOMException('', 'TimeoutError')), ms); return its.signal })
  localStorage.clear(); secure(chance.is(0.5))
  return { chance, said, done, wrong, does, fail, got, kept, open, idle, pass, answer, oneTurn, secure, isThere, close, now: () => start + tick, held: (of = '') => held.filter(({ path }) => path.startsWith(of)).length,
    net: (is: Net) => { net = is; if (isThere()) dispatchEvent(new Event('online')) }, sets: (ms: number) => { off = ms }, arm: (tabs: Tab[], left: number) => { kill = { tabs, left } },
    next: () => ++event, isRight: () => { right = said.length } }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function play(seed: number, nth: number, events: number) {
  const w = world(seed, nth)
  const { chance, does, fail, got, said } = w
  const tabs = [await w.open(), await w.open()]
  let [model, isExact] = [begin(), false] // isExact: the lots here have to be right, and not only no more than there are
  let view: ShiftView
  const pressed: (Pressed | undefined)[] = [] // by tab: what was pressed last there, with what the screen showed then
  async function pull({ sale, clock, bills }: Tab) {
    const [queue, asked] = [await bills.queue(), (await sale.asking()) as Asked]
    if ('is' in queue) return fail('the queue cannot be read')
    const isThere = (id: string) => got.has(id) && !w.kept.has(id)
    const lots = ids.map((id) => ({ id, productId: id, expiresOn: '2099-12-31', sellable: stock - gone(model, id, isThere), quarantined: 0, toDestroy: 0 }))
    const is = await sale.take({ ...here, epoch: 'a', position: said.length, serverTime: w.now(), products, productCount: ids.length, lots, lotCount: ids.length, shop: file.bill.shop,
      settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: step, cutoffs: { mode: 'cut', times } } }, asked)
    if (is.is !== 'saved') return fail(`the data to sell with was not kept: ${JSON.stringify(is)}`)
    clock.hear(w.now())
    isExact = !queue.ready.some(({ id }) => isThere(id))
  }
  /** As the page does it. Gives what it says then. */
  async function press({ sale, bills, shifts, returns, unlocks, keeper }: Tab, { act: its, view: { mark, seen, expectedSatang = null, netSatang = null } }: Pressed): Promise<string> {
    const { id, staff: staffId, at } = its
    switch (its.do) {
      case 'sell': {
        const set = await sale.read(here)
        if (set.is !== 'ready') return set.is
        const around = { ...onDay(set, new Date(at + 7 * hour).toISOString().slice(0, 10)), at, person: { id: staffId, seesCost: false, ceiling: 0, sellerPinAt: at }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
        const cart = its.parts.reduce((all, [product, qty]) => addProduct(all, around, product, product, qty).cart, newCart(id, around))
        keeper.keep(here, { cart, names: new Map() })
        while (!keeper.isKept(cart) && !keeper.trouble()) await w.oneTurn()
        const is = await bills.sell({ set, code: 'A', around, checked: checkCart(cart, around), tendered: 10_000_000, others: its.transfer ? [{ method: 'transfer', channel: 'โอนสมมติ', amount: its.transfer, reference: null }] : [] })
        if (is.is === 'sold') { for (let n = 0; n < 20; n++) await w.oneTurn(); void keeper.drop(id) } // the page takes a moment to draw it, and only then somebody saw it
        return is.is === 'sold' ? `${is.isAgain ? 'again' : 'sold'} ${is.bill.no}` : 'because' in is ? is.because : is.is
      }
      case 'give': {
        const payments = its.amount ? [{ ...(its.isCash ? { method: 'cash' as const, channel: null } : { method: 'transfer' as const, channel: 'โอนสมมติ' }), amountSatang: its.amount }] : []
        const lines = its.back.flatMap((qty, i) => (qty ? [{ line: i + 1, lotId: null, qty, condition: 'unchecked' as const }] : []))
        const is = await returns.giveBack({ till: here, id, bill: its.bill, staffId, at, isOpen: () => true, asks: { reason, amountSatang: its.amount, isVoid: its.isVoid, lines, payments } })
        return is.is === 'returned' ? `${is.isAgain ? 'again' : 'returned'} ${is.amountSatang}` : is.because
      }
      case 'cut': { const is = await shifts.cut(at); return 'isCut' in is ? (is.isCut ? 'cut' : 'not yet') : is.because }
      case 'customer': { const is = await sale.customers.add(here, rights, { name: its.name, phone: '', by: staffId, at }); return is.is }
      case 'lock': return (await unlocks.noteLock()) ? 'kept' : 'not kept'
      case 'opened': return (await unlocks.noteOpened(staffId, () => true)) ? 'kept' : 'not kept'
      case 'unlock': { const is = await unlocks.unlock(staffId, pins.checks[0]!.pin); return is.is === 'open' ? 'kept' : is.is }
      default: {
        const what = its.do === 'open' ? { kind: its.do, amountSatang: its.amount } : its.do === 'count' ? { kind: its.do, amountSatang: its.amount } : its.do === 'settle' ? { kind: its.do, amountSatang: its.amount, isClosing: its.isClosing, removedSatang: its.removed, reason }
          : its.do === 'close' ? { kind: its.do, amountSatang: its.amount, reason, shownExpectedSatang: expectedSatang, shownCashSatang: netSatang } : { kind: its.do, amountSatang: its.amount, reason }
        const is = await shifts.add({ till: here, id, shiftId: its.do !== 'open' && seen.is === 'open' ? seen.shift.id : null, staffId, at, what, mark, seesExpected: true })
        return is.is !== 'added' ? is.because : its.do === 'count' ? `added ${is.expectedSatang}` : is.is
      }
    }
  }
  /** What the till shows of its shift, and the last place in its order. */
  async function look() {
    const its = await tabs[0]!.shifts.view(true)
    if ('is' in its) return fail(`the shift cannot be read: ${its.error}`)
    const [{ seen, netSatang, expectedSatang, cutSatang, moved, uncounted }, [last]] = [view = its, await tabs[0]!.opened.db.table<{ seq: number }>('numbers').toArray()]
    return JSON.stringify({
      place: last!.seq, open: seen.is === 'open' ? { at: seen.shift.openedAt, by: seen.shift.staffId, float: seen.shift.floatSatang } : seen.is === 'none' ? null : seen.is, net: netSatang, expected: seen.is === 'open' ? expectedSatang : null,
      moved: moved.map((m) => `${m.kind === 'cash_out' ? -m.amountSatang : m.amountSatang}`), uncounted: uncounted.map((u) => [u.openedAt, u.cutAt]), cut: cutSatang,
    } satisfies Record<keyof ReturnType<typeof shown>, unknown>)
  }
  const isHere = async (name: string) => { const is = await tabs[0]!.sale.customers.find(here, rights, name); return (is.is === 'searched' ? is.customers : is.is === 'no_list' ? (is.added ?? []) : []).some((c) => c.name === name) }
  /** What somebody does next at this tab. */
  function draw(n: number, event: number): Act {
    const [by, other] = [{ id: chance.id(), staff: tabs[n]!.staff ?? chance.one(staff), at: tabs[n]!.clock.now().at }, chance.int(1000)]
    if (tabs[n]!.staff === null) return { ...by, do: w.isThere() && chance.is(0.5) ? 'opened' : 'unlock' }
    const [{ open, waits: cuts }, seen] = [model, model.open && { uid: model.open.uid, n: model.open.n }]
    if (view.seen.is === 'open' && view.seen.shift.due && view.seen.shift.due.at <= by.at && chance.is(0.3)) return { ...by, do: 'cut' } // as a page that is open at that time
    if (other < 60) return { ...by, do: 'lock' }
    if (other < 110) return { ...by, do: 'customer', name: `ลูกค้าสมมติ ${String(event).padStart(5, '0')}${'กข'[n]}` }
    if (other < 330) {
      const back = [...model.sold].slice(-30).filter(([, { parts, back: its }]) => parts.some(([, qty], i) => qty > its[i]!))
      if (back.length && (!w.isThere() || chance.is(0.2))) {
        const [[bill, sold], isAll, isCash] = [chance.one(back), chance.is(0.4), chance.is(0.7)]
        const some = sold.parts.map(([, qty], i) => (isAll ? qty - sold.back[i]! : chance.int(qty - sold.back[i]! + 1)))
        if (some.some(Boolean)) return { ...by, do: 'give', bill, back: some, isVoid: isAll, isCash, amount: worthOf(sold, some, isCash).amount, isThere: w.isThere() }
      }
    } else if (other < 600) {
      const amount = chance.int(400) * 25
      if (!open || other > 590) return { ...by, do: 'open', amount: chance.is(0.3) ? null : amount }
      if (other < 430) return { ...by, do: chance.one(['cash_in', 'cash_out'] as const), amount: amount + 25, seen }
      const counted = chance.is(0.5) ? Math.max(0, view.expectedSatang ?? view.cutSatang ?? amount) : amount
      if (cuts.length) return { ...by, do: 'settle', amount: counted, removed: chance.int(2) * Math.floor(counted / 2), isClosing: chance.is(0.4), seen }
      return { ...by, do: chance.is(0.5) ? 'count' : 'close', amount: counted, seen }
    }
    const parts = ids.slice(chance.int(ids.length)).slice(0, 1 + chance.int(3)).map((id): Part => [id, 1 + chance.int(4)])
    return { ...by, do: 'sell', parts, transfer: chance.is(0.3) ? chance.int(parts.reduce((sum, [id, qty]) => sum + prices[id]! * qty, 1)) : 0, isKept: chance.is(0.03) }
  }

  /** One thing, or two at the same moment in both tabs. A tab may be closed meanwhile, or just after. */
  async function act(event: number) {
    const who = chance.is(0.25) && tabs.every((t) => t.staff !== null) ? [0, 1] : [chance.int(2)]
    const all = who.map((n): Pressed => {
      const [last, { staff: by, clock }] = [pressed[n], tabs[n]!]
      return last && by && chance.is(0.15) ? { ...last, act: { ...last.act, ...(last.act.do === 'give' && { isThere: w.isThere() }), staff: by, at: clock.now().at } as Act } : { act: draw(n, event), view }
    })
    const [closed, left] = [chance.is(0.15) ? chance.one([[who[0]!], [who[0]!], [0, 1]]) : [], chance.int(90)]
    said.push(`${event} ${new Date(w.now()).toISOString()} ${all.map(({ act: its }, i) => `tab ${who[i]}: ${JSON.stringify({ ...its, at: undefined })}`).join(' and ')}${closed.length ? ` · closed after ${left} turns: ${closed.join(' ')}` : ''}`)
    for (const { act: its } of all) if (its.do === 'sell' && its.isKept) w.kept.add(its.id)
    if (closed.length) w.arm(closed.map((n) => tabs[n]!), left)
    const told = await Promise.all(all.map((its, i) => Promise.race([press(tabs[who[i]!]!, its), tabs[who[i]!]!.isGone])))
    await w.idle(); w.close()
    if (all.length > 1) does('two at once')
    if (closed.length > 1) { does('both closed'); w.secure(chance.is(0.5)) }
    for (const n of closed) { tabs[n] = await w.open(); await w.idle() }
    // What may be so: one before the other, and without what a tab was closed in. Which it is the till shows.
    const orders = all.length > 1 ? [[0, 1], [1, 0], [0], [1], []] : [[0], []]
    const ways = orders.filter((some) => told.every((its, i) => its === 'gone' || some.includes(i))).map((some) => { const m = copy(model); return { m, may: new Map(some.map((i) => [i, apply(m, all[i]!.act, event)])) } })
    const fits = ways.filter(({ may }) => [...may].every(([i, its]) => told[i] === 'gone' || told[i] === its))
    if (!fits.length) fail(`random/S20 the till says ${JSON.stringify(told)}, and not ${ways.map(({ may }) => JSON.stringify([...may.values()])).join(' or ')}`)
    const names = (await Promise.all(all.map(async ({ act: a }) => a.do === 'customer' && (await isHere(a.name)) && a.name))).filter(Boolean)
    const now = await look()
    const found = fits.find(({ m }) => JSON.stringify(shown(m)) === now && all.every(({ act: a }) => a.do !== 'customer' || m.customers.has(a.name) === names.includes(a.name)))
    if (!found) return fail(`random/S20 the till said ${JSON.stringify(told)} and shows ${now}, and not ${fits.map(({ m }) => JSON.stringify(shown(m))).join(' or ')}`)
    const [before, grew] = [model, found.m.log.length > model.log.length]
    model = found.m
    // Whoever opens the page again has to hear of each bill whether it was sold.
    const [sold, open] = [closed.flatMap((n) => tabs[n]!.left.sold.map(({ bill }) => bill.id)), closed.flatMap((n) => tabs[n]!.left.open?.row.id ?? [])]
    if (!sold.every((id) => model.sold.has(id)) || open.some((id) => model.sold.has(id)) || all.some(({ act: a }, i) => told[i] === 'gone' && a.do === 'sell' && !before.sold.has(a.id) && model.sold.has(a.id) !== sold.includes(a.id))) fail(`random/S22 the screen says that ${sold} were sold and ${open} were not`)
    for (const [i, { act: a }] of all.entries()) {
      const its = found.may.get(i) ?? ''
      if (/^(sold|returned|added|cut|saved|kept)/.test(its)) does(a.do === 'give' && a.isVoid ? 'void' : a.do)
      if (its.startsWith('again')) does('pressed again')
      if (told[i] === 'gone') does(a.do === 'sell' && sold.includes(a.id) ? 'closed before the sale was seen' : `closed ${grew ? 'after' : 'before'} it was kept`)
      if (!closed.includes(who[i]!) && (a.do === 'lock' || a.do === 'unlock' || a.do === 'opened')) tabs[who[i]!]!.staff = a.do === 'lock' ? null : a.staff
      if ('amount' in a || a.do === 'sell') pressed[who[i]!] = all[i]
    }
    // What was not sold is open again in one page only, and the other one has nothing to press again. The screen says: sell in one tab.
    for (const n of closed) if (pressed[n]?.act.do === 'sell' && !model.sold.has(pressed[n].act.id) && tabs[n]!.left.open?.row.id !== pressed[n].act.id) pressed[n] = undefined
  }
  const placed = (isIt: RegExp) => model.log.filter(({ what }) => isIt.test(what)).length
  const came = (...these: Got['kind'][]) => [...got.values()].filter(({ kind }) => these.includes(kind)).length
  async function readAll() {
    const [queue, screen, names, set] = await Promise.all([tabs[0]!.bills.queue(), tabs[0]!.unlocks.unsent(), tabs[0]!.customers.unsent(), tabs[0]!.sale.read(here)])
    return 'is' in queue || 'is' in screen || names === null || set.is !== 'ready' ? fail('the till cannot be read') : { queue, screen, names, set }
  }
  const left = async () => { const { queue, screen, names } = await readAll(); return [queue.ready.length, view.unsent, screen.waiting, names] }
  /** Whatever happened: what the server does not have waits here, and it has nothing that nobody sold. */
  async function check() {
    const { queue, screen, names, set } = await readAll()
    const lost = [...model.sold.keys()].filter((id) => !got.has(id) && !queue.ready.some((bill) => bill.id === id))
    if (lost.length) fail(`random/S21 neither the server nor the queue has the bills ${lost}`)
    const less = [[view.unsent, placed(/^(?!bill|lock|unlock|opened)/) - came('shift', 'return')], [screen.waiting, placed(/^(lock|unlock|opened)/) - came('screen')], [names, model.customers.size - came('customer')]] as const
    if (less.some(([waits, missing]) => waits < missing)) fail(`random/S21 what waits here is less than what the server does not have: ${JSON.stringify(less)}`)
    for (const [id, { kind }] of got) if (kind === 'bill' && !model.sold.has(id)) fail(`random/S22 the server has the bill ${id}, which was not sold`)
    for (const { id, sellable } of set.lots) { const is = stock - gone(model, id); if (sellable > is || (isExact && sellable !== is)) fail(`random/S23 ${sellable} of product ${id} are left, and not ${is}`) }
    if (w.wrong.length) fail(`random/S21 ${w.wrong.join('\n')}`)
  }
  /** What came to the server, in the order of this till, as the model puts it. */
  function order() {
    let shift: string | null = null
    return [...got.values()].filter(({ kind }) => kind !== 'customer').map(({ kind, text, seq }) => { const its = JSON.parse(text) as Record<string, string | number | null>; return { kind, its, seq: seq ?? Number(its.seq) } }).toSorted((a, b) => a.seq - b.seq).map(({ kind, its, seq }, i) => {
      if (seq !== i + 1) fail(`random/S24 the server has place ${seq} of this till, and not ${i + 1}`)
      if (kind === 'bill') return `bill ${its.no} ${its.total} ${its.seller}`
      if (kind === 'return') return `return ${its.eventId} ${its.amountSatang} ${its.staffId}`
      if (kind === 'screen') return `${its.kind} ${its.staffId ?? null}`
      if (its.kind !== 'open' && its.shiftId !== shift) fail(`random/S24 ${its.kind} in place ${seq} is of another shift`)
      shift = its.kind === 'cut' ? its.nextShiftId as string : its.kind === 'close' || its.isClosing ? null : its.shiftId as string
      return its.kind === 'cut' ? 'cut' : `${its.kind} ${its.amountSatang} ${its.staffId}`
    })
  }
  /** The net is back for good. In the end everything is there, once and in its order. */
  async function finish() {
    said.push('the net is back, and all goes'); w.net('on'); await w.answer()
    for (let n = 0; n < 300; n++) { await w.pass(minute); await look(); if ((await left()).every((each) => !each)) break }
    if ((await left()).some(Boolean)) fail(`random/S24 after five hours some still wait: ${await left()}`)
    await pull(tabs[0]!); await check()
    if (!isExact) fail('random/S24 the till does not know of all bills that the server has them')
    const [{ queue }, odd] = [await readAll(), [...model.sold].flatMap(([id, { no }]) => (w.kept.has(id) ? [`${no} kept`] : []))]
    if (queue.stuck.map(({ no, why }) => `${no} ${why}`).toSorted().join() !== odd.join()) fail(`random/S21 the till tells of ${JSON.stringify(queue.stuck)}, and people have to look at ${odd}`)
    // Two things of one moment may be there in either order.
    const [is, want] = [order(), model.log.map(({ what }) => what)]
    if (is.length !== want.length) fail(`random/S24 the server has ${is.length} things of this till, and not ${want.length}`)
    for (const [i, { event }] of model.log.entries()) {
      const [a, b] = [is, want].map((each) => each.filter((_, j) => model.log[j]!.event === event).toSorted().join(' · '))
      if (a !== b) fail(`random/S24 the server has ${a} about place ${i + 1}, and not ${b}`)
    }
    const added = [...got.values()].flatMap(({ kind, text }) => { const { name, staffId } = JSON.parse(text) as { name: string; staffId: number }; return kind === 'customer' ? [`${name} ${staffId}`] : [] })
    if (added.toSorted().join() !== [...model.customers].map(([name, by]) => `${name} ${by}`).toSorted().join()) fail(`random/S24 the server has the customers ${added}`)
  }
  // The first set, the series of the numbers and who may unlock it come while there is a server.
  await pull(tabs[0]!)
  const [{ series, unlocks }, { salt, value }] = [tabs[0]!, pins.checks[0]!]
  expect(await series.take({ shopId: 1, deviceId: 7, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' })
  const people = staff.map((id) => ({ id, name: `คนสมมติ ${id}`, roles: [{ role: 'assistant', validUntil: null }], rights: rights.map((right) => ({ right, validUntil: null })), idleSeconds: 120, pinCheck: { salt, value }, salesScope: 'all' }))
  expect(await unlocks.take({ deviceId: 7, issuedAt: new Date(w.now()).toISOString(), expiresAt: new Date(w.now() + 300 * hour).toISOString(), key: pins.key, people }, (await unlocks.asking()) as Parameters<Tab['unlocks']['take']>[1])).toBe('kept')
  await look()
  for (let n = 0; n < events; n++) {
    const event = w.next()
    await w.pass(chance.one([second, 5 * second, 20 * second, minute, 3 * minute, chance.int(16) * minute]))
    const what = chance.int(100)
    if (what < 14) { const to = chance.one(nets); said.push(`${event} the net is ${to}`); does(to); w.net(to) }
    else if (what < 18) { const ms = (chance.int(9) - 4) * minute; said.push(`${event} the clock is off by ${ms}`); does('clock'); w.sets(ms) }
    else if (what < 24 && w.isThere()) { said.push(`${event} pull`); does('pull'); await pull(chance.one(tabs)) }
    else if (w.held() && what < (w.held('/api/bills') > 1 ? 80 : 32)) {
      // The first answer comes, then the data that knows of it, and then the answer that the other tab waited for.
      said.push(`${event} ${w.held()} answers come late`)
      w.net('on'); await w.answer(1); await pull(tabs[0]!)
      if (isExact && w.held('/api/bills')) does('late answer')
      await w.answer(); await check()
    } else await act(event)
    await w.idle()
    const now = await look()
    if (JSON.stringify(shown(model)) !== now) fail(`random/S20 the till shows ${now}, and not ${JSON.stringify(shown(model))}`)
    if (n % 4 === 3) { await check(); w.isRight() }
  }
  await finish(); return w
}

/** Several tills, one after the other, as what is read each time grows with what was sold. Each is played once. */
const [tills, played] = [[1, 2, 3, 4, 5], new Map<number, ReturnType<typeof play>>()]
const till = (nth: number) => played.get(nth) ?? played.set(nth, play(Number(env.PF_TEST_RANDOM ?? 52), nth, 220)).get(nth)!
test.each(tills)('random/S20 random/S21 random/S22 random/S23 random/S24 whatever happens to till %i with two tabs, nothing is lost, there twice or said wrongly', async (nth) => { await till(nth) })
test('random/S25 all kinds of events happened, and the same seed gives the same again', async () => {
  const done: string[] = []
  for (const nth of tills) done.push(...(await till(nth)).done)
  expect(kinds.filter((kind) => !done.includes(kind))).toEqual([])
  const [one, two] = [await play(7, 1, 60), await play(7, 1, 60)].map(({ said, got }) => [said, [...got.keys()]])
  expect(two).toEqual(one)
})
