import type { CentralItem, CentralItemPage, CentralItemsCopied, Problem, ProductPrices } from '@/api/api.gen.schemas'
import { getCopyCentralItemsUrl, getFindCentralItemsUrl, getListProductPricesUrl, getSetProductPriceUrl } from '@/api/catalog'
import { askServer, json } from './ask'

// What the program knows of drugs, for whoever sells something that the shop does not have (test/scenarios/POS-03.md, from S52 on). Only the server has it, and
// nothing that is sold has to wait for it (ADR 0006).

export type CentralDrug = CentralItem
export interface FoundDrugs { drugs: CentralDrug[]; isMore: boolean; /** The name is the whole name of a drug. */ namesDrug: boolean }
/** product and unit: of the shop now, with that price unless somebody had set another one. why: it is not there, or nobody knows. */
export type AddedDrug = { product: number; unit: number; satang: number } | { why: string; /** The shop has it now. */ isHere?: boolean; /** What the shop counts it in, when that is another unit. */ itsUnit?: string | undefined }

const ask = (url: string, options: RequestInit = {}) => askServer(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000), ...options })

/** Whether the server searches a name as long as this one (findCentralItems in internal/modules/catalog). */
export const canSearch = (name: string) => [...name].length <= 100 && name.split(/\s+/).length <= 10
/** Null: it could not be searched. */
export async function findDrugs(name: string): Promise<FoundDrugs | null> {
  const { status, data } = await ask(getFindCentralItemsUrl({ q: name }))
  if (status !== 200) return null
  const { items, next, namesDrug = false } = data as CentralItemPage
  return { drugs: items.filter(({ kind }) => kind === 'drug'), isMore: !!next, namesDrug }
}
/** In milliseconds. Whoever sells waits no longer for a warning. */
const patience = 1_000
/** false also when nobody answers in time: the server looks again when it gets the bill. */
export const isDrugName = (name: string) => Promise.race([findDrugs(name).then((its) => !!its?.namesDrug), new Promise<false>((done) => { setTimeout(done, patience, false) })])

const refused = ({ status, data }: { status: number; data: unknown }) => {
  const { message, fields } = (data ?? {}) as Partial<Problem>
  return { why: status >= 400 && status < 500 && message ? [message, ...(fields ?? []).map((each) => each.message)].join(' · ') : 'ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดอีกครั้งได้ ยาตัวนี้จะไม่ถูกเพิ่มซ้ำ' }
}

/** Sent again it adds nothing twice, and changes no price that is there. */
export async function addDrug({ id, baseUnit }: CentralDrug, typedUnit: string, satang: number): Promise<AddedDrug> {
  const name = typedUnit
  // Never as confirmed: not all that a pharmacist would sign for is shown while somebody sells.
  const copied = await ask(getCopyCentralItemsUrl(), json({ items: [{ id, baseUnit: baseUnit ?? name }], sellHere: true, confirm: false }))
  if (copied.status !== 200) return refused(copied)
  const product = (copied.data as CentralItemsCopied).items[0]?.productId
  if (!product) return { why: 'ข้อมูลกลางของยานี้ใช้เพิ่มไม่ได้ ให้เพิ่มเองที่ สินค้า > รายการสินค้า' }
  const asked = await ask(getListProductPricesUrl(product))
  if (asked.status !== 200) return { ...refused(asked), isHere: true }
  const unit = (asked.data as ProductPrices).units.find(({ isBase }) => isBase)
  // Somebody else added it before, and the price was typed for another unit.
  if (unit?.name !== name) return { why: `ร้านมียานี้แล้ว และหน่วยเล็กที่สุดคือ ${unit?.name ?? 'ไม่ทราบ'} ใส่ราคาตามหน่วยนั้น`, isHere: true, itsUnit: unit?.name }
  if (!unit.now.some(({ priceType, minQty, priceSatang }) => priceType === 'retail' && minQty === 1 && priceSatang !== null)) {
    const set = await ask(getSetProductPriceUrl(product, unit.id), json({ version: unit.version, readAt: unit.readAt, unit: name, baseUnit: name, priceType: 'retail', minQty: 1, priceSatang: satang, isTotal: false }))
    if (set.status !== 204) return { ...refused(set), isHere: true }
  }
  return { product, unit: unit.id, satang }
}
