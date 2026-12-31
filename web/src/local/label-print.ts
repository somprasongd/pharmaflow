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
import { openStore, type Failed, type Store } from './store'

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
/** at: by the clock that bills are sold by. no: of a bill that this device may not have. */
export interface Print { bill: string; no?: string; at: number; isBeforeSale: boolean; sheet: Sheet; labels: ToPrint[] }

type Kept = Omit<Print, 'bill' | 'no' | 'labels'> & { labels: (Omit<ToPrint, 'isReprint'> & { isReprint: boolean })[] }
/** bill: the id of it, which is that of its cart. keptAt: by the clock of this device. text: what is sent, always the same, from when the bill is here. isSent: the server has it, and only what tells that a line was printed is left. */
interface PrintRow extends Here { id: string; bill: string; keptAt: number; spots: Spot[]; print?: Kept; text?: string; no?: string; isSent?: true; why?: 'refused' | 'other'; refusedAt?: number; isSeen?: true }

/** The server takes no more in one. */
const mostLabels = 30
export const mostPrints = 8
const dayLong = 24 * 3_600_000
/** Also when the clock was put back since. */
const isOld = (then: number | undefined) => !(Math.abs(Date.now() - (then ?? NaN)) <= dayLong)
const printsIn = (db: Dexie) => db.table<PrintRow, string>('printed')
/** Once its bill is not on this device any more. */
const isOver = (r: PrintRow) => !!r.isSent || !!r.isSeen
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
  const [printed, bills, numbers] = [printsIn(db), db.table<KeptBill, string>('bills'), seriesTables(db)]

  /** Of what was never sold. Whether it was is looked up once more as they go. */
  async function dropUnsold(isGone: (row: PrintRow) => boolean) {
    const goes = (row: PrintRow) => !row.text && !row.isSent && !row.why && isGone(row)
    const some = await inOne('r', [printed], async () => (await printed.toArray()).some(goes))
    if (some === true) await inOne('rw', [printed, bills], async () => {
      const rows = (await printed.toArray()).filter(goes)
      const sold = await bills.bulkGet(rows.map((r) => r.bill))
      await printed.bulkDelete(rows.filter((_, i) => sold[i] === undefined).map(({ id }) => id))
    })
  }

  const all = [printed, bills, db.table('sale'), db.table('server'), numbers.held]
  return {
    keep: (of, { labels, ...its }) => inOne('rw', [printed, db.table('sale')], async () => {
      if (!isSame((await db.table<Till, string>('sale').get('till')) ?? null, of)) throw new DOMException('', 'InvalidStateError')
      const before = (await printed.where('bill').equals(its.bill).toArray()).flatMap(({ spots }) => spots)
      const { shopId, deviceId, installation, deviceAddedAt } = of
      const { bill, no, ...print } = its
      const rows = Array.from({ length: Math.ceil(labels.length / mostLabels) }, (_, i): PrintRow => {
        const [id, mine] = [newKey(), labels.slice(i * mostLabels, (i + 1) * mostLabels).map((l) => ({ ...l, isReprint: l.isReprint ?? before.some((s) => !!l.spot && isSpot(s, l.spot)) }))]
        const whole = { ...print, labels: mine }
        return { id, bill, shopId, deviceId, installation, deviceAddedAt, keptAt: Date.now(), spots: mine.flatMap(({ spot }) => spot ?? []), print: whole, ...(no && { no }), ...(!its.isBeforeSale && { text: textOf(id, bill, whole, []) }) }
      })
      await printed.bulkAdd(rows)
      return rows.map(({ id }) => id)
    }),
    here: () => inOne('r', [db.table('sale'), db.table('server')], () => hereNow(db)),
    undo: (ids) => inOne('rw', [printed], () => printed.bulkDelete([...ids])),
    /** name: only those that were printed for somebody with another one. */
    drop: (bill, name) => dropUnsold((r) => { const its = r.print?.sheet.person?.name; return r.bill === bill && (name === undefined || (!!its && its !== name.trim())) }),
    renumber: (bill, next) => inOne('rw', [printed], () => printed.where('bill').equals(bill).filter((r) => !r.text && !r.isSent).modify({ bill: next })),
    async sweep() {
      await dropUnsold((r) => isOld(r.keptAt))
      const over = await inOne('r', [printed, bills], async () => {
        const rows = (await printed.toArray()).filter((r) => isOver(r) || hasOldName(r))
        const sold = await bills.bulkGet(rows.map((r) => r.bill))
        return { gone: rows.filter((r, i) => isOver(r) && sold[i] === undefined).map(({ id }) => id), named: rows.filter(hasOldName).map(({ id }) => id) }
      })
      if ('is' in over || !(over.gone.length + over.named.length)) return
      await inOne('rw', [printed], async () => {
        await printed.where('id').anyOf(over.named).modify((r) => { delete r.text; if (r.print) r.print.sheet.person = null })
        await printed.bulkDelete(over.gone)
      })
    },

    async toSend() {
      const its = await inOne('r', all, async () => {
        const rows = (await printed.toArray()).filter((r) => !r.isSent && !r.why)
        if (!rows.length) return []
        const [here, sold] = [await hereNow(db), await bills.bulkGet(rows.map((r) => r.bill))]
        if (!here || !(await isAnswered(numbers, here, here.epoch))) return []
        return rows.flatMap((r, i) => {
          const bill = sold[i]
          // Without a bill it was sold when it has a text: the server has had that bill for long.
          if (!isSameHere(r, here) || (bill === undefined ? !r.text : !isBill(bill))) return []
          const text = r.text ?? (r.print && textOf(r.id, r.bill, r.print, spotsOf(bill!.content.lines)))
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
  /** Before the page to print on opens. Gives the ids, for undo when that never opened. */
  keep: (of: Here, its: Print) => Promise<string[] | Failed>
  undo: (ids: readonly string[]) => Promise<unknown>
  /** Those of a cart that is not sold to whom they were printed for. */
  drop: (bill: string, name?: string) => Promise<void>
  /** The cart goes on as another bill. */
  renumber: (bill: string, next: string) => Promise<unknown>
  /** What nobody needs any more, by its age. */
  sweep: () => Promise<void>
  /** The numbers of the bills with a label that the server never takes, until somebody was told. */
  refused: () => Promise<string[] | Failed>
  see: () => Promise<unknown>
  watchRefused: (tell: () => void) => () => void
}

export const ofLabels = { url: getSendLabelPrintsUrl(), lock: 'pharmaflow-send-labels', atMost: mostPrints, of: printStore }

/** For whoever has no store open. Nobody waits for it. */
export async function withPrints<T>(act: (store: ReturnType<typeof printStore>) => Promise<T>): Promise<T> {
  const opened = openStore()
  try { return await act(printStore(opened)) } finally { opened.db.close() }
}
