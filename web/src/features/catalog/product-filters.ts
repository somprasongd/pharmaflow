import type { ProductStatus } from '@/api/api.gen.schemas'
import { kinds, statuses } from './words'

export type Filters = { kind: string; status: ProductStatus | ''; unchecked: boolean; noPicture: boolean; noPrice: boolean }

/** Anybody can type an address, so what the form has no choice for does not count. */
export function filtersIn(search: string): Filters {
  const typed = new URLSearchParams(search)
  return {
    kind: kinds.find(([kind]) => kind === typed.get('kind'))?.[0] ?? '',
    status: statuses.find(([status]) => status === typed.get('status'))?.[0] ?? '',
    unchecked: typed.get('unchecked') === 'true',
    noPicture: typed.get('noPicture') === 'true',
    noPrice: typed.get('noPrice') === 'true',
  }
}

/** With the question mark, or nothing without a filter. */
export function searchOf({ kind, status, unchecked, noPicture, noPrice }: Filters) {
  const search = new URLSearchParams({ ...(kind && { kind }), ...(status && { status }), ...(unchecked && { unchecked: 'true' }), ...(noPicture && { noPicture: 'true' }), ...(noPrice && { noPrice: 'true' }) }).toString()
  return search && `?${search}`
}
