import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type ReactNode } from 'react'
import type { GoodsReceipt, GoodsReceiptChecked, GoodsReceiptLine, GoodsReceiptLot, GoodsReceiptSoldBefore } from '@/api/api.gen.schemas'
import { getListProductsToReceiveQueryKey, listProductsToReceive } from '@/api/catalog'
import { getGetGoodsReceiptQueryKey, getGetSupplierQueryKey, getGoodsReceipt, getSupplier } from '@/api/purchase'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { List } from '@/ui/part'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { Checks, Warnings } from './receipt-checks'
import { headNames, taxModes, unitText } from './receipt-draft'
import { PriceResults } from './receipt-prices'

/** The names and units of the products of a receipt. */
export function useProducts(ids: number[]) {
  const all = [...new Set(ids)].toSorted((a, b) => a - b).join()
  const { data, error, isPlaceholderData, refetch } = useQuery({
    queryKey: getListProductsToReceiveQueryKey({ ids: all }),
    queryFn: ({ signal }) => loaded(listProductsToReceive({ ids: all }, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: all !== '',
    placeholderData: (before) => before,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const productOf = (id: number) => data?.products.find((each) => each.id === id)
  const nameOf = (id: number) => {
    const one = productOf(id)
    return one ? productName(one) : `สินค้าเลข ${id} (${error ? 'โหลดชื่อไม่ได้' : 'กำลังโหลดชื่อ'})`
  }
  return { productOf, nameOf, isLoaded: !!data && !isPlaceholderData, error, refetch }
}

export const useSupplier = (id: number | null) => useQuery({
  queryKey: getGetSupplierQueryKey(id ?? 0),
  queryFn: ({ signal }) => loaded(getSupplier(id ?? 0, { signal: AbortSignal.any([signal, inTime()]) })),
  enabled: id !== null,
  retry: false,
  networkMode: 'always',
  refetchOnWindowFocus: false,
})

/** use: what it is loaded for. A draft that was just confirmed must not be shown as the draft that it was, and what stood beside a draft may have changed since. */
type Use = 'edit' | 'read' | 'beside'
/** seesCosts: of who it is loaded for. With another right it is loaded anew, and meanwhile no money of before is there. */
export const receiptKey = (id: number, use: Use, seesCosts?: boolean) => [...getGetGoodsReceiptQueryKey(id), use, seesCosts]
export const useReceipt = (id: number, use: Use, enabled = true, seesCosts?: boolean) => useQuery({
  queryKey: receiptKey(id, use, seesCosts),
  queryFn: ({ signal }) => loaded(getGoodsReceipt(id, { signal: AbortSignal.any([signal, inTime()]) })),
  enabled,
  placeholderData: (was: GoodsReceipt | undefined) => (was?.id === id ? { ...was, isMoneyHidden: true, costs: undefined } : undefined),
  retry: false,
  networkMode: 'always',
  refetchOnWindowFocus: false,
  staleTime: Infinity,
  gcTime: 0, // opened again, it is as it is then
})

const money = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))
const isWorth = ({ unusual, unchecked, atConfirm }: GoodsReceiptChecked) => unusual.length + unchecked.length + atConfirm.length > 0

/** Corrects the lot of a line. The page that puts this together with the stock gives it. */
export type LotEditor = (asked: { lotId: number; name: string; onClose: (said?: string) => void }) => ReactNode
type Row = GoodsReceiptLine & { index: number; name: string; cost?: number | null; lot?: GoodsReceiptLot; onLot: () => void }

/** A receipt that this person cannot change: it is confirmed, or it is the draft of somebody else. Of a confirmed one only the lots. */
export function ReceiptView({ receipt, lotEditor }: { receipt: GoodsReceipt; lotEditor?: LotEditor }) {
  const { status, receiptNo, details, isMoneyHidden, costs, checks, warnings, lots, unkept, soldBefore, voided } = receipt
  const [open, setOpen] = useState<{ lotId: number; name: string }>()
  const [said, setSaid] = useState<string>()
  const place = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(place)
  const { nameOf } = useProducts(details.lines.map(({ productId }) => productId))
  // What has no place here may be of other products. They are asked for alone: the server takes as many at once as a receipt has lines.
  const lost = useProducts((status === 'confirmed' && unkept || []).map(({ productId }) => productId))
  const { data: supplier, error } = useSupplier(details.supplierId)
  const isDraft = status === 'draft'
  const rows = details.lines.map((line, index): Row => {
    const [name, lot] = [nameOf(line.productId), lots?.[index]]
    return { ...line, index, name, cost: costs?.[index], lot, onLot: () => { keepFocus(); setSaid(undefined); if (lot) setOpen({ lotId: lot.id, name: `${index + 1}. ${name}` }) } }
  })
  const lacking = status !== 'confirmed' ? [] : rows.filter(({ lotNo, expiresOn }) => !lotNo || !expiresOn)
  const [taken, again] = [soldBefore ? soldBefore.closed + soldBefore.partly : 0, voided?.waitAgain ?? 0]
  const columns = lots && lotEditor ? withLots : withoutLots
  return (
    <>
      <List rows={[
        ['เลขที่ใบรับ', isDraft ? 'ยังไม่มี เพราะยังเป็นร่าง' : receiptNo ?? UNKNOWN], ['ผู้ขาย', details.supplierId === null ? UNKNOWN : supplier?.details.name ?? (error ? 'โหลดชื่อไม่ได้' : 'กำลังโหลด…')],
        [headNames.billNo, details.billNo ?? UNKNOWN], [headNames.receivedOn, formatDate(details.receivedOn)], [headNames.dueOn, formatDate(details.dueOn)], [headNames.taxMode, taxModes.find(([mode]) => mode === details.taxMode)?.[1] ?? UNKNOWN],
        ...(isMoneyHidden ? [] : [[headNames.billDiscount, money(details.billDiscount)], [headNames.billTotal, money(details.billTotal)]] as [string, string][]),
      ]} />
      {isMoneyHidden && <p className="text-md text-muted-foreground">ไม่แสดงราคา ส่วนลด และทุน เพราะคุณไม่มีสิทธิ์เห็นทุน</p>}
      {isDraft && <Warnings of={warnings} />}
      <PriceResults receipt={receipt} nameOf={nameOf} />
      <p ref={place} role="status" tabIndex={-1} className="self-start rounded-sm font-semibold wrap-anywhere empty:absolute">{said}</p>
      {status === 'confirmed' && soldBefore && <SoldBefore of={soldBefore} />}
      {status === 'voided' && taken + again > 0 && <p>ตอนรับเข้า ใบนี้ตัดให้ของที่ค้างรับเข้า {lines(taken)} · ตอนยกเลิกใบ กลับไปค้าง {lines(again)}{again > taken && ' รวมที่มีคนเลือก Lot ของใบนี้ให้เอง'}</p>}
      {status === 'confirmed' && !!soldBefore?.toKeepApart?.length && (
        <Notice kind="warn" title={`ของที่ลูกค้าคืนก่อนรับเข้า ต้องย้ายไปที่กัก ${lines(soldBefore.toKeepApart.length)}`}>
          <ul className="list-disc pl-5 wrap-anywhere">{soldBefore.toKeepApart.map(({ productId, qty }) => <li key={productId}>{nameOf(productId)} · {qty.toLocaleString('en-US')} {details.lines.find((each) => each.productId === productId)?.baseUnit ?? 'หน่วยฐาน'}</li>)}</ul>
          <p>ตอนคืนไม่ทราบล็อต และยังไม่ตรวจหรือขายต่อไม่ได้ แต่ตอนรับเข้าใบนี้นับเป็นของขายได้ · ถ้ายังไม่ได้ย้าย ให้กักที่หน้า Lot และวันหมดอายุ · ถ้าคุณทำเองไม่ได้ ให้แจ้งคนที่ปรับสต็อกได้</p>
        </Notice>
      )}
      {status === 'confirmed' && !!unkept?.length && (
        <Notice kind="warn" title={`กักต่อไม่ได้ ${unkept.length} รายการ`}>
          <p>เคยแยกไว้ในใบก่อนแก้ แต่ใบนี้มีสินค้านั้นไม่พอ หรือไม่มีบรรทัดที่อาจเป็น Lot นั้น</p>
          <ul className="list-disc pl-5 wrap-anywhere">{unkept.map(({ productId, lotNo, expiresOn, part, qty }, i) => <li key={i}>{lost.nameOf(productId)} · Lot {lotNo ?? UNKNOWN} · หมดอายุ {formatDate(expiresOn)} · {part === 'to_destroy' ? 'รอทำลาย' : 'กัก'} {qty.toLocaleString('en-US')} {lost.productOf(productId)?.units[0]?.baseUnit ?? 'หน่วยฐาน'}</li>)}</ul>
          <p>หาของจริงในร้าน ถ้ายังอยู่ แยกไว้ไม่ให้ขาย แล้วตรวจจำนวนที่รับ · จำนวนในใบผิด ให้แก้ใบนี้ก่อน · จำนวนถูกแล้ว ให้กักที่หน้า Lot และวันหมดอายุ · ถ้าคุณทำเองไม่ได้ ให้แจ้งคนที่ปรับสต็อกได้</p>
        </Notice>
      )}
      {lacking.length > 0 && (
        <Notice kind="warn" title={`ขาดเลข Lot หรือวันหมดอายุ ${lacking.length} บรรทัด`} actions={lotEditor && lacking.map(({ index, name, onLot }) => <Button key={index} variant="outline" size="sm" aria-label={`เติมบรรทัด ${index + 1} · ${name}`} onClick={onLot}>เติมบรรทัด {index + 1}</Button>)}>ใบนี้อยู่ในงานค้างจนกว่าจะเติมครบ ดูที่กล่อง</Notice>
      )}
      <DataTable label="สินค้าในใบรับ" columns={isMoneyHidden ? columns.plain : costs ? columns.withCosts : columns.withMoney} rows={rows} rowKey={({ index }) => `${index}`} />
      {[...checks.lines.map((one, i): [string, GoodsReceiptChecked] => [`บรรทัด ${i + 1}`, one]), ['ยอดท้ายบิล', checks.bill] as [string, GoodsReceiptChecked]].filter(([, one]) => isWorth(one)).map(([title, one]) => (
        <section key={title} aria-label={title}><h3 className="font-display text-sm font-semibold">{title}</h3><Checks checked={one} isHidden={isMoneyHidden} /></section>
      ))}
      {open && lotEditor?.({ ...open, onClose: (what) => { setOpen(undefined); setSaid(what) } })}
    </>
  )
}

const lines = (n: number) => `${n.toLocaleString('en-US')} รายการ`
/** What this receipt did for goods that were sold before they came in, as it was then. */
function SoldBefore({ of: { closed, stillOpen, partly } }: { of: GoodsReceiptSoldBefore }) {
  const took = `ตอนรับเข้า ตัดของที่ขายไปก่อนแล้ว ${lines(closed)} ยอดในสต็อกจึงน้อยกว่าที่รับ`
  if (stillOpen === 0) return closed > 0 && <p>{took}</p>
  return (
    <Notice kind="unknown" title={`ตอนรับเข้า ของที่ขายไปก่อนยังค้าง ${lines(stillOpen)}`}>
      <p>ของในใบไม่พอ หรือบอกไม่ได้แน่ว่าของที่ขายไปมาจากใบนี้{partly > 0 && ` · ในนี้ตัดจากใบนี้ได้บางส่วน ${lines(partly)}`}</p>
      {closed > 0 && <p>{took}</p>}
    </Notice>
  )
}

const column = columnsOf<Row>()
const amount = (id: 'unitPrice' | 'lineTotal' | 'lineDiscount' | 'cost', header: string) => column.accessor(id, { header, meta: { number: true }, cell: ({ getValue }) => bahtOf(getValue() ?? 0) }) // null never comes here: the table writes it out
const count = (id: 'qty' | 'freeQty', header: string) => column.accessor(id, { header, meta: { number: true }, cell: ({ getValue }) => (getValue() ?? 0).toLocaleString('en-US') })
const bought = column.columns([
  column.accessor('name', { header: 'สินค้า', cell: ({ row: { original } }) => <span className="block wrap-anywhere md:min-w-48">{original.index + 1}. {original.name}</span> }),
  column.display({ id: 'unit', header: 'หน่วย', cell: ({ row: { original: { unitId, unitName, unitFactor, baseUnit } } }) => (unitId === null ? UNKNOWN : unitText({ unitId, unitName: unitName ?? '', unitFactor: unitFactor ?? 0, baseUnit: baseUnit ?? '' })) }),
  count('qty', 'ซื้อ'), count('freeQty', 'แถม'),
])
const lotToRead = column.columns([column.accessor('lotNo', { header: 'Lot', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> })])
// The button is under the number: a column of its own does not fit at 1280 beside the costs.
const lotToCorrect = column.columns([column.display({ id: 'lot', header: 'Lot', cell: ({ row: { original: { index, name, lotNo, lot, onLot } } }) => (
  <span className="flex flex-col items-start gap-1 md:min-w-20">
    <span className="wrap-anywhere">{lotNo ?? UNKNOWN}</span>
    <Button variant="outline" size="sm" aria-label={`แก้ Lot ${index + 1}. ${name}`} onClick={onLot}>แก้ Lot</Button>
    {lot?.isCorrected && <span className="text-sm text-muted-foreground">เคยแก้</span>}
  </span>) })])
const days = column.columns([
  column.accessor('madeOn', { header: 'วันผลิต', cell: ({ getValue }) => formatDate(getValue()) }),
  column.accessor('expiresOn', { header: 'หมดอายุ', cell: ({ getValue }) => formatDate(getValue()) }),
])
const amounts = column.columns([amount('unitPrice', 'ราคา/หน่วย'), amount('lineTotal', 'ยอด'), amount('lineDiscount', 'ส่วนลด')])
const total = column.columns([amount('cost', 'ทุนทั้งบรรทัด')])
const withoutLots = { plain: [...bought, ...lotToRead, ...days], withMoney: [...bought, ...lotToRead, ...days, ...amounts], withCosts: [...bought, ...lotToRead, ...days, ...amounts, ...total] }
const withLots = { plain: [...bought, ...lotToCorrect, ...days], withMoney: [...bought, ...lotToCorrect, ...days, ...amounts], withCosts: [...bought, ...lotToCorrect, ...days, ...amounts, ...total] }
