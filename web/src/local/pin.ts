// What a till does with a PIN while it has no server: finds a typing mistake, and seals the PIN so that only the server can open it.
// internal/modules/org/offline.go opens it, and test/cases/sealed-pin.json holds both to the same. crypto.subtle is only there with
// https or on this machine, as the service worker, without which no page opens without a server.
import type { PinCheck, PinKey } from '../api/api.gen.schemas'

type Bytes = Uint8Array<ArrayBuffer>

const text = (from: string): Bytes => new TextEncoder().encode(from)
const bytes = (base64: string): Bytes => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
const join = (...parts: Uint8Array[]): Bytes => Uint8Array.from(parts.flatMap((part) => [...part]))

/** Whether this may be the PIN. False is a typing mistake. True is also said of one wrong PIN in 256: only the server knows. */
export async function mayBePin(check: PinCheck, pin: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', join(bytes(check.salt), text(pin))))[0] === check.value
}

/** SHA-256 of what was approved, as the server makes it of the text in the bill. */
export const hashOf = async (content: string): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest('SHA-256', text(content)))
export const toBase64 = (from: Bytes) => btoa(String.fromCharCode(...from))

/** The one thing that a sealed PIN is good for. */
export type SealedFor = { deviceId: number; eventId: string } & (
  | { kind: 'unlock' | 'duty' | 'clock'; deviceSeq: number; contentHash?: undefined }
  /** contentHash is SHA-256 of the very bytes that were approved. With other bytes the seal does not open, nor with the place in the order: the server knows of none
   *  when it opens it, and would say that the PIN is wrong. */
  | { kind: 'approve'; deviceSeq?: null; contentHash: Bytes }
  /** One PIN for an approval and a duty: for all that the two are sealed for. */
  | { kind: 'duty_approve'; deviceSeq: number; contentHash: Bytes }
)

// HPKE (RFC 9180) in base mode for one message, with these three: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM.
const KEM = [0, 0x10]
const forKem = join(text('HPKE-v1KEM'), Uint8Array.from(KEM))
const forAll = join(text('HPKE-v1HPKE'), Uint8Array.from([...KEM, 0, 1, 0, 2]))
const nothing: Bytes = new Uint8Array()
const P256 = { name: 'ECDH', namedCurve: 'P-256' }

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

// LabeledExtract and LabeledExpand of section 4. No salt is 32 zeros (RFC 5869 section 2.2), and nothing here is longer than the 32
// bytes of one round.
const extract = (suite: Bytes, salt: Bytes, label: string, from: Bytes) => hmac(salt.length ? salt : new Uint8Array(32), join(suite, text(label), from))
const expand = async (suite: Bytes, key: Bytes, label: string, info: Bytes, size: number) =>
  (await hmac(key, join(Uint8Array.from([0, size]), suite, text(label), info, Uint8Array.from([1])))).slice(0, size)

/** Gives base64: the key made for this one seal, and then the PIN, which only the server can read and only for this. */
export async function sealPin(key: PinKey, use: SealedFor, pin: string) {
  if ((use.contentHash?.length ?? 0) !== (use.kind === 'approve' || use.kind === 'duty_approve' ? 32 : 0)) throw new Error('pin: an approval needs the hash of what is approved, and nothing else has one')
  const theirs = bytes(key.publicKey)
  const to = await crypto.subtle.importKey('raw', theirs, P256, false, [])
  const mine = await crypto.subtle.generateKey(P256, false, ['deriveBits'])
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey))
  const both = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: to }, mine.privateKey, 256))
  const shared = await expand(forKem, await extract(forKem, nothing, 'eae_prk', both), 'shared_secret', join(point, theirs), 32)

  const about = join(Uint8Array.from([0]), await extract(forAll, nothing, 'psk_id_hash', nothing), await extract(forAll, nothing, 'info_hash', text('pharmaflow pin 1')))
  const secret = await extract(forAll, shared, 'secret', nothing)
  const lock = await crypto.subtle.importKey('raw', await expand(forAll, secret, 'key', about, 32), 'AES-GCM', false, ['encrypt'])
  const iv = await expand(forAll, secret, 'base_nonce', about, 12)
  const boundTo = [use.kind, use.deviceId, use.eventId, use.deviceSeq ?? '']
  if (use.contentHash) boundTo.push(Array.from(use.contentHash, (b) => b.toString(16).padStart(2, '0')).join(''))
  const additionalData = text(boundTo.join('\n'))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, lock, text(pin)))
  return toBase64(join(point, sealed))
}
