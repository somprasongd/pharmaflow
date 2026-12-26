import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProductStatus, ProductToSell } from '@/api/api.gen.schemas'
import { getListProductsQueryKey, listProducts } from '@/api/catalog'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { ProductDialog } from './product-dialog'
import { SellStatus } from './sell-status'
import { inTime, kindOf, kinds, legalClassOf, loaded, problemOf, statuses } from './words'

/** Long enough that a word is typed in one go, and too short to be noticed. */
const pause = 250

/** Everybody who sees the menu may look. mayEdit only decides which buttons there are: the server checks every request. */
export function ProductsPage({ title, mayEdit }: { title: string; mayEdit: boolean }) {
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState<ProductStatus | ''>('')
  const [open, setOpen] = useState<ProductToSell>()
  const opener = useRef<Element>(null)
  const said = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), pause)
    return () => clearTimeout(timer)
  }, [typed])

  const asked = { ...(q && { q }), ...(kind && { kind }), ...(status && { status }) }
  // What was asked is in the key, so an answer that comes late never stands under another question.
  // The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
  const { data, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListProductsQueryKey(), 'pages', asked],
    queryFn: ({ pageParam, signal }) => loaded(listProducts({ ...asked, ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false, // it would load every page again
  })
  // A product that got another name meanwhile can be on two pages.
  const rows = useMemo(() => data && [...new Map(data.pages.flatMap(({ products }) => products).map((each) => [each.id, each])).values()], [data])
  const wrong = problemOf(error).fields
  const wrongWords = wrong?.find(({ field }) => field === 'q')?.message
  const isSearching = isPlaceholderData || typed.trim() !== q

  /** The button that was pressed may be gone after that. */
  async function load(more: boolean) {
    // A page that cannot be opened any more: the list begins anew.
    const { error: failed, data: now } = await (more && !wrong ? fetchNextPage() : refetch())
    if (!failed && !(more && now?.pages.at(-1)?.next)) said.current?.focus()
  }
  const problem = error && !wrongWords && (
    <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void load(isFetchNextPageError)}>ลองใหม่</Button>}>
      {isFetchNextPageError ? 'โหลดรายการต่อไปไม่ได้ ที่เห็นอยู่ยังไม่ครบ' : rows ? 'โหลดรายการล่าสุดไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดรายการสินค้าไม่ได้'}
    </Notice>
  )

  return (
    <Page title={title}>
      <div className="grid items-start gap-3 md:grid-cols-[minmax(0,1fr)_13rem_15rem]">
        <TextField label="ค้นด้วยชื่ออังกฤษ ชื่อไทย ชื่อสามัญ หรือตัวยา" type="search" autoComplete="off" maxLength={100} value={typed} onChange={setTyped} error={wrongWords} />
        <SelectField label="ชนิด" options={[['', 'ทุกชนิด'], ...kinds]} value={kind} onChange={setKind} />
        <SelectField label="สถานะในสาขานี้" options={statuses} value={status} onChange={(next) => setStatus(next as ProductStatus | '')} />
      </div>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : !rows && !error ? 'กำลังโหลด…' : rows && `แสดง ${rows.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {!isFetchNextPageError && problem}
      {rows?.length === 0 && !isSearching && !error && <Nothing isFiltered={!!(q || kind || status)} />}
      {rows && rows.length > 0 && <DataTable label="รายการสินค้า" columns={columns} rows={rows} rowKey={({ id }) => `${id}`} onSelect={(key) => { opener.current = document.activeElement; setOpen(rows.find(({ id }) => `${id}` === key)) }} />}
      {isFetchNextPageError && problem}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => void load(true)}>ดูเพิ่ม</Button></div>}
      {/* After a change the row may not be in the list any more. */}
      {open && <ProductDialog key={open.id} row={open} mayEdit={mayEdit} focusAfter={() => (opener.current?.isConnected ? true : said.current)} onClose={() => setOpen(undefined)} />}
    </Page>
  )
}

function Nothing({ isFiltered }: { isFiltered: boolean }) {
  if (isFiltered) return <Empty>ไม่พบสินค้าที่ตรงกับคำค้นหรือตัวกรอง</Empty>
  return (
    <Empty>
      <p className="font-semibold">สาขานี้ยังไม่มีสินค้า</p>
      <p>ยังเพิ่มสินค้าจากหน้านี้ไม่ได้ จะทำได้ในรุ่นถัดไป</p>
      <p>ถ้ามีสินค้าที่ยังไม่ได้เปิดขาย ดูได้ที่ช่องสถานะ “สาขานี้ยังไม่ได้เปิดขาย”</p>
    </Empty>
  )
}

const column = columnsOf<ProductToSell>()
const columns = column.columns([
  column.accessor('tradeName', { header: 'ชื่อ', cell: ({ row: { original: { tradeName, strengthText, nameTh, genericName } } }) => (
    <span className="block wrap-anywhere md:min-w-56">
      {[tradeName, strengthText].filter(Boolean).join(' ')}
      {(nameTh || genericName) && <span className="inline-block w-full text-sm font-normal text-muted-foreground">{[nameTh, genericName].filter(Boolean).join(' · ')}</span>}
    </span>
  ) }),
  column.display({ id: 'kind', header: 'ชนิด', cell: ({ row: { original } }) => <>{kindOf(original)}{original.kind === 'drug' && <span className="block text-sm text-muted-foreground">ประเภท: {legalClassOf(original)}</span>}</> }),
  column.accessor('baseUnit', { header: 'หน่วยฐาน' }),
  column.accessor('storagePlace', { header: () => <span className="inline-block md:min-w-14">ที่เก็บ</span>, cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.display({ id: 'status', header: () => <span className="whitespace-nowrap">สถานะ</span>, cell: ({ row: { original } }) => <SellStatus product={original} className="max-md:justify-end" /> }),
])

