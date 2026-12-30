import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { TillAdd, TillProduct } from '@/api/api.gen.schemas'
import { getGetTillProductQueryKey, getTillProduct } from '@/api/catalog'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { List, Part } from './product-facts'
import type { ProductSeen } from './queries'
import { inTime, loaded } from './words'

type TillAddedProps = {
  product: ProductSeen
  /** When product was loaded: this is asked again with it, so both are of the same time. */
  loadedAt: number
  isBusy: boolean
  onConfirm: (barcode?: string) => void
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
export function TillAdded({ product: { id, version, details, units }, loadedAt, isBusy, onConfirm, onOpen }: TillAddedProps) {
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: [...getGetTillProductQueryKey(id), version, loadedAt],
    queryFn: ({ signal }) => load(id, signal),
    placeholderData: keepPreviousData,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const [wrong, setWrong] = useState<string>()
  const open = (productId: number, name: string) => <Button key={productId} variant="outline" size="sm" busy={isBusy} onClick={async () => setWrong(await onOpen(productId))}>เปิดดู {name}</Button>
  if (!data) return <Part title="เพิ่มจากหน้าขาย">{error ? <Notice kind="unknown" title="อ่านข้อมูลที่เครื่องขายส่งมาไม่ได้" actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>จึงยังยืนยันไม่ได้</Notice> : <p>กำลังโหลด…</p>}</Part>
  const { adds, lookedAt, lookedBy, toConfirm, barcodeAt } = data
  const own = adds.filter(({ productId }) => productId === id)
  const others = adds.filter(({ productId }) => productId !== id)
  const mustScan = !toConfirm && units?.some(({ barcodes }) => barcodes.some(({ confirmedAt }) => !confirmedAt))
  return (
    <Part title="เพิ่มจากหน้าขาย">
      {own.length === 0 && <p>เพิ่มที่สาขาอื่น จึงไม่แสดงว่าใครเพิ่มและเมื่อไร</p>}
      {own.map((add) => <List key={add.productId} rows={saidIn(add)} />)}
      {barcodeAt && (
        <Notice kind="warn" title={`บาร์โค้ดที่ใส่ไว้เป็นของ ${called(barcodeAt.tradeName)} หน่วย ${called(barcodeAt.unit)} แล้ว`} actions={open(barcodeAt.productId, called(barcodeAt.tradeName))}>
          จึงยืนยันบาร์โค้ดพร้อมกันไม่ได้ ถ้าเป็นของสินค้านี้ ให้ถอดจากตัวนั้น แล้วยิงที่หน่วยด้านล่าง
        </Notice>
      )}
      {others.length > 0 && (
        <Notice kind="warn" title={`มีชื่อเดียวกันเพิ่มจากหน้าขายอีก ${others.length} ครั้ง อาจเป็นของเดียวกัน`}>
          <ul className="flex flex-col gap-2">{others.map((add) => <li key={add.productId}><p className="wrap-anywhere">{saidIn(add).map(([what, value]) => `${what}: ${value}`).join(' · ')}</p>{open(add.productId, called(add.name))}</li>)}</ul>
        </Notice>
      )}
      {wrong && <p role="alert">{wrong}</p>}
      {lookedAt && <p>ยืนยันหรือแก้แล้วเมื่อ {formatDateTime(lookedAt)} โดย {lookedBy ? called(lookedBy) : UNKNOWN}</p>}
      {mustScan && <p>บาร์โค้ดยังไม่ยืนยัน ให้ยิงที่หน่วยด้านล่าง ระหว่างนี้ยังเป็นงานค้าง</p>}
      {(!lookedAt || toConfirm) && (
        <div className="flex flex-col items-start gap-2">
          <p>กดแล้วถือว่าคุณยืนยันว่า</p>
          <ul className="list-disc pl-5 wrap-anywhere">
            {!lookedAt && <li>ชื่อ หน่วย และราคาขายที่เห็นตอนนี้ถูกแล้ว</li>}
            {toConfirm && <li>บาร์โค้ด <strong>{toConfirm}</strong> เป็นของ {called(details.tradeName)} 1 {called(details.baseUnit)}</li>}
          </ul>
          <Button busy={isBusy || isPlaceholderData || !!error} onClick={() => onConfirm(toConfirm)}>ข้อมูลถูกแล้ว</Button>
        </div>
      )}
      <p className="text-sm text-muted-foreground">ที่นี่ไม่มีการเพิ่มที่บาร์โค้ดซ้ำกับสินค้าในร้าน เพราะไม่ได้สร้างเป็นสินค้า ให้ดูที่บิลที่รอคนตรวจ</p>
    </Part>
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
