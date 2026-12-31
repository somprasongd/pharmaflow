import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ExpiringLot, ProductToSell } from '@/api/api.gen.schemas'
import { getListEmptyLotsQueryKey, getListExpiringLotsQueryKey, getListLotsQueryKey, listExpiringLots } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { CorrectLot } from './correct-lot'
import { CountSheet } from './count-sheet'
import { daysText, groupIn, groups, hasChanged, nameOf, productIn, quantities } from './lot-words'
import { MoveLot } from './move-lot'
import { nameKey, ProductLots } from './product-lots'

type ExpiringLotsProps = {
  search: string
  onSearch: (search: string) => void
  /** Receives goods. Who only counts does not. */
  mayCorrect?: boolean
  /** Who is here, when they may adjust the stock. */
  holder?: number
  /** Shows the receipts that were voided. */
  onVoided?: () => void
}
/** Searches a product. It belongs to another part, so the program hands it in. */
export type ProductFinder = (onPick: (product: ProductToSell) => void) => ReactNode

/** What expires soon in this shop, or every lot of one product. Which of them is in the address. */
export function LotsPage({ title, finder, onBill, onProduct, ...rest }: ExpiringLotsProps & { /** As in ProductLots. */ onProduct?: () => void; title: string; finder?: ProductFinder; /** Not there: this person opens no bills. */ onBill?: (id: number) => void }) {
  const { search, onSearch, mayCorrect = false, holder } = rest
  const client = useQueryClient()
  const list = useRef<HTMLElement>(null)
  const keepFocus = useFocusKept(list)
  const product = productIn(search)
  return (
    <Page title={title}>
      {finder?.((one) => { keepFocus(); client.setQueryData(nameKey(one.id), one); for (const queryKey of [getListLotsQueryKey(one.id), getListEmptyLotsQueryKey(one.id)]) void client.invalidateQueries({ queryKey }); onSearch(`?product=${one.id}`) })}
      <section ref={list} tabIndex={-1} aria-label={product ? 'Lot ของสินค้า' : 'Lot ตามวันหมดอายุ'} className="flex flex-col gap-4 rounded-md">
        {product ? <ProductLots key={product} id={product} mayAsk={mayCorrect} holder={holder} onBill={onBill} onProduct={onProduct} onBack={() => { keepFocus(); onSearch('') }} /> : <ExpiringLots {...rest} />}
      </section>
    </Page>
  )
}

function ExpiringLots({ search, onSearch, mayCorrect = false, holder, onVoided }: ExpiringLotsProps) {
  const group = groupIn(search)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [open, setOpen] = useState<ExpiringLot>()
  const [toHold, setToHold] = useState<ExpiringLot>()
  const mayHold = holder !== undefined
  const shown = useMemo(() => [...columns, ...(mayCorrect ? correctColumn : []), ...(mayHold ? holdColumn : [])], [mayCorrect, mayHold])
  const [saved, setSaved] = useState<string>()
  const [day, setDay] = useState(0) // a new one begins again: nothing of yesterday stays
  const { data, dataUpdatedAt, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListExpiringLotsQueryKey(), 'pages', group, day],
    queryFn: ({ pageParam, signal }) => loaded(listExpiringLots({ group, ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData, // only for the counts
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const counts = data?.pages.at(-1)?.counts
  const rows = isPlaceholderData ? undefined : data?.pages.flatMap(({ lots }) => lots)
  // The dialog may go on after a move, so it has the numbers of now.
  const newest = rows?.find(({ id }) => id === toHold?.id)
  if (newest && newest !== toHold) setToHold(newest)
  const isMore = !isPlaceholderData && hasNextPage
  const isChanged = !!rows && hasChanged(group, data?.pages ?? [])
  const asOf = rows && data?.pages.at(-1)?.asOf
  useEffect(() => {
    if (!asOf) return
    // By the clock of the server: that of this device may be wrong.
    const look = () => { if (formatDate(new Date(Date.parse(asOf) + Date.now() - dataUpdatedAt).toISOString()) !== formatDate(asOf)) setDay((now) => now + 1) }
    const timer = setInterval(look, 10_000)
    look()
    return () => clearInterval(timer)
  }, [asOf, dataUpdatedAt])
  return (
    <>
      <p className="text-md text-muted-foreground">Lot ที่ยังมีของในสาขานี้ รวมที่กักและรอทำลาย · โปรแกรมไม่จ่าย Lot ที่หมดอายุแล้ว</p>
      <RadioCards aria-label="กลุ่มวันหมดอายุ" value={group} onChange={(next) => onSearch(`?group=${next}`)}>
        {groups.map(([id, name]) => <RadioCard key={id} value={id}><span className="flex-1"><span className="font-semibold">{name}</span><span className="block text-sm">{counts ? `${counts[id].toLocaleString('en-US')} Lot` : `${UNKNOWN}จำนวน`}</span></span></RadioCard>)}
      </RadioCards>
      {group === 'unknown' && !!counts?.unknown && <Notice kind="unknown" title="อาจหมดอายุแล้ว">ไม่มีวันหมดอายุในระบบ ให้ดูที่กล่อง {mayCorrect ? 'แล้วกด “แก้ Lot” เพื่อเติม' : 'แล้วให้คนที่มีสิทธิ์รับเข้าเติม'}</Notice>}
      <CountSheet key={group} group={group} count={counts?.[group]} />
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!rows ? !error && 'กำลังโหลด…' : `${nameOf(group)} แสดง ${rows.length} Lot ${isChanged ? 'อาจไม่ครบ' : isMore ? 'ยังมีอีก' : 'ครบแล้ว'} · ข้อมูลเมื่อ ${formatDateTime(data?.pages[0]?.asOf ?? null)}`}</p>
      {rows?.length === 0 && !error && <Empty><p>ไม่มี Lot ในกลุ่ม “{nameOf(group)}”</p>{group !== 'unknown' && !!counts?.unknown && <p>แต่มี {counts.unknown} Lot ที่ไม่ทราบวันหมดอายุ ซึ่งอาจหมดอายุแล้ว</p>}</Empty>}
      {!!rows?.length && <DataTable label={`Lot ${nameOf(group)}`} columns={shown} rows={rows.map((lot) => ({ ...lot, onCorrect: () => { keepFocus(); setSaved(undefined); setOpen(lot) }, onHold: () => { keepFocus(); setSaved(undefined); setToHold(lot) } }))} rowKey={({ id }) => `${id}`} />}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามี Lot ใกล้หมดอายุหรือไม่'}</Notice>}
      {isChanged && !error && <Notice kind="warn" title="ของในสต็อกเปลี่ยนระหว่างโหลด" actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>โหลดใหม่</Button>}>รายการที่เห็นอาจขาดบาง Lot</Notice>}
      {isMore && !isChanged && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {open && <CorrectLot lotId={open.id} name={open.tradeName} onVoided={onVoided} onClose={(what) => { setOpen(undefined); setSaved(what) }} />}
      {toHold && mayHold && <MoveLot lot={toHold} way="hold" available={toHold.sellable} staffId={holder} onClose={(what) => { setToHold(undefined); setSaved(what) }} />}
    </>
  )
}

const column = columnsOf<ExpiringLot & { onCorrect: () => void; onHold: () => void }>()
const columns = column.columns([
  column.accessor('tradeName', { header: 'สินค้า', cell: ({ row: { original } }) => <span className="wrap-anywhere">{original.tradeName}<span className="block text-sm font-normal text-muted-foreground">ความแรง {original.strengthText ?? UNKNOWN}</span></span> }),
  column.accessor('lotNo', { header: 'Lot', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.display({ id: 'expires', header: 'หมดอายุ', cell: ({ row: { original } }) => { const days = daysText(original); return days ? <span className="inline-flex flex-col items-start gap-1 whitespace-nowrap max-md:items-end">{formatDate(original.expiresOn)}<StatusBadge kind={original.isExpired ? 'block' : 'warn'}>{days}</StatusBadge></span> : <StatusBadge kind="unknown">{UNKNOWN}</StatusBadge> } }),
  column.display({ id: 'qty', header: 'จำนวน', cell: ({ row: { original } }) => quantities(original).map((each) => <span key={each} className="block tabular-nums md:whitespace-nowrap">{each}</span>) }),
  column.accessor('storagePlace', { header: 'ที่เก็บ' }),
])
const correctColumn = column.columns([column.display({ id: 'correct', header: 'แก้ Lot', cell: ({ row: { original } }) => <Button variant="outline" size="sm" aria-label={`แก้ Lot ${original.tradeName} ${original.lotNo ?? UNKNOWN}`} onClick={original.onCorrect}>แก้ Lot</Button> })])
const holdColumn = column.columns([column.display({ id: 'hold', header: 'กัก', cell: ({ row: { original } }) => (original.sellable > 0 ? <Button variant="outline" size="sm" aria-label={`กัก ${original.tradeName} ${original.lotNo ?? UNKNOWN}`} onClick={original.onHold}>กัก</Button> : <span className="text-muted-foreground">ไม่เหลือให้กัก</span>) })])
