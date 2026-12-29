import { useQuery } from '@tanstack/react-query'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import type { Sale } from './use-sale'

// What a new shop still has to do before it can sell (test/scenarios/SYS-03.md, from S113 on), by the data that this device sells from.

export interface FirstStepsProps {
  /** Of whoever is here. */
  rights: readonly string[]
  onGo: (address: string) => void
  /** Whether the server has a pharmacist in charge, now or from some day on. This device has only who begins within days, and not at once. */
  hasPost: () => Promise<boolean>
  /** The server did not give the newest data, so somebody may have done it all. */
  isOld: boolean
}
type Known = Pick<Sale, 'around' | 'offerOf'>
/** go: where it is done. Without it another step comes first. */
interface Step { right: string; name: string; go?: [words: string, address: string] }

/** Null: not known, which is not that there is none. */
type Knows = boolean | null
const any = (all: Knows[]): Knows => all.includes(true) || (all.includes(null) ? null : false)
const record = 'record-duty-pharmacists'

/** Only what the data says. isReady: something can be sold. isUnknown: nobody can tell of a price or of what is in stock. needsPost: no pharmacist is in charge of the drugs here, by what this device has. */
export function stepsLeft({ around: { products, posts }, offerOf }: Known) {
  const all = [...products.values()]
  type Its = (typeof all)[number]
  const able = all.filter(({ cannotSellBecause }) => !cannotSellBecause.length)
  const hasPrice = (its: Its): Knows => {
    // Also one that counts from some number on, as in the list of what has no price.
    const offers = [1, ...its.units.flatMap(({ prices }) => prices.map(({ minQty }) => minQty))].map((quantity) => offerOf(its, quantity)?.priced)
    return any(offers.map((priced) => (priced?.totalSatang === null && priced.why === 'wrong_input' ? null : typeof priced?.totalSatang === 'number')))
  }
  const isThere = ({ stock }: Its): Knows => stock && stock.sellable > 0
  const isReady = able.some((its) => isThere(its) && hasPrice(its))
  const steps: Step[] = []
  const [setPrice, receive] = [{ right: 'edit-prices', name: 'ตั้งราคาขาย' }, { right: 'receive-goods', name: 'รับสินค้าเข้า' }]
  // A product that was only added is in none of the lists of this shop.
  const here = all.filter(({ cannotSellBecause }) => !cannotSellBecause.includes('not_in_shop'))
  let isUnknown = false
  if (!all.length) steps.push({ right: 'edit-products', name: 'เพิ่มสินค้า', go: ['ไปเพิ่มสินค้า', '/catalog/products'] }, setPrice, receive)
  else if (!here.length) steps.push({ right: 'edit-products', name: 'เปิดขายสินค้าในสาขานี้', go: ['ไปเปิดขาย', '/catalog/products?status=not_in_shop'] })
  else if (!isReady) {
    if (!able.length) steps.push({ right: 'edit-products', name: 'สินค้าที่มียังขายไม่ได้สักตัว', go: ['ดูว่าขาดอะไร', `/catalog/products?status=${here.every(({ cannotSellBecause }) => cannotSellBecause.includes('suspended')) ? 'suspended' : 'cannot_sell'}`] })
    // The server sends no price and no lot of what this shop does not sell now, so nothing is said of those.
    const some = able.length ? able : here.filter(({ product }) => product.isForSale)
    const isPriced = any(some.map(hasPrice))
    const isStocked = any(some.filter((its) => !isPriced || hasPrice(its)).map(isThere))
    if (some.length && isPriced === false) steps.push({ ...setPrice, go: ['ไปตั้งราคา', '/catalog/products?noPrice=true'] })
    if (some.length && isStocked === false) steps.push({ ...receive, go: ['ไปรับเข้า', '/stock/receive'] })
    isUnknown = isPriced === null || isStocked === null
  }
  const needsPost = posts?.length === 0 && able.some(({ product }) => product.legalClass === 'dangerous' || product.legalClass === 'special')
  return { isReady, isUnknown, needsPost, steps }
}

/** Over the words of an empty bill. Nothing when all is done. */
export function FirstSteps({ sale, rights, onGo, hasPost, isOld }: FirstStepsProps & { sale: Known & Pick<Sale, 'unread'> }) {
  const { isReady, isUnknown, needsPost, steps } = stepsLeft(sale)
  // Without an answer nobody is sent to do it again: the line over the page says what cannot be sold.
  const { data: isPosted, error } = useQuery({ queryKey: ['first-steps-post'], queryFn: hasPost, enabled: needsPost && rights.includes(record), retry: false, networkMode: 'always', gcTime: 0 })
  if (needsPost && isPosted === false && !error) steps.push({ right: record, name: 'บันทึกเภสัชกรผู้มีหน้าที่ ก่อนขายยาอันตรายและยาควบคุมพิเศษ', go: ['ไปบันทึก', '/settings/duty-pharmacists'] })
  if (!steps.length && !isUnknown) return null
  const title = isReady ? 'ยังมีขั้นที่ต้องทำ' : 'ทำต่อเพื่อเริ่มขาย'
  if (isOld || sale.unread || !steps.length) return <div className="p-3"><Notice kind="unknown" title="ไม่ทราบว่าร้านทำครบก่อนเริ่มขายแล้วหรือยัง">{isOld ? 'ยังไม่ได้ข้อมูลล่าสุดจากเซิร์ฟเวอร์' : sale.unread ? `มีสินค้า ${sale.unread.toLocaleString('en-US')} ตัวที่เครื่องนี้อ่านไม่ได้` : 'เครื่องนี้ไม่ทราบราคาหรือยอดคงเหลือของสินค้าบางตัว'}</Notice></div>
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
