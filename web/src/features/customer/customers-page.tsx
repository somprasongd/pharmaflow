import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import type { CustomerInList } from '@/api/api.gen.schemas'
import { findCustomers } from '@/api/customer'
import { inTime, loaded, plainText, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { AddCustomer } from './add-customer'
import { CustomerDialog } from './customer-dialog'
import { canSearch, isPhone, isUnfinished } from './phone'

const found = ['customers', 'found']
/** As find in internal/modules/customer/customer.go. Only to ask nothing that the server refuses. */
const isEnough = (q: string) => (isPhone(q) ? canSearch(q) : plainText(q).split(' ').some((word) => [...word].length >= 2))

/** What is searched is never in the address: it is the name or the phone of a person. */
export function CustomersPage({ title }: { title: string }) {
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const [open, setOpen] = useState<{ customer: Pick<CustomerInList, 'key' | 'name'>; isNew: boolean }>()
  const [isAdding, setIsAdding] = useState(false)
  const client = useQueryClient()
  const opener = useRef<Element>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...found, q],
    queryFn: ({ signal }) => loaded(findCustomers({ q }, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: isEnough(q),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // names stay no longer than they are looked at
  })
  const wrong = problemOf(error).fields?.[0]?.message
  const isSearching = isEnough(typed.trim()) && (typed.trim() !== q || (isFetching && !data))
  const isHalf = isUnfinished(typed) && !isSearching && !error && !data?.customers.length
  const rows = isSearching || error || isHalf ? undefined : data?.customers

  const from = () => { opener.current = document.activeElement }
  const show = (customer?: CustomerInList) => { if (customer) { from(); setOpen({ customer, isNew: false }) } }
  const lookAgain = () => void client.invalidateQueries({ queryKey: found })
  return (
    <Page title={title}>
      <div><Button onClick={() => { from(); setIsAdding(true) }}><Plus className="size-5" />เพิ่มลูกค้า</Button></div>
      <TextField label="ค้นด้วยชื่อหรือเบอร์" hint="ชื่ออย่างน้อย 2 ตัวอักษร เบอร์ให้ครบ หรือ 4 ตัวท้ายของเบอร์" type="search" autoComplete="off" maxLength={100} value={typed} onChange={setTyped} error={wrong} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : isHalf ? 'เบอร์ยังไม่ครบ พิมพ์ให้ครบ หรือใช้แค่ 4 ตัวท้าย' : rows && (data?.isMore ? `แสดง ${rows.length} รายแรก ยังมีอีก พิมพ์ให้ละเอียดขึ้น` : `พบ ${rows.length} ราย`)}
      </p>
      {error && !wrong && !isSearching && (
        <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>
          ยังไม่ได้ค้น จึงไม่ทราบว่ามีลูกค้านี้หรือไม่ การค้นและเพิ่มลูกค้าต้องต่อกับเซิร์ฟเวอร์
        </Notice>
      )}
      {rows?.length === 0 && <Empty><p className="font-semibold">ไม่พบในแฟ้มลูกค้าของร้าน</p><p>ลองค้นด้วยชื่อส่วนอื่น หรือ 4 ตัวท้ายของเบอร์ ถ้ายังไม่มีแฟ้ม ให้กด “เพิ่มลูกค้า”</p></Empty>}
      {rows && rows.length > 0 && <DataTable label="ลูกค้าที่พบ" columns={columns} rows={rows} rowKey={({ key }) => key} onSelect={(key) => show(rows.find((each) => each.key === key))} />}
      {isAdding && <AddCustomer focusAfter={() => (opener.current instanceof HTMLElement ? opener.current : null)} onCancel={() => { setIsAdding(false); lookAgain() }} onOpen={(customer, isNew) => { setIsAdding(false); setOpen({ customer, isNew }); lookAgain() }} />}
      {open && <CustomerDialog key={open.customer.key} id={open.customer.key} name={open.customer.name} isNew={open.isNew} focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} onChanged={lookAgain} onClose={() => setOpen(undefined)} />}
    </Page>
  )
}

const column = columnsOf<CustomerInList>()
const columns = column.columns([
  column.accessor('name', { header: 'ชื่อ', cell: ({ getValue }) => <span className="block wrap-anywhere md:min-w-56">{getValue()}</span> }),
  column.accessor('phoneEnd', { header: 'เบอร์', cell: ({ getValue }) => `ลงท้าย ${getValue()}` }),
])
