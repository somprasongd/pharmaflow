import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { DrugLabel, OwnCopied, ProductDetails, ProductLabels, ProductToSell } from '@/api/api.gen.schemas'
import { getProduct } from '@/api/catalog'
import { listProductLabels } from '@/api/label'
import { fieldWords, isOfShop, noLabelWords, whoFor } from '@/local/label-words'
import { inTime, loaded, same } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Notice, StatusBadge } from '@/ui/notice'
import { dosageForms, strengthOf } from '@/ui/product-words'
import { UNKNOWN } from '@/ui/unknown'
import { Texts } from './texts'

/** What finds a product of the shop (features/purchase). */
export type DrugFinder = (onPick: (product: ProductToSell) => void) => ReactNode
/** Another product, as it was when somebody took a label of it. */
export type Other = OwnCopied & { labels: ProductLabels }

export const drugWords = ({ tradeName, strengthText }: Pick<ProductDetails, 'tradeName' | 'strengthText'>) => `${tradeName} ${strengthText ?? `ความแรง${UNKNOWN}`}`

const formOf = ({ dosageForm }: ProductDetails) => dosageForms.find(([code]) => code === dosageForm)?.[1] ?? dosageForm ?? UNKNOWN
const drugsOf = ({ ingredients, baseUnit }: ProductDetails) => ingredients.map((each) => `${each.name ?? UNKNOWN} ${strengthOf(each, baseUnit)}`).join(' + ') || UNKNOWN
/** One of the base unit says nothing without the unit: a tablet is no bottle. */
const keyOf = ({ ingredients, baseUnit }: ProductDetails) => ingredients.map(({ code, strength, strengthUnit, perAmount, perUnit }) => [code, strength, strengthUnit, perAmount, perAmount ? perUnit : baseUnit].join(' ')).toSorted()
const isKnown = ({ ingredientsKnown, ingredients }: ProductDetails) => ingredientsKnown === 'complete' && ingredients.length > 0 && ingredients.every(({ code, strength }) => code && strength)

/** One of these is one dose. One of anything else, such as a bottle, holds as many as its size says. */
const pieces = /^(tablet|capsule)|^(gum|sublingual|lozenge|patch|plaster|vaginal_tablet|suppository)$/
const isOfSize = ({ dosageForm, ingredients }: ProductDetails) => !pieces.test(dosageForm ?? '') && ingredients.some(({ perAmount, strengthUnit }) => !perAmount && !strengthUnit?.includes('%'))
const sizeOf = ({ baseUnit, bottleMl }: ProductDetails) => `1 ${baseUnit} มี ${bottleMl === null ? UNKNOWN : `${bottleMl} มล.`}`

/** How what is in the two is not the same, for who takes over the words of one for the other. It never says that they are the same. */
export function differences(here: ProductDetails | undefined, there: ProductDetails): string[] {
  if (!here) return ['ยังไม่ได้ข้อมูลยาของสินค้านี้ จึงเทียบกันไม่ได้']
  const both = (of: (its: ProductDetails) => string) => `สินค้านี้ ${of(here)} · ต้นทาง ${of(there)}`
  const [isKit, isSized, isRouteKnown] = [here.isKit || there.isKit, here.baseUnit === there.baseUnit && (isOfSize(here) || isOfSize(there)), [here, there].every(({ route }) => route && route !== 'other')]
  return [
    isKit && 'เป็นยาชุด จึงเทียบวิธีใช้กันไม่ได้',
    !isKnown(here) || !isKnown(there) ? `เทียบตัวยาและความแรงไม่ได้ เพราะยังรู้ไม่ครบ: ${both(drugsOf)}` : !same(keyOf(here), keyOf(there)) && `ตัวยาหรือความแรงไม่เหมือนกัน: ${both(drugsOf)}`,
    isSized && (here.bottleMl === null || there.bottleMl === null ? `เทียบความแรงไม่ได้ เพราะไม่ทราบขนาดบรรจุ: ${both(sizeOf)}` : here.bottleMl !== there.bottleMl && `ความแรงไม่เหมือนกัน เพราะขนาดบรรจุต่างกัน: ${both(sizeOf)}`),
    (here.dosageForm !== there.dosageForm || !here.dosageForm) && `รูปแบบยาไม่เหมือนกันหรือไม่ทราบ: ${both(formOf)}`,
    !isRouteKnown ? 'เทียบทางที่ใช้ยาไม่ได้ เพราะไม่ทราบหรือเป็นทางอื่น ๆ' : here.route !== there.route && 'ทางที่ใช้ยาไม่เหมือนกัน',
  ].filter((each) => each !== false)
}

/** The same for what this one was when somebody wrote them. */
export const differencesThen = (then: readonly ProductDetails[] = [], there: ProductDetails) => [...new Set(then.flatMap((each) => differences(each, there)))]

/** That words are of another product, and how that is not this one. */
export const FromOther = ({ here, there, title = `คัดลอกจากฉลากของ ${drugWords(there)}`, more = [] }: { here: ProductDetails | undefined; there: ProductDetails; title?: string | undefined; more?: string[] }) => (
  <Notice quiet kind="warn" title={title}>{[...differences(here, there), ...more].map((line) => <p key={line}>{line}</p>)}</Notice>
)

type CopyOtherProps = { productId: number; finder: DrugFinder; onPick: (label: DrugLabel, of: Other) => void; onCancel: () => void }

/** Finds another product of the shop, and shows the labels of it that are used. What waits for a pharmacist or is not used any more is not there. */
export function CopyOther({ productId, finder, onPick, onCancel }: CopyOtherProps) {
  const [id, setId] = useState<number>()
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['label to copy', id],
    queryFn: async ({ signal }) => {
      const its = { signal: AbortSignal.any([signal, inTime()]) }
      const [{ details, version }, labels] = await Promise.all([loaded(getProduct(id!, its)), loaded(listProductLabels(id!, its))])
      if (version !== labels.forVersion) throw new Error('ยาต้นทางถูกแก้ระหว่างโหลด')
      return { productId: id!, version, details, labels }
    },
    enabled: id !== undefined && id !== productId,
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { labels = [], toChoose = [], noneBecause } = data?.labels ?? {}
  return (
    <ConfirmDialog title="คัดลอกฉลากจากยาอื่น" cancel="ปิด" onCancel={onCancel} onConfirm={() => undefined}>
      {finder((product) => setId(product.id))}
      {id === productId && <p>เป็นสินค้านี้เอง ปิดกล่องนี้แล้วกด “คัดลอกแล้วแก้” ที่ฉลากนั้น</p>}
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{isFetching && 'กำลังโหลดฉลาก…'}</p>
      {error && <Notice kind="warn" title={error.message} actions={<Button size="sm" variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดฉลากของยานี้ไม่ได้ จึงยังไม่รู้ว่ามีหรือไม่</Notice>}
      {data && <div className="flex flex-col gap-3 wrap-anywhere">
        <h3 className="font-semibold">{drugWords(data.details)}</h3>
        {noneBecause && <Notice kind="unknown" title={noLabelWords[noneBecause][0].replace('สินค้านี้', 'ยาต้นทาง')} />}
        <ul aria-label="ฉลากที่คัดลอกได้" className="flex flex-col gap-3">
          {[...labels, ...toChoose].map((each) => (
            <li key={each.code} className="flex flex-col items-start gap-2 rounded-lg border border-border p-3">
              <p className="font-semibold">{each.name}</p>
              <p className="flex flex-wrap items-center gap-2 text-sm">{isOfShop(each) && <StatusBadge kind="done">ฉลากของร้าน</StatusBadge>}{!each.isChecked && <StatusBadge kind="unknown">ยังไม่ตรวจ</StatusBadge>}{toChoose.includes(each) && <StatusBadge kind="warn">ยังยืนยันความแรงไม่ได้</StatusBadge>}{whoFor(each)}</p>
              <Texts title="บรรทัดที่พิมพ์" rows={each.lines.map(({ field, text }) => [fieldWords[field], text])} />
              <Button size="sm" variant="outline" aria-label={`คัดลอกใบนี้ ${each.name}`} onClick={() => onPick(each, data)}>คัดลอกใบนี้</Button>
            </li>
          ))}
        </ul>
      </div>}
    </ConfirmDialog>
  )
}
