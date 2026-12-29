import { plainText } from '@/ui/answers'
import { isObject, isWhole } from './cart'
import { isTime, thaiTime } from './clock'
import type { Here } from './origin'

// A product that somebody added while they sold, until the server has it (test/scenarios/POS-03.md, from S29 on). Each bill that sells it
// says all of it again, so it does not matter which one comes first, or whether what is kept here is gone by then. added-products.ts puts it to those of the server.

/** id: of this device, for the product and for its one unit. satang: for one. by and at: who added it, and when. */
export interface NewProduct { id: number; name: string; unit: string; satang: number; barcode: string | null; by: number | null; at: number }
export type AddedRow = Here & NewProduct
/** real: the one that is sold in its place now. Null: there is none yet. hides: the same thing in other shops of the owner, which this one does not sell.
 *  drugs: those with its barcode that are or may be a drug, also when nobody confirmed the barcode, and real when it is one. With one of them it is not sold. */
export type Added = NewProduct & { real: InShop | null; hides: readonly number[]; drugs: readonly InShop[] }
export interface InShop { product: number; unit: number }
/** In a bill, as the server reads it (internal/modules/sale/new_product.go). */
export interface SentProduct { id: string; name: string; unit: string; satang: number; barcode: string | null; by: number | null; at: string }

// The number of a line and the UUID that the server knows it by are the same 48 random bits, so neither can come to belong to another product.
// The server never gives a number as high as these.
const first = 2 ** 52
export const isNew = (id: number) => id >= first
export const newId = () => crypto.getRandomValues(new Uint8Array(6)).reduce((n, byte) => n * 256 + byte, 0) + first
export const uuidOf = (id: number) => (id - first).toString(16).padStart(12, '0').replace(/^(.{8})/, '$1-') + '-4000-8000-000000000000'
/** The numbers of a line of a bill as the cart has them. */
export const numbersIn = ({ product, unit, newProduct }: { product: number; unit: number; newProduct?: string | undefined }) => {
  const its = newProduct === undefined ? null : Number.parseInt(newProduct.replaceAll('-', '').slice(0, 12), 16) + first
  return { product: its ?? product, unit: its ?? unit }
}
/** The numbers of a line of the cart as the bill has them. */
export const numbersFor = (product: number, unit: number) => (isNew(product) ? { product: 0, unit: 0, newProduct: uuidOf(product) } : { product, unit })
export const sentOf = ({ id, name, unit, satang, barcode, by, at }: NewProduct): SentProduct => ({ id: uuidOf(id), name, unit, satang, barcode, by, at: thaiTime(at) })

/** As the server takes them (org.Detail and MostSatang). */
export const [longestName, longestUnit, mostSatang] = [200, 50, 100_000_000]
const isText = (x: unknown, most: number): x is string => typeof x === 'string' && x !== '' && plainText(x) === x && [...x].length <= most
const sum = (digits: string, weight: (i: number) => number) => [...digits].reduce((n, digit, i) => n + Number(digit) * weight(i), 0)
/** What is on the box, when the server takes it as a barcode. wrong: it is none. forbidden: it may be the number of an ID card (likeCitizenID in internal/modules/catalog). */
export function barcodeIn(typed: string): { code: string } | { because: 'wrong' | 'forbidden' } {
  const code = typed.replace(/\s/g, '')
  if (!/^(\d{8}|\d{12,14})$/.test(code) || sum(code.padStart(14, '0'), (i) => (i % 2 ? 1 : 3)) % 10) return { because: 'wrong' }
  const isCard = /^(?!885)[1-8]\d{12}$/.test(code) && (11 - (sum(code.slice(0, 12), (i) => 13 - i) % 11)) % 10 === Number(code[12])
  return isCard ? { because: 'forbidden' } : { code }
}

/** As it is kept. Another round of plainText may still change what one gave, and then nobody could read it. */
export function nameIn(typed: string) {
  let [before, name] = [typed, plainText(typed)]
  for (let i = 0; i < 9 && name !== before; i++) [before, name] = [name, plainText(name)]
  return name
}
/** What is kept here and can be read. */
export const isAdded = (x: unknown): x is AddedRow => isObject(x) && isWhole(x.id, first) && isText(x.name, longestName) && isText(x.unit, longestUnit) && isWhole(x.satang, 1, mostSatang)
  && (x.barcode === null || (typeof x.barcode === 'string' && 'code' in barcodeIn(x.barcode))) && (x.by === null || isWhole(x.by, 1)) && isTime(x.at)
