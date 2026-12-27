import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { ExpiringLot } from '@/api/api.gen.schemas'
import { getListExpiringLotsQueryKey, listExpiringLots } from '@/api/stock'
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
import { daysText, groupIn, groups, hasChanged, nameOf, quantities } from './lot-words'

/** What expires soon in this shop. The group is in the address. */
export function LotsPage({ title, search, onSearch, mayCorrect = false, onVoided }: { title: string; search: string; onSearch: (search: string) => void; /** Receives goods. Who only counts does not. */ mayCorrect?: boolean; /** Shows the receipts that were voided. */ onVoided?: () => void }) {
  const group = groupIn(search)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [open, setOpen] = useState<ExpiringLot>()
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
    <Page title={title}>
      <p className="text-md text-muted-foreground">Lot ที่ยังมีของในสาขานี้ รวมที่กักและรอทำลาย · โปรแกรมไม่จ่าย Lot ที่หมดอายุแล้ว</p>
      <RadioCards aria-label="กลุ่มวันหมดอายุ" value={group} onChange={(next) => onSearch(`?group=${next}`)}>
        {groups.map(([id, name]) => <RadioCard key={id} value={id}><span className="flex-1"><span className="font-semibold">{name}</span><span className="block text-sm">{counts ? `${counts[id].toLocaleString('en-US')} Lot` : `${UNKNOWN}จำนวน`}</span></span></RadioCard>)}
      </RadioCards>
      {group === 'unknown' && !!counts?.unknown && <Notice kind="unknown" title="อาจหมดอายุแล้ว">ไม่มีวันหมดอายุในระบบ ให้ดูที่กล่อง {mayCorrect ? 'แล้วกด “แก้ Lot” เพื่อเติม' : 'แล้วให้คนที่มีสิทธิ์รับเข้าเติม'}</Notice>}
      <CountSheet key={group} group={group} count={counts?.[group]} />
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!rows ? !error && 'กำลังโหลด…' : `${nameOf(group)} แสดง ${rows.length} Lot ${isChanged ? 'อาจไม่ครบ' : isMore ? 'ยังมีอีก' : 'ครบแล้ว'} · ข้อมูลเมื่อ ${formatDateTime(data?.pages[0]?.asOf ?? null)}`}</p>
      {rows?.length === 0 && !error && <Empty><p>ไม่มี Lot ในกลุ่ม “{nameOf(group)}”</p>{group !== 'unknown' && !!counts?.unknown && <p>แต่มี {counts.unknown} Lot ที่ไม่ทราบวันหมดอายุ ซึ่งอาจหมดอายุแล้ว</p>}</Empty>}
      {!!rows?.length && <DataTable label={`Lot ${nameOf(group)}`} columns={mayCorrect ? withCorrect : columns} rows={rows.map((lot) => ({ ...lot, onCorrect: () => { keepFocus(); setSaved(undefined); setOpen(lot) } }))} rowKey={({ id }) => `${id}`} />}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามี Lot ใกล้หมดอายุหรือไม่'}</Notice>}
      {isChanged && !error && <Notice kind="warn" title="ของในสต็อกเปลี่ยนระหว่างโหลด" actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>โหลดใหม่</Button>}>รายการที่เห็นอาจขาดบาง Lot</Notice>}
      {isMore && !isChanged && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {open && <CorrectLot lotId={open.id} name={open.tradeName} onVoided={onVoided} onClose={(what) => { setOpen(undefined); setSaved(what) }} />}
    </Page>
  )
}

const column = columnsOf<ExpiringLot & { onCorrect: () => void }>()
const columns = column.columns([
  column.accessor('tradeName', { header: 'สินค้า', cell: ({ row: { original } }) => <span className="wrap-anywhere">{original.tradeName}<span className="block text-sm font-normal text-muted-foreground">ความแรง {original.strengthText ?? UNKNOWN}</span></span> }),
  column.accessor('lotNo', { header: 'Lot', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.display({ id: 'expires', header: 'หมดอายุ', cell: ({ row: { original } }) => { const days = daysText(original); return days ? <span className="inline-flex flex-col items-start gap-1 whitespace-nowrap max-md:items-end">{formatDate(original.expiresOn)}<StatusBadge kind={original.isExpired ? 'block' : 'warn'}>{days}</StatusBadge></span> : <StatusBadge kind="unknown">{UNKNOWN}</StatusBadge> } }),
  column.display({ id: 'qty', header: 'จำนวน', cell: ({ row: { original } }) => quantities(original).map((each) => <span key={each} className="block tabular-nums md:whitespace-nowrap">{each}</span>) }),
  column.accessor('storagePlace', { header: 'ที่เก็บ' }),
])
const withCorrect = [...columns, ...column.columns([column.display({ id: 'correct', header: 'แก้ Lot', cell: ({ row: { original } }) => <Button variant="outline" size="sm" aria-label={`แก้ Lot ${original.tradeName} ${original.lotNo ?? UNKNOWN}`} onClick={original.onCorrect}>แก้ Lot</Button> })])]
