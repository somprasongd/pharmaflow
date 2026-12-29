import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import type { Sale } from './use-sale'

// What a new shop still has to do before it can sell (test/scenarios/SYS-03.md, from S113 on), by the data that this device sells from.

export interface FirstStepsProps {
  /** Of whoever is here. */
  rights: readonly string[]
  onGo: (address: string) => void
  /** The server did not give the newest data, so somebody may have done it all. */
  isOld: boolean
}
type Known = Pick<Sale, 'around' | 'offerOf'>
/** go: where it is done. Without it another step comes first. */
interface Step { right: string; name: string; go?: [words: string, address: string] }

/** Only what the data says. isReady: something can be sold. */
export function stepsLeft({ around: { products, posts }, offerOf }: Known): { isReady: boolean; steps: Step[] } {
  const all = [...products.values()]
  const able = all.filter(({ cannotSellBecause }) => !cannotSellBecause.length)
  const hasPrice = (its: (typeof all)[number]) => typeof offerOf(its, 1)?.priced.totalSatang === 'number'
  const isThere = ({ stock }: (typeof all)[number]) => !!stock && stock.sellable > 0
  const isReady = able.some((its) => isThere(its) && hasPrice(its))
  const steps: Step[] = []
  if (!isReady) {
    // A product that was only added is in none of the lists of this shop, also not in that of what has no price.
    const here = all.filter(({ cannotSellBecause }) => !cannotSellBecause.includes('not_in_shop'))
    const some = able.length ? able : here
    const priced = some.filter(hasPrice)
    const isNone = !here.length
    if (!all.length) steps.push({ right: 'edit-products', name: 'เพิ่มสินค้า', go: ['ไปเพิ่มสินค้า', '/catalog/products'] })
    else if (isNone) steps.push({ right: 'edit-products', name: 'เปิดขายสินค้าในสาขานี้', go: ['ไปเปิดขาย', '/catalog/products?status=not_in_shop'] })
    else if (!able.length) steps.push({ right: 'edit-products', name: 'สินค้าที่มียังขายไม่ได้สักตัว', go: ['ดูว่าขาดอะไร', `/catalog/products?status=${here.every(({ cannotSellBecause }) => cannotSellBecause.includes('suspended')) ? 'suspended' : 'cannot_sell'}`] })
    if (!priced.length) steps.push({ right: 'edit-prices', name: 'ตั้งราคาขาย', ...(!isNone && { go: ['ไปตั้งราคา', '/catalog/products?noPrice=true'] }) })
    if (!(priced.length ? priced : some).some(isThere)) steps.push({ right: 'receive-goods', name: 'รับสินค้าเข้า', ...(!isNone && { go: ['ไปรับเข้า', '/stock/receive'] }) })
  }
  // When it is not known who is in charge, the line over the page says so already.
  if (posts?.length === 0 && able.some(({ product }) => product.legalClass === 'dangerous' || product.legalClass === 'special')) steps.push({ right: 'record-duty-pharmacists', name: 'บันทึกเภสัชกรผู้มีหน้าที่ ก่อนขายยาอันตรายและยาควบคุมพิเศษ', go: ['ไปบันทึก', '/settings/duty-pharmacists'] })
  return { isReady, steps }
}

/** Over the words of an empty bill. Nothing when all is done. */
export function FirstSteps({ sale, rights, onGo, isOld }: FirstStepsProps & { sale: Known & Pick<Sale, 'unread'> }) {
  const { isReady, steps } = stepsLeft(sale)
  if (!steps.length) return null
  const title = isReady ? 'ยังมีขั้นที่ต้องทำ' : 'ทำต่อเพื่อเริ่มขาย'
  if (isOld || sale.unread) return <div className="p-3"><Notice kind="unknown" title="ไม่ทราบว่าร้านทำครบก่อนเริ่มขายแล้วหรือยัง">{isOld ? 'ยังไม่ได้ข้อมูลล่าสุดจากเซิร์ฟเวอร์' : `มีสินค้า ${sale.unread.toLocaleString('en-US')} ตัวที่เครื่องนี้อ่านไม่ได้`}</Notice></div>
  const mine = steps.filter(({ right }) => rights.includes(right))
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-border p-4">
      <h2 className="font-display font-semibold">{title}</h2>
      {mine.length > 0 && (
        <ul className="flex flex-col gap-2">
          {mine.map(({ name, go }) => (
            <li key={name} className="flex min-h-control-sm flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-40 flex-1">{name}</span>
              {go ? <Button variant="outline" size="sm" onClick={() => onGo(go[1])}>{go[0]}</Button> : <span className="text-sm text-muted-foreground">ต้องมีสินค้าในสาขาก่อน</span>}
            </li>
          ))}
        </ul>
      )}
      {mine.length < steps.length && <p className="text-sm">{mine.length ? 'ขั้นอื่นที่เหลือให้เจ้าของทำ' : 'ร้านยังเตรียมไม่ครบ ให้เจ้าของทำต่อ'}</p>}
    </section>
  )
}
