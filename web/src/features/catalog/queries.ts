import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { Product, ProductChoice, ProductUnit } from '@/api/api.gen.schemas'
import { getListProductChoicesQueryKey, getProduct, listProductChoices, listProductUnits } from '@/api/catalog'
import { UNKNOWN } from '@/ui/unknown'
import { inTime, loaded } from './words'

/** Long enough that a word is typed in one go, and too short to be noticed. */
const pause = 250

/** What was typed, once somebody stops typing for a moment. */
export function usePaused(typed: string) {
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), pause)
    return () => clearTimeout(timer)
  }, [typed])
  return q
}

/** units: those of just this version of the product. Undefined: nobody knows them, which is not the same as none. */
export type ProductSeen = Product & { units: ProductUnit[] | undefined }

export async function loadProduct(id: number, signal: AbortSignal): Promise<ProductSeen> {
  const [product, all] = await Promise.all([loaded(getProduct(id, { signal })), loaded(listProductUnits(id, { signal })).catch(() => undefined)])
  // Somebody may have saved between the two answers.
  return { ...product, units: all?.version === product.version ? all.units : undefined }
}

/** The codes of the central data. They change only with the program. */
export const useChoices = () => useQuery({
  queryKey: getListProductChoicesQueryKey(),
  queryFn: ({ signal }) => loaded(listProductChoices({ signal: AbortSignal.any([signal, inTime()]) })),
  retry: false,
  networkMode: 'always',
  staleTime: Infinity,
})

/** The central data has no Thai name for some, and nobody makes one up here: the code itself. */
export const nameIn = (choices: ProductChoice[] | undefined, code: string | null) => (code ? choices?.find((each) => each.code === code)?.nameTh ?? code : UNKNOWN)

/** With the one that it has now, which the list may not have. */
export function optionsOf(choices: ProductChoice[] | undefined, now: string | null): [string, string][] {
  const codes = (choices ?? []).map(({ code }) => code)
  return [['', UNKNOWN], ...[...codes, ...(now && !codes.includes(now) ? [now] : [])].map((code): [string, string] => [code, nameIn(choices, code)])]
}
