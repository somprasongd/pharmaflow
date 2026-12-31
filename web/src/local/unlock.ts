import type { OfflinePerson, OfflinePost, OfflineUnlock, SalesScope } from '@/api/api.gen.schemas'
import { isWhole } from './cart'
import { fields, id, is, list, NotRight, orNull, text, type Read } from './read'

// What a device needs to be unlocked while it has no server (test/scenarios/OFF-01.md, from S220 on), as GET /api/device/offline gives it. All of
// it is read or nothing, and a field that is not named here is not kept.

const time = is<string>((x) => typeof x === 'string' && !Number.isNaN(Date.parse(x)))
const day = is<string>((x) => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x))
const lastDay = orNull(day)
const posts = list(fields<OfflinePost>({ staffId: id, type: is((x) => x === 'in_charge' || x === 'substitute'), startsOn: day, endsOn: lastDay, notifiedOn: lastDay }))
const scope = is<SalesScope>((x) => x === 'all' || x === 'own')
const base64 = is<string>((x) => typeof x === 'string' && /^[A-Za-z\d+/]+={0,2}$/.test(x))
const read = fields<OfflineUnlock>({
  deviceId: id, issuedAt: time, expiresAt: time, key: fields({ id: text, publicKey: base64 }),
  people: list(fields<OfflinePerson>({
    id, name: text, idleSeconds: is((x) => isWhole(x, 1)),
    roles: list(fields({ role: text as Read<OfflinePerson['roles'][number]['role']>, validUntil: lastDay })), rights: list(fields({ right: text, validUntil: lastDay })),
    salesScope: (x) => (x === undefined ? x : scope(x)), // a server from before this says nothing of it
    pinCheck: orNull(fields({ salt: base64, value: is<number>((x) => isWhole(x, 0, 255)) })),
  })),
  posts: (x) => (x === undefined ? x : posts(x)), // a server from before there were any says nothing of them
})
/** Null: something in it is not right. */
export function readUnlock(sent: unknown) {
  try { return read(sent) } catch (e) { if (e instanceof NotRight) return null; throw e }
}

/** Of the rights, those that the gates of a sale go by. */
export const mayOf = (rights: readonly string[]) => ({ mayDispense: rights.includes('dispense-controlled'), mayOverrideSafety: rights.includes('override-safety-gate'), mayExceedDiscount: rights.includes('exceed-discount-limit') })

/** Who uses the device, with only what they have today. */
export interface Person { id: number; name: string; roles: OfflinePerson['roles'][number]['role'][]; rights: string[]; idleSeconds: number; salesScope?: SalesScope }
/** today: in Thai time. Null: this person is not here, or has no role any more. */
export function personOn(today: string, { people }: OfflineUnlock, staffId: number): (Person & Pick<OfflinePerson, 'pinCheck'>) | null {
  const its = people.find((p) => p.id === staffId)
  const lasts = ({ validUntil }: { validUntil: string | null }) => validUntil === null || validUntil >= today
  const roles = its?.roles.filter(lasts).map(({ role }) => role) ?? []
  return its && roles.length ? { id: its.id, name: its.name, roles, rights: its.rights.filter(lasts).map(({ right }) => right), idleSeconds: its.idleSeconds, ...(its.salesScope && { salesScope: its.salesScope }), pinCheck: its.pinCheck } : null
}
