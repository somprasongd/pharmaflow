import { isAnswer, isOfWarfarin, topics } from '@pharmaflow/rules'
import { isBillDiscount, isLineDiscount, isName, isObject, isQuantity, isWhole, isYesNo, notAsked, productFields, topicNames, unitFields, unitOf, type Cart } from './cart'
import { isSealed, sealedFields } from './prescription'

// Reads a cart that was kept (POS-02/S51). One that is not right is never used and never lost: whoever asks gets it back.

/** null: it is right. Otherwise where it is wrong, such as .lines.0.quantity */
type Check = (x: unknown) => string | null

const is = (isRight: (x: unknown) => boolean): Check => (x) => (isRight(x) ? null : '')
const orNull = (check: Check): Check => (x) => (x === null ? null : check(x))
const at = (name: string | number, where: string | null) => (where === null ? null : `.${name}${where}`)
const list = (check: Check): Check => (x) => (Array.isArray(x) ? Array.from(x, (each, i) => at(i, check(each))).find((where) => where !== null) ?? null : '')
/** All of them and no others: a field that this version does not know may be one that matters. */
const fields = (all: Record<string, Check>): Check => (x) => {
  if (!isObject(x)) return ''
  const names = [...new Set([...Object.keys(all), ...Object.keys(x)])]
  return names.map((name) => at(name, Object.hasOwn(all, name) ? all[name]!(x[name]) : '')).find((where) => where !== null) ?? null
}

const id = is((x) => isWhole(x, 1))
const given = (isHow: (x: unknown) => boolean) => orNull(fields({ how: is(isHow), by: id, okBy: id }))

// What was seen is data of the device, which may be wrong as it is. The rules say so without failing. Only its fields are known.
const only = (names: readonly string[]) => fields(Object.fromEntries(names.map((name) => [name, is(() => true)])))
const answers = fields(Object.fromEntries([...topics.map((topic) => [topic, is((x) => isAnswer(topic, x))] as const), ['warfarin', is((x) => x === undefined || isOfWarfarin(x))]]))
const customer = orNull(fields({ key: is((x) => typeof x === 'string' && x !== ''), name: is((x) => typeof x === 'string') }))
const askedOf: Check = (x) => (x === 'several' ? null : orNull(fields({ key: is(isName), name: is(isName), isForAnother: is((its) => typeof its === 'boolean') }))(x))
const paperNames: Check = (x) => {
  const { of, ofBuyer, renamed } = x as Record<string, unknown>
  return at('of', is((its) => its === undefined || typeof its === 'string')(of)) ?? at('ofBuyer', is((its) => its === undefined || isName(its))(ofBuyer)) ?? at('renamed', is((its) => its === undefined || isWhole(its, 1))(renamed))
}
const cart = fields({
  version: is((x) => x === 1),
  id: is((x) => typeof x === 'string' && x !== ''),
  sellerId: id,
  nextKey: id,
  lines: list(fields({
    key: id, productId: id, unitId: id, quantity: is(isQuantity), given: given(isLineDiscount),
    picked: orNull(list(fields({ lotId: id, quantity: id }))), newLotExpiresOn: orNull(is((x) => typeof x === 'string')), was: is((x) => x === undefined || isWhole(x, 1)),
    saw: (x) => (x === undefined ? null : fields({ unitId: id, quantity: is(isQuantity), among: id, satang: orNull(is((n) => isWhole(n, 0))), isOther: is((n) => typeof n === 'boolean') })(x)),
  })),
  discount: given(isBillDiscount),
  seen: list(fields({ productId: id, at: is(Number.isSafeInteger), today: is((x) => typeof x === 'string'), topics: only(topicNames), product: only(productFields), units: list(only(unitFields)), lots: is(Array.isArray) })),
  receiver: is(isName), buyer: is(isName), isForAnother: is(isYesNo), customer, buyerCustomer: customer, answers,
  changedAt: orNull(is(Number.isSafeInteger)), areAnswersCleared: is((x) => typeof x === 'boolean'), askedOf,
  ownAnswers: orNull(fields({ answers, askedOf })),
  isPrescriptionGone: is((x) => typeof x === 'boolean'),
  prescription: orNull((x) => only([...sealedFields, 'keys', 'of', 'ofBuyer', 'renamed'])(x) ?? list(id)((x as { keys: unknown }).keys) ?? paperNames(x) ?? (isSealed(x) ? null : '')),
  // Who, when and how many is for the rules, which look at it each time.
  inDate: orNull(fields({ by: id, on: is((x) => typeof x === 'string'), items: list(fields({ productId: id, quantity: id, held: list(fields({ lotId: id, quantity: id })), numbers: is((x) => x === undefined || typeof x === 'string') })) })),
})

/** kept: as it was, also with its answers. Whoever holds on to it must not keep those for longer than withoutOldAnswers does. */
export type ReadCart = { cart: Cart; wrong: null } | { cart: null; wrong: string; kept: unknown }

export function readCart(kept: unknown): ReadCart {
  // Before there was a button or a field for these, nobody said them.
  const later = { inDate: null, customer: null, buyerCustomer: null, askedOf: null, ownAnswers: null, prescription: null, isPrescriptionGone: false }
  const isOlder = isObject(kept) && Object.keys(notAsked).every((name) => Object.hasOwn(later, name) || !Object.hasOwn(kept, name))
  const its = isObject(kept) ? { ...(isOlder ? notAsked : later), ...kept } : kept
  const wrong = cart(its) ?? unlike(its as unknown as Cart)
  return wrong === null ? { cart: its as unknown as Cart, wrong } : { cart: null, wrong, kept }
}

/** Fields that are right alone, and not together. */
function unlike({ lines, nextKey, seen }: Cart) {
  if (new Set(lines.map((l) => l.key)).size < lines.length) return '.lines'
  if (lines.some((l) => l.key >= nextKey)) return '.nextKey'
  const isSeen = new Set(seen.map((s) => s.productId)).size === seen.length && seen.every((s) => lines.some((l) => l.productId === s.productId)) && lines.every((l) => seen.some((s) => s.productId === l.productId && unitOf(s, l)))
  return isSeen ? null : '.seen'
}
