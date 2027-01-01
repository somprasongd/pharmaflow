import { afterEach, expect, expectTypeOf, test, vi } from 'vitest'
import file from '../../../test/cases/sealed-pin.json'
import bills from '../../../test/cases/sent-bill.json'
import { hashOf, mayBePin, sealPin, type SealedFor } from './pin'

afterEach(() => { vi.restoreAllMocks() })

const importKey = (jwk: JsonWebKey, use: KeyUsage[]) => crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, use)

/** The key that the example was sealed with, in the form that WebCrypto gives a new one. */
async function madeFrom(phrase: string, sealed: string) {
  const point = Buffer.from(sealed, 'base64')
  const open = { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33, 65).toString('base64url') }
  const d = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(phrase))).toString('base64url')
  return { privateKey: await importKey({ ...open, d }, ['deriveBits']), publicKey: await importKey(open, []) }
}

test.each(file.seals)('OFF-01/S177 the seal of $use.kind is the one that the server opens', async ({ use, approved, pin, madeFrom: phrase, sealed }) => {
  const made = await madeFrom(phrase, sealed)
  vi.spyOn(crypto.subtle, 'generateKey').mockResolvedValue(made as never)
  const contentHash = approved === undefined ? undefined : new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(approved)))
  expect(await sealPin(file.key, { ...use, contentHash } as SealedFor, pin)).toBe(sealed)
})

test('OFF-01/S177 no two seals are the same', async () => {
  const { use, pin } = file.seals[0]!
  expect(await sealPin(file.key, use as SealedFor, pin)).not.toBe(await sealPin(file.key, use as SealedFor, pin))
})

test.each([
  ['approve', undefined], ['approve', new Uint8Array(0)], ['approve', new Uint8Array(31)], ['unlock', new Uint8Array(32)], ['duty_approve', undefined],
])('OFF-01/S175 no seal of %s with the hash %s', async (kind, contentHash) => {
  await expect(sealPin(file.key, { ...file.seals[0]!.use, kind, contentHash } as SealedFor, '271604')).rejects.toThrow('hash of what is approved')
})

test.each(file.checks)('OFF-01/S177 whether $pin may be the PIN: $fits', async ({ salt, value, pin, fits }) => {
  expect(await mayBePin({ salt, value }, pin)).toBe(fits)
})

test('OFF-01/S279 an approval is sealed for the hash that the server makes of its text, and never for a place in the order', async () => {
  const { content } = bills.approvals[0]!
  expect(Buffer.from(await hashOf(content)).toString('hex')).toBe(bills.contentHashes[0])
  const its = { kind: 'approve' as const, deviceId: 12, eventId: file.seals[1]!.use.eventId, contentHash: await hashOf(content) }
  // With a place the server would say that the PIN is wrong. The compiler looks at these two.
  expectTypeOf(its).toExtend<SealedFor>()
  expectTypeOf({ ...its, deviceSeq: 7 }).not.toExtend<SealedFor>()
  const bound = vi.spyOn(crypto.subtle, 'encrypt')
  await sealPin(file.key, its, '271604')
  expect(Buffer.from((bound.mock.calls[0]![0] as AesGcmParams).additionalData as Uint8Array).toString().split('\n').slice(3)).toEqual(['', bills.contentHashes[0]])
})
