import type { ProductToSell } from '@/api/api.gen.schemas'
import { listProducts } from '@/api/catalog'
import { loaded } from '@/ui/answers'
import { productName } from '@/ui/unknown'
import { most, type Found } from './search-pick'

/** Also what only waits to be sold here, so that nobody adds it again. It has room in the list next to many that are sold here. */
export async function findProducts(q: string, signal: AbortSignal): Promise<Found<ProductToSell>> {
  const [here, waiting] = await Promise.allSettled([loaded(listProducts({ q }, { signal })), loaded(listProducts({ q, status: 'not_in_shop' }, { signal }))])
  if (here.status === 'rejected' && waiting.status === 'rejected') throw here.reason
  const [sold, others] = [here, waiting].map((each) => (each.status === 'fulfilled' ? each.value.products : [])) as [ProductToSell[], ProductToSell[]]
  const room = most - Math.min(others.length, most / 2)
  const lacks = here.status === 'rejected' ? 'ค้นตัวที่สาขานี้ขายอยู่ไม่ได้' : waiting.status === 'rejected' ? 'ค้นตัวที่สาขานี้ยังไม่ได้เปิดขายไม่ได้' : undefined
  return { items: [...sold.slice(0, room), ...others, ...sold.slice(room)], lacks }
}

export const productWords = (one: ProductToSell) => [productName(one), one.nameTh, one.genericName, one.cannotSellBecause.includes('not_in_shop') && 'สาขานี้ยังไม่ได้เปิดขาย'].filter(Boolean).join(' · ')
