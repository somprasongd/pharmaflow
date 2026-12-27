import Dexie, { type Table } from 'dexie'

// The one place on this device that lasts (docs/adr/0010-react-pwa.md). What was sold and not sent will be in here too, so a
// store is never deleted or made anew because something does not fit.

/**
 * One for each time that the tables changed, and an old one is never touched. A table that is not named stays as it is. A page
 * of any earlier version may be open or come back: it lets go, and does not write any more.
 */
export const versions: readonly Record<string, string | null>[] = [{ sale: 'key', products: 'id', lots: 'id' }]

/** newer_page: this page is old and has to be loaded again. no_answer: something else holds the store. error: only its name, as what it says may have data in it. */
export interface Failed { is: 'failed'; because: 'newer_page' | 'no_answer' | 'no_room' | 'storage'; error: string }

/** Dexie opens a store of a newer version as it is, and puts back what that took out of it. An old page may not do that. */
const onlyMine = {
  open(name: string, version?: number) {
    if (!version) throw new DOMException('', 'VersionError')
    return indexedDB.open(name, version)
  },
  databases: () => indexedDB.databases(),
  deleteDatabase: (name: string) => indexedDB.deleteDatabase(name),
  cmp: (a: unknown, b: unknown) => indexedDB.cmp(a, b),
}

/** Of the error and of those in it: which one says what happened depends on where it happened. */
function namesIn(e: unknown): string[] {
  if (typeof e !== 'object' || e === null) return []
  const { name, inner, failures } = e as { name?: unknown; inner?: unknown; failures?: unknown[] }
  return [String(name), ...namesIn(inner), ...(Array.isArray(failures) ? namesIn(failures[0]) : [])]
}

export interface Store {
  db: Dexie
  table: <T, Key = number>(name: string) => Table<T, Key>
  /** All that act does is kept, or nothing. Every use of the store goes through here, and always ends with an answer. */
  inOne: <T>(mode: 'r' | 'rw', tables: Table[], act: () => Promise<T>) => Promise<T | Failed>
  /** When a newer page needs the store. */
  onLetGo: (tell: () => void) => () => void
}

export function openStore({ name = 'pharmaflow', versions: all = versions, wait = 10_000 }: { name?: string; versions?: typeof versions; wait?: number } = {}): Store {
  // strict: what was kept is on the disk, also when the power goes. No cache: it shows what is not kept yet.
  const db = new Dexie(name, { indexedDB: onlyMine, chromeTransactionDurability: 'strict', cache: 'disabled' })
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
    let timer
    const tooLong = new Promise<never>((_, no) => { timer = setTimeout(() => no(new DOMException('', 'TimeoutError')), wait) })
    try { await Promise.race([db.open(), tooLong]) } finally { clearTimeout(timer) }
  }
  async function inOne<T>(mode: 'r' | 'rw', tables: Table[], act: () => Promise<T>): Promise<T | Failed> {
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
    db, inOne, table: (of) => db.table(of),
    onLetGo(tell) { listeners.add(tell); return () => { listeners.delete(tell) } },
  }
}
