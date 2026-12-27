import { useInfiniteQuery } from '@tanstack/react-query'
import { useRef, type ReactNode } from 'react'
import type { GoodsReceiptInList, GoodsReceiptStatus } from '@/api/api.gen.schemas'
import { getListGoodsReceiptsQueryKey, listGoodsReceipts } from '@/api/purchase'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'

type ReceiptListProps = { label: string; status: GoodsReceiptStatus; lotIncomplete?: boolean; empty: ReactNode; onOpen: (id: number) => void }

/** The newest first. The server gives no money here. */
export function ReceiptList({ label, status, lotIncomplete, empty, onOpen }: ReceiptListProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const asked = { status, ...(lotIncomplete && { lotIncomplete }) }
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListGoodsReceiptsQueryKey(), 'pages', asked],
    queryFn: ({ pageParam, signal }) => loaded(listGoodsReceipts({ ...asked, ...(pageParam && { before: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const rows = data?.pages.flatMap(({ receipts }) => receipts)
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground">{!rows ? !error && 'กำลังโหลด…' : `${label} ${rows.length} ใบ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      {rows?.length === 0 && !error && <Empty>{empty}</Empty>}
      {!!rows?.length && <DataTable label={label} columns={columns[status]} rows={rows} rowKey={({ id }) => `${id}`} onSelect={(key) => onOpen(Number(key))} />}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </>
  )
}

const column = columnsOf<GoodsReceiptInList>()
const rest = [
  column.accessor('billNo', { header: 'เลขที่บิล', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.accessor('receivedOn', { header: 'วันที่รับ', cell: ({ getValue }) => formatDate(getValue()) }),
]
const supplier = column.accessor('supplierName', { header: 'ผู้ขาย', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> })
const numbered = column.columns([column.accessor('receiptNo', { header: 'เลขที่ใบรับ' }), supplier, ...rest])
const columns = {
  draft: column.columns([column.display({ id: 'name', header: 'ร่าง', cell: ({ row: { original } }) => <span className="wrap-anywhere">{original.supplierName ?? 'ยังไม่ได้เลือกผู้ขาย'}</span> }), ...rest]),
  confirmed: numbered,
  voided: numbered,
}
