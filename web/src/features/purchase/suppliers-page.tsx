import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { SupplierInList } from '@/api/api.gen.schemas'
import { getListSuppliersQueryKey, listSuppliers } from '@/api/purchase'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { SupplierDialog, type Added } from './supplier-dialog'
import { AddSupplier } from './supplier-forms'
import { creditOf, filtersIn, LicenseBadge, licenseFilters, Retired, searchOf, type Filters } from './supplier-words'

type SuppliersPageProps = {
  title: string
  /** Receives goods. */
  mayEdit: boolean
  /** Pays suppliers. */
  mayPay: boolean
  /** The filters as they stand in the address, with the names of GET /api/suppliers. What is searched is never there: it may be the name of a person. */
  search: string
  onSearch: (search: string) => void
}

/** Who opens it has one of the two rights. They only decide which buttons there are: the server checks every request. */
export function SuppliersPage({ title, mayEdit, mayPay, search, onSearch }: SuppliersPageProps) {
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const filters = filtersIn(search)
  const { license, retired } = filters
  const filter = (change: Partial<Filters>) => onSearch(searchOf({ ...filters, ...change }))
  const [open, setOpen] = useState<{ id: number; name: string; added?: Added }>()
  /** The name that the form to add one begins with. It stays while the list behind it changes. */
  const [adding, setAdding] = useState<string>()
  const client = useQueryClient()
  const opener = useRef<Element>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)

  const asked = { ...(q && { q }), ...(license && { license }), ...(retired && { retired }) }
  // What was asked is in the key, so an answer that comes late never stands under another question.
  const { data, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListSuppliersQueryKey(), 'pages', asked],
    queryFn: ({ pageParam, signal }) => loaded(listSuppliers({ ...asked, ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false, // it would load every page again
  })
  // A supplier that got another name meanwhile can be on two pages.
  const rows = useMemo(() => data && [...new Map(data.pages.flatMap(({ suppliers }) => suppliers).map((each) => [each.id, each])).values()], [data])
  const wrong = problemOf(error).fields
  const wrongWords = wrong?.find(({ field }) => field === 'q')?.message
  const isSearching = isPlaceholderData || typed.trim() !== q

  function show(row?: SupplierInList) {
    if (!row) return
    opener.current = document.activeElement
    setOpen({ id: row.id, name: row.name })
  }
  function load(more: boolean) {
    keepFocus()
    // A page that cannot be opened any more: the list begins anew.
    void (more && !wrong ? fetchNextPage() : refetch())
  }
  const problem = error && !wrongWords && (
    <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => load(isFetchNextPageError)}>ลองใหม่</Button>}>
      {isFetchNextPageError ? 'โหลดรายชื่อต่อไปไม่ได้ ที่เห็นอยู่ยังไม่ครบ' : rows ? 'โหลดรายชื่อล่าสุดไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดรายชื่อผู้ขายไม่ได้'}
    </Notice>
  )

  return (
    <Page title={title}>
      {mayEdit && <div><Button onClick={() => { opener.current = document.activeElement; setAdding(rows?.length === 0 && !isSearching ? q : '') }}><Plus className="size-5" />เพิ่มผู้ขาย</Button></div>}
      <div className="grid items-start gap-3 md:grid-cols-[minmax(0,1fr)_18rem]">
        <TextField label="ค้นด้วยชื่อผู้ขาย" type="search" autoComplete="off" maxLength={100} value={typed} onChange={setTyped} error={wrongWords} />
        <SelectField label="ใบอนุญาต" options={licenseFilters} value={license} onChange={(next) => filter({ license: next as Filters['license'] })} />
      </div>
      <CheckboxField label="เฉพาะที่เลิกใช้แล้ว" checked={retired} onChange={(next) => filter({ retired: next })} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : !rows && !error ? 'กำลังโหลด…' : rows && `แสดง ${rows.length} ราย ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {!isFetchNextPageError && problem}
      {rows?.length === 0 && !isSearching && !error && (
        <Empty>
          {q || license || retired ? 'ไม่พบผู้ขายที่ตรงกับคำค้นหรือตัวกรอง' : <><p className="font-semibold">ยังไม่มีผู้ขาย</p><p>{mayEdit ? 'กด “เพิ่มผู้ขาย” ด้านบน ใส่แค่ชื่อก็ได้' : 'ให้คนที่รับเข้าได้เป็นคนเพิ่ม'}</p></>}
        </Empty>
      )}
      {rows && rows.length > 0 && <DataTable label="รายชื่อผู้ขาย" columns={columns} rows={rows} rowKey={({ id }) => `${id}`} onSelect={(key) => show(rows.find(({ id }) => `${id}` === key))} />}
      {isFetchNextPageError && problem}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => load(true)}>ดูเพิ่ม</Button></div>}
      {adding !== undefined && <AddSupplier start={adding} onCancel={() => { setAdding(undefined); void client.invalidateQueries({ queryKey: getListSuppliersQueryKey() }) }} onDone={(added, draft) => {
        setAdding(undefined)
        setOpen({ id: added.id, name: draft.name.trim(), added: { ...added, draft } })
        void client.invalidateQueries({ queryKey: getListSuppliersQueryKey() })
      }} />}
      {open && <SupplierDialog key={open.id} {...open} mayEdit={mayEdit} mayPay={mayPay} focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} onClose={() => setOpen(undefined)} />}
    </Page>
  )
}

const column = columnsOf<SupplierInList>()
const columns = column.columns([
  column.accessor('name', { header: 'ชื่อ', cell: ({ getValue }) => <span className="block wrap-anywhere md:min-w-56">{getValue()}</span> }),
  column.display({ id: 'license', header: 'ใบอนุญาต', cell: ({ row: { original } }) => <span className="inline-flex flex-wrap gap-1.5 max-md:justify-end">{original.isRetired && <Retired />}<LicenseBadge status={original.licenseStatus} /></span> }),
  column.accessor('phone', { header: 'โทร', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.accessor('creditDays', { header: 'วันเครดิต', cell: ({ getValue }) => creditOf(getValue()) }),
])
