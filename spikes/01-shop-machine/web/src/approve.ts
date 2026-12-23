import { db, getKV, type Bill, type Staff } from './db'

// See internal/app/approval.go for the idea. The PIN is never stored here, not even as a hash that could be searched.
const enc = new TextEncoder()
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const un64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const MAX_TRIES = 5, LOCK_MS = 5 * 60_000

async function hintOf(pin: string, salt: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: un64(salt), iterations: 200_000 }, k, 256))[0]
}

/** Catches typing errors and stops guessing. The real check is made by the server when the bill arrives. */
export async function checkPin(staff: Staff, pin: string) {
  const key = 'tries:' + staff.id
  const t = (await getKV<{ n: number; until: number }>(key)) ?? { n: 0, until: 0 }
  if (t.until > Date.now()) throw new Error('ใส่ PIN ผิดหลายครั้ง ลองใหม่ใน ' + Math.ceil((t.until - Date.now()) / 60_000) + ' นาที')
  if (!/^\d{6}$/.test(pin) || (await hintOf(pin, staff.salt)) !== staff.hint) {
    const n = t.n + 1
    await db.kv.put({ k: key, v: n >= MAX_TRIES ? { n: 0, until: Date.now() + LOCK_MS } : { n, until: 0 } })
    throw new Error('PIN ไม่ถูกต้อง')
  }
  await db.kv.delete(key)
}

/** Ties the PIN to this one bill, readable only by the server. */
export async function seal(bill: Bill, staff: Staff, pin: string, serverKey: string) {
  const pub = await crypto.subtle.importKey('raw', un64(serverKey), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const shared = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, mine.privateKey, 256), 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: enc.encode('pharmaflow approval') }, shared, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const text = [bill.id + '|' + bill.total, ...bill.lines.map((l) => `${l.productId}:${l.lotId}:${l.qty}:${l.price}`)].join('|')
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(text) }, key, enc.encode(pin)))
  const e = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey))
  return { staffId: staff.id, sealed: b64(new Uint8Array([...e, ...iv, ...ct])) }
}
