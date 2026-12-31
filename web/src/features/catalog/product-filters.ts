import type { ProductStatus } from '@/api/api.gen.schemas'
import { kinds, statuses } from './words'

export type Filters = { kind: string; status: ProductStatus | ''; unchecked: boolean; noPicture: boolean; noPrice: boolean; fromTill: boolean; /** Only these: those of a kind of pending work. */ ids: number[] }

/** Anybody can type an address, so what the form has no choice for does not count. */
export function filtersIn(search: string): Filters {
  const typed = new URLSearchParams(search)
  return {
    kind: kinds.find(([kind]) => kind === typed.get('kind'))?.[0] ?? '',
    status: statuses.find(([status]) => status === typed.get('status'))?.[0] ?? '',
    unchecked: typed.get('unchecked') === 'true',
    noPicture: typed.get('noPicture') === 'true',
    noPrice: typed.get('noPrice') === 'true',
    fromTill: typed.get('fromTill') === 'true',
    ids: typed.getAll('ids').filter((id) => /^[1-9]\d{0,14}$/.test(id)).slice(0, 100).map(Number),
  }
}

/** The product to open at once: one of the pending work that was pressed. It is no filter, so it goes from the address with the first change. */
export const openIn = (search: string) => filtersIn(search).ids.find((id) => `${id}` === new URLSearchParams(search).get('open'))

/** With the question mark, or nothing without a filter. */
export function searchOf({ kind, status, unchecked, noPicture, noPrice, fromTill, ids }: Filters) {
  const search = new URLSearchParams([...Object.entries({ ...(kind && { kind }), ...(status && { status }), ...(unchecked && { unchecked: 'true' }), ...(noPicture && { noPicture: 'true' }), ...(noPrice && { noPrice: 'true' }), ...(fromTill && { fromTill: 'true' }) }), ...ids.map((id) => ['ids', `${id}`])]).toString()
  return search && `?${search}`
}
