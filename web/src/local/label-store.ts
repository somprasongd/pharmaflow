import { LabelAudience, LabelDoseSource, LabelLineField, LabelPhrasePart, NoLabel, type ChosenLabel, type DrugLabel, type LabelLine, type LabelPhrase, type LabelPhrases, type LabelSet, type LabelSource, type LabelsOfProduct as SentLabels, type LabelWarning } from '@/api/api.gen.schemas'
import { isWhole } from './cart'
import { fields, id, is, list, NotRight, oneOf, orNull, text, yesOrNo } from './read'
import type { SaleSet, Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import type { Failed, Store } from './store'

// Keeps the labels that may be needed without the server: the texts and which product has which, both or nothing (test/scenarios/OFF-01.md, from S370 on). It asks no
// server. Nobody holds the texts, some 3 MB: whoever prints one reads those of one product.

const months = orNull(is<number>((x) => isWhole(x, 0)))
const label = fields<DrugLabel>({
  code: text, release: id, isChecked: yesOrNo, name: text, audience: oneOf(LabelAudience), minAgeMonths: months, maxAgeMonths: months, doseSource: oneOf(LabelDoseSource), hasUnsourced: yesOrNo, note: orNull(text),
  lines: list(fields<Pick<LabelLine, 'field' | 'text'>>({ field: oneOf(LabelLineField), text })), hasDose: yesOrNo, usedFor: orNull(text), howToUse: orNull(text), warnings: orNull(text), notice: orNull(text),
  sources: list(fields<LabelSource>({ kind: text, title: text, url: text, section: orNull(text) })),
})
const chosen = list(fields<ChosenLabel>({ code: text, audience: oneOf(LabelAudience), symptom: orNull(text), version: id }))
/** isToChooseAgain: undefined: a server or a page from before it was said. Then nobody knows it. */
type LabelsOfProduct = Omit<SentLabels, 'isToChooseAgain'> & { isToChooseAgain: boolean | undefined }
const product = fields<LabelsOfProduct>({ id, labelKey: text, labels: list(text), toChoose: list(text), noneBecause: orNull(oneOf(NoLabel)), chosen: (x) => (x === undefined ? [] : chosen(x)), isToChooseAgain: (x) => (x === undefined ? x : yesOrNo(x)) })
const phrases = fields<LabelPhrases>({ phrases: list(fields<LabelPhrase>({ code: text, part: oneOf(LabelPhrasePart), text, marks: list(text) })), warnings: list(fields<LabelWarning>({ id, text })) })
/** toTick: null: a server from before it was said. */
type Labels = Omit<LabelSet, 'products' | 'toTick'> & { products: LabelsOfProduct[] | null; toTick: LabelPhrases | null }
const all = fields<Labels>({ shopId: id, deviceId: id, textsVersion: text, texts: orNull(list(label)), productsVersion: text, products: orNull(list(product)), toTick: (x) => (x === undefined ? null : phrases(x)) })

/** The number goes up whenever something in it means something else. What was kept in another form is not used. */
const formKey = 'labels 1'
export type TickList = LabelPhrases
/** All but the texts, and how many there have to be. toTick: not there: kept by a page from before it was said, so it is asked for. mark: another one each time that something is kept. from, until: by the clock of the server, when to ask again whatever happens. */
interface HeadRow extends Till, Pick<LabelSet, 'textsVersion' | 'productsVersion'> { key: typeof formKey; mark: number; texts: number; products: LabelsOfProduct[]; toTick?: LabelPhrases | null; epoch: string; central: number | null; from: number; until: number }
interface TextRow { key: string; label: DrugLabel }
const keyOf = (code: string) => `text ${code}`

/** It is asked for again after this long, and up to twice that, another time on each device: the server has to look at every product to say that nothing is new. */
export const spacing = 2 * 3_600_000

/** What was here when the server was asked, and what for. The versions are what to tell it. mark unread: it is here and cannot be read, so that all that comes takes its place. */
export interface AskedLabels extends Pick<HeadRow, 'epoch' | 'central' | 'from'> { mark: number | null | 'unread'; haveTexts?: string; haveProducts?: string }
/** As SavedDrugs (drug-store.ts). */
export type SavedLabels = { is: 'saved' } | { is: 'refused'; because: 'unclear' | 'other_till' } | { is: 'refused'; because: 'wrong'; where: string } | Failed
/** noneBecause: why labels is empty. asOf: when the server last said that these are the labels, by its clock. unknown is not that there is none. not_kept: they never came. unread: they are here and cannot be read. other_product: they are not for what this product is in the set to sell with, as one of the two is older. */
export type LabelsHere = { is: 'known'; labels: DrugLabel[]; toChoose: DrugLabel[]; noneBecause: NoLabel | null; asOf: number; /** What a pharmacist chose, each in labels or toChoose too. Not there: nothing. Null: this device does not know it yet, so nothing may come up by itself, nor while isToChooseAgain. */ chosen?: ChosenLabel[] | null; /** Something was chosen or written and is not used any more. */ isToChooseAgain?: boolean } | { is: 'unknown'; because: 'not_kept' | 'unread' | 'other_product' }

const refused = <Why extends string>(because: Why) => ({ is: 'refused' as const, because })
const wrong = (where: string) => ({ ...refused('wrong'), where })
const unknown = (because: Extract<LabelsHere, { is: 'unknown' }>['because']): LabelsHere => ({ is: 'unknown', because })

/** What the labels are looked for with. After the dot is what was chosen, if anything was. */
const drugIn = (key: string | null | undefined) => key?.split('.')[0]

/** A page from before anybody could choose, or had to choose again, kept it and left that out. */
const isCut = (its: Partial<LabelsOfProduct>) => (!its.chosen || its.isToChooseAgain === undefined) && !!its.labelKey?.includes('.')

/** Whether the labels are for what each product that is sold is now. */
function isOf(products: readonly LabelsOfProduct[], set: SaleSet) {
  const keys = new Map(products.map((p) => [p.id, p.labelKey]))
  return set.products.every((p) => p.labelKey === null || (p.labelKey !== undefined && p.labelKey === keys.get(p.id)))
}

/** Whether each stands there once, and each product says why it has none just when it has none. */
function fits({ texts, products }: Pick<Labels, 'texts' | 'products'>) {
  if (texts && new Set(texts.map((l) => l.code)).size < texts.length) throw new NotRight('.texts')
  if (products && new Set(products.map((p) => p.id)).size < products.length) throw new NotRight('.products')
  const odd = products?.findIndex((p) => (p.noneBecause === null) !== p.labels.length > 0) ?? -1
  if (odd >= 0) throw new NotRight(`.products.${odd}.noneBecause`)
  const stray = products?.findIndex((p) => p.chosen.some(({ code }) => !p.labels.includes(code) && !p.toChoose.includes(code))) ?? -1
  if (stray >= 0) throw new NotRight(`.products.${stray}.chosen`)
}

export function labelStore({ db, inOne }: Pick<Store, 'db' | 'inOne'>) {
  const [rows, labels] = [db.table<TillRow, string>('sale'), db.table<HeadRow | TextRow, string>('labels')]
  const head = () => labels.get(formKey) as Promise<HeadRow | undefined>

  return {
    /** Before the server is asked. set: what is sold from now. central: the release of the central data that the server has now. Null: not known. Gives null when nothing is due. */
    async asking(set: SaleSet, central: number | null): Promise<AskedLabels | Failed | null> {
      const now = { epoch: set.epoch, central, from: set.serverTime }
      const asked = await inOne('r', [labels], async (): Promise<AskedLabels | null> => {
        const [kept, count] = [await head(), await labels.count()]
        if (!kept) return { ...now, mark: null }
        const isAll = count === kept.texts + 1 && !kept.products.some(isCut)
        if (isAll && kept.toTick !== undefined && isSame(kept, set) && kept.epoch === now.epoch && (central ?? kept.central) === kept.central && now.from >= kept.from && now.from < kept.until && isOf(kept.products, set)) return null
        return { ...now, mark: kept.mark, ...(isAll && { haveTexts: kept.textsVersion, haveProducts: kept.productsVersion }) }
      })
      return asked && 'is' in asked && asked.because === 'storage' ? { ...now, mark: 'unread' } : asked
    },

    /** sent: what the server answered to asked, as it came. */
    async take(sent: unknown, { mark, haveTexts, haveProducts, ...now }: AskedLabels): Promise<SavedLabels> {
      let its: Labels
      try { fits(its = all(sent)) } catch (e) { if (e instanceof NotRight) return wrong(e.where); throw e }
      const { shopId, deviceId, texts, textsVersion, productsVersion, toTick } = its
      if (!texts && textsVersion !== haveTexts) return wrong('.textsVersion')
      if (!its.products && productsVersion !== haveProducts) return wrong('.productsVersion')
      return inOne('rw', [rows, labels], async (): Promise<SavedLabels> => {
        if (!isSame(await rows.get('till'), its)) return refused('other_till')
        const kept = mark === 'unread' ? null : await head()
        if (mark !== 'unread' && (kept?.mark ?? null) !== mark) return refused('unclear')
        const products = its.products ?? kept!.products
        const here = new Set(texts ? texts.map((l) => keyOf(l.code)) : await labels.toCollection().primaryKeys())
        const without = products.findIndex((p) => ![...p.labels, ...p.toChoose].every((code) => here.has(keyOf(code))))
        if (without >= 0) return wrong(`.products.${without}`)
        if (texts) {
          await labels.clear()
          await labels.bulkAdd(texts.map((each) => ({ key: keyOf(each.code), label: each })))
        }
        await labels.put({ ...now, key: formKey, shopId, deviceId, mark: Math.random(), textsVersion, productsVersion, products, toTick, texts: texts?.length ?? kept!.texts, until: now.from + spacing * (1 + Math.random()) })
        return { is: 'saved' }
      })
    },

    /** What somebody can put in the field for warnings. Null: this device does not have it, or cannot read it. */
    async toTick(set: SaleSet): Promise<LabelPhrases | null> {
      const kept = await inOne('r', [labels], async () => ({ is: 'read' as const, head: await head() }))
      return kept.is === 'read' && kept.head && isSame(kept.head, set) && kept.head.epoch === set.epoch ? (kept.head.toTick ?? null) : null
    },

    /** Of one product of the set that is sold from now. */
    async read(set: SaleSet, productId: number): Promise<LabelsHere> {
      const found = await inOne('r', [labels], async (): Promise<LabelsHere> => {
        const kept = await head()
        if (!kept || !isSame(kept, set)) return unknown('not_kept')
        const its = kept.products.find((p) => p.id === productId)
        const key = set.products.find((p) => p.id === productId)?.labelKey
        if (!its || kept.epoch !== set.epoch || drugIn(its.labelKey) !== drugIn(key)) return unknown('other_product')
        const texts = (await labels.bulkGet([...its.labels, ...its.toChoose].map(keyOf))) as (TextRow | undefined)[]
        if (texts.includes(undefined)) return unknown('unread')
        const [exact, toChoose] = [texts.slice(0, its.labels.length), texts.slice(its.labels.length)].map((some) => some.map((row) => row!.label)) as [DrugLabel[], DrugLabel[]]
        return { is: 'known', labels: exact, toChoose, noneBecause: its.noneBecause, asOf: kept.from, ...(its.labelKey !== key || isCut(its) ? { chosen: null } : its.isToChooseAgain ? { chosen: null, isToChooseAgain: true } : (its as Partial<LabelsOfProduct>).chosen?.length && { chosen: its.chosen }) }
      })
      return found.is === 'failed' ? unknown('unread') : found
    },
  }
}
