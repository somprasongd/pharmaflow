import { takeLots, type LotInShop, type ProductToSell, type ShopPrice } from '@pharmaflow/rules'
import { CannotSell } from '@/api/api.gen.schemas'
import { isObject, isWhole, type ProductForSale, type UnitForSale } from './cart'
import { isTime } from './clock'
import { isRefused, type SaleProduct, type SaleUnit } from './products'

// What a device keeps to sell without the server, and how it has to look (test/scenarios/OFF-01.md, from S27 on). The server
// sends it in this form (GET /api/sale-set), but for the times: see timed. There is no cost in it: the server checks that when it
// takes the bill. Times are milliseconds since 1970, and null is not known. A field that is not here is left out, so a cost that
// is sent all the same is never kept.

/** The number of this form goes up whenever something in it is new or means something else. What was kept in another one is not used. */
export const formKey = 'set 2'
export interface Till { shopId: number; deviceId: number }
/** Null: it does not say which. */
export const tillIn = (x: unknown): Till | null => (isObject(x) && isWhole(x.shopId, 1) && isWhole(x.deviceId, 1) ? { shopId: x.shopId, deviceId: x.deviceId } : null)

export interface UnitInShop extends SaleUnit, UnitForSale {}
/** Also one that this shop does not sell, so that a scan can say why. That one needs no prices and no lots. */
export interface ProductInShop extends Omit<SaleProduct, 'stock' | 'units' | 'cannotSellBecause'> {
  /** As a newer server says it, this and the kind may be ones that this page does not know. Then onDay says needs_update, and whether it is for sale. */
  cannotSellBecause: readonly string[]
  /** Of this and its lots, as the server gave it. It goes back as it is, to ask what changed (POST /api/sale-set/changes). */
  fingerprint: string
  product: Omit<ProductToSell, 'isForSale' | 'kind'> & { kind: string | null }
  units: readonly UnitInShop[]
}
export type SaleSettings = Record<'drugBulkPrice' | 'drugItemDiscount' | 'drugBillDiscount' | 'needsShift', boolean | null>

/** For the receipt, and for shop in the bill, which has the same names. The server checks the bill against it. */
export interface ShopInSet extends Record<'name' | 'legalName' | 'addressShort' | 'taxAddress' | 'phone' | 'licenseNo' | 'taxId' | 'taxBranch', string | null> {
  vatRegistered: boolean | null
  /** In hundredths of a percent. */
  vatRate: number | null
}

export interface SetInfo extends Till {
  /** Another one after the database of the server was restored. */
  epoch: string
  /** How far the changes of the server are in it. Within an epoch it never goes down. */
  position: number
  serverTime: number
  settings: SaleSettings
  shop: ShopInSet
}
export interface SaleSet extends SetInfo { products: readonly ProductInShop[]; lots: readonly LotInShop[] }
/** Only what is new or not the same any more since the position from. The settings are always all there. */
export interface SaleChange extends SaleSet { from: number; goneProducts: readonly number[]; goneLots: readonly number[] }

/** Has numbers and the name of the product, and never what was there instead. where: such as .units.0.prices.1.satang. not_all: it is
 *  not as many as the server said. */
export interface Wrong { what: 'set' | 'product' | 'lot'; id: number | null; name: string | null; because: 'not_right' | 'twice' | 'no_such_product' | 'not_all'; where: string }

class NotRight extends Error {
  constructor(readonly where: string) { super('not right') }
}
/** Gives what it knows of x, or throws NotRight. */
type Read<T> = (x: unknown) => T

const is = <T>(isRight: (x: unknown) => boolean): Read<T> => (x) => {
  if (!isRight(x)) throw new NotRight('')
  return x as T
}
const orNull = <T>(read: Read<T>): Read<T | null> => (x) => (x === null ? null : read(x))
function at<T>(name: string | number, x: unknown, read: Read<T>) {
  try { return read(x) } catch (e) { throw e instanceof NotRight ? new NotRight(`.${name}${e.where}`) : e }
}
const list = <T>(read: Read<T>): Read<T[]> => (x) => Array.from(is<unknown[]>(Array.isArray)(x), (each, i) => at(i, each, read))
/** A new field in one of the types does not compile until it is read here. */
const fields = <T>(all: { [Name in keyof T]-?: Read<T[Name]> }): Read<T> => (x) => {
  const from = is<Record<string, unknown>>(isObject)(x)
  return Object.fromEntries(Object.entries<Read<unknown>>(all).map(([name, read]) => [name, at(name, from[name], read)])) as T
}

const id = is<number>((x) => isWhole(x, 1))
const text = is<string>((x) => typeof x === 'string' && x.trim() !== '')
const yesOrNo = is<boolean>((x) => typeof x === 'boolean')
const time = is<number>(Number.isSafeInteger)
/** The database keeps no larger one. */
const most = 2 ** 31 - 1
const count = is<number>((x) => isWhole(x, 0, most))

const kinds: Record<NonNullable<ProductToSell['kind']>, true> = { drug: true, herbal: true, medical_supply: true, supplement: true, food: true, cosmetic: true, household: true, other: true }
const isReason = (why: string): why is CannotSell => Object.values<string>(CannotSell).includes(why)

const price = fields<ShopPrice>({ kind: is((x) => x === 'retail' || x === 'member'), minQty: id, satang: orNull(id), isTotal: yesOrNo, isCancelled: yesOrNo, startsAt: time })
const unit = fields<UnitInShop>({ id, name: text, factor: id, barcodes: list(fields({ barcode: text, isConfirmed: yesOrNo })), retiredAt: orNull(time), prices: list(price) })
const product = fields<ProductInShop>({
  id, fingerprint: text, tradeName: text, nameTh: orNull(text), genericName: orNull(text), otherNames: list(text), strengthText: orNull(text), dosageForm: orNull(text),
  cannotSellBecause: list(text), timesSold: orNull(count), units: list(unit),
  product: fields({ kind: orNull(text), needsPharmacist: yesOrNo, namedLikeDrug: yesOrNo, isInfantFormula: orNull(yesOrNo), legalClass: orNull(text), hasIngredient: orNull(yesOrNo) }),
})
const isLotDay = (day: unknown) => typeof day === 'string' && takeLots({ today: day, lots: [], lines: [] }).lines !== null
const lot = fields<LotInShop>({ id, productId: id, expiresOn: orNull(is(isLotDay)), sellable: count, quarantined: count, toDestroy: count })

const position = is<number>((x) => isWhole(x, 0))
const info = { shopId: id, deviceId: id, epoch: text, position, serverTime: is<number>(isTime), settings: fields<SaleSettings>({ drugBulkPrice: orNull(yesOrNo), drugItemDiscount: orNull(yesOrNo), drugBillDiscount: orNull(yesOrNo), needsShift: orNull(yesOrNo) }),
  shop: fields<ShopInSet>({ name: orNull(text), legalName: orNull(text), addressShort: orNull(text), taxAddress: orNull(text), phone: orNull(text), licenseNo: orNull(text), taxId: orNull(text), taxBranch: orNull(text), vatRegistered: orNull(yesOrNo), vatRate: orNull(count) }) }
const anything = list((x) => x)

const names = new Set(['serverTime', 'retiredAt', 'startsAt'])
/** What the server sent (GET /api/sale-set), with its times as they are here. One that is no date-time becomes NaN, which nothing takes. */
export function timed(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(timed)
  if (!isObject(x)) return x
  return Object.fromEntries(Object.entries(x).map(([name, value]) => [name, names.has(name) && typeof value === 'string' ? timeOf(value) : timed(value)]))
}
function timeOf(said: string) {
  const [parsed, day] = [/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(said) ? Date.parse(said) : NaN, said.slice(0, 10)]
  // A browser reads 30 February as 2 March.
  return !Number.isNaN(parsed) && new Date(day).toISOString().startsWith(day) ? parsed : NaN
}

export type Checked<T> = { data: T; wrong: null } | { data: null; wrong: Wrong[] }

/** All of it is right, or none is taken. */
export function readSet(x: unknown): Checked<SaleSet> {
  const checked = readAll(x, fields({ ...info, products: anything, lots: anything }))
  return checked.data ? together(checked.data) : checked
}
/** What GET /api/sale-set sent, as it came. A set that lost something on the way is not taken for all of it. */
export function readSent(x: unknown): Checked<SaleSet> {
  let checked: Checked<SaleSet>
  // Lists in lists without an end are too much for it.
  try { checked = readSet(timed(x)) } catch { return { data: null, wrong: [{ what: 'set', id: null, name: null, because: 'not_right', where: '' }] } }
  if (!checked.data) return checked
  const { productCount, lotCount } = x as Record<string, unknown>
  const wrong: Wrong[] = []
  if (productCount !== checked.data.products.length) wrong.push({ what: 'set', id: null, name: null, because: 'not_all', where: '.productCount' })
  if (lotCount !== checked.data.lots.length) wrong.push({ what: 'set', id: null, name: null, because: 'not_all', where: '.lotCount' })
  return wrong.length ? { data: null, wrong } : checked
}
/** Whether it fits what is kept is only known together with that. */
export const readChange = (x: unknown): Checked<SaleChange> =>
  readAll(x, fields({ ...info, products: anything, lots: anything, from: position, goneProducts: list(id), goneLots: list(id) }))

function readAll<T extends { products: unknown[]; lots: unknown[]; goneProducts?: number[]; goneLots?: number[] }>(x: unknown, read: Read<T>) {
  const wrong: Wrong[] = []
  const take = <Each>(what: Wrong['what'], each: unknown, readOne: Read<Each>): Each[] => {
    try { return [readOne(each)] } catch (e) {
      if (!(e instanceof NotRight)) throw e
      const { id: its = null, tradeName = null } = what !== 'set' && isObject(each) ? each : {}
      wrong.push({ what, id: isWhole(its, 1) ? its : null, name: typeof tradeName === 'string' ? tradeName : null, because: 'not_right', where: e.where })
      return []
    }
  }
  const [all] = take('set', x, read)
  if (!all) return { data: null, wrong }
  const products = all.products.flatMap((each) => take('product', each, product))
  const lots = all.lots.flatMap((each) => take('lot', each, lot))
  wrong.push(...twice('product', [...products, ...(all.goneProducts ?? []).map((gone) => ({ id: gone }))]), ...twice('lot', [...lots, ...(all.goneLots ?? []).map((gone) => ({ id: gone }))]))
  return wrong.length ? { data: null, wrong } : { data: { ...all, products, lots }, wrong: null }
}

/** What is right alone, and not together. */
export function together(set: SaleSet): Checked<SaleSet> {
  const products = new Set(set.products.map((p) => p.id))
  const units = new Set<number>()
  const wrong: Wrong[] = set.products.flatMap(({ id: its, tradeName: name, units: all }) => all.flatMap((u, i): Wrong[] => {
    if (!units.has(u.id)) { units.add(u.id); return [] }
    return [{ what: 'product', id: its, name, because: 'twice', where: `.units.${i}.id` }]
  }))
  for (const l of set.lots) if (!products.has(l.productId)) wrong.push({ what: 'lot', id: l.id, name: null, because: 'no_such_product', where: '.productId' })
  return wrong.length ? { data: null, wrong } : { data: set, wrong: null }
}

function twice(what: 'product' | 'lot', all: readonly { id: number; tradeName?: string }[]): Wrong[] {
  const seen = new Set<number>()
  return all.flatMap(({ id: its, tradeName: name = null }): Wrong[] => (seen.size < seen.add(its).size ? [] : [{ what, id: its, name, because: 'twice', where: '.id' }]))
}

/** For the search and for the cart, both without another conversion. */
export interface ProductOnDay extends SaleProduct, ProductForSale { units: readonly UnitInShop[]; cost: null }

/** today: the Thai day of the sale, from the clock (clock.ts). Ask again when it is another day: other lots have expired then. A product that
 *  cannot be read is not there, and all others are. */
export function onDay({ settings, products, lots }: Pick<SaleSet, 'settings' | 'products' | 'lots'>, today: string) {
  const { drugBulkPrice, drugItemDiscount, drugBillDiscount, needsShift } = settings
  const its = new Map<number, LotInShop[]>()
  for (const l of lots) if (isObject(l)) its.set(l.productId, [...(its.get(l.productId) ?? []), l])
  return {
    today, lots, drugBulkPrice: drugBulkPrice ?? undefined, drugItemDiscount: drugItemDiscount ?? undefined, drugBillDiscount: drugBillDiscount ?? undefined, needsShift: needsShift ?? undefined,
    products: new Map(products.flatMap((p): [number, ProductOnDay][] => {
      try { product(p) } catch { return [] }
      const isKnown = p.cannotSellBecause.every(isReason) && (p.product.kind === null || Object.hasOwn(kinds, p.product.kind))
      const why: SaleProduct['cannotSellBecause'] = [...p.cannotSellBecause.filter(isReason), ...(isKnown ? [] : ['needs_update' as const])]
      const isForSale = !why.some(isRefused)
      // The rules stop a kind that they do not know, and count it as one that may be a drug.
      const toSell = { ...p.product, kind: p.product.kind as ProductToSell['kind'], isForSale }
      return [[p.id, { ...p, cannotSellBecause: why, product: toSell, stock: stockOn(today, p.id, its.get(p.id) ?? (isForSale ? [] : null)), cost: null }]]
    })),
  }
}

/** null: not known, as no lots are sent for what is not for sale, or as one of them is wrong. The rule of the sale says what has expired. */
function stockOn(today: string, productId: number, lots: readonly LotInShop[] | null): SaleProduct['stock'] {
  const taken = lots && takeLots({ today, lots, lines: [{ productId, quantity: most, picked: null }] })
  if (!taken || taken.lines || taken.why !== 'short' || taken.wrongLots.length) return null
  const { missing, expired, keptApart } = taken.short[0]!
  return { sellable: most - missing, expired, keptApart }
}
