import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { getOpenCustomerQueryKey, openCustomer } from '@/api/customer'
import { inTime, loaded } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'

type CustomerDialogProps = { id: string; name: string; /** It was added just before this opened. */ isNew: boolean; focusAfter: () => HTMLElement | null; onClose: () => void }

/** Every time that it loads, the trace says who opened the file. So it loads once. */
export function CustomerDialog({ id, name, isNew, focusAfter, onClose }: CustomerDialogProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getOpenCustomerQueryKey(id),
    queryFn: ({ signal }) => loaded(openCustomer(id, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[38rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data?.name ?? name}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="แฟ้มลูกค้า">
          <p role="status" className="text-sm text-muted-foreground empty:hidden">{isFetching ? 'กำลังโหลด…' : isNew && 'เพิ่มลูกค้าแล้ว'}</p>
          {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดแฟ้มนี้ไม่ได้</Notice>}
          {data && (
            <>
              <List rows={[['เบอร์', data.phone ?? UNKNOWN], ['เพิ่มเมื่อ', formatDateTime(data.addedAt)], ['เพิ่มโดย', data.addedBy ?? UNKNOWN]]} />
              <Notice kind="unknown" title="แฟ้มนี้ไม่มีข้อมูลแพ้ยา โรค หรือยาที่กินอยู่">โปรแกรมยังไม่เก็บเรื่องเหล่านี้ จึงไม่ทราบว่าลูกค้าแพ้ยาหรือไม่ ให้ถามทุกครั้ง</Notice>
            </>
          )}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>ปิด</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
