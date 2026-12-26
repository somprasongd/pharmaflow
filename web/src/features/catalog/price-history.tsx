import { useInfiniteQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useRef } from 'react'
import type { PriceChange } from '@/api/api.gen.schemas'
import { getListPriceChangesQueryKey, listPriceChanges } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { amountOf, nameOf, whoSet } from './price-words'
import { useFocusKept } from './use-focus-kept'
import { inTime, loaded, unitWords } from './words'

/** Asks for the history only when it is opened. */
export function PriceHistory({ productId, baseUnit, onClose }: { productId: number; baseUnit: string; onClose: () => void }) {
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListPriceChangesQueryKey(productId), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listPriceChanges(productId, pageParam ? { before: pageParam } : undefined, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const changes = data?.pages.flatMap((page) => page.changes)
  const more = () => { keepFocus(); void (changes ? fetchNextPage() : refetch()) }
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop className="sm:max-w-[40rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ประวัติราคาของสาขานี้</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายการประวัติราคา">
          <p className="text-sm text-muted-foreground">เรียงจากล่าสุด · ชื่อหน่วยเป็นชื่อที่ใช้อยู่ตอนนี้ อาจไม่ตรงกับชื่อตอนที่ตั้งราคา</p>
          {changes && changes.length > 0 && <ul aria-label="ประวัติราคา" className="flex flex-col gap-3">{changes.map((each) => <Change key={each.price.id} of={each} baseUnit={baseUnit} />)}</ul>}
          <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{isFetching ? 'กำลังโหลด…' : changes && !error && !hasNextPage && (changes.length > 0 ? 'ไม่มีรายการเก่ากว่านี้' : 'ยังไม่เคยตั้งราคาในสาขานี้')}</p>
          {error && !isFetching && <Notice kind="warn" title={error.message} actions={<Button variant="outline" onClick={more}>ลองใหม่</Button>}>{isFetchNextPageError ? 'โหลดรายการที่เก่ากว่านี้ไม่ได้ ที่เห็นยังไม่ครบ' : 'โหลดประวัติราคาไม่ได้'}</Notice>}
          {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={more}>ดูเพิ่ม</Button></div>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>ปิด</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Change({ of: { price, unit, factor, isRetired, isCancelled }, baseUnit }: { of: PriceChange; baseUnit: string }) {
  const [name, begins] = [nameOf(price, unit), formatDateTime(price.startsAt)]
  return (
    <li className="flex flex-col gap-0.5 border-b border-border pb-3 wrap-anywhere last:border-b-0">
      <p className="font-semibold tabular-nums">{isCancelled ? `ยกเลิก${name} ที่ตั้งล่วงหน้าไว้ให้เริ่ม ${begins}` : price.priceSatang === null ? `เลิกใช้${name}` : `ตั้ง${name}: ${amountOf(price, unit)}`}</p>
      <p className="text-sm">หน่วย {unitWords({ name: unit, factor, isBase: factor === 1 }, baseUnit)}{isRetired && ' · เลิกใช้หน่วยนี้แล้ว'}</p>
      <p className="text-sm text-muted-foreground">{whoSet(price)}{!isCancelled && ` · มีผลตั้งแต่ ${begins}`}</p>
    </li>
  )
}
