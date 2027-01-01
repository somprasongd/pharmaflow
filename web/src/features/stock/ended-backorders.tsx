import { useInfiniteQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import type { BackorderEnd } from '@/api/api.gen.schemas'
import { getListBackorderEndsQueryKey, listBackorderEnds } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'

const n = (count: number, { baseUnit }: BackorderEnd) => `${count.toLocaleString('en-US')} ${baseUnit}`

/** What no receipt will bring in, as somebody said, and what they took back of that: the last first. Only for who may adjust the stock. */
export function EndedBackorders({ onUndo }: { onUndo: (end: BackorderEnd) => void }) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListBackorderEndsQueryKey(), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listBackorderEnds(pageParam ? { before: pageParam } : {}, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const rows = data?.pages.flatMap(({ ends }) => ends)
  return (
    <>
      <p className="text-md text-muted-foreground">ของที่ขายไปก่อน และมีคนบอกว่าจะไม่มีใบรับมา · ทุนเป็น “ไม่ทราบ” และใบรับที่มาทีหลังไม่ตัดให้ · ถ้าเลิกผิด ย้อนได้</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!error && (!rows ? 'กำลังโหลด…' : `แสดง ${rows.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`)}</p>
      {rows?.length === 0 && !error && <Empty>ยังไม่มีใครเลิกค้าง</Empty>}
      {!!rows?.length && (
        <ul className="flex flex-col gap-3">
          {/* What took one back is newer, so it stands before it. */}
          {rows.map((one) => <Row key={one.id} one={one} isUndone={rows.some(({ undoes }) => undoes === one.id)} onUndo={() => { keepFocus(); onUndo(one) }} />)}
        </ul>
      )}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามีรายการที่เลิกค้างหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </>
  )
}

function Row({ one, isUndone, onUndo }: { one: BackorderEnd; isUndone: boolean; onUndo: () => void }) {
  const { id, undoes, qty, soldAt, at, staffName, reason, canUndoQty } = one
  const name = productName(one)
  const isUndo = undoes !== undefined
  return (
    <li data-id={id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{name}</h2>
        <p className="font-semibold tabular-nums">{isUndo ? `ย้อนการเลิก กลับมาค้าง ${n(qty, one)}` : `เลิกค้าง ${n(qty, one)}`}</p>
        <p className="text-md">ขาย {formatDateTime(soldAt)}</p>
        <p className="text-md">{staffName ?? `${UNKNOWN}ว่าใคร`} {isUndo ? 'ย้อน' : 'เลิก'}เมื่อ {formatDateTime(at)} · เหตุผล: {reason}</p>
      </div>
      {isUndone && <div><StatusBadge kind="warn">ย้อนแล้ว</StatusBadge></div>}
      {/* Somebody may have taken it back after what is above was loaded. */}
      {!isUndo && !isUndone && canUndoQty === 0 && <p className="text-md">ลูกค้าคืนส่วนนี้ครบแล้ว หรือเพิ่งมีคนย้อน จึงไม่มีอะไรให้ย้อน</p>}
      {canUndoQty > 0 && canUndoQty < qty && <p className="text-md">ย้อนได้ {n(canUndoQty, one)} เพราะลูกค้าคืนแล้วบางส่วน</p>}
      {canUndoQty > 0 && <div><Button variant="secondary" aria-label={`ย้อนการเลิกค้าง ${name} ${n(qty, one)} เลิก ${formatDateTime(at)}`} onClick={onUndo}>ย้อนการเลิกค้าง</Button></div>}
    </li>
  )
}
