import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { BillInList, ListBillsParams } from '@/api/api.gen.schemas'
import { getListDevicesQueryKey, getListStaffQueryKey, listDevices, listStaff } from '@/api/org'
import { getListBillsQueryKey, listBills } from '@/api/sale'
import { inTime, loaded, problemOf, withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime, wrongYear } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { CheckboxField, DateField, RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { useScanField } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BillDetails } from './bill-details'
import { filtersIn, isReady, likely, lookFor, methods, paidBy, rangeWords, searchOf, type Filters, type LookFor } from './bill-words'
import { called, satang, sellerOf } from './queue-entry'

type BillsPageProps = {
  title: string
  /** The filters and the open bill as they stand in the address. */
  search: string
  onSearch: (search: string) => void
  seesCosts: boolean
  /** Sees what waits for people. Nobody else is told, and nothing here may say that nothing waits. */
  mayRefund: boolean
  /** Only these may ask for the lists of devices and people. */
  mayManage: boolean
  onQueue: () => void
}

/** The bills of this shop, the newest first (docs/design/03-screens-permissions.md section 3). */
export function BillsPage({ title, search, onSearch, seesCosts, mayRefund, mayManage, onQueue }: BillsPageProps) {
  const { q, typed, setTyped, onKeyDown, isCode } = useScanField()
  const [chosen, setChosen] = useState<{ q: string; as: LookFor }>()
  /** A day that somebody is still typing. */
  const [days, setDays] = useState<Partial<Pick<Filters, 'from' | 'to'>>>({})
  const field = useRef<HTMLDivElement>(null)
  const opener = useRef<Element>(null)
  const guard = useScanGuard()
  const rights = `${seesCosts} ${mayRefund}`
  /** The rights with which the server refused. With others it is asked again. */
  const [refused, setRefused] = useState<string>()

  const filters = filtersIn(search, { mayRefund, mayManage })
  const filter = (change: Partial<Filters>) => onSearch(searchOf({ ...filters, ...change }))
  const { bill, from, to, ...others } = filters
  const as = chosen?.q === q ? chosen.as : likely(q, isCode)
  const asked: Asked = Object.fromEntries(Object.entries({ [as]: as === 'product' ? q.trim().replace(/\s+/g, ' ') : withDigits(q).trim(), from, to, ...others }).filter(([, value]) => value))
  const [wrong, setWrong] = useState<Record<string, string>>({})
  const day = (name: 'from' | 'to', label: string) => (
    <DateField label={label} value={days[name] ?? filters[name]} error={wrongYear(days[name] ?? '') ?? wrong[name]} onChange={(value) => {
      const isWhole = !value || isReady(value)
      setDays({ ...days, [name]: isWhole ? undefined : value })
      if (isWhole) filter({ [name]: value })
    }} />
  )

  if (refused === rights) return (
    <Page title={title}>
      <Empty icon={Lock} action={filters.waiting && <Button variant="outline" onClick={() => { setRefused(undefined); filter({ waiting: '' }) }}>ดูบิลโดยไม่กรองที่รอตรวจ</Button>}>
        <p className="font-semibold">คุณไม่มีสิทธิ์ดูรายการนี้แล้ว</p><p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p>
      </Empty>
    </Page>
  )
  const onNoRight = () => setRefused(rights)
  return (
    <Page title={title}>
      <div {...guard} className="flex flex-col gap-4">
        <div ref={field}><TextField label="ค้นบิลด้วยท้ายเลขบิล ชื่อสินค้า หรือบาร์โค้ด" type="search" data-page-focus autoFocus autoComplete="off" maxLength={100} value={typed} onChange={setTyped} onKeyDown={onKeyDown} /></div>
        {q && <RadioField label="กำลังค้นด้วย" options={lookFor} value={as} onChange={(next) => setChosen({ q, as: next as LookFor })} />}
        <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
          {day('from', 'ตั้งแต่วันที่')}
          {day('to', 'ถึงวันที่')}
          <SelectField label="วิธีชำระ" options={[['', 'ทุกวิธี'], ...methods]} value={others.method} onChange={(method) => filter({ method })} />
          {mayManage && <WhoAndWhere {...others} onChange={filter} />}
        </div>
        {mayRefund && <CheckboxField label="เฉพาะที่รอตรวจ" checked={!!others.waiting} onChange={(on) => filter({ waiting: on ? 'true' : '' })} />}
        <BillList asked={asked} rights={rights} mayRefund={mayRefund} isTyping={typed.trim() !== q} onWrong={setWrong} onNoRight={onNoRight} onOpen={(id) => { opener.current = document.activeElement; filter({ bill: `${id}` }) }} />
      </div>
      {bill && <BillDetails key={bill} id={Number(bill)} rights={rights} onQueue={onQueue} onNoRight={onNoRight} onClose={() => filter({ bill: '' })}
        focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : field.current?.querySelector('input') ?? null)} />}
    </Page>
  )
}

function WhoAndWhere({ deviceId, sellerId, onChange }: { deviceId: string; sellerId: string; onChange: (change: Partial<Filters>) => void }) {
  const how = { retry: false, networkMode: 'always' as const, refetchOnWindowFocus: false }
  const devices = useQuery({ queryKey: [...getListDevicesQueryKey(), 'of bills'], queryFn: () => loaded(listDevices(within())), ...how })
  const staff = useQuery({ queryKey: [...getListStaffQueryKey(), 'of bills'], queryFn: () => loaded(listStaff(within())), ...how })
  /** A choice from the address stays to be seen while its name is not known: the list is of that one. */
  const named = (all: [string, string][], value: string): [string, string][] => (!value || all.some(([id]) => id === value) ? all : [...all, [value, `${UNKNOWN}ชื่อ (เลข ${value})`]])
  const hint = (error: Error | null) => (error ? 'โหลดรายชื่อไม่ได้ จึงเลือกไม่ได้ตอนนี้' : undefined)
  return (
    <>
      <SelectField label="เครื่อง" hint={hint(devices.error)} options={[['', 'ทุกเครื่อง'], ...named((devices.data ?? []).map(({ id, name, code }) => [`${id}`, `${name} (${code})`]), deviceId)]} value={deviceId} onChange={(next) => onChange({ deviceId: next })} />
      <SelectField label="คนขาย" hint={hint(staff.error)} options={[['', 'ทุกคน'], ...named((staff.data ?? []).map(({ id, now, left }) => [`${id}`, now?.person.name ?? left?.name ?? UNKNOWN]), sellerId)]} value={sellerId} onChange={(next) => onChange({ sellerId: next })} />
    </>
  )
}
const within = () => ({ signal: inTime() })

/** With the names of GET /api/bills. */
type Asked = Partial<Record<LookFor | Exclude<keyof Filters, 'bill'>, string>>
type BillListProps = { asked: Asked; rights: string; mayRefund: boolean; isTyping: boolean; onWrong: (wrong: Record<string, string>) => void; onNoRight: () => void; onOpen: (id: number) => void }

function BillList({ asked, rights, mayRefund, isTyping, onWrong, onNoRight, onOpen }: BillListProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  // What was asked and the rights are in the key, and nothing is kept: no answer stands under another question, or before who may not see it.
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListBillsQueryKey(), 'pages', rights, asked],
    // The next page is of the days of the answer before, also after midnight.
    queryFn: ({ pageParam, signal }) => loaded(listBills({ ...asked, ...pageParam } as ListBillsParams, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: {} as Pick<ListBillsParams, 'from' | 'to' | 'page'>,
    getNextPageParam: ({ next, from, to }) => (next === undefined ? undefined : { page: next, ...(from && { from }), ...(to && { to }) }),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const { code, fields } = problemOf(error)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  useEffect(() => { onWrong(Object.fromEntries((fields ?? []).map(({ field, message }) => [field, message]))) }, [fields, onWrong])
  if (code === 'forbidden') return null

  const rows = data && [...new Map(data.pages.flatMap(({ bills }) => bills).map((each) => [each.billId, each])).values()]
  const range = data?.pages[0] && rangeWords(data.pages[0], !asked.from && !asked.to)
  const isSearching = isTyping || (!rows && !error)
  const isFiltered = Object.keys(asked).some((name) => name !== 'from' && name !== 'to')
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : rows && `${range} · โหลดแล้ว ${rows.length.toLocaleString('en-US')} ใบ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {!isTyping && rows?.length === 0 && !error && (
        <Empty>
          <p className="font-semibold">{isFiltered ? 'ไม่พบบิลที่ตรงกับคำค้นหรือตัวกรอง' : 'ไม่มีบิลในช่วงวันนี้'}</p>
          {data?.pages[0]?.from && <p>บิลเก่ากว่าช่วงนี้ให้เลือกวัน</p>}
          <p>บิลที่เครื่องยังส่งไม่ถึงเซิร์ฟเวอร์ไม่อยู่ในนี้ · คนที่ร้านตั้งให้เห็นเฉพาะบิลของตัวเอง เห็นเฉพาะบิลที่ตัวเองขาย</p>
        </Empty>
      )}
      {!isTyping && !!rows?.length && <DataTable label="รายการบิล" columns={mayRefund ? withCheck : columns} rows={rows} rowKey={({ billId }) => `${billId}`} onSelect={(key) => onOpen(Number(key))} />}
      {error && <Notice kind={rows ? 'warn' : 'unknown'} title={fields?.[0]?.message ?? error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการบิลไม่ได้ จึงไม่ทราบว่ามีบิลหรือไม่'}</Notice>}
      {!isTyping && hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </>
  )
}

const column = columnsOf<BillInList>()
const shown = [
  column.display({ id: 'no', header: 'เลขบิล', cell: ({ row: { original } }) => <span className="wrap-anywhere">{called(original.no) || `${UNKNOWN}เลข`}</span> }),
  column.accessor('soldAt', { header: 'เวลาขาย', cell: ({ getValue }) => formatDateTime(getValue()) }),
  column.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original } }) => <span className="wrap-anywhere">{sellerOf(original, false)}</span> }),
  column.accessor('deviceName', { header: 'เครื่อง', cell: ({ getValue }) => <span className="wrap-anywhere">{called(getValue())}</span> }),
  column.accessor('itemCount', { header: 'รายการ', meta: { number: true }, cell: ({ getValue }) => getValue().toLocaleString('en-US') }),
  column.accessor(paidBy, { id: 'methods', header: 'ชำระ' }),
  column.accessor('totalSatang', { header: 'ยอด', meta: { number: true }, cell: ({ getValue }) => satang(getValue()) }),
]
const columns = column.columns(shown)
const withCheck = column.columns([...shown, column.display({ id: 'check', header: 'ตรวจ', cell: ({ row: { original: { check } } }) => (check?.isWaiting ? <span className="whitespace-nowrap"><StatusBadge kind="warn">รอตรวจ</StatusBadge></span> : check ? 'ไม่มีที่รอ' : UNKNOWN) })])
