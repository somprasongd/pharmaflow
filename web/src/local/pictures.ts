import { getFile } from '@/api/files'
import { loaded } from '@/ui/answers'
import type { Source } from '@/ui/small-picture'
import { forFile, readable } from '@/ui/stored-file'
import type { SaleSet } from './sale-data'

// Where the page to sell on finds the picture of a product: on this device first, and else at the server (test/scenarios/POS-01.md, from S45 on).

/** Where the picture of a product is. Undefined: it has none that may be shown. */
export type Pictures = (productId: number) => Source | undefined

/** After a restore the same number may be the picture of another product, so one of another database than the set is none (POS-01/S48). */
async function ofServer(id: number, epoch: string, signal: AbortSignal) {
  const asked = getFile('product_picture', id, { cache: 'no-store', signal: AbortSignal.any([signal, forFile()]) })
  const picture = await loaded(readable(asked))
  // With a code, so that this one waits for the next set and holds up no other.
  if ((await asked).headers.get('PharmaFlow-Epoch') !== epoch) throw new Error('of another database', { cause: { code: 'other_epoch' } })
  return picture
}

/** Undefined: the shop shows no pictures, so the page to sell on keeps no room for them. read: that of picture-store.ts. */
export function picturesOf(set: SaleSet, read: (set: SaleSet, productId: number) => Promise<Blob | null>): Pictures | undefined {
  const ids = new Map(set.products.flatMap(({ id, pictureId }) => (pictureId === undefined ? [] : [[id, pictureId] as const])))
  if (!ids.size || set.settings.showPictures === false) return undefined
  return (productId) => {
    const id = ids.get(productId)
    return id === undefined ? undefined : { queryKey: ['till picture', set.epoch, id], kept: () => read(set, productId), queryFn: ({ signal }) => ofServer(id, set.epoch, signal) }
  }
}
