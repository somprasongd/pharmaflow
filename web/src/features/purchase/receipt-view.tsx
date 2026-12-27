import { useQuery } from '@tanstack/react-query'
import type { GoodsReceipt, GoodsReceiptChecked, GoodsReceiptLine, ProductToSell } from '@/api/api.gen.schemas'
import { getListProductsToReceiveQueryKey, listProductsToReceive } from '@/api/catalog'
import { getGetSupplierQueryKey, getSupplier } from '@/api/purchase'
import { inTime, loaded } from '@/ui/answers'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { List } from '@/ui/part'
import { productName, UNKNOWN } from '@/ui/unknown'
import { Checks, Warnings } from './receipt-checks'
import { headNames, taxModes, unitText } from './receipt-draft'

/** What searches and barcodes said since the program was opened. The answer with the names of a receipt does not say the kind. */
const kindsSeen = new Map<number, string | null>()
export const seeKinds = (products: ProductToSell[]) => products.forEach(({ id, kind }) => kindsSeen.set(id, kind))

/** The names and units of the products of a receipt. */
export function useProducts(ids: number[]) {
  const all = [...new Set(ids)].toSorted((a, b) => a - b).join()
  const { data, error, refetch } = useQuery({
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
    return one ? productName({ ...one, kind: kindsSeen.get(id) }) : `สินค้าเลข ${id} (${error ? 'โหลดชื่อไม่ได้' : 'กำลังโหลดชื่อ'})`
  }
  return { productOf, nameOf, error, refetch }
}

export const useSupplier = (id: number | null) => useQuery({
  queryKey: getGetSupplierQueryKey(id ?? 0),
  queryFn: ({ signal }) => loaded(getSupplier(id ?? 0, { signal: AbortSignal.any([signal, inTime()]) })),
  enabled: id !== null,
  retry: false,
  networkMode: 'always',
  refetchOnWindowFocus: false,
})

const money = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))
const isWorth = ({ unusual, unchecked, atConfirm }: GoodsReceiptChecked) => unusual.length + unchecked.length + atConfirm.length > 0

type Row = GoodsReceiptLine & { index: number; name: string; cost?: number | null }

/** A receipt that this person cannot change: it is confirmed, or it is the draft of somebody else. */
export function ReceiptView({ receipt: { status, receiptNo, details, isMoneyHidden, costs, checks, warnings } }: { receipt: GoodsReceipt }) {
  const { nameOf } = useProducts(details.lines.map(({ productId }) => productId))
  const { data: supplier, error } = useSupplier(details.supplierId)
  const isDraft = status === 'draft'
  const rows = details.lines.map((line, index): Row => ({ ...line, index, name: nameOf(line.productId), cost: costs?.[index] }))
  return (
    <>
      <List rows={[
        ['เลขที่ใบรับ', isDraft ? 'ยังไม่มี เพราะยังเป็นร่าง' : receiptNo ?? UNKNOWN], ['ผู้ขาย', details.supplierId === null ? UNKNOWN : supplier?.details.name ?? (error ? 'โหลดชื่อไม่ได้' : 'กำลังโหลด…')],
        [headNames.billNo, details.billNo ?? UNKNOWN], [headNames.receivedOn, formatDate(details.receivedOn)], [headNames.dueOn, formatDate(details.dueOn)], [headNames.taxMode, taxModes.find(([mode]) => mode === details.taxMode)?.[1] ?? UNKNOWN],
        ...(isMoneyHidden ? [] : [[headNames.billDiscount, money(details.billDiscount)], [headNames.billTotal, money(details.billTotal)]] as [string, string][]),
      ]} />
      {isMoneyHidden && <p className="text-md text-muted-foreground">ไม่แสดงราคา ส่วนลด และทุน เพราะคุณไม่มีสิทธิ์เห็นทุน</p>}
      {isDraft && <Warnings of={warnings} />}
      <DataTable label="สินค้าในใบรับ" columns={isMoneyHidden ? plain : costs ? withCosts : withMoney} rows={rows} rowKey={({ index }) => `${index}`} />
      {[...checks.lines.map((one, i): [string, GoodsReceiptChecked] => [`บรรทัด ${i + 1}`, one]), ['ยอดท้ายบิล', checks.bill] as [string, GoodsReceiptChecked]].filter(([, one]) => isWorth(one)).map(([title, one]) => (
        <section key={title} aria-label={title}><h3 className="font-display text-sm font-semibold">{title}</h3><Checks checked={one} isHidden={isMoneyHidden} /></section>
      ))}
      {!isDraft && details.lines.some(({ lotNo, expiresOn }) => !lotNo || !expiresOn) && <Notice kind="warn" title="มีบรรทัดที่ไม่มีเลข Lot หรือวันหมดอายุ">โปรแกรมรุ่นนี้ยังแก้ Lot หลังรับเข้าไม่ได้ ใบนี้จึงอยู่ในงานค้างไปก่อน จดเลขบนกล่องไว้</Notice>}
    </>
  )
}

const column = columnsOf<Row>()
const amount = (id: 'unitPrice' | 'lineTotal' | 'lineDiscount' | 'cost', header: string) => column.accessor(id, { header, meta: { number: true }, cell: ({ getValue }) => bahtOf(getValue() ?? 0) }) // null never comes here: the table writes it out
const count = (id: 'qty' | 'freeQty', header: string) => column.accessor(id, { header, meta: { number: true }, cell: ({ getValue }) => (getValue() ?? 0).toLocaleString('en-US') })
const plain = column.columns([
  column.accessor('name', { header: 'สินค้า', cell: ({ row: { original } }) => <span className="block wrap-anywhere md:min-w-48">{original.index + 1}. {original.name}</span> }),
  column.display({ id: 'unit', header: 'หน่วย', cell: ({ row: { original: { unitId, unitName, unitFactor, baseUnit } } }) => (unitId === null ? UNKNOWN : unitText({ unitId, unitName: unitName ?? '', unitFactor: unitFactor ?? 0, baseUnit: baseUnit ?? '' })) }),
  count('qty', 'ซื้อ'), count('freeQty', 'แถม'),
  column.accessor('lotNo', { header: 'Lot', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.accessor('madeOn', { header: 'วันผลิต', cell: ({ getValue }) => formatDate(getValue()) }),
  column.accessor('expiresOn', { header: 'หมดอายุ', cell: ({ getValue }) => formatDate(getValue()) }),
])
const withMoney = [...plain, ...column.columns([amount('unitPrice', 'ราคา/หน่วย'), amount('lineTotal', 'ยอด'), amount('lineDiscount', 'ส่วนลด')])]
const withCosts = [...withMoney, ...column.columns([amount('cost', 'ทุนทั้งบรรทัด')])]
