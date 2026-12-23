import { VERSION } from './version'
import { db, getKV, type Bill, type Device, type Lot, type Product, type Staff } from './db'

export type Health = { version: string; drugs: string; upgradeError: string; remote: boolean; lan: boolean; lanError: string; epoch: string; claimed: boolean; engine: string; external: boolean; totals: { bills: number; satang: number; stock: number; backorder: number }; lastBackup: string; backupError: string; backupDir: string }

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, signal: AbortSignal.timeout(path.match(/sync|health|catalog|enroll/) ? 8000 : 600000) })
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
  if (!r.ok) throw new Error(j.error)
  return j
}
const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PF-Page': VERSION }, body: JSON.stringify(body) })

async function refreshCatalog() {
  const c = await api<{ products: Product[]; lots: Lot[]; staff?: Staff[]; approvalKey?: string }>('/api/catalog')
  await db.transaction('rw', db.kv, db.products, db.lots, db.bills, async () => {
    await db.kv.bulkPut([{ k: 'staff', v: c.staff ?? [] }, { k: 'approvalKey', v: c.approvalKey ?? '' }])
    // What the server does not know yet must still be missing from the shelf here.
    const waiting = new Map<number, number>()
    await db.bills.where('status').anyOf('pending', 'failed').each((b) => b.lines.forEach((l) => waiting.set(l.lotId, (waiting.get(l.lotId) ?? 0) + l.qty)))
    await db.products.clear()
    await db.products.bulkPut(c.products)
    await db.lots.clear()
    await db.lots.bulkPut(c.lots.map((l) => ({ ...l, qty: Math.max(0, l.qty - (waiting.get(l.id) ?? 0)) })))
  })
}

/** A restored server has a new epoch. Send again everything it may have lost; it ignores what it already has. */
async function handleEpoch(epoch: string) {
  await db.transaction('rw', db.kv, db.bills, async () => {
    if ((await getKV('epoch')) === epoch) return
    await db.bills.where('status').equals('acked').filter((b) => b.epoch !== epoch).modify({ status: 'pending' })
    await db.kv.put({ k: 'epoch', v: epoch })
  })
}

async function pushQueue(dev: Device) {
  for (;;) {
    const bills = (await db.bills.where('status').equals('pending').sortBy('soldAt')).slice(0, 20)
    if (!bills.length) return
    const r = await api<{ epoch: string; acked: string[]; rejected: { id: string; reason: string }[] }>('/api/sync', post({
      deviceId: dev.deviceId, deviceCode: dev.code,
      bills: bills.map(({ status, epoch, error, ...b }: Bill) => b),
    }))
    await db.transaction('rw', db.bills, async () => {
      for (const id of r.acked) await db.bills.update(id, { status: 'acked', epoch: r.epoch, error: undefined })
      for (const x of r.rejected) await db.bills.update(x.id, { status: 'failed', error: x.reason }) // kept and shown, never dropped
    })
    if (!r.acked.length && !r.rejected.length) return
  }
}

export async function syncOnce(): Promise<Health> {
  // One tab at a time, so two windows on one machine do not fight.
  return navigator.locks.request('pf-sync', async () => {
    const h = await api<Health>('/api/health')
    if (!h.claimed) return h // nothing is sent to an empty server that may be about to be restored
    let dev = await getKV<Device>('device')
    if (!dev || (await getKV('epoch')) !== h.epoch) {
      const n = await api<Device>('/api/enroll', post({ deviceId: dev?.deviceId, deviceCode: dev?.code, join: await getKV('join') }))
      // The print helper on this computer keeps its own pairing; a restored server elsewhere must not replace it.
      dev = dev ? { ...dev, deviceId: n.deviceId, code: n.code } : { ...n, ...(await getKV<object>('helper')) }
      await db.kv.put({ k: 'device', v: dev })
    }
    await handleEpoch(h.epoch)
    await pushQueue(dev)
    await refreshCatalog()
    return api<Health>('/api/health')
  })
}

/** Setup on a second counter opens the page once with #join=<helper port>.<helper token>.<secret>. */
export async function takePairing() {
  const m = location.hash.match(/^#join=(\d+)\.(\w+)\.(\w+)$/)
  if (!m) return
  history.replaceState(null, '', location.pathname) // keep the secret out of the history
  const helper = { helperPort: Number(m[1]), helperToken: m[2] }
  await db.transaction('rw', db.kv, async () => {
    await db.kv.bulkPut([{ k: 'helper', v: helper }, { k: 'join', v: m[3] }])
    const dev = await getKV<Device>('device')
    if (dev) await db.kv.put({ k: 'device', v: { ...dev, ...helper } }) // setup was run again on this machine
  })
}
export const joinCode = () => api<{ server: string; code: string }>('/api/join-code', post({}))
export const claim = () => api('/api/claim', post({}))
export const backup = () => api<{ file: string; bytes: number; ms: number; bills: number }>('/api/backup', post({}))
export const switchEngine = (engine: string) => api<{ engine: string; ms: number }>('/api/switch', post({ engine }))
export function restore(file: File, key: string) {
  const f = new FormData()
  f.set('file', file)
  f.set('key', key)
  return api<{ bills: number }>('/api/restore', { method: 'POST', body: f })
}
