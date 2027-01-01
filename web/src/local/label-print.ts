import type { Dexie } from 'dexie'
import { getSendLabelPrintsUrl } from '@/api/sale'
import { isBill, isOf, type KeptBill } from './bill'
import { isOnServer } from './bill-store'
import { thaiTime } from './clock'
import type { Events, One } from './event-give'
import type { DrugLabel, LabelLineField } from './label-words'
import { newKey } from './new-key'
import { numbersIn } from './new-product'
import { isSameHere, type Here } from './origin'
import { isSame, type Till } from './sale-data'
import { isAnswered, seriesTables } from './series-store'
import type { HereNow } from './shift'
import { hereNow } from './shift-store'
import { isFailed, openStore, type Failed, type Store } from './store'

// Keeps each label that somebody printed, until the server has it with its bill (test/scenarios/LBL-04.md, from S23 on). event-send.ts sends them, and nothing of a sale waits for that.
// It says who takes what, so nothing of it goes into a log, and it goes as soon as the server has it, or when what was in the cart is not sold.

/** Which line of a bill or a cart: its goods, and its place among those that are the same. A cart that comes back has other keys. */
export interface Spot { product: number; unit: number; nth: number; of: number }
export const spotsIn = (lines: readonly { product: number; unit: number }[]) => lines.map(({ product, unit }, i): Spot => {
  const same = lines.flatMap((l, at) => (l.product === product && l.unit === unit ? [at] : []))
  return { product, unit, nth: same.indexOf(i), of: same.length }
})
export const spotsOf = (lines: readonly Parameters<typeof numbersIn>[0][]) => spotsIn(lines.map((l) => numbersIn(l)))
const isSpot = (a: Spot, b: Spot) => a.product === b.product && a.unit === b.unit && a.nth === b.nth

/** As on the paper. null: left to write by hand. */
type Words = Record<'drug' | 'generic' | 'strength' | 'quantity' | 'usedFor' | 'dose' | 'frequency' | 'meal' | 'warning', string | null>
interface Printed extends Words { edited: LabelLineField[]; code: string | null; release: DrugLabel['release'] | null; isChecked: boolean | null }
/** line: of the bill, from 1. null: of a cart, so the bill tells it. spot: not there: of a bill that this device may not have. isReprint: this device need not know of the one before. */
type ToPrint = Printed & { line: number | null; spot?: Spot; isReprint?: true }
export interface Sheet extends Record<'shopName' | 'shopAddress' | 'shopPhone' | 'day' | 'pharmacist', string | null> { staffId: number | null; epoch: string; setAt: string; person: { name: string | null; years: number | null; months: number | null } | null }
/** at: by the clock that bills are sold by. round: of a cart, for whom it was (roundOf in open-bill.ts). It goes with the bill only when that was sold in the same one. no: of a bill that this device may not have. isNamed: the cart was for somebody with a name, also when the label says none. */
export interface Print { bill: string; no?: string; round?: string | undefined; isNamed?: boolean | undefined; at: number; isBeforeSale: boolean; sheet: Sheet; labels: ToPrint[] }

type Kept = Omit<Print, 'bill' | 'no' | 'round' | 'isNamed' | 'labels'> & { labels: (Omit<ToPrint, 'isReprint'> & { isReprint: boolean })[] }
/** bill: the id of it, which is that of its cart. keptAt: by the clock of this device. text: what is sent, always the same, from when the bill is here. isSent: the server has it, and only what tells that a line was printed is left. isOpening: nobody knows yet whether the page to print on opened. goneAt: when it was first seen that the bill is not here any more. */
interface PrintRow extends Here, Rounds { id: string; bill: string; round?: string | undefined; isNamed?: true; isOpening?: true; goneAt?: number; keptAt: number; spots: Spot[]; print?: Kept; text?: string; no?: string; isSent?: true; why?: 'refused' | 'other'; refusedAt?: number; isSeen?: true }

/** was: those before round, of the same person who was not named yet then. A payment that began in one of them may still sell the bill in it. isLate: what it says is too old to keep, and its cart still waits. Without print it only tells that there was one. */
interface Rounds { was?: string[]; isLate?: true }
const isOfRound = ({ round, was }: PrintRow, its: string | undefined) => round === its || (its !== undefined && !!was?.includes(its))

/** The server takes no more in one. */
const mostLabels = 30
export const mostPrints = 8
const dayLong = 24 * 3_600_000
/** Longer than somebody looks at the page to print on. After it the page that opened it is gone. */
const openLong = 10 * 60_000
/** Also when the clock was put back since. */
const isOld = (then: number | undefined, long = dayLong) => !(Math.abs(Date.now() - (then ?? NaN)) <= long)
const printsIn = (db: Dexie) => db.table<PrintRow, string>('printed')
/** Once its bill is not on this device any more. */
const isOver = (r: PrintRow) => !!r.isSent || !!r.isSeen
/** Of a row that is damaged nobody knows it, and it keeps no other back. */
const hasBill = (r: PrintRow) => typeof r.bill === 'string'
/** Unless its bill was sold. */
const mayGo = (r: PrintRow) => hasBill(r) && !r.text && !r.isSent && !r.why
/** Nobody has to know of whom it was to be told of it. */
const unname = (r: PrintRow) => { delete r.text; if (r.print) r.print.sheet.person = null }
const hasOldName = (r: PrintRow) => !!r.why && !!(r.text || r.print?.sheet.person) && isOld(r.refusedAt)

const textOf = (id: string, bill: string, { at, isBeforeSale, sheet, labels }: Kept, spots: readonly Spot[]) => {
  const { staffId, epoch, setAt, shopName, shopAddress, shopPhone, day, pharmacist, person } = sheet
  return JSON.stringify({
    printId: id, billEventId: bill, at: thaiTime(at), isBeforeSale, staffId, epoch, setAt, shopName, shopAddress, shopPhone, day, pharmacist, person: person && { name: person.name, years: person.years, months: person.months },
    labels: labels.map(({ line, spot, isReprint, drug, generic, strength, quantity, usedFor, dose, frequency, meal, warning, edited, code, release, isChecked }) => {
      const there = spots.findIndex((s) => !!spot && isSpot(s, spot) && s.of === spot.of)
      return { line: line ?? (there < 0 ? null : there + 1), copies: 1, isReprint, drug, generic, strength, quantity, usedFor, dose, frequency, meal, warning, edited, code, release, isChecked }
    }),
  })
}

export function printStore({ db, inOne, watch }: Store): Events<One> & Its {
  const [printed, bills, carts, numbers] = [printsIn(db), db.table<KeptBill, string>('bills'), db.table<{ id: string }, string>('carts'), seriesTables(db)]

  /** What is not of a bill that was sold. What was for somebody else than that one, or went by its age before, is not sent, and somebody is told. mayBeTold: of those that go, which still tell that there was one. Without it: by their age, while the cart waits. Whether it was sold is looked up as they go. */
  async function dropUnsold(isGone: (row: PrintRow) => boolean, mayBeTold?: (row: PrintRow) => boolean) {
    const some = await inOne('r', [printed], async () => (await printed.toArray()).some(mayGo))
    return some !== true ? some : inOne('rw', [printed, bills, carts], async () => {
      const rows = (await printed.toArray()).filter(mayGo)
      const [sold, open] = [await bills.bulkGet(rows.map((r) => r.bill)), new Set(await carts.toCollection().primaryKeys())]
      const gone = rows.filter((r, i) => sold[i] === undefined && isGone(r))
      const stays = (r: PrintRow) => (mayBeTold ? mayBeTold(r) : open.has(r.bill))
      await change(gone.flatMap((r) => (r.print && stays(r) ? [r.id] : [])), (r) => { delete r.print; if (!mayBeTold) r.isLate = true })
      await printed.bulkDelete(gone.flatMap((r) => (stays(r) ? [] : [r.id])))
      for (const [i, r] of rows.entries()) {
        const its = sold[i]
        // While the cart is still here what is in it may go on as another bill (renumber).
        if (isBill(its) && (!r.print || (!isOfRound(r, its.round) && (!open.has(r.bill) || isOld(r.keptAt))))) await change([r.id], (row) => { unname(row); Object.assign(row, { why: 'other', refusedAt: Date.now(), no: its.no }) })
      }
    })
  }
  const change = (ids: readonly string[], how: (row: PrintRow) => void) => printed.where('id').anyOf(ids).modify(how)

  const all = [printed, bills, db.table('sale'), db.table('server'), numbers.held]
  return {
    keep: (of, { labels, ...its }) => inOne('rw', [printed, db.table('sale')], async () => {
      if (!isSame((await db.table<Till, string>('sale').get('till')) ?? null, of)) throw new DOMException('', 'InvalidStateError')
      const before = (await printed.where('bill').equals(its.bill).toArray()).flatMap(({ spots }) => spots)
      const { shopId, deviceId, installation, deviceAddedAt } = of
      const { bill, no, round, isNamed, ...print } = its
      const rows = Array.from({ length: Math.ceil(labels.length / mostLabels) }, (_, i): PrintRow => {
        const [id, mine] = [newKey(), labels.slice(i * mostLabels, (i + 1) * mostLabels).map((l) => ({ ...l, isReprint: l.isReprint ?? before.some((s) => !!l.spot && isSpot(s, l.spot)) }))]
        const whole = { ...print, labels: mine }
        return { id, bill, round, isOpening: true, shopId, deviceId, installation, deviceAddedAt, keptAt: Date.now(), spots: mine.flatMap(({ spot }) => spot ?? []), print: whole, ...(no && { no }), ...(isNamed && { isNamed }), ...(!its.isBeforeSale && { text: textOf(id, bill, whole, []) }) }
      })
      await printed.bulkAdd(rows)
      return rows.map(({ id }) => id)
    }),
    here: () => inOne('r', [db.table('sale'), db.table('server')], () => hereNow(db)),
    release: (ids) => inOne('rw', [printed], () => change(ids, (r) => { delete r.isOpening; delete r.why; delete r.refusedAt; delete r.isSeen })),
    undo: (ids) => inOne('rw', [printed], () => printed.bulkDelete([...ids])),
    async settle(bill, rounds, how) {
      const marked = how !== 'same' && await inOne('rw', [printed], () => printed.where('bill').equals(bill).modify((r) => {
        if (typeof how !== 'object') { if (how) r.isLate = true; else delete r.isLate; return }
        const its = r.print?.sheet.person?.name
        if (r.text || r.round !== how.from || (its && its !== how.name.trim())) return
        // For nobody, and somebody was named then or since. That is not known here any more once the page was loaded again.
        if ((r.was || r.isNamed) && !its) delete r.print
        r.was = [...(r.was ?? []), how.from]
        r.round = how.to
      }))
      // A payment that did not end may still sell it.
      return isFailed(marked) ? marked : dropUnsold((r) => r.bill === bill && !rounds().some((its) => isOfRound(r, its)), (r) => !!r.isLate || rounds().length > 1)
    },
    renumber: (bill, next) => inOne('rw', [printed, bills], async () => {
      const sold = await bills.get(bill)
      await printed.where('bill').equals(bill).filter((r) => !r.text && !r.isSent && !(isBill(sold) && isOfRound(r, sold.round))).modify({ bill: next })
    }),
    async sweep() {
      await dropUnsold((r) => isOld(r.keptAt))
      const changes = await inOne('r', [printed, bills], async () => {
        const every = await printed.toArray()
        const [rows, gone] = [every.filter(hasBill), every.flatMap((r) => (hasBill(r) ? [] : [r.id]))]
        const sold = await bills.bulkGet(rows.map((r) => r.bill))
        const waits = rows.flatMap((r, i) => (r.isSent || r.why || !(r.text || sold[i]) ? [] : [{ ...r, no: sold[i]?.no ?? r.no, isHere: !!sold[i] }]))
        return {
          gone: [...gone, ...rows.filter((r, i) => isOver(r) && !sold[i]).map(({ id }) => id)], named: rows.filter(hasOldName).map(({ id }) => id),
          // The page went away before it said whether anything was printed, so it is not sent, and somebody is told.
          unclear: new Map(waits.flatMap((r) => (r.isOpening && isOld(r.keptAt, openLong) ? [[r.id, r.no]] : []))),
          alone: waits.flatMap((r) => (!r.isHere && !r.isOpening && r.goneAt === undefined ? [r.id] : [])), late: waits.flatMap((r) => (!r.isHere && r.goneAt !== undefined && isOld(r.goneAt) ? [r.id] : [])),
        }
      })
      if ('is' in changes) return
      const { gone, named, unclear, alone, late } = changes
      if (gone.length + named.length + unclear.size + alone.length + late.length) await inOne('rw', [printed], async () => {
        await change(named, unname)
        await change([...unclear.keys()], (r) => { const no = unclear.get(r.id); if (r.isOpening) Object.assign(r, { why: 'other', refusedAt: Date.now() }, no && { no }) })
        await change(alone, (r) => { r.goneAt = Date.now() })
        await change(late, (r) => { unname(r); Object.assign(r, { why: 'other', refusedAt: Date.now() }) })
        await printed.bulkDelete(gone)
      })
    },

    async toSend() {
      const its = await inOne('r', all, async () => {
        const rows = (await printed.toArray()).filter((r) => hasBill(r) && !r.isSent && !r.why && !r.isOpening)
        if (!rows.length) return []
        const [here, sold] = [await hereNow(db), await bills.bulkGet(rows.map((r) => r.bill))]
        if (!here || !(await isAnswered(numbers, here, here.epoch))) return []
        return rows.flatMap((r, i) => {
          const bill = sold[i]
          // Without a bill it was sold when it has a text: the server has had that bill for long.
          if (!isSameHere(r, here) || (bill === undefined ? !r.text : !isBill(bill) || (!r.text && !isOfRound(r, bill.round)))) return []
          let text = r.text
          try { text ??= r.print && textOf(r.id, r.bill, r.print, spotsOf(bill!.content.lines)) } catch { /* It is damaged, and keeps no other back. */ }
          const isThere = !bill || (isOf(bill, here.epoch) && (bill.state === 'sent' || bill.state === 'settled' || isOnServer(bill)))
          return text ? [{ id: r.id, text, isThere, no: bill?.no ?? r.no, isNew: !r.text || !r.no }] : []
        })
      })
      if ('is' in its) return its
      // Before it goes the first time, so that it is the same each time, whatever becomes of the bill and of this program.
      const fresh = its.filter((r) => r.isNew && r.no)
      const kept = fresh.length ? await inOne('rw', [printed], async () => { for (const { id, text, no } of fresh) await printed.where('id').equals(id).modify((r) => { r.text ??= text; r.no = no! }) }) : undefined
      return kept ?? its.filter((r) => r.isThere).map(({ id, text }) => ({ id, text }))
    },
    body: (texts) => ({ clock: thaiTime(Date.now()), prints: texts }),
    answered: (sent, results) => inOne('rw', [printed], async () => {
      const left: string[] = []
      for (const [i, { id }] of sent.entries()) {
        const is = results[i]
        if (is === 'ok') await printed.where('id').equals(id).modify((r) => { delete r.text; delete r.print; r.isSent = true })
        else if (is === 'other' || is === 'refused') await printed.where('id').equals(id).modify((r) => { r.why = is; r.refusedAt = Date.now() })
        else left.push(id)
      }
      return left
    }),
    watchEvents: (tell) => watch(['printed', 'bills', 'sale', 'series', 'server'], tell),

    refused: () => inOne('r', [printed], async () => [...new Set((await printed.toArray()).flatMap((r) => (r.why && !r.isSeen ? [r.no ?? ''] : [])))]),
    see: () => inOne('rw', [printed], () => printed.filter((r) => !!r.why).modify({ isSeen: true })),
    watchRefused: (tell) => watch(['printed'], tell),
  }
}
interface Its {
  /** Which device this is, and what it sells by. null: none, or nobody knows. */
  here: () => Promise<HereNow | null | Failed>
  /** Before the page to print on opens. Gives the ids. None of them goes before release, once that opened, and undo is for when it never did (printKept). */
  keep: (of: Here, its: Print) => Promise<string[] | Failed>
  release: (ids: readonly string[]) => Promise<unknown>
  undo: (ids: readonly string[]) => Promise<unknown>
  /** Of a cart: what was printed in none of these rounds goes, unless it was sold in that. The first of them is that of the cart, the others of payments that did not end. What went by its age, or may still be sold, says nothing any more but is told once it is sold. */
  settle: (bill: string, rounds: () => readonly (string | undefined)[], how?: How) => Promise<unknown>
  /** The cart goes on as another bill. What was printed for the one that was sold with this number stays with that. */
  renumber: (bill: string, next: string) => Promise<unknown>
  /** What nobody needs any more, by its age. */
  sweep: () => Promise<void>
  /** The numbers of the bills with a label that the server never takes, until somebody was told. */
  refused: () => Promise<string[] | Failed>
  see: () => Promise<unknown>
  watchRefused: (tell: () => void) => () => void
}

/** Nothing: it is for somebody else now, or for nobody. old: its answers were too old. same: only a payment ended.
 *  Else somebody was named, and what was printed before for them or for nobody is of the next round. */
export type How = { from: string; to: string; name: string } | 'old' | 'same' | undefined

export const ofLabels = { url: getSendLabelPrintsUrl(), lock: 'pharmaflow-send-labels', atMost: mostPrints, of: printStore }

/** For whoever has no store open. Nobody waits for it. */
export async function withPrints<T>(act: (store: ReturnType<typeof printStore>) => Promise<T>): Promise<T> {
  const opened = openStore()
  try { return await act(printStore(opened)) } finally { opened.db.close() }
}

/** Nobody at the counter waits longer than this for a store. */
const patience = 2_000
/** Keeps what goes on the paper, then opens the page to print on, and only then lets it go to the server. open: false when that did not open. Gives whether it is with the bill. */
export async function printKept(keep: (store: ReturnType<typeof printStore>) => Promise<string[] | Failed | null>, open: (isKept: boolean) => boolean): Promise<boolean> {
  const undo = (ids: readonly string[]) => { if (ids.length) void withPrints((prints) => prints.undo(ids)) }
  const kept = withPrints(keep).then((its) => (Array.isArray(its) ? its : []), () => [])
  const ids = await Promise.race([kept, new Promise<null>((done) => setTimeout(() => done(null), patience))])
  if (!ids) void kept.then(undo)
  const isOpened = open(!!ids?.length)
  if (ids && !isOpened) undo(ids)
  return isOpened && !!ids?.length && !isFailed(await withPrints((prints) => prints.release(ids)).catch(() => ({ is: 'failed' })))
}
