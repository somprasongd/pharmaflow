import { useQuery } from '@tanstack/react-query'
import { useState, type RefObject } from 'react'
import type { CustomerInList } from '@/api/api.gen.schemas'
import { findCustomers } from '@/api/customer'
import { isEnough, isUnfinished } from '@/local/phone'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'

export const found = ['customers', 'found']

/** The server knows that somebody may not see customers any more before the page does: then no name stays. */
export const barring = (onBarred: () => void) => (error: Error): never => { if (problemOf(error).code === 'forbidden') onBarred(); throw error }

type FindCustomersProps = { onSelect: (customer: CustomerInList) => void; onBarred: () => void; /** Where it says how many there are. */ said: RefObject<HTMLParagraphElement | null>; /** The file that another one is looked for. It cannot be chosen. */ own?: string }

/** What is searched is never in the address: it is the name or the phone of a person. */
export function FindCustomers({ onSelect, onBarred, said, own }: FindCustomersProps) {
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...found, q],
    queryFn: ({ signal }) => loaded(findCustomers({ q }, { signal: AbortSignal.any([signal, inTime()]) })).catch(barring(onBarred)),
    enabled: isEnough(q),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // names stay no longer than they are looked at
  })
  const wrong = problemOf(error).fields?.[0]?.message
  const isSearching = isEnough(typed.trim()) && (typed.trim() !== q || (isFetching && !data))
  const isHalf = isUnfinished(typed) && !isSearching && !error && !data?.customers.length
  const rows = isSearching || error || isHalf ? undefined : data?.customers.filter(({ key }) => key !== own)
  const isOwnThere = !!rows && rows.length !== data?.customers.length
  return (
    <>
      <TextField label="ค้นด้วยชื่อหรือเบอร์" hint="ชื่ออย่างน้อย 2 ตัวอักษร เบอร์ให้ครบ หรือ 4 ตัวท้ายของเบอร์" type="search" autoComplete="off" maxLength={100} value={typed} onChange={setTyped} error={wrong} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : isHalf ? 'เบอร์ยังไม่ครบ พิมพ์ให้ครบ หรือใช้แค่ 4 ตัวท้าย' : rows && `${data?.isMore ? `แสดง ${rows.length} รายแรก ยังมีอีก พิมพ์ให้ละเอียดขึ้น` : `พบ ${rows.length} ราย`}${isOwnThere ? ' ไม่นับแฟ้มที่เปิดอยู่' : ''}`}
      </p>
      {error && !wrong && !isSearching && (
        <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>
          ยังไม่ได้ค้น จึงไม่ทราบว่ามีลูกค้านี้หรือไม่ การค้นและเพิ่มลูกค้าต้องต่อกับเซิร์ฟเวอร์
        </Notice>
      )}
      {rows?.length === 0 && !isOwnThere && <Empty><p className="font-semibold">ไม่พบในแฟ้มลูกค้าของร้าน</p><p>ลองค้นด้วยชื่อส่วนอื่น หรือ 4 ตัวท้ายของเบอร์{!own && ' ถ้ายังไม่มีแฟ้ม ให้กด “เพิ่มลูกค้า”'}</p></Empty>}
      {rows && rows.length > 0 && <DataTable label="ลูกค้าที่พบ" columns={columns} rows={rows} rowKey={({ key }) => key} onSelect={(key) => { const one = rows.find((each) => each.key === key); if (one) onSelect(one) }} />}
    </>
  )
}

const column = columnsOf<CustomerInList>()
const columns = column.columns([
  column.accessor('name', {
    header: 'ชื่อ',
    cell: ({ getValue, row: { original: { foundAs } } }) => <span className="block wrap-anywhere md:min-w-56">{getValue()}{foundAs && <span className="block text-sm text-muted-foreground">พบจากชื่อ “{foundAs}” ที่รวมอยู่กับแฟ้มนี้</span>}</span>,
  }),
  column.accessor('phoneEnd', { header: 'เบอร์', cell: ({ getValue }) => `ลงท้าย ${getValue()}` }),
])
