import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { getListProductsQueryKey, listProducts } from '@/api/catalog'
import { isLikeBarcode } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { useScanField } from '@/ui/scan'
import { SmallPicture } from '@/ui/small-picture'
import { storedFile } from '@/ui/stored-file'
import { productName } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BarcodeAnswer } from './barcode-answer'
import { justTyped, typedWords } from './central-copy'
import { CentralItems } from './central-items'
import type { MainFinder } from './merge-product'
import { priceInList } from './price-words'
import { ProductDialog, type Done } from './product-dialog'
import { filtersIn, openIn, searchOf, type Filters } from './product-filters'
import { SellStatus } from './sell-status'
import { inTime, kindOf, kinds, legalClassOf, loaded, problemOf, statuses } from './words'

type ProductsPageProps = {
  /** What the main product is searched with, for one that a till added. */
  finder?: MainFinder
  title: string
  mayEdit: boolean
  mayClassify: boolean
  mayPrice?: boolean
  maySend?: boolean
  /** Goes to where goods are received, for who may. */
  onReceive?: () => void
  renderLabels?: ComponentProps<typeof ProductDialog>['renderLabels']
  /** The filters as they stand in the address, with the names of GET /api/products. What is searched is never there: it may be the name of a product. */
  search?: string
  /** Puts other filters in the address. Without it the page keeps them itself. */
  onSearch?: (search: string, /** Going back does not find what is shown now. */ inPlace?: boolean) => void
  /** How many of each product there are. It belongs to another part, so the program hands it in. */
  stock?: ProductStock
  /** The product to show again, and what was searched then. Only read when the page opens. */
  back?: { product: ProductToSell; typed: string }
}
/** among: the ids of the page of the list that the product is on, to ask for all of them at once. */
export type ProductStock = {
  inRow: (product: ProductToSell, among: number[]) => ReactNode
  /** typed: what stands in the search now, to come back to. Without it there is no way to the lots: something else would be lost. */
  inDetails: (product: ProductToSell, among: number[], typed?: string) => ReactNode
  problem: (pages: number[][]) => ReactNode
}

/** Everybody who sees the menu may look. mayEdit, mayClassify and mayPrice only decide which buttons there are: the server checks every request. */
export function ProductsPage({ title, mayEdit, mayClassify, mayPrice, maySend, onReceive, renderLabels, search, onSearch, stock, finder, back }: ProductsPageProps) {
  const { q, typed, setTyped, onKeyDown } = useScanField({ start: back?.typed })
  const [own, setOwn] = useState('')
  const filters = filtersIn(search ?? own)
  const { kind, status, unchecked, noPicture, noPrice, fromTill } = filters
  const filter = (change: Partial<Filters>) => (onSearch ?? setOwn)(searchOf({ ...filters, ...change }))
  const [open, setOpen] = useState(back?.product)
  const [atPrice, setAtPrice] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  /** Said in the details that open after that. */
  const [added, setAdded] = useState<Done>()
  const client = useQueryClient()
  const opener = useRef<Element>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)

  const asked = { ...(q && { q }), ...(kind && { kind }), ...(status && { status }), ...(unchecked && { unchecked }), ...(noPicture && { noPicture }), ...(noPrice && { noPrice }), ...(fromTill && { fromTill }), ...(filters.ids.length && { ids: filters.ids }) }
  // What was asked is in the key, so an answer that comes late never stands under another question.
  // The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
  const { data, dataUpdatedAt, error, isFetching, isPlaceholderData, isFetchNextPageError, isRefetching, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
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
  const pages = useMemo(() => (data?.pages ?? []).map(({ products }) => products.map(({ id }) => id)).filter((ids) => ids.length > 0), [data])
  const among = (id: number) => pages.find((ids) => ids.includes(id)) ?? [id]
  const wrong = problemOf(error).fields
  const wrongWords = wrong?.find(({ field }) => field === 'q')?.message
  const isSearching = isPlaceholderData || typed.trim() !== q

  // After a change the row may not be in the list any more, and what it said when it was opened may be old.
  const openRow = open && rows?.find(({ id }) => id === open.id)
  const isCurrent = !!openRow && !isRefetching && (!error || isFetchNextPageError)

  // From one of the pending work: that one opens by itself, once, when it is known what still waits.
  const toOpen = openIn(search ?? own)
  const [tried, setTried] = useState(back && { id: toOpen, isGone: false })
  if (toOpen && tried?.id !== toOpen && data && !isFetching && !isSearching && !error) {
    const wanted = rows?.find(({ id }) => id === toOpen)
    setTried({ id: toOpen, isGone: !wanted && !q })
    if (!open && !isAdding) setOpen(wanted) // not over what somebody began meanwhile
  }
  /** Those after the open one in the order of the pending work, without what does not wait any more. */
  const nextIn = (all?: ProductToSell[]) => {
    const at = open ? filters.ids.indexOf(open.id) : -1
    return fromTill && at >= 0 ? filters.ids.slice(at + 1).flatMap((id) => all?.find((row) => row.id === id) ?? [])[0] : undefined
  }
  async function findNext() {
    const { data: now, isSuccess } = await refetch()
    return isSuccess ? nextIn(now.pages.flatMap(({ products }) => products)) ?? 'ไม่มีตัวถัดไปที่ยังค้างแล้ว' : 'ยังไม่ได้เปิดตัวถัดไป เพราะไม่ทราบว่าตัวใดยังค้าง ลองอีกครั้ง'
  }

  function show(row?: ProductToSell, toPrice = false) {
    // From another product: where the first one was opened.
    if (!open) {
      opener.current = document.activeElement
      keepFocus() // with a price the row or its button may go from the list
    }
    setAdded(undefined)
    setAtPrice(toPrice)
    setOpen(row)
  }

  function load(more: boolean) {
    keepFocus()
    // A page that cannot be opened any more: the list begins anew.
    void (more && !wrong ? fetchNextPage() : refetch())
  }
  const problem = error && !wrongWords && (
    <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => load(isFetchNextPageError)}>ลองใหม่</Button>}>
      {isFetchNextPageError ? 'โหลดรายการต่อไปไม่ได้ ที่เห็นอยู่ยังไม่ครบ' : rows ? 'โหลดรายการล่าสุดไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดรายการสินค้าไม่ได้'}
    </Notice>
  )

  return (
    <Page title={title}>
      {toOpen && tried?.id === toOpen && tried.isGone && <Notice kind="warn" title="สินค้าที่กดมาไม่ค้างแล้ว">อาจมีคนยืนยันหรือแก้ไปก่อน{rows && rows.length > 0 && ' ตัวที่ยังค้างอยู่ในรายการด้านล่าง'}</Notice>}
      {mayEdit && <div><Button onClick={() => { opener.current = document.activeElement; setIsAdding(true) }}><Plus className="size-5" />เพิ่มสินค้า</Button></div>}
      <div className="grid items-start gap-3 md:grid-cols-[minmax(0,1fr)_13rem_15rem]">
        <TextField label="ค้นด้วยชื่ออังกฤษ ชื่อไทย ชื่อสามัญ ตัวยา ความแรง หรือบาร์โค้ด" type="search" autoComplete="off" maxLength={100} value={typed} onChange={setTyped} error={wrongWords} onKeyDown={onKeyDown} />
        <SelectField label="ชนิด" options={[['', 'ทุกชนิด'], ...kinds]} value={kind} onChange={(next) => filter({ kind: next })} />
        <SelectField label="สถานะในสาขานี้" options={statuses} value={status} onChange={(next) => filter({ status: next as Filters['status'] })} />
      </div>
      <CheckboxField label="เฉพาะที่ยังไม่ตรวจ" hint="สินค้าที่ไม่มีเภสัชกรยืนยันตามที่เป็นอยู่ตอนนี้ ตัวที่ทะเบียนยากับฉลากร่างบอกประเภทไม่ตรงกันอยู่ก่อน แล้วตามด้วยยาที่ควบคุมเข้มกว่า" checked={unchecked} onChange={(next) => filter({ unchecked: next })} />
      <CheckboxField label="เฉพาะที่ยังไม่มีรูป" checked={noPicture} onChange={(next) => filter({ noPicture: next })} />
      <CheckboxField label="เฉพาะที่ยังไม่มีราคา" checked={noPrice} onChange={(next) => filter({ noPrice: next })} />
      <CheckboxField label="เฉพาะที่เพิ่มจากหน้าขาย และยังไม่ได้เติมข้อมูลหรือยังไม่ยืนยันบาร์โค้ด" checked={fromTill} onChange={(next) => filter({ fromTill: next })} />
      {filters.ids.length > 0 && <CheckboxField label={`เฉพาะ ${filters.ids.length} รายการที่มาจากงานค้าง`} checked onChange={() => filter({ ids: [] })} />}
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {isSearching ? 'กำลังค้นหา…' : !rows && !error ? 'กำลังโหลด…' : rows && `แสดง ${rows.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {!isFetchNextPageError && problem}
      {rows?.length === 0 && !isSearching && !error && (isLikeBarcode(q) ? <BarcodeAnswer key={q} code={q} mayEdit={mayEdit} onOpen={show} /> : <Nothing mayEdit={mayEdit} isFiltered={!!(q || kind || status || unchecked || noPicture || noPrice || fromTill || filters.ids.length)} />)}
      {stock?.problem(pages)}
      {rows && rows.length > 0 && <DataTable label="รายการสินค้า" columns={stock ? withStock : columns} rows={rows.map((row) => ({ ...row, stock: stock?.inRow(row, among(row.id)), onPrice: mayPrice ? () => show(row, true) : undefined }))} rowKey={({ id }) => `${id}`} onSelect={(key) => show(rows.find(({ id }) => `${id}` === key))} />}
      {isFetchNextPageError && problem}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => load(true)}>ดูเพิ่ม</Button></div>}
      {isAdding && <CentralItems stock={stock && ((product) => stock.inDetails(product, [product.id]))} onReceive={onReceive} renderLabels={renderLabels} mayEdit={mayEdit} mayClassify={mayClassify} mayPrice={mayPrice} onClose={() => setIsAdding(false)} onAdded={(id, details, asConfirmed) => {
        setIsAdding(false)
        setAdded({ text: typedWords, asConfirmed })
        setAtPrice(false)
        setOpen(justTyped(id, details))
        void client.invalidateQueries({ queryKey: getListProductsQueryKey() })
      }} />}
      {open && <ProductDialog key={open.id} row={openRow ?? open} isCurrent={isCurrent} rowAt={openRow && dataUpdatedAt} mayEdit={mayEdit} mayClassify={mayClassify} mayPrice={mayPrice} maySend={maySend} finder={finder} balanceOf={stock?.inRow} onReceive={onReceive} renderLabels={renderLabels} isNew={!!added} atPrice={atPrice} stock={stock?.inDetails(openRow ?? open, among(open.id), typed)} begunWith={added} focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} onOpen={(row) => show(row)} onNext={nextIn(rows) && findNext} onClose={() => { setOpen(undefined); onSearch?.(searchOf(filters), true) }} />}
    </Page>
  )
}

function Nothing({ isFiltered, mayEdit }: { isFiltered: boolean; mayEdit: boolean }) {
  if (isFiltered) return <Empty>ไม่พบสินค้าที่ตรงกับคำค้นหรือตัวกรอง</Empty>
  return (
    <Empty>
      <p className="font-semibold">สาขานี้ยังไม่มีสินค้า</p>
      <p>{mayEdit ? 'กด “เพิ่มสินค้า” ด้านบนเพื่อเริ่ม' : 'ให้คนที่แก้ทะเบียนสินค้าได้เป็นคนเพิ่ม'}</p>
      <p>ถ้ามีสินค้าที่ยังไม่ได้เปิดขาย ดูได้ที่ช่องสถานะ “สาขานี้ยังไม่ได้เปิดขาย”</p>
    </Empty>
  )
}

const column = columnsOf<ProductToSell & { stock: ReactNode; /** Only for who may set prices. */ onPrice?: () => void }>()
const columns = column.columns([
  column.accessor('tradeName', { header: 'ชื่อ', cell: ({ row: { original } }) => (
    <span className="flex gap-3">
      <SmallPicture source={original.pictureId ? storedFile('product_picture', original.pictureId) : undefined} />
      <span className="block min-w-0 self-center wrap-anywhere md:min-w-56">
        {productName(original)}
        {(original.nameTh || original.genericName) && <span className="inline-block w-full text-sm font-normal text-muted-foreground">{[original.nameTh, original.genericName].filter(Boolean).join(' · ')}</span>}
      </span>
    </span>
  ) }),
  column.display({ id: 'kind', header: 'ชนิด', cell: ({ row: { original } }) => <>{kindOf(original)}{original.kind === 'drug' && <span className="block text-sm text-muted-foreground">ประเภท: {legalClassOf(original, original.cannotSellBecause)}</span>}</> }),
  column.accessor('baseUnit', { header: 'หน่วยฐาน' }),
  column.accessor('storagePlace', { header: () => <span className="inline-block md:min-w-14">ที่เก็บ</span>, cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.display({ id: 'status', header: () => <span className="whitespace-nowrap">สถานะ</span>, cell: ({ row: { original } }) => (
    <span className="flex flex-col gap-1.5 md:items-start max-md:items-end">
      <SellStatus product={original} price={priceInList(original.price)} priceFrom={original.price?.startsAt} isChecked={original.isChecked} className="max-md:justify-end" />
      {original.price?.hasPrice === false && original.onPrice && <Button variant="outline" size="sm" aria-label={`ตั้งราคา ${productName(original)}`} onClick={original.onPrice}>ตั้งราคา</Button>}
    </span>
  ) }),
])
const withStock = columns.toSpliced(2, 0, ...column.columns([column.display({ id: 'stock', header: 'คงเหลือ', cell: ({ row: { original } }) => original.stock })]))
