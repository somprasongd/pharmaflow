import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import type { ExpiringLot } from '@/api/api.gen.schemas'
import { getListExpiringLotsQueryKey, listExpiringLots } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { CountSheet } from './count-sheet'
import { daysText, groupIn, groups, nameOf, quantities } from './lot-words'

/** What expires soon in this shop. The group is in the address. */
export function LotsPage({ title, search, onSearch }: { title: string; search: string; onSearch: (search: string) => void }) {
  const group = groupIn(search)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListExpiringLotsQueryKey(), 'pages', group],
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
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">Lot ที่ยังมีของในสาขานี้ รวมที่กักและรอทำลาย · โปรแกรมไม่จ่าย Lot ที่หมดอายุแล้ว</p>
      <RadioCards aria-label="กลุ่มวันหมดอายุ" value={group} onChange={(next) => onSearch(`?group=${next}`)}>
        {groups.map(([id, name]) => <RadioCard key={id} value={id}><span className="flex-1"><span className="font-semibold">{name}</span><span className="block text-sm">{counts ? `${counts[id].toLocaleString('en-US')} Lot` : `${UNKNOWN}จำนวน`}</span></span></RadioCard>)}
      </RadioCards>
      {group === 'unknown' && !!counts?.unknown && <Notice kind="unknown" title="อาจหมดอายุแล้ว">ไม่มีวันหมดอายุในระบบ ให้ดูที่กล่อง โปรแกรมรุ่นนี้ยังเติมวันหมดอายุหลังรับเข้าไม่ได้</Notice>}
      <CountSheet key={group} group={group} count={counts?.[group]} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!rows ? !error && 'กำลังโหลด…' : `${nameOf(group)} แสดง ${rows.length} Lot ${isMore ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      {rows?.length === 0 && !error && <Empty><p>ไม่มี Lot ในกลุ่ม “{nameOf(group)}”</p>{group !== 'unknown' && !!counts?.unknown && <p>แต่มี {counts.unknown} Lot ที่ไม่ทราบวันหมดอายุ ซึ่งอาจหมดอายุแล้ว</p>}</Empty>}
      {!!rows?.length && <DataTable label={`Lot ${nameOf(group)}`} columns={columns} rows={rows} rowKey={({ id }) => `${id}`} />}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามี Lot ใกล้หมดอายุหรือไม่'}</Notice>}
      {isMore && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </Page>
  )
}

const column = columnsOf<ExpiringLot>()
const columns = column.columns([
  column.accessor('tradeName', { header: 'สินค้า', cell: ({ row: { original } }) => <span className="wrap-anywhere">{original.tradeName}<span className="block text-sm font-normal text-muted-foreground">ความแรง {original.strengthText ?? UNKNOWN}</span></span> }),
  column.accessor('lotNo', { header: 'Lot', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  column.display({ id: 'expires', header: 'หมดอายุ', cell: ({ row: { original } }) => { const days = daysText(original); return days ? <span className="inline-flex flex-col items-start gap-1 whitespace-nowrap max-md:items-end">{formatDate(original.expiresOn)}<StatusBadge kind="warn">{days}</StatusBadge></span> : <StatusBadge kind="unknown">{UNKNOWN}</StatusBadge> } }),
  column.display({ id: 'qty', header: 'จำนวน', cell: ({ row: { original } }) => quantities(original).map((each) => <span key={each} className="block tabular-nums md:whitespace-nowrap">{each}</span>) }),
  column.accessor('storagePlace', { header: 'ที่เก็บ' }),
])
