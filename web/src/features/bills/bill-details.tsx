import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect } from 'react'
import type { BillDetails as Details, BillLine } from '@/api/api.gen.schemas'
import { getBill, getGetBillQueryKey } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { costOf, lotsOf, payWords, priceOf, unitOf } from './bill-words'
import { nameOf, sellerOf, wordsIn } from './queue-entry'

type BillDetailsProps = { id: number; /** What is loaded is for who has these rights. */ rights: string; onQueue: () => void; onNoRight: () => void; onClose: () => void; focusAfter: () => HTMLElement | null }

/** All of one bill, to look at. */
export function BillDetails({ id, rights, onQueue, onNoRight, onClose, focusAfter }: BillDetailsProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetBillQueryKey(id), rights], queryFn: ({ signal }) => loaded(getBill(id, { signal: AbortSignal.any([signal, inTime()]) })),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { code } = problemOf(error)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[60rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data ? nameOf(data.bill) : 'บิล'}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดบิล">
          {!data && !error && <p role="status">กำลังโหลด…</p>}
          {code === 'not_found' ? <Notice kind="warn" title="ไม่พบบิลนี้">ไม่มีบิลนี้ในสาขานี้ หรือเป็นบิลที่คุณไม่มีสิทธิ์ดู</Notice>
            : error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดบิลนี้ไม่ได้</Notice>}
          {data && code !== 'not_found' && <Whole {...data} onQueue={onQueue} />}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>ปิด</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Whole({ bill, lines, costs, payments, roundingSatang, reasons, onQueue }: Details & { onQueue: () => void }) {
  const { check } = bill
  return (
    <>
      {!!reasons?.length && (
        <Notice kind="warn" title="บิลนี้รอคนตรวจ" actions={<Button variant="outline" onClick={onQueue}>ไปคิวตรวจบิล</Button>}>
          <ul className="list-disc pl-5 wrap-anywhere">{reasons.map(({ line, why }, i) => <li key={i}>{line === undefined ? '' : `รายการที่ ${line}: `}{wordsIn({ reasonCounts: reasons }, why)[0]}</li>)}</ul>
        </Notice>
      )}
      <List rows={[
        ['ยอดบิล', satang(bill.totalSatang)], ...(check && check.serverTotalSatang !== bill.totalSatang ? [['ยอดที่เซิร์ฟเวอร์คิด', satang(check.serverTotalSatang)] as [string, string]] : []),
        ['ขายเมื่อ', formatDateTime(bill.soldAt)], ['คนขาย', sellerOf(bill, false)], ['เครื่อง', called(bill.deviceName) || UNKNOWN], ['ถึงเซิร์ฟเวอร์', formatDateTime(bill.receivedAt)],
      ]} />
      <Part title="รายการ">
        {lines.length ? <DataTable label="รายการในบิล" columns={costs ? withCosts : columns} rows={lines.map((line, i) => ({ ...line, cost: costs?.[i] }))} rowKey={({ line }) => `${line}`} /> : <p>บิลไม่บอกว่ามีรายการใด</p>}
      </Part>
      <Part title="การชำระ">
        {payments.length ? <ul className="flex list-disc flex-col gap-1 pl-5 wrap-anywhere">{payments.map((each, i) => <li key={i}>{payWords(each)}</li>)}</ul> : <p>บิลไม่บอกว่ารับเงินเท่าไร</p>}
        <p>{roundingSatang === 0 ? 'ไม่ได้ปัดเศษ' : `ส่วนที่ปัดเศษ ${satang(roundingSatang)}`}</p>
      </Part>
    </>
  )
}

const column = columnsOf<BillLine & { cost: string | null | undefined }>()
const number = { number: true }
const shown = [
  column.accessor('name', { header: 'ชื่อที่พิมพ์', cell: ({ getValue }) => <span className="wrap-anywhere">{called(getValue()) || UNKNOWN}</span> }),
  column.display({ id: 'qty', header: 'จำนวน', meta: number, cell: ({ row: { original } }) => `${original.qty.toLocaleString('en-US')} ${unitOf(original)}` }),
  column.display({ id: 'price', header: 'ราคาต่อหน่วย', meta: number, cell: ({ row: { original } }) => priceOf(original) }),
  column.accessor('totalSatang', { header: 'ยอด', meta: number, cell: ({ getValue }) => satang(getValue()) }),
  column.accessor('discountSatang', { header: 'ส่วนลดท้ายบิล', meta: number, cell: ({ getValue }) => satang(getValue()) }),
  column.display({ id: 'lots', header: 'Lot', cell: ({ row: { original } }) => <span className="wrap-anywhere">{lotsOf(original).map((each, i) => <span key={i} className="block">{each}</span>)}</span> }),
]
const columns = column.columns(shown)
const withCosts = column.columns([...shown, column.display({ id: 'cost', header: 'ทุนทั้งบรรทัด', meta: number, cell: ({ row: { original } }) => costOf(original.cost) })])
