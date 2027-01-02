import Dexie, { type Table } from 'dexie'

// The one place on this device that lasts (docs/adr/0010-react-pwa.md). What was sold and not sent is in here too, so a
// store is never deleted or made anew because something does not fit.

/** One for each time that the tables changed, and an old one is never touched. A table that is not named stays as it is. A page
 *  of any earlier version may be open or come back: it lets go, and does not write any more. */
export const versions: readonly Record<string, string | null>[] = [
  { sale: 'key', products: 'id', lots: 'id' },
  { bills: 'id, state, &[shopId+deviceId+seq], &[shopId+deviceId+no]' },
  { drugs: 'key' },
  // A bill from before has no series, so it is not in the first of these, and stays.
  { bills: 'id, state, &[shopId+deviceId+series+seq], &[shopId+deviceId+no]', series: 'key', numbers: '[shopId+deviceId+series]' },
  // server: which database the bills are of (origin.ts), and what keeps them from being sent.
  { bills: 'id, state, epoch, &[shopId+deviceId+series+seq], &[shopId+deviceId+no]', server: 'key' },
  { carts: 'id' },
  { unlock: 'key', events: 'id, &[shopId+deviceId+series+seq]' },
  { shifts: 'id, &[shopId+deviceId+series+seq]' },
  // The same, so that no page from before there were returns in it reads or sends those (return-store.ts).
  { shifts: 'id, &[shopId+deviceId+series+seq]' },
  { labels: 'key' },
  // Products that somebody added while they sold (new-product.ts).
  { added: 'id' },
  // The same, so that no page from before somebody could say the class of a drug sells those as no drug.
  { added: 'id' },
  // The same, so that no page from before a device gave money back by itself takes such a return for a damaged one, and sends it (return-here.ts).
  { shifts: 'id, &[shopId+deviceId+series+seq]' },
  // The same, so that no page from before a device cut its shifts puts a bill into one that was cut (shift-cut.ts).
  { shifts: 'id, &[shopId+deviceId+series+seq]' },
  // The same, so that no page from before those were counted later says that they still wait (shift-later.ts).
  { shifts: 'id, &[shopId+deviceId+series+seq]' },
  // Labels that somebody printed (label-print.ts).
  { printed: 'id, bill' },
  // The same as above, so that no page from before a reason went with a bill (bill-send.ts) sends one without it, and leaves the reason here.
  { bills: 'id, state, epoch, &[shopId+deviceId+series+seq], &[shopId+deviceId+no]' },
  // Who was in this shop lately (customer-store.ts).
  { customers: 'key' },
  // Those that somebody added on this device (new-customer.ts).
  { newCustomers: 'key, state' },
  // The same as above, so that no page from before a prescription went with a bill sends one without it.
  { bills: 'id, state, epoch, &[shopId+deviceId+series+seq], &[shopId+deviceId+no]' },
]

/** newer_page: this page is old and has to be loaded again. no_answer: something else holds the store. error: only its name, as what it says may have data in it. */
export interface Failed { is: 'failed'; because: 'newer_page' | 'no_answer' | 'no_room' | 'storage'; error: string }

export const isFailed = (x: unknown): x is Failed => typeof x === 'object' && x !== null && (x as Partial<Failed>).is === 'failed'

/** Dexie opens a store of a newer version as it is, and puts back what that took out of it. An old page may not do that. */
const onlyMine = (whenOpen: () => void, from?: IDBFactory) => ({
  open(name: string, version?: number) {
    if (!version) throw new DOMException('', 'VersionError')
    const request = (from ?? indexedDB).open(name, version)
    request.addEventListener('success', () => setTimeout(whenOpen)) // after what Dexie does then
    return request
  },
  databases: () => (from ?? indexedDB).databases(),
})

/** Of the error and of those in it: which one says what happened depends on where it happened. */
function namesIn(e: unknown): string[] {
  if (typeof e !== 'object' || e === null) return []
  const { name, inner, failures } = e as { name?: unknown; inner?: unknown; failures?: unknown[] }
  return [String(name), ...namesIn(inner), ...(Array.isArray(failures) ? namesIn(failures[0]) : [])]
}

let giveRoom: (() => Promise<boolean>) | null = null
/** give: throws away what can be loaded again, when the disk is full (picture-pull.ts). Whether it could. Null: there is nothing of that kind any more. */
export const roomFrom = (give: typeof giveRoom) => { giveRoom = give }

/** mayGiveRoom: false for what is thrown away then. from: where it is, when not with all the others. */
export function openStore({ name = 'pharmaflow', versions: all = versions, wait = 10_000, mayGiveRoom = true, from }: { name?: string; versions?: typeof versions; wait?: number; mayGiveRoom?: boolean; from?: IDBFactory } = {}) {
  // strict: what was kept is on the disk, also when the power goes. No cache: it shows what is not kept yet.
  // Dexie keeps a store that opens after it was closed, so that is closed once more.
  const db: Dexie = new Dexie(name, { indexedDB: onlyMine(() => { if (db.hasBeenClosed()) db.close() }, from), chromeTransactionDurability: 'strict', cache: 'disabled' })
  for (const [i, tables] of all.entries()) db.version(i + 1).stores(tables)
  let isOld = false
  const listeners = new Set<() => void>()
  db.on('versionchange', ({ newVersion }) => {
    if (newVersion === null) return undefined
    isOld = true
    db.close()
    for (const tell of listeners) tell()
    return false // or Dexie opens it again by itself
  })

  async function open() {
    if (isOld) throw new DOMException('', 'VersionError')
    // Whoever opened it is done with it. What still runs may not open it again, or nobody ever closes it.
    if (db.hasBeenClosed()) throw new DOMException('', 'AbortError')
    let timer
    const tooLong = new Promise<never>((_, no) => { timer = setTimeout(() => no(new DOMException('', 'TimeoutError')), wait) })
    try { await Promise.race([db.open(), tooLong]) } finally { clearTimeout(timer) }
  }
  /** All that act does is kept, or nothing. Every use of the store goes through here, and always ends with an answer. On a full disk it is done
   *  once more after there is room, so act changes nothing but the store. Also to read: Chrome does not open the store then.
   *  UnknownError is what is left of that when Chrome made room by itself meanwhile. isWorthRoom: false: it is not, and it only fails then. */
  async function inOne<T>(mode: 'r' | 'rw', tables: Table[], act: () => Promise<T>, isWorthRoom = true): Promise<T | Failed> {
    const done = await once(mode, tables, act)
    const isFull = mayGiveRoom && isWorthRoom && isFailed(done) && (done.because === 'no_room' || done.error === 'UnknownError')
    return isFull && (await giveRoom?.()) ? once(mode, tables, act) : done
  }
  async function once<T>(mode: 'r' | 'rw', tables: Table[], act: () => Promise<T>): Promise<T | Failed> {
    let its: IDBTransaction | undefined
    try {
      await open()
      return await db.transaction(mode, tables, (t) => {
        its = t.idbtrans as IDBTransaction
        return act()
      })
    } catch (e) {
      // What was being written only says that it was aborted. On a full disk Chrome closes the store too. It
      // aborts the next use as well, and says why at the one after that.
      const names = [...namesIn(its?.error), ...namesIn(e)]
      const use = () => open().then(() => tables[0]!.count())
      if (its) await use().catch(use).catch((again: unknown) => names.push(...namesIn(again)))
      const [because, error = names[0] ?? 'unknown'] = isOld || names.includes('VersionError') ? ['newer_page' as const]
        : names.includes('TimeoutError') ? ['no_answer' as const, 'TimeoutError']
          : names.includes('QuotaExceededError') ? ['no_room' as const, 'QuotaExceededError'] : ['storage' as const]
      return { is: 'failed', because, error }
    }
  }
  return {
    db, inOne,
    /** Tells once at the beginning, and whenever a tab changed something in these tables, or a newer page took the store. Then read again. */
    watch(tables: readonly string[], tell: () => void) {
      // Not liveQuery: that one hears nothing more when the store could not be opened at first.
      const hear = (parts: object) => { if (Object.keys(parts).some((part) => part === 'all' || tables.some((its) => part.startsWith(`idb://${name}/${its}/`)))) tell() }
      Dexie.on('storagemutated', hear)
      let isStopped = false
      queueMicrotask(() => { if (!isStopped) tell() })
      listeners.add(tell)
      return () => { isStopped = true; Dexie.on('storagemutated').unsubscribe(hear); listeners.delete(tell) }
    },
  }
}
export type Store = ReturnType<typeof openStore>
