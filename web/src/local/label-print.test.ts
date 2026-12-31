// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/printed-labels.json'
import { settled, until } from '@/ui/testing'
import type { KeptBill } from './bill'
import { longest, rest } from './bill-send'
import { billStore } from './bill-store'
import { addProduct, newCart, removeLine, setNames, type Cart } from './cart'
import { checkCart } from './cart-check'
import { thaiTime } from './clock'
import { keepSendingLabels, sendLast } from './event-send'
import { mostPrints, printStore, spotsIn, spotsOf, withPrints, type Print } from './label-print'
import { openBills, type OpenBills } from './open-bill'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore } from './store'

// Every name, text and number is made up. Goods 1 and 2 are no drugs: what is a drug is for the page to say.
const [noon, hour] = [Date.parse('2026-12-01T10:15:00+07:00'), 3_600_000]
const here = { shopId: 1, deviceId: 7 }
const product = (id: number) => ({ id, fingerprint: 'made-up', tradeName: `ของสมมติ ${id}`, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1000, isTotal: false, isCancelled: false, startsAt: 0 }] }] })
const shop = (JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/cases/sent-bill.json'), 'utf8')) as { bill: { shop: object } }).bill.shop
const lot = (id: number) => ({ id, productId: id, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 })
const setOf = (more = {}) => ({ ...here, epoch: 'a', position: 5, serverTime: noon, installation: 'one', deviceAddedAt: 50, products: [product(1), product(2)], productCount: 2, lotCount: 2, shop, lots: [lot(1), lot(2)], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null }, ...more })
const word = { kind: 'warn' as const, title: 'คำสมมติ', text: '' }
const allWords = { unsold: word, unsure: word, waited: word, partly: () => word }

type Sent = typeof file.print
/** What the server has, by printId, and each text that ever came for one. */
let [server, came]: [Map<string, Sent>, Map<string, Set<string>>] = [new Map(), new Map()]
let bodies: { clock: string; prints: string[] }[] = []
/** null: no answer comes. lost: the server has it, and its answer does not come. */
let says: (its: Sent) => string | null | 'lost'
const [stops, open]: [(() => void)[], (() => void)[]] = [[], []]
const start = () => stops.push(keepSendingLabels())
const stopAll = () => { for (const stop of stops.splice(0)) stop() }
beforeEach(() => {
  localStorage.clear()
  ;[server, came, bodies, says] = [new Map(), new Map(), [], () => 'ok']
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
    if (url !== '/api/label-prints') return new Response('{}', { status: 503 })
    const sent = JSON.parse(body) as (typeof bodies)[number]
    bodies.push(sent)
    const results = sent.prints.map((text) => {
      const its = JSON.parse(text) as Sent
      came.set(its.printId, (came.get(its.printId) ?? new Set()).add(text))
      const is = says(its)
      if (is === 'ok' || is === 'lost') server.set(its.printId, its)
      return is
    })
    if (results.some((is) => is === null || is === 'lost')) throw new TypeError('net')
    return new Response(JSON.stringify({ results }))
  })
  vi.useFakeTimers({ now: noon, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { stopAll(); for (const close of open.splice(0)) close(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settled() }

async function ready() {
  const opened = openStore()
  open.push(() => opened.db.close())
  const [sale, store, series, prints] = [saleStore(opened), billStore(opened), seriesStore(opened), printStore(opened)]
  const pull = async (more = {}) => expect(await sale.take(setOf(more), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  await pull()
  const me = { shopId: 1, code: 'A' }
  expect(await series.take({ ...here, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' })
  const kept = await sale.read(here)
  if (kept.is !== 'ready') throw new Error(kept.is)
  const around = () => ({ ...onDay(kept, '2026-12-01'), at: Date.now(), person: { id: 3, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false })
  const rows = () => opened.db.table<{ id: string; bill: string; text?: string; print?: object; isSent?: true; why?: string }>('printed').toArray()
  const cartOf = (id: string, ...ids: number[]) => ids.reduce((cart, one) => addProduct(cart, around(), one, one).cart, newCart(id, around()))
  /** As the page to pay on does it. */
  const sell = async (cart: Cart, bills?: OpenBills) => {
    let bill: KeptBill | undefined
    const act = async () => {
      const is = await store.sell({ set: kept, code: 'A', around: around(), checked: checkCart(cart, around()), tendered: 100_000, others: [] })
      if (is.is !== 'sold') throw new Error(JSON.stringify(is))
      bill = is.bill
      bills?.tellSold(bill, 'sold')
      return 'sold' as const
    }
    await (bills ? bills.pay(cart.id, act) : act())
    bills?.see()
    return bill!
  }
  const mark = (id: string, state: 'waiting' | 'sent' | 'settled' | 'stuck' = 'sent', more = {}) => store.mark(here, id, state, noon, more)
  /** name: who takes it. */
  const printed = async (bill: string, spots: Print['labels'][number]['spot'][], isBeforeSale: boolean, name: string | null = 'ผู้รับสมมติ', which = spots.map((_, i) => i)) => {
    const { shopName, shopAddress, shopPhone, day, pharmacist } = file.print
    const is = await prints.keep(kept, { bill, at: Date.now(), isBeforeSale, sheet: { staffId: 3, epoch: 'a', setAt: new Date(noon).toISOString(), shopName, shopAddress, shopPhone, day, pharmacist, person: name === null ? null : { name, years: 5, months: 6 } },
      labels: which.map((i) => { const { copies: _, isReprint: __, line: ___, ...its } = file.print.labels[i % 2]!; return { ...its, line: isBeforeSale ? null : i + 1, spot: spots[i]! } }) as Print['labels'] })
    if (!Array.isArray(is)) throw new Error(JSON.stringify(is))
    return is
  }
  const ofCart = (cart: Cart, name?: string | null, which?: number[]) => printed(cart.id, spotsIn(cart.lines.map((l) => ({ product: l.productId, unit: l.unitId }))), true, name, which)
  const ofBill = (bill: KeptBill, name?: string | null, which?: number[]) => printed(bill.id, spotsOf(bill.content.lines), false, name, which)
  return { opened, prints, rows, cartOf, sell, mark, printed, ofCart, ofBill, pull, kept, around, sale, store }
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const seen = async (n: number) => { await until(() => expect(server.size).toBe(n)); await settled(); expect(server.size).toBe(n) }

test('LBL-04/S23 LBL-04/S14 it is sent in the form of the file that the server reads too, and one more of the same line says so', async () => {
  const page = await ready()
  const bill = await page.sell(page.cartOf(uuid(1), 1, 2))
  await page.ofBill(bill)
  await page.ofBill(bill, null, [1])
  await page.mark(bill.id)
  start()
  await seen(2)
  const [first, again] = [...server.values()].toSorted((a, b) => b.labels.length - a.labels.length)
  const { print } = file
  expect(first).toEqual({ ...print, printId: first!.printId, billEventId: bill.id, at: thaiTime(noon), staffId: 3, epoch: 'a', setAt: new Date(noon).toISOString(), person: { ...print.person, name: 'ผู้รับสมมติ' }, labels: print.labels.map((its) => ({ ...its, copies: 1, isReprint: false })) })
  expect([Object.keys(first!), first!.labels.map((l) => Object.keys(l))]).toEqual([Object.keys(print), print.labels.map((l) => Object.keys(l))])
  expect(again).toMatchObject({ person: null, labels: [{ line: 2, isReprint: true }] })
  expect(bodies[0]!.clock).toBe(thaiTime(noon))
})

test('LBL-04/S23 more than 30 at once go as more than one, and no more in a request than the server takes', async () => {
  const page = await ready()
  const bill = await page.sell(page.cartOf(uuid(1), 1))
  const [spot] = spotsOf(bill.content.lines)
  expect(await page.ofBill(bill, null, Array.from({ length: 31 }, () => 0))).toHaveLength(2)
  for (let i = 0; i < mostPrints; i++) await page.ofBill(bill)
  expect(spot).toEqual({ product: 1, unit: 1, nth: 0, of: 1 })
  await page.mark(bill.id)
  start()
  await seen(mostPrints + 2)
  expect(bodies.map(({ prints }) => prints.length)).toEqual([mostPrints, 2])
  expect([...server.values()].map(({ labels }) => labels.length).toSorted((a, b) => b - a).slice(0, 2)).toEqual([30, 1])
})

test('LBL-04/S25 LBL-04/S30 only once the server has the bill, once more with the same text after an answer that was lost, and not often when it says no bill', async () => {
  const page = await ready()
  const bill = await page.sell(page.cartOf(uuid(1), 1))
  await page.ofBill(bill)
  start()
  for (const [state, more] of [['waiting', {}], ['stuck', { why: 'not_kept' }]] as const) { await page.mark(bill.id, state, more); await settled() }
  expect(bodies).toHaveLength(0)
  says = () => 'lost'
  await page.mark(bill.id, 'stuck', { why: 'kept' })
  await until(() => expect(bodies).toHaveLength(1))
  says = () => 'no_bill'
  await pass(longest)
  expect(bodies).toHaveLength(2)
  await pass(rest - 1)
  expect(bodies).toHaveLength(2)
  says = () => 'ok'
  await pass(1)
  await until(async () => expect(await page.rows()).toMatchObject([{ isSent: true }]))
  expect([bodies.length, [...came.values()].map((texts) => texts.size)]).toEqual([3, [1]])
})

test('LBL-04/S29 once the server has it nothing of it but which line was printed is here, and before this browser leaves it goes', async () => {
  const page = await ready()
  const bill = await page.sell(page.cartOf(uuid(1), 1))
  await page.ofBill(bill)
  await page.mark(bill.id)
  await sendLast()
  expect(server.size).toBe(1)
  expect(JSON.stringify(await page.rows())).not.toMatch(/ผู้รับสมมติ|years|ยาสมมติ|ขนาด/)
  await page.ofBill(bill)
  start()
  await seen(2)
  expect([...server.values()].map(({ labels }) => labels[0]!.isReprint)).toEqual([false, true])
  // What is left goes with the bill.
  await page.prints.sweep()
  expect(await page.rows()).toHaveLength(2)
  await page.opened.db.table('bills').clear()
  await page.prints.sweep()
  expect(await page.rows()).toEqual([])
})

test('LBL-04/S28 LBL-04/S29 what the server never takes stays and is told with the number of the bill alone, goes no more, and loses the name after a day', async () => {
  const page = await ready()
  const [one, two] = [await page.sell(page.cartOf(uuid(1), 1)), await page.sell(page.cartOf(uuid(2), 1))]
  await page.ofBill(one)
  await page.ofBill(two)
  for (const { id } of [one, two]) await page.mark(id)
  says = ({ billEventId }) => (billEventId === one.id ? 'refused' : 'other')
  start()
  await until(async () => expect((await page.prints.refused() as string[]).toSorted()).toEqual([one.no, two.no]))
  await pass(24 * hour)
  await page.prints.sweep()
  expect([bodies.length, JSON.stringify(await page.rows()).split('ผู้รับสมมติ').length > 2]).toEqual([1, true])
  await pass(1)
  await page.prints.sweep()
  expect(JSON.stringify(await page.rows())).not.toMatch(/ผู้รับสมมติ|years/)
  expect((await page.rows()).map(({ why, print }) => [why, JSON.stringify(print).includes('ยาสมมติ ก')]).toSorted()).toEqual([['other', true], ['refused', true]])
  await page.prints.see()
  expect([await page.prints.refused(), (await page.rows()).length]).toEqual([[], 2])
})

test('LBL-04/S26 of a cart it waits for the sale and says which line it became, when that is sure', async () => {
  const page = await ready()
  start()
  const cart = page.cartOf(uuid(1), 1, 2)
  await page.ofCart(cart)
  await settled()
  const without = removeLine(cart, page.around(), cart.lines[0]!.key).cart
  const bill = await page.sell(without)
  await settled()
  expect(bodies).toHaveLength(0)
  await page.mark(bill.id)
  await seen(1)
  expect([...server.values()][0]).toMatchObject({ isBeforeSale: true, billEventId: bill.id, labels: [{ line: null, drug: 'ยาสมมติ ก' }, { line: 1, drug: 'ยาสมมติ ข' }] })
})

test('LBL-04/S25 LBL-04/S26 of a cart that was sold it stays also when that cart goes or the bill is not here any more, and names no line when two were the same', async () => {
  const page = await ready()
  const bill = await page.sell(page.cartOf(uuid(1), 1))
  const [spot] = spotsOf(bill.content.lines)
  await page.printed(bill.id, [spot!], true)
  await page.printed(bill.id, [{ ...spot!, of: 2 }], true)
  await page.prints.drop(bill.id)
  expect(await page.rows()).toHaveLength(2)
  says = () => null
  await page.mark(bill.id)
  start()
  await until(() => expect(came.size).toBe(2))
  await page.opened.db.table('bills').clear()
  says = () => 'ok'
  await pass(longest)
  await seen(2)
  expect([[...server.values()].map(({ labels }) => labels[0]!.line).toSorted(), [...came.values()].map((texts) => texts.size)]).toEqual([[1, null], [1, 1]])
})

test('LBL-04/S26 LBL-04/S29 what is not sold is never sent, and is gone with its cart, after a day, or with the device', async () => {
  const page = await ready()
  const bills = openBills()
  await bills.bringBack(page.kept, allWords)
  start()
  const gone = (n = 0) => until(async () => expect(await page.rows()).toHaveLength(n))
  const show = (cart: Cart) => { bills.keep(page.kept, { cart, names: new Map() }); return cart }
  const cart = show(page.cartOf(uuid(1), 1))
  await page.ofCart(cart)
  show({ ...cart, lines: [] })
  await gone()
  const aside = show(page.cartOf(uuid(2), 1))
  await page.ofCart(aside)
  expect(await bills.move({ cart: aside, names: new Map() }, null, 3, noon, page.kept.products, uuid(3))).toBeNull()
  show(page.cartOf(uuid(3)))
  await settled()
  await gone(1)
  expect(await bills.discard(aside.id)).toBeNull()
  await gone()
  await page.ofCart(page.cartOf(uuid(4), 1))
  await pass(24 * hour)
  await page.prints.sweep()
  await gone(1)
  await pass(1)
  await page.prints.sweep()
  await gone()
  // Sold ones too, once this browser is not that device any more.
  await page.ofBill(await page.sell(page.cartOf(uuid(5), 1)))
  await page.sale.belongTo(null)
  await gone()
  expect([bodies.length, await withPrints((prints) => prints.refused())]).toEqual([0, []])
})

test('LBL-04/S27 what was printed for the one before does not go with the bill of the next one, also when nothing was typed in the labels', async () => {
  const page = await ready()
  const bills = openBills()
  await bills.bringBack(page.kept, allWords)
  start()
  const keep = (cart: Cart) => { bills.keep(page.kept, { cart, names: new Map() }); return cart }
  const named = (cart: Cart, receiver: string | null) => setNames(cart, page.around(), { receiver, buyer: null, isForAnother: cart.isForAnother }).cart
  const names = async () => { await settled(); return (await page.rows()).map(({ print }) => (print as Print | undefined)?.sheet.person?.name) }
  let cart = keep(page.cartOf(uuid(1), 1))
  await page.ofCart(cart, 'ก สมมติ')
  await page.ofCart(cart, 'ข สมมติ')
  // Nobody was named before: only what says somebody else goes.
  cart = keep(named(cart, 'ก สมมติ'))
  expect(await names()).toEqual(['ก สมมติ'])
  const person = bills.person()
  await page.ofCart(cart, null)
  cart = keep(named(cart, 'ค สมมติ'))
  expect(await names()).toEqual([])
  expect(bills.person()).not.toBe(person)
  await page.ofCart(cart, 'ค สมมติ')
  bills.dropDraft()
  expect(await names()).toEqual([])
  // What was answered is too old: whoever changes the bill then is with somebody else.
  cart = keep({ ...cart, answers: { ...cart.answers, age: { is: 'yes', years: 5, months: null } } as Cart['answers'], changedAt: Date.now() })
  await page.ofCart(cart, 'ค สมมติ')
  expect(await names()).toEqual(['ค สมมติ'])
  await pass(25 * hour)
  cart = keep(addProduct(cart, page.around(), 2, 2).cart)
  expect(await names()).toEqual([])
  await page.ofCart(cart, 'ง สมมติ')
  const bill = await page.sell(cart, bills)
  await page.mark(bill.id)
  await seen(1)
  expect([...server.values()][0]!.person.name).toBe('ง สมมติ')
})

test('LBL-04/S30 a label that does not get through, or cannot be read, keeps no bill and no shift from being sold or sent', async () => {
  const page = await ready()
  says = () => null
  start()
  const bill = await page.sell(page.cartOf(uuid(1), 1))
  await page.ofBill(bill)
  await page.mark(bill.id)
  await until(() => expect(bodies.length).toBeGreaterThan(0))
  await page.opened.db.table('printed').put({ id: 'broken' })
  const next = await page.sell(page.cartOf(uuid(2), 1))
  expect(await page.store.queue()).toMatchObject({ ready: [{ id: next.id }], needsPeople: false, because: null })
  expect(await page.sale.read(here)).toMatchObject({ is: 'ready' })
})

test('LBL-04/S31 what was written for goods that are sold as others by now is not used, and told at those', async () => {
  const page = await ready()
  const bills = openBills()
  await bills.bringBack(page.kept, allWords)
  const cart = page.cartOf(uuid(1), 1)
  const [line] = cart.lines
  bills.keep(page.kept, { cart, names: new Map() })
  bills.keepDraft(cart.id, { picks: {}, edits: { [`${line!.key} `]: { dose: 'ขนาดสมมติ' } }, wroteFor: {} })
  bills.keep(page.kept, { cart: { ...cart, lines: [{ ...line!, productId: 2, unitId: 2, was: 1 }] }, names: new Map() })
  expect(bills.draftOf(cart.id)).toMatchObject({ edits: {}, unsure: [2] })
})

test('LBL-04/S25 LBL-04/S26 LBL-04/S27 in any order of it all each label of a bill that was sold comes once, and no other', async () => {
  const all = { sent: 0, gone: 0 }
  for (let seed = 1; seed <= 3; seed++) {
    stopAll()
    vi.stubGlobal('indexedDB', new IDBFactory())
    ;[server, came] = [new Map(), new Map()]
    let [random, n] = [seed, 0]
    const oneOf = (most: number) => (random = (random * 48_271) % 2_147_483_647) % most // the same ones every time
    const page = await ready()
    /** How the net is now. Any answer may be lost, or say that the server cannot. */
    says = () => (['ok', 'lost', null, 'failed', 'no_bill'] as const)[oneOf(5)]!
    const story: string[] = []
    const [should, never, sold] = [new Set<string>(), new Set<string>(), [] as KeptBill[]]
    let bills = openBills()
    await bills.bringBack(page.kept, allWords)
    let cart = page.cartOf(uuid(seed * 1000 + n++))
    /** Of each cart that is not over: what was printed of it. */
    const waits = new Map<string, { cart: Cart; prints: string[] }>()
    let mine: string[] = []
    const show = (next: Cart) => { cart = next; bills.keep(page.kept, { cart, names: new Map([[1, 'ของสมมติ 1'], [2, 'ของสมมติ 2']]) }) }
    const next = () => { mine = []; show(page.cartOf(uuid(seed * 1000 + n++))) }
    const lose = () => { for (const id of mine) never.add(id); mine = [] }
    start()
    start() // another tab, and without HTTPS both send
    for (let step = 0; step < 40; step++) {
      const what = !cart.lines.length && oneOf(3) ? 'add' : ['add', 'print', 'print', 'print', 'sell', 'sell', 'print sold', 'send', 'clear', 'aside', 'back', 'discard', 'load', 'other person', 'time'][oneOf(15)]!
      story.push(what)
      const [aside] = [...waits.keys()]
      if (what === 'add') { const id = 1 + oneOf(2); show(addProduct(cart, page.around(), id, id).cart) }
      if (what === 'print' && cart.lines.length) mine.push(...await page.ofCart(cart, null))
      if (what === 'sell' && cart.lines.length) { sold.push(await page.sell(cart, bills)); for (const id of mine) should.add(id); next() }
      if (what === 'print sold' && sold.length) for (const id of await page.ofBill(sold[oneOf(sold.length)]!)) should.add(id)
      if (what === 'send' && sold.length) { const { id } = sold[oneOf(sold.length)]!; await (oneOf(3) ? page.mark(id) : page.mark(id, 'stuck', { why: 'kept' })) }
      if (what === 'clear') { lose(); show({ ...cart, lines: [] }) }
      if (what === 'aside' && cart.lines.length) { waits.set(cart.id, { cart, prints: mine }); expect(await bills.move({ cart, names: new Map([[1, 'ของสมมติ 1']]) }, null, 3, noon, page.kept.products, uuid(seed * 1000 + n))).toBeNull(); next() }
      if (what === 'back' && aside && !cart.lines.length) {
        expect(await bills.move({ cart, names: new Map() }, aside, 3, noon, page.kept.products, cart.id)).toBeNull()
        const its = bills.of(page.kept)
        if (!its || 'wrong' in its) throw new Error('not back')
        ;[cart, mine] = [its.cart, waits.get(aside)!.prints]
        waits.delete(aside)
      }
      if (what === 'discard' && aside) { expect(await bills.discard(aside)).toBeNull(); for (const id of waits.get(aside)!.prints) never.add(id); waits.delete(aside) }
      if (what === 'load') {
        await settled()
        stopAll()
        bills = openBills()
        await bills.bringBack(page.kept, allWords)
        const its = bills.of(page.kept)
        // Without HTTPS nobody can tell which page is still open, so the last cart comes to this one.
        if (cart.lines.length) { if (!its || 'wrong' in its) throw new Error('not back'); cart = its.cart }
        start()
        start()
      }
      if (what === 'other person') { lose(); bills.dropDraft() }
      if (what === 'time') await pass(oneOf(2) ? longest : rest)
      await settled()
    }
    lose()
    show({ ...cart, lines: [] })
    for (const { prints } of waits.values()) for (const id of prints) never.add(id)
    says = () => 'ok'
    for (const { id } of sold) await page.mark(id)
    await pass(longest)
    await pass(rest)
    const at = `${seed}: ${story.join(', ')}`
    expect([...server.keys()].toSorted(), at).toEqual([...should].toSorted())
    expect([...never].filter((id) => came.has(id)), at).toEqual([])
    expect([...came.values()].every((texts) => texts.size === 1), at).toBe(true)
    all.sent += should.size
    all.gone += never.size
    await pass(25 * hour)
    await page.prints.sweep()
    expect((await page.rows()).filter((r) => !r.isSent), at).toEqual([])
  }
  expect(Math.min(all.sent, all.gone)).toBeGreaterThan(5)
}, 60_000)
