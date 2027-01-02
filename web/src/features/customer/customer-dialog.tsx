import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Customer } from '@/api/api.gen.schemas'
import { getOpenCustomerQueryKey, openCustomer } from '@/api/customer'
import { inTime, loaded } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { EditCustomer } from './edit-customer'

type CustomerDialogProps = { id: string; name: string; /** It was added just before this opened. */ isNew: boolean; focusAfter: () => HTMLElement | null; onChanged: () => void; onClose: () => void }

/** Every time that it loads, the trace says who opened the file. So it loads only when it opens, and after somebody may have changed it. */
export function CustomerDialog({ id, name, isNew, focusAfter, onChanged, onClose }: CustomerDialogProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getOpenCustomerQueryKey(id),
    queryFn: ({ signal }) => loaded(openCustomer(id, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const [editing, setEditing] = useState<Customer>()
  const [said, setSaid] = useState(isNew && 'เพิ่มลูกค้าแล้ว')
  const status = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(status)
  async function look() {
    onChanged()
    const { isSuccess, data: now } = await refetch()
    return isSuccess ? now : undefined
  }
  /** Only when something was sent: every look is in the trace. */
  async function leave(isOld: boolean) {
    setEditing(undefined)
    if (isOld && await look()) setSaid('นี่คือค่าตอนนี้ ตรวจดูก่อนแก้อีกครั้ง')
  }
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[38rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data?.name ?? name}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="แฟ้มลูกค้า">
          <p ref={status} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!isFetching ? said : data ? 'กำลังโหลดค่าตอนนี้ ที่เห็นอาจเป็นค่าเก่า' : 'กำลังโหลด…'}</p>
          {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{data ? 'ที่เห็นด้านล่างอาจเป็นค่าเก่า' : 'เปิดแฟ้มนี้ไม่ได้'}</Notice>}
          {data && (
            <>
              <List rows={[['เบอร์', data.phone ?? UNKNOWN], ...added(data)]} />
              <Notice kind="unknown" title="แฟ้มนี้ไม่มีข้อมูลแพ้ยา โรค หรือยาที่กินอยู่">โปรแกรมยังไม่เก็บเรื่องเหล่านี้ จึงไม่ทราบว่าลูกค้าแพ้ยาหรือไม่ ให้ถามทุกครั้ง</Notice>
              {data.changes.length > 0 && <Changes of={data} />}
            </>
          )}
        </div>
        <DialogFooter>
          {data && <Button variant="outline" busy={isFetching || !!error} onClick={() => { keepFocus(); setSaid(false); setEditing(data) }}>แก้ชื่อหรือเบอร์</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {editing && <EditCustomer seen={editing} look={look} onCancel={(isOld) => void leave(isOld)} onDone={() => { setEditing(undefined); setSaid('บันทึกแล้ว'); void look() }} />}
      </DialogContent>
    </Dialog>
  )
}

const said = (its?: string) => (its ? `${its} ตามที่เครื่องขายบอก` : `${UNKNOWN} · เพิ่มที่เครื่องขาย`)
/** Who and when. Of one from a till only the till says so, and the server may have got it days later. */
function added({ addedAt, addedBy, isFromTill, addedAtSaid, addedBySaid }: Customer): [string, string][] {
  const got = formatDateTime(addedAt)
  if (!isFromTill) return [['เพิ่มเมื่อ', got], ['เพิ่มโดย', addedBy ?? UNKNOWN]]
  const at = addedAtSaid && formatDateTime(addedAtSaid)
  return [['เพิ่มเมื่อ', said(at)], ...(at === got ? [] : [['เซิร์ฟเวอร์ได้รับเมื่อ', got] as [string, string]]), ['เพิ่มโดย', said(addedBySaid)]]
}

/** The server keeps what was there before each change. What it became is in the change after it, or in the file now. */
function Changes({ of }: { of: Customer }) {
  return (
    <Part title="ประวัติการแก้">
      <ul className="flex flex-col gap-3">
        {of.changes.map((was, index) => {
          const next = of.changes[index - 1] ?? of
          return (
            <li key={of.changes.length - index} className="wrap-anywhere">
              <p className="text-sm text-muted-foreground">{formatDateTime(was.changedAt)} · {was.changedBy ?? UNKNOWN}</p>
              {was.name !== next.name && <p>ชื่อ: “{was.name}” แก้เป็น “{next.name}”</p>}
              {was.phone !== next.phone && <p>เบอร์: {was.phone ?? UNKNOWN} แก้เป็น {next.phone ?? UNKNOWN}</p>}
            </li>
          )
        })}
      </ul>
      {of.hasOlderChanges && <p className="text-sm text-muted-foreground">แสดง {of.changes.length} ครั้งล่าสุด ยังมีเก่ากว่านี้</p>}
    </Part>
  )
}
