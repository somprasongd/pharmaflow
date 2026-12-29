import { lacksPart, readDrugs, type Drugs } from './drug-data'
import type { Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import type { Failed, Store } from './store'

// Keeps what drugs are checked with: all of it or nothing (test/scenarios/OFF-01.md, from S86 on). It asks no server.

/** The number goes up whenever something in the data means something else. What was kept in another form is not used. For something new that the rest can do
 *  without, versionOf is enough, and the rest is used until all of it came. */
const formKey = 'drugs 1'
/** mark: another one each time that something is kept. The version of the server says whether two are the same, and not which is newer. */
type Row = Drugs & { key: typeof formKey; mark: number }
/** An older page keeps the version of the server with a set that it read without a part that is newer. That is another set, so all of it is asked for, once: what this
 *  page keeps always says something of every part (drug-data.ts). */
const versionOf = ({ version, data }: Row) => (lacksPart(data) ? `${version} of an older page` : version)
/** What was here when the server was asked. version: the one to tell the server, or null. */
export interface AskedDrugs { mark: number | null; version: string | null }
/** unclear: another tab kept or cleared something since the server was asked, so this may be the older one. Then ask again. where: what is
 *  wrong with the answer, never what was there instead. */
export type SavedDrugs = { is: 'saved' } | { is: 'refused'; because: 'unclear' | 'other_till' } | { is: 'refused'; because: 'wrong'; where: string } | Failed

const refused = <Why extends string>(because: Why) => ({ is: 'refused' as const, because })

export function drugStore({ db, inOne }: Pick<Store, 'db' | 'inOne'>) {
  const [rows, drugs] = [db.table<TillRow, string>('sale'), db.table<Row, string>('drugs')]

  return {
    /** Before the server is asked. */
    asking: () => inOne('r', [drugs], async (): Promise<AskedDrugs> => {
      const kept = await drugs.get(formKey)
      return { mark: kept?.mark ?? null, version: kept ? versionOf(kept) : null }
    }),

    /** sent: what the server answered, as it came. Whose browser this is was said with the set to sell with. */
    async take(sent: unknown, asked: AskedDrugs): Promise<SavedDrugs> {
      const { its, where } = readDrugs(sent)
      if (!its) return { ...refused('wrong'), where }
      return inOne('rw', [rows, drugs], async (): Promise<SavedDrugs> => {
        if (!isSame(await rows.get('till'), its)) return refused('other_till')
        const kept = await drugs.get(formKey)
        // When nothing was kept since the server was asked, the answer is the newer one.
        if ((kept?.mark ?? null) !== asked.mark) return refused('unclear')
        const { data, version, centralVersion } = its
        if (!data && version !== kept?.version) return { ...refused('wrong'), where: '.version' }
        if (!data && centralVersion === kept!.centralVersion) return { is: 'saved' }
        // One row, so there is never half of it. Also over one in another form.
        await drugs.clear()
        await drugs.put({ key: formKey, mark: Math.random(), shopId: its.shopId, deviceId: its.deviceId, version, centralVersion, data: data ?? kept!.data })
        return { is: 'saved' }
      })
    },

    /** Null: there is none of this till, so no drug can be checked. */
    read: (who: Till) => inOne('r', [drugs], async (): Promise<Drugs | null> => {
      const kept = await drugs.get(formKey)
      if (!kept || !isSame(kept, who)) return null
      const { key: _, mark: __, ...its } = kept
      return { ...its, version: versionOf(kept) }
    }),
  }
}
