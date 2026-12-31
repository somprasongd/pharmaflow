import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { LikeDrug, TillAdd, TillProduct, TillProductConfirm } from '@/api/api.gen.schemas'
import { getGetTillProductQueryKey, getTillProduct } from '@/api/catalog'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import type { MergeHint } from './merge-product'
import { List, Part } from './product-facts'
import type { ProductSeen } from './queries'
import { inTime, loaded } from './words'

type TillAddedProps = {
  product: ProductSeen
  /** When product was loaded: this is asked again with it, so both are of the same time. */
  loadedAt: number
  isBusy: boolean
  /** The retail price of one of the base unit in satang as this page shows it, or why it shows none. Nobody confirms what they do not see. Undefined: it comes. */
  price: number | string | undefined
  onConfirm: (what: Omit<TillProductConfirm, 'version'>) => void
  /** Not there: nobody can choose the main product here. hints: what is known already that it may be. */
  onMerge?: (hints: MergeHint[]) => void
  /** Shows another product. Gives what went wrong. */
  onOpen: (productId: number) => Promise<string | undefined>
}

/** An answer without the list would stop the whole page. */
async function load(id: number, signal: AbortSignal) {
  const found: Partial<TillProduct> | undefined = await loaded(getTillProduct(id, { signal: AbortSignal.any([signal, inTime()]) }))
  if (!Array.isArray(found?.adds)) throw new Error('อ่านคำตอบไม่ได้')
  return found as TillProduct
}

/** What somebody said at a till when they added this product, what to look at first, and the button that says it is right. */
export function TillAdded({ product: { id, version, details, shop }, loadedAt, isBusy, price, onConfirm, onMerge, onOpen }: TillAddedProps) {
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: [...getGetTillProductQueryKey(id), version, loadedAt],
    queryFn: ({ signal }) => load(id, signal),
    placeholderData: keepPreviousData,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const [said, setSaid] = useState<string>()
  const open = (productId: number, name: string) => <Button key={productId} variant="outline" size="sm" busy={isBusy} onClick={async () => { setSaid('กำลังเปิด…'); setSaid(await onOpen(productId)) }}>เปิดดู {name}</Button>
  if (!data) return <Part title="เพิ่มจากหน้าขาย">{error ? <Notice kind="unknown" title="อ่านข้อมูลที่เครื่องขายส่งมาไม่ได้" actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>จึงยังยืนยันไม่ได้</Notice> : <p>กำลังโหลด…</p>}</Part>
  const { adds, hasMore, lookedAt, lookedBy, toConfirm, mustScan, barcodeAt, likeDrugs, isNameCut } = data
  const isSeen = typeof price === 'number'
  const own = adds.filter(({ productId }) => productId === id)
  const others = adds.filter(({ productId }) => productId !== id)
  const maybe: MergeHint[] = [
    ...(barcodeAt ? [{ id: barcodeAt.productId, name: called(barcodeAt.tradeName), why: `บาร์โค้ดที่ใส่ไว้เป็นของตัวนี้ หน่วย ${called(barcodeAt.unit)}` }] : []),
    ...others.map((add) => ({ id: add.productId, name: called(add.name), why: `ชื่อเดียวกัน เพิ่มจาก ${called(add.device)}` })),
    ...(Array.isArray(likeDrugs) ? likeDrugs : []).flatMap(({ productId, name, strengthText }) => (productId ? [{ id: productId, name: [called(name), strengthText].filter(Boolean).join(' '), why: 'ยาของร้านที่ชื่อคล้าย' }] : [])),
  ]
  const hints = maybe.filter((each, at) => each.id !== id && maybe.findIndex((first) => first.id === each.id) === at)
  return (
    <Part title="เพิ่มจากหน้าขาย">
      {own.length === 0 && <p>เพิ่มที่สาขาอื่น จึงไม่แสดงว่าใครเพิ่มและเมื่อไร</p>}
      {own.map((add) => <List key={add.productId} rows={saidIn(add)} />)}
      {Array.isArray(likeDrugs) ? <LikeDrugs drugs={likeDrugs} isDone={!!lookedAt && !toConfirm} open={open} /> : <Notice kind="unknown" title="ยังเทียบชื่อยาไม่ได้">ดูเอง{(!lookedAt || toConfirm) && 'ก่อนยืนยัน'}ว่าเป็นยาหรือไม่</Notice>}
      {isNameCut && <Notice kind="unknown" title="ชื่อยาวมาก เทียบชื่อยาได้เฉพาะช่วงแรกของชื่อ">ดูเอง{(!lookedAt || toConfirm) && 'ก่อนยืนยัน'}ว่าที่เหลือมีชื่อยาหรือไม่</Notice>}
      {barcodeAt && (
        <Notice kind="warn" title={`บาร์โค้ดที่ใส่ไว้เป็นของ ${called(barcodeAt.tradeName)} หน่วย ${called(barcodeAt.unit)} แล้ว`} actions={open(barcodeAt.productId, called(barcodeAt.tradeName))}>
          จึงยืนยันบาร์โค้ดพร้อมกันไม่ได้ ถ้าเป็นของสินค้านี้ ให้ถอดจากตัวนั้น แล้วยิงที่หน่วยด้านล่าง
        </Notice>
      )}
      {others.length > 0 && (
        <Notice kind="warn" title={`มีชื่อเดียวกันเพิ่มจากหน้าขายอีก${hasMore ? 'อย่างน้อย' : ''} ${others.length} ครั้ง อาจเป็นของเดียวกัน`}>
          <ul className="flex flex-col gap-2">{others.map((add) => <li key={add.productId}><p className="wrap-anywhere">{saidIn(add).map(([what, value]) => `${what}: ${value}`).join(' · ')}</p>{open(add.productId, called(add.name))}</li>)}</ul>
          {hasMore && <p>มีมากกว่านี้ ค้นชื่อนี้ในรายการสินค้าเพื่อดูที่เหลือ</p>}
        </Notice>
      )}
      {said && <p role="status">{said}</p>}
      {lookedAt && <p>ยืนยันหรือแก้แล้วเมื่อ {formatDateTime(lookedAt)} โดย {lookedBy ? called(lookedBy) : 'คนของสาขาอื่น'}</p>}
      {mustScan && <p>บาร์โค้ดยังไม่ยืนยัน ให้ยิงที่หน่วยด้านล่าง{shop && ' ระหว่างนี้ยังเป็นงานค้าง'}</p>}
      {(!lookedAt || toConfirm) && (
        <div className="flex flex-col items-start gap-2">
          <p>กดแล้วถือว่าคุณยืนยันว่า</p>
          <ul className="list-disc pl-5 wrap-anywhere">
            {!lookedAt && <li>ชื่อและหน่วยที่เห็นตอนนี้ถูกแล้ว</li>}
            {!lookedAt && isSeen && <li>ราคาปลีก <strong>{satang(price)} บาท</strong> ต่อ 1 {called(details.baseUnit)} ถูกแล้ว</li>}
            {toConfirm && <li>บาร์โค้ด <strong>{toConfirm}</strong> เป็นของ {called(details.tradeName)} 1 {called(details.baseUnit)}</li>}
          </ul>
          {!lookedAt && !isSeen && <p>{price ? `ไม่รวมราคาขาย เพราะ${price} ราคายังไม่ได้ดู` : 'กำลังโหลดราคา…'}</p>}
        </div>
      )}
      {(!lookedAt || toConfirm || onMerge) && <div className="flex flex-wrap gap-2">
        {(!lookedAt || toConfirm) && <Button busy={isBusy || isPlaceholderData || !!error} onClick={() => onConfirm({ barcode: toConfirm, ...(lookedAt ? { barcodeOnly: true } : isSeen && { priceSatang: price }) })}>ข้อมูลถูกแล้ว</Button>}
        {onMerge && <Button variant="outline" busy={isBusy || isPlaceholderData || !!error} onClick={() => onMerge(hints)}>เป็นของเดียวกับสินค้าที่มีอยู่</Button>}
      </div>}
      <p className="text-sm text-muted-foreground">ที่นี่ไม่มีการเพิ่มที่บาร์โค้ดซ้ำกับสินค้าในร้าน เพราะไม่ได้สร้างเป็นสินค้า ให้ดูที่บิลที่รอคนตรวจ</p>
    </Part>
  )
}

/** What to look at first. It stops nothing. isDone: there is no button to confirm it. its: name is a trade name, also when what is the same is what is in it. */
function LikeDrugs({ drugs, isDone, open }: { drugs: LikeDrug[]; isDone: boolean; open: (productId: number, name: string) => ReactNode }) {
  const [nearest] = drugs
  if (!nearest) return null
  const shown = drugs.slice(0, 3)
  const own = shown.flatMap(({ productId, name, strengthText }) => productId ? open(productId, [called(name), strengthText].filter(Boolean).join(' ')) : [])
  const its = nearest.isEveryday && !nearest.isTradeName && nearest.productId && nearest.ingredient || nearest.name
  const how = !nearest.isEveryday ? 'ชื่อคล้ายยา' : nearest.isTradeName ? 'มีคำที่ตรงกับชื่อการค้าของยา' : 'มีคำที่ตรงกับชื่อตัวยา'
  return (
    <Notice kind="warn" title={`${how} ${called(its)}`} actions={own.length > 0 && own}>
      <ul className="list-disc pl-5 wrap-anywhere">{shown.map(({ name, ingredient, strengthText, productId, isTradeName }) => <li key={`${productId} ${name}`}>{called(name)}{ingredient ? ` · ตัวยา ${ingredient}` : (isTradeName || productId) && ` · ตัวยา ${UNKNOWN}`}{strengthText ? ` · ความแรง ${strengthText}` : (isTradeName || productId) && ' · ไม่ทราบว่าความแรงใด'} · {productId ? 'ยาของร้าน' : 'จากข้อมูลกลาง'}</li>)}</ul>
      {drugs.length > shown.length && <p>มีอีก {drugs.length - shown.length} ตัว{drugs.slice(shown.length).every(({ productId }) => productId) && ' ค้นชื่อยาในรายการสินค้าเพื่อดูที่เหลือ'}</p>}
      <p>{nearest.isEveryday && 'คำสั้นหรือคำทั่วไปแบบนี้อาจอยู่ในชื่อของที่ไม่ใช่ยา '}ถ้าเป็นยาหรือไม่แน่ใจ ให้กด “แก้ข้อมูลสินค้า” แล้วเปลี่ยนชนิด{!isDone && 'ก่อนยืนยัน'}</p>
    </Notice>
  )
}

const saidIn = ({ shop, device, saidAt, saidBy, name, unit, satang: price, barcode }: TillAdd): [string, string][] => [
  ['คนเพิ่ม ตามที่เครื่องบอก', saidBy ? called(saidBy) : UNKNOWN],
  ['เพิ่มเมื่อ', saidAt ? formatDateTime(saidAt) : UNKNOWN],
  ['เครื่องและสาขา', `${called(device)} · ${called(shop)}`],
  ['ชื่อที่ใส่ไว้', called(name)],
  ['ราคาที่ใส่ไว้', `${satang(price)} บาท ต่อ 1 ${called(unit)}`],
  ['บาร์โค้ดที่ใส่ไว้', barcode ?? 'ไม่มีเลขที่เก็บไว้ อาจไม่ได้ใส่หรือเลขใช้ไม่ได้'],
]
