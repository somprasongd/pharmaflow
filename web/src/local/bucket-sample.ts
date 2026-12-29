import { IDBFactory } from 'fake-indexeddb'

// For tests only: the storage buckets of Chrome, which happy-dom has not. isLasting: whether the browser promised to keep the bills. A bucket that is thrown
// away takes with it whoever still has it open. take: what Chrome does by itself when the disk is almost full.
const answerTo = <T>(request: IDBRequest<T>) => new Promise<T>((done, fail) => { request.addEventListener('success', () => done(request.result)); request.addEventListener('error', () => fail(request.error!)) })
export function sampleBuckets(isLasting = true) {
  const kept = new Map<string, { indexedDB: IDBFactory; opened: IDBDatabase[] }>()
  const its = {
    isLasting,
    keys: async () => [...kept.keys()],
    async open(name: string) {
      const old = kept.get(name)
      if (old) return old
      const [from, opened] = [new IDBFactory(), [] as IDBDatabase[]]
      const { open } = from
      from.open = (...asked) => { const request = open.apply(from, asked); request.addEventListener('success', () => { opened.push(request.result as unknown as IDBDatabase) }); return request }
      const made = { indexedDB: from, opened }
      kept.set(name, made)
      return made
    },
    async delete(name: string) { its.take(name) },
    take(name: string) {
      const old = kept.get(name)
      if (!old) return
      for (const db of old.opened) db.close()
      old.indexedDB.open = () => { throw new DOMException('', 'InvalidStateError') }
      kept.delete(name)
    },
    /** Of all pictures that are here, in whichever bucket. */
    async ids(): Promise<number[]> {
      const [all] = kept.values()
      if (!all || !(await all.indexedDB.databases()).length) return []
      const db = (await answerTo(all.indexedDB.open('pharmaflow-pictures'))) as unknown as IDBDatabase
      try { return (await answerTo(db.transaction('pictures').objectStore('pictures').getAllKeys())) as number[] } finally { db.close() }
    },
  }
  Object.defineProperty(navigator, 'storageBuckets', { value: its, configurable: true })
  Object.defineProperty(navigator, 'storage', { value: { persisted: async () => its.isLasting, persist: async () => its.isLasting }, configurable: true })
  return its
}
export const noBuckets = () => { for (const name of ['storageBuckets', 'storage']) Reflect.deleteProperty(navigator, name) }
