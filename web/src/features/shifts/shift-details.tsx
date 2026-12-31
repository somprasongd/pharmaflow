import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ShiftDetails as Details, ShiftEvent } from '@/api/api.gen.schemas'
import { getGetShiftQueryKey, getShift } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { Acknowledge } from './acknowledge'
import { ackWords, atClose, changedSince, count, countHelps, deviceOf, differenceOf, floatWords, kindOf, lacksFloat, looksOf, lookWords, notesOf, openerOf, openNote, personOf, removedWords, returnedWords, stateOf, unsureWords, whenClosed } from './shift-words'

type ShiftDetailsProps = { id: number; /** What is loaded is for who has these rights. */ rights: string; mayAcknowledge: boolean; onNoRight: () => void; onClose: () => void; focusAfter: () => HTMLElement | null }

/** All that happened in one shift, to look at. */
export function ShiftDetails({ id, rights, mayAcknowledge, onNoRight, onClose, focusAfter }: ShiftDetailsProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetShiftQueryKey(id), rights], queryFn: ({ signal }) => loaded(getShift(id, { signal: AbortSignal.any([signal, inTime()]) })),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { code } = problemOf(error)
  const [came, setCame] = useState<string>()
  const place = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(place)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[60rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data ? `รอบขายของ ${deviceOf(data.shift)}` : 'รอบขาย'}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={place} className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดรอบขาย">
          {!data && !error && <p role="status">กำลังโหลด…</p>}
          {code === 'not_found' ? <Notice kind="warn" title="ไม่พบรอบขายนี้">ไม่มีรอบนี้ในสาขานี้</Notice>
            : error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดรอบขายนี้ไม่ได้</Notice>}
          {data && !error && <Whole {...data} />}
          {data?.shift.isPassed && !data.shift.acknowledged && !error && (mayAcknowledge
            ? <Part title="ดูแล้ว ไม่ต้องอยู่ในงานค้าง"><Acknowledge id={id} of={`รอบขายของ ${deviceOf(data.shift)}`} onCame={setCame} onPress={keepFocus} /></Part>
            : <p className="text-md text-muted-foreground">รอให้คนที่จัดการเงินเข้า–ออกได้ดูแล้วกดรับทราบ</p>)}
          <p role="status" className="font-semibold empty:absolute">{came}</p>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>ปิด</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const Reasons = ({ all }: { all: [string, string][] }) => <ul className="list-disc pl-5 wrap-anywhere">{all.map(([what, next]) => <li key={what}>{what} · {next}</li>)}</ul>

function Whole({ shift, events }: Details) {
  const { cash } = shift
  const [isLater, isOwn] = [!!shift.countedInId, !shift.differenceIn]
  const [looks, changed, note] = [looksOf(shift), cash && shift.isClosed ? changedSince(cash) : [], openNote(shift)]
  return (
    <>
      <List rows={[
        ['สถานะ', stateOf(shift)], ['เงินเริ่มต้น', floatWords(shift)],
        ['เปิดเมื่อ', formatDateTime(shift.openedAt)], ['คนเปิด', `${openerOf(shift)}${note ? ` · ${note}` : ''}`],
        [isLater ? 'นับเมื่อ' : 'ปิดเมื่อ', whenClosed(shift, formatDateTime(shift.closedAt))], [isLater ? 'คนนับ' : 'คนปิด', whenClosed(shift, personOf(shift.closedById, shift.closedByName))],
        [isLater ? 'เงินที่นับทั้งลิ้นชัก' : 'เงินที่นับตอนปิด', atClose(shift, shift.countedSatang)],
        [isLater ? 'เงินที่นำออกตอนนับ' : 'เงินที่นำออกตอนปิด', `${removedWords(shift)}${isLater && shift.removedSatang ? ' อยู่ในรอบถัดไปที่เปิดต่อจากการตัดยอดนี้' : ''}`],
        ...(shift.acknowledged ? [['รับทราบ', ackWords(shift.acknowledged)] as [string, string]] : []),
      ]} />
      {cash && (
        <Part title="ยอดที่คิดได้ตอนนี้">
          <List rows={[
            ['เงินสดจากบิล', `${satang(cash.billsSatang)} (${cash.billCount === null ? `${UNKNOWN}ว่ากี่ใบ` : `${count(cash.billCount)} ใบ`})`], ...(cash.returns ? [['คืนให้ลูกค้า', returnedWords(cash.returns)] as [string, string]] : []), ['เงินเข้า', satang(cash.inSatang)], ['เงินออก', satang(cash.outSatang)],
            ['เงินสดสุทธิ', satang(cash.netSatang)], ['เงินที่ควรมี', satang(cash.expectedSatang)], ...(isLater && isOwn ? [['เงินของรอบนี้ตอนตัดยอด', satang(cash.countedSatang ?? null)] as [string, string]] : []),
            ...(cash.unpaidSatang ? [['ใบคืนที่ยังไม่จ่ายตอนนับ', `${satang(cash.unpaidSatang)} หักจากเงินที่นับก่อนเทียบแล้ว`] as [string, string]] : []), ['ผลต่าง', Object.values({ ...differenceOf(shift, cash), kind: '' }).join('')],
          ]} />
          {lacksFloat(shift) && <Notice kind="unknown" title="ยังไม่รู้เงินเริ่มต้น">จึงบอกไม่ได้ว่าควรมีเงินเท่าใด และเงินขาดหรือเกิน{countHelps(shift) && ' · นับเงินที่เครื่องขายก่อนปิดรอบแล้วจะรู้'}</Notice>}
          {cash.unsure.length > 0 && <Notice kind="unknown" title="ยอดยังไม่แน่"><Reasons all={cash.unsure.map(unsureWords)} /><p>ยอดและผลต่างอาจเปลี่ยนได้อีก ยังไม่ได้แปลว่าคนปิดนับผิด</p></Notice>}
          {changed.length > 0 && <Notice kind="warn" title="ที่คิดได้ตอนนี้ไม่เท่ากับที่เครื่องแสดงตอนปิด"><ul className="list-disc pl-5">{changed.map((each) => <li key={each}>{each}</li>)}</ul><p>บิลหรือรายการที่มาถึงทีหลังทำให้ยอดเปลี่ยนได้ ไม่ได้แปลว่าคนปิดนับผิด</p></Notice>}
        </Part>
      )}
      {shift.isPassed && shift.cutAt ? <Notice kind="warn" title="เซิร์ฟเวอร์ไม่ได้รับการนับเงินของรอบนี้ และนับที่เครื่องขายไม่ได้แล้ว">เครื่องเปิดรอบใหม่จากเบราว์เซอร์อื่นหรือหลังข้อมูลหาย หรือเครื่องถูกเพิกถอน จึงไม่ทราบว่ามีคนนับหรือไม่ และเงินที่นับได้เป็นเท่าไร · เบราว์เซอร์เดิมกลับมานับได้เมื่อใด รอบนี้ขึ้นว่านับแล้วเอง</Notice>
        : shift.isPassed && <Notice kind="warn" title="เซิร์ฟเวอร์ไม่ได้รับรายการปิดของรอบนี้ และปิดที่เครื่องขายไม่ได้แล้ว">เครื่องเปิดรอบใหม่ไปแล้ว หรือถูกเพิกถอน จึงไม่ทราบว่ามีคนปิดหรือไม่ และเงินที่นับตอนปิดเป็นเท่าไร</Notice>}
      {looks.length > 0 && <Notice kind="warn" title="มีเรื่องให้ดู"><Reasons all={looks.map(lookWords)} /></Notice>}
      <Part title="เหตุการณ์ในรอบ"><DataTable label="เหตุการณ์ในรอบ" columns={columns} rows={events.map((event, i) => ({ ...event, i }))} rowKey={({ i }) => `${i}`} /></Part>
    </>
  )
}

const column = columnsOf<ShiftEvent & { i: number }>()
const columns = column.columns([
  column.accessor(kindOf, { id: 'kind', header: 'เหตุการณ์' }),
  column.display({ id: 'at', header: 'เวลา', cell: ({ row: { original: { at, receivedAt } } }) => (at === null ? `${UNKNOWN} ถึงเซิร์ฟเวอร์ ${formatDateTime(receivedAt)}` : formatDateTime(at)) }),
  column.display({ id: 'who', header: 'คน', cell: ({ row: { original: { staffId, staffName, cutAt } } }) => <span className="wrap-anywhere">{cutAt ? 'โปรแกรม' : personOf(staffId, staffName)}</span> }),
  column.display({ id: 'amountSatang', header: 'จำนวนเงิน', meta: { number: true }, cell: ({ row: { original } }) => (original.kind === 'unused' || original.kind === 'cut' ? 'ไม่มี' : satang(original.amountSatang)) }),
  column.display({ id: 'notes', header: 'รายละเอียด', cell: ({ row: { original } }) => <span className="wrap-anywhere">{notesOf(original).map((each, i) => <span key={i} className="block">{each}</span>)}</span> }),
])
