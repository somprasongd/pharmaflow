import { takeLots, type LotInShop, type ProductToSell, type ShopPrice } from '@pharmaflow/rules'
import { CannotSell } from '@/api/api.gen.schemas'
import { isObject, isWhole, type ProductForSale, type UnitForSale } from './cart'
import { isTime } from './clock'
import { isOtherWay } from './paid'
import type { Added } from './new-product'
import { codesOf, lookIn, type Drugs } from './drug-data'
import { isRefused, type SaleProduct, type SaleUnit } from './products'
import { fields, id, is, list, NotRight, oneOf, orNull, text, yesOrNo, type Read } from './read'

// What a device keeps to sell without the server, and how it has to look (test/scenarios/OFF-01.md, from S27 on). The server
// sends it in this form (GET /api/sale-set), but for the times: see timed. There is no cost in it: the server checks that when it
// takes the bill. Times are milliseconds since 1970, and null is not known. A field that is not here is left out, so a cost that
// is sent all the same is never kept.

/** From which version of the store on (store.ts) each form is kept. What was kept in another one is not used. Whenever something in it is
 *  new or means something else it gets the next number, and the store one more version too. So a page with an older form lets go of the
 *  store, and two that are open at once never take the set away from each other. */
export const forms = { 'set 1': 1, 'set 2': 3 } as const
export const formKey = 'set 2' satisfies keyof typeof forms
export interface Till { shopId: number; deviceId: number }
export const isSame = (a: Till | undefined | null, b: Till | undefined | null) => a?.shopId === b?.shopId && a?.deviceId === b?.deviceId
/** Null: it does not say which. */
export const tillIn = (x: unknown): Till | null => (isObject(x) && isWhole(x.shopId, 1) && isWhole(x.deviceId, 1) ? { shopId: x.shopId, deviceId: x.deviceId } : null)

export interface UnitInShop extends SaleUnit, UnitForSale {}
/** What the gate for limited quantities counts with. onDay finds it. */
type OfTheCount = 'dosageForm' | 'baseUnit' | 'bottleMl'
/** One that is the same thing as another, and is not in the set any more (test/scenarios/POS-03.md, from S140 on). tillId: as in ProductInShop. unitId: what one of its base unit is of the other, and factor is that of this unit. */
export interface Replaced { productId: number; tillId?: string | undefined; unitId: number; factor: number }
/** Also one that this shop does not sell, so that a scan can say why. That one needs no prices and no lots. */
export interface ProductInShop extends Omit<SaleProduct, 'product' | 'stock' | 'units' | 'cannotSellBecause'> {
  /** How much is in one bottle. Null: not known. Missing: kept by a page from before 29 Dec 2026, or from a server before that. The server may know it by now, but this
   *  device does not until the product or a lot of it changes or the whole set comes again, and counts it as not known. */
  bottleMl?: number | null | undefined
  /** As a newer server says it, this and the kind may be ones that this page does not know. Then onDay says needs_update, and whether it is for sale. */
  cannotSellBecause: readonly string[]
  /** To tell whether a label that is kept is for what this product is now (label-store.ts). Null: not sold here. Missing: as bottleMl. */
  labelKey?: string | null | undefined
  /** The number that this device made for it, when somebody added it here during a sale. Missing: nobody did. */
  tillId?: string | undefined
  /** The picture that everybody sees. Missing: it has none, the shop shows none, or as bottleMl. */
  pictureId?: number | undefined
  /** One of the quick buttons of this shop. Missing: it is not, or as bottleMl. */
  isQuick?: boolean | undefined
  /** Those that this one is sold in place of now. Missing: there are none, or as bottleMl. */
  replaces?: readonly Replaced[] | undefined
  /** Of this and its lots, as the server gave it. It goes back as it is, to ask what changed (POST /api/sale-set/changes). */
  fingerprint: string
  product: Omit<ProductToSell, 'isForSale' | 'kind' | OfTheCount> & { kind: string | null }
  units: readonly UnitInShop[]
  /** Only of one that was added here and is put to those of the server when they are read (withAdded in added-products.ts). */
  added?: Added
}
export interface PayChannel {
  name: string
  method: string
  needsReference: boolean
  /** To whom the money goes, for a QR. Null: the shop did not say. Missing: kept before 29 Dec 2026, or from a server before that. It may be the number of an ID card, so it goes
   *  into no bill, log or text of an error. */
  promptpayId?: string | null | undefined
}
/** Of a shop that named none itself. */
export const firstChannels: readonly PayChannel[] = [['พร้อมเพย์', 'promptpay'], ['โอนเงิน', 'transfer'], ['บัตร', 'card']].map(([name = '', method = '']) => ({ name, method, needsReference: false }))
export interface SaleSettings extends Record<'drugBulkPrice' | 'drugItemDiscount' | 'drugBillDiscount' | 'needsShift', boolean | null> {
  /** In satang, for roundCash. Missing: kept before 28 Dec 2026, or from a server before that. Then nobody here knows whether the shop rounds, and it
   *  still sells without: so this needed no other form of the set. */
  cashRounding?: number | undefined
  /** Whether the shop wants pictures of products on the page to sell on. Missing: kept before 30 Dec 2026, or from a server before that. */
  showPictures?: boolean | undefined
  /** What the shop wants stricter: see SaleFacts, which has the same names. Missing: as showPictures, or nobody can read it. Then it is as if the shop did not
   *  want it, and the rest of the set stays of use. */
  blocksOverCeiling?: boolean | undefined
  asksPinAgain?: boolean | undefined
  /** Whether the server keeps a prescription apart from the bill. Anything but true: it may not, and none may be sent. */
  takesPrescriptions?: boolean | undefined
  /** Whether that prescription may have pictures. As takesPrescriptions. No page sends one yet. */
  takesPrescriptionPictures?: boolean | undefined
  /** Missing: the shop never said, or as blocksOverCeiling. Then there is no such time. */
  cutoffs?: Cutoffs | undefined
  /** Those in use, without cash. Missing as above, or none: firstChannels. method: as a newer server says it, one that this page does not know. */
  payChannels?: readonly PayChannel[] | undefined
}

/** When the shop wants its shifts cut (test/scenarios/PAY-08.md). minute: of the day in Thailand. weekdays: 1 is Monday and 7 is Sunday. since: no till cuts at a time of it before this. */
export interface Cutoffs { mode: 'cut' | 'remind'; times: readonly { minute: number; weekdays: readonly number[]; since: number }[] }

/** For the receipt, and for shop in the bill, which has the same names. The server checks the bill against it. */
export interface ShopInSet extends Record<'name' | 'legalName' | 'addressShort' | 'taxAddress' | 'phone' | 'licenseNo' | 'taxId' | 'taxBranch', string | null> {
  vatRegistered: boolean | null
  /** In hundredths of a percent. */
  vatRate: number | null
}

export interface SetInfo extends Till {
  /** Another one after the database of the server was restored. */
  epoch: string
  /** Only in what the server sends, as origin.ts keeps them. Missing: a server from before 28 Dec 2026. */
  installation?: string | undefined
  deviceAddedAt?: number | undefined
  /** How far the changes of the server are in it. Within an epoch it never goes down. */
  position: number
  serverTime: number
  settings: SaleSettings
  shop: ShopInSet
}
/** lotNo: as it is printed on the box. Null, or missing as with showPictures: not known. It is only shown, and gets into no cart and no bill. */
export interface LotInSet extends LotInShop { lotNo?: string | null | undefined }
export interface SaleSet extends SetInfo {
  products: readonly ProductInShop[]
  lots: readonly LotInSet[]
  /** Only in what a page holds (sale-pull.ts), as it comes and is kept apart. Null or missing: no drug can be checked. */
  drugs?: Drugs | null
}
/** What is not as in the set that the server was told of (POST /api/sale-set/changes). lots: all of those products, and what is here of them or
 *  of goneProducts goes. The settings are always all there. The counts are those of the whole set. */
export interface SaleChange extends SetInfo { products: readonly ProductInShop[]; lots: readonly LotInShop[]; goneProducts: readonly number[]; productCount: number; lotCount: number }

/** Has numbers and the name of the product, and never what was there instead. where: such as .units.0.prices.1.satang. not_all: it is
 *  not as many as the server said. */
export interface Wrong { what: 'set' | 'product' | 'lot'; id: number | null; name: string | null; because: 'not_right' | 'twice' | 'no_such_product' | 'not_all'; where: string }

const time = is<number>(Number.isSafeInteger)
/** The database keeps no larger one. */
const most = 2 ** 31 - 1
const count = is<number>((x) => isWhole(x, 0, most))

const kinds: Record<NonNullable<ProductToSell['kind']>, true> = { drug: true, herbal: true, medical_supply: true, supplement: true, food: true, cosmetic: true, household: true, other: true }
const isReason = (why: string): why is CannotSell => Object.values<string>(CannotSell).includes(why)

const orNone = <T>(read: Read<T>): Read<T | undefined> => (x) => (x === undefined ? undefined : read(x))
/** What is neither is not known, and keeps nobody from the rest. */
const ifYesOrNo: Read<boolean | undefined> = (x) => (typeof x === 'boolean' ? x : undefined)
const cutoffs = fields<Cutoffs>({ mode: oneOf({ cut: 'cut', remind: 'remind' }), times: list(fields({ since: is<number>(isTime), minute: is<number>((x) => isWhole(x, 0, 1439)), weekdays: is<number[]>((x) => Array.isArray(x) && x.length > 0 && x.every((day) => isWhole(day, 1, 7))) })) })
const ifCutoffs: Read<Cutoffs | undefined> = (x) => { try { return cutoffs(x) } catch { return undefined } }
const price = fields<ShopPrice>({ kind: is((x) => x === 'retail' || x === 'member'), minQty: id, satang: orNull(id), isTotal: yesOrNo, isCancelled: yesOrNo, startsAt: time })
const unit = fields<UnitInShop>({ id, name: text, factor: id, barcodes: list(fields({ barcode: text, isConfirmed: yesOrNo })), retiredAt: orNull(time), prices: list(price) })
const replaced = fields<Replaced>({ productId: id, tillId: orNone(text), unitId: id, factor: id })
/** One that nobody can read is left out, and keeps nobody from selling the product. */
const ifReplaced: Read<Replaced[] | undefined> = (x) => (Array.isArray(x) ? x.flatMap((each) => { try { return [replaced(each)] } catch { return [] } }) : undefined)
const product = fields<Omit<ProductInShop, 'added'>>({
  id, fingerprint: text, tradeName: text, nameTh: orNull(text), genericName: orNull(text), otherNames: list(text), strengthText: orNull(text), dosageForm: orNull(text), bottleMl: orNone(orNull(id)), labelKey: orNone(orNull(text)), tillId: orNone(text), pictureId: orNone(id), isQuick: orNone(yesOrNo), replaces: ifReplaced,
  cannotSellBecause: list(text), timesSold: orNull(count), units: list(unit),
  product: fields({ kind: orNull(text), needsPharmacist: yesOrNo, namedLikeDrug: yesOrNo, isInfantFormula: orNull(yesOrNo), legalClass: orNull(text), hasIngredient: orNull(yesOrNo) }),
})
const isLotDay = (day: unknown) => typeof day === 'string' && takeLots({ today: day, lots: [], lines: [] }).lines !== null
const lot = fields<LotInSet>({ id, productId: id, lotNo: orNone(orNull(text)), expiresOn: orNull(is(isLotDay)), sellable: count, quarantined: count, toDestroy: count })

const position = is<number>((x) => isWhole(x, 0))
const info = { shopId: id, deviceId: id, epoch: text, installation: orNone(text), deviceAddedAt: orNone(id), position, serverTime: is<number>(isTime), settings: fields<SaleSettings>({ drugBulkPrice: orNull(yesOrNo), drugItemDiscount: orNull(yesOrNo), drugBillDiscount: orNull(yesOrNo), needsShift: orNull(yesOrNo), cashRounding: orNone(count), showPictures: orNone(yesOrNo), blocksOverCeiling: ifYesOrNo, asksPinAgain: ifYesOrNo, takesPrescriptions: ifYesOrNo, takesPrescriptionPictures: ifYesOrNo, cutoffs: ifCutoffs, payChannels: orNone(list(fields<PayChannel>({ name: text, method: text, needsReference: yesOrNo, promptpayId: orNone(orNull(text)) }))) }),
  shop: fields<ShopInSet>({ name: orNull(text), legalName: orNull(text), addressShort: orNull(text), taxAddress: orNull(text), phone: orNull(text), licenseNo: orNull(text), taxId: orNull(text), taxBranch: orNull(text), vatRegistered: orNull(yesOrNo), vatRate: orNull(count) }) }
const anything = list((x) => x)

const names = new Set(['serverTime', 'retiredAt', 'startsAt', 'since'])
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
  const checked = readable(() => readSet(timed(x)))
  if (!checked.data) return checked
  const { productCount, lotCount } = x as Record<string, unknown>
  const wrong: Wrong[] = []
  if (productCount !== checked.data.products.length) wrong.push({ what: 'set', id: null, name: null, because: 'not_all', where: '.productCount' })
  if (lotCount !== checked.data.lots.length) wrong.push({ what: 'set', id: null, name: null, because: 'not_all', where: '.lotCount' })
  return wrong.length ? { data: null, wrong } : checked
}
/** What POST /api/sale-set/changes sent, as it came. Whether it fits what is kept is only known together with that. */
export const readChange = (x: unknown): Checked<SaleChange> =>
  readable(() => readAll(timed(x), fields({ ...info, products: anything, lots: anything, goneProducts: list(id), productCount: count, lotCount: count })))

/** Lists in lists without an end are too much for it. */
function readable<T>(read: () => Checked<T>): Checked<T> {
  try { return read() } catch { return { data: null, wrong: [{ what: 'set', id: null, name: null, because: 'not_right', where: '' }] } }
}

function readAll<T extends { products: unknown[]; lots: unknown[]; goneProducts?: number[] }>(x: unknown, read: Read<T>) {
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
  wrong.push(...twice('product', [...products, ...(all.goneProducts ?? []).map((gone) => ({ id: gone }))]), ...twice('lot', lots))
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
export interface ProductOnDay extends SaleProduct, ProductForSale { product: ProductToSell; units: readonly UnitInShop[]; cost: null; added?: Added; /** See standIns in merged-products.ts. */ isStandIn?: true }

/** The ways to pay besides cash that the page to pay on shows. */
export const channelsOf = ({ payChannels = [] }: Pick<SaleSettings, 'payChannels'>) => (payChannels.length ? payChannels.filter(({ method }) => isOtherWay(method)) : firstChannels)

/** today: the Thai day of the sale, from the clock (clock.ts). Ask again when it is another day: other lots have expired then. A product that
 *  cannot be read is not there, and all others are. */
export function onDay({ settings, products, lots, drugs }: Pick<SaleSet, 'settings' | 'products' | 'lots' | 'drugs'>, today: string) {
  const { drugBulkPrice, drugItemDiscount, drugBillDiscount, needsShift, cashRounding, blocksOverCeiling, asksPinAgain, takesPrescriptions } = settings
  const its = new Map<number, LotInShop[]>()
  for (const l of lots) if (isObject(l)) its.set(l.productId, [...(its.get(l.productId) ?? []), l])
  return {
    today, lots, lotNos: new Map(lots.flatMap((l): [number, string][] => (isObject(l) && l.lotNo ? [[l.id, l.lotNo]] : []))), drugBulkPrice: drugBulkPrice ?? undefined, drugItemDiscount: drugItemDiscount ?? undefined, drugBillDiscount: drugBillDiscount ?? undefined, needsShift: needsShift ?? undefined, blocksOverCeiling, asksPinAgain, takesPrescriptions,
    // null: not known, which is not the same as a shop that does not round.
    cashRounding: [0, 25, 50, 100].find((step) => step === cashRounding) ?? null, payChannels: channelsOf(settings),
    ...(drugs && { codes: codesOf(drugs.data), drugs: lookIn(drugs.data) }),
    products: new Map(products.flatMap((p): [number, ProductOnDay][] => {
      try { product(p) } catch { return [] }
      const isKnown = p.cannotSellBecause.every(isReason) && (p.product.kind === null || Object.hasOwn(kinds, p.product.kind))
      const why: SaleProduct['cannotSellBecause'] = [...p.cannotSellBecause.filter(isReason), ...(isKnown ? [] : ['needs_update' as const])]
      const isForSale = !why.some(isRefused)
      // The rules stop a kind that they do not know, and count it as one that may be a drug.
      const toSell = { ...p.product, kind: p.product.kind as ProductToSell['kind'], isForSale, dosageForm: p.dosageForm, baseUnit: baseUnitOf(p.units), bottleMl: p.bottleMl ?? null }
      return [[p.id, { ...p, cannotSellBecause: why, product: toSell, stock: stockOn(today, p.id, its.get(p.id) ?? (isForSale ? [] : null)), cost: null }]]
    })),
  }
}

/** What a tablet or a bottle is counted in. null: nobody can tell, as no unit or more than one name is for one of it. */
function baseUnitOf(units: readonly UnitInShop[]) {
  const its = new Set(units.flatMap(({ name, factor }) => (factor === 1 ? [name.trim()] : [])))
  return its.size === 1 ? [...its][0]! : null
}

/** null: not known, as no lots are sent for what is not for sale, or as one of them is wrong. The rule of the sale says what has expired. */
function stockOn(today: string, productId: number, lots: readonly LotInShop[] | null): SaleProduct['stock'] {
  const taken = lots && takeLots({ today, lots, lines: [{ productId, quantity: most, picked: null }] })
  if (!taken || taken.lines || taken.why !== 'short' || taken.wrongLots.length) return null
  const { missing, expired, keptApart } = taken.short[0]!
  return { sellable: most - missing, expired, keptApart }
}
