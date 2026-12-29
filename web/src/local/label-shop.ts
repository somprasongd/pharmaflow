import { isPharmacistHere } from '@pharmaflow/rules'
import { thaiDay } from './clock'
import type { SaleSet } from './sale-data'
import type { unlockStore } from './unlock-store'

// What a label says of the shop and of who hands over the drug, from what is on this device (test/scenarios/OFF-01.md, S378; docs/design/04-legal.md section 2).

/** Null is not known, and is never filled in with something else. pharmacists: everybody who is on duty on this device and in charge of the shop, or standing in, whoever came first at the top. Empty: nobody is. It chooses none of them. */
export interface ShopOnLabel { name: string | null; address: string | null; phone: string | null; pharmacists: { id: number; name: string }[] | null }
export type OnLabel = ShopOnLabel & { missing: ('name' | 'address' | 'phone' | 'pharmacists')[] }

/** set: null when this device has none. at: by the clock that bills are sold by. */
export async function shopOnLabel(store: Pick<ReturnType<typeof unlockStore>, 'duty' | 'approvers'>, set: Pick<SaleSet, 'shop'> | null, at: number): Promise<OnLabel> {
  const [duty, known] = await Promise.all([store.duty(), store.approvers()])
  const { name = null, addressShort: address = null, phone = null } = set?.shop ?? {}
  const { on, posts } = 'on' in duty ? duty : { on: null, posts: null }
  const people = known.is === 'people' ? known.people : null
  const isHere = (id: number) => isPharmacistHere(id, { staff: people!, onDuty: [id], posts, today: thaiDay(at) })
  // Without any of these nobody can tell who counts.
  const pharmacists = on?.length === 0 ? [] : on && posts && people && on.flatMap(({ staffId }) => people.filter(({ id }) => id === staffId && isHere(id)).map(({ id, name: its }) => ({ id, name: its })))
  const its: ShopOnLabel = { name, address, phone, pharmacists }
  return { ...its, missing: (['name', 'address', 'phone', 'pharmacists'] as const).filter((each) => !its[each]?.length) }
}
