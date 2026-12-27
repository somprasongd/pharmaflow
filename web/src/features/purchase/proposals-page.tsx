import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { PriceProposal } from '@/api/api.gen.schemas'
import { getListPriceProposalsQueryKey, listPriceProposals } from '@/api/purchase'
import { getListPendingQueryKey } from '@/api/report'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { bahtOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { DecideProposal, isUsable, nameOf, nowOf, unitNowOf, unusualOf, wholeName, type Came } from './decide-proposal'
import { nextOf } from './receipt-prices'

type Asking = { proposal: PriceProposal; isTaken: boolean; /** The page that it stands on, as before in GET /api/price-proposals. */ from: number }
type Row = PriceProposal & { ask: (isTaken: boolean) => void; onFocus: () => void }

/** New prices from receipts that wait. Who opens it may decide about them. */
export function ProposalsPage({ title, onReceipt }: { title: string; /** Not there: this person may not open receipts. */ onReceipt?: (id: number) => void }) {
  const client = useQueryClient()
  const said = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(said)
  const guard = useScanGuard()
  const opener = useRef<Element>(null)
  const [asking, setAsking] = useState<Asking>()
  const [came, setCame] = useState<Came>()
  /** They are gone here at once, also when the list cannot be loaded again. */
  const [decided, setDecided] = useState<ReadonlySet<number>>(new Set())
  const [voided, setVoided] = useState<ReadonlySet<number>>(new Set())
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListPriceProposalsQueryKey(), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listPriceProposals(pageParam ? { before: pageParam } : {}, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const rows = data && [...new Map(data.pages.flatMap(({ proposals }, page) => proposals.filter(({ id, receiptId }) => !decided.has(id) && !voided.has(receiptId)).map((proposal): [number, Row] => [proposal.id, {
    ...proposal,
    onFocus: keepFocus,
    ask: (isTaken) => { opener.current = document.activeElement; setCame(undefined); setAsking({ proposal, isTaken, from: data.pageParams[page] ?? 0 }) },
  }]))).values()]
  const look = () => {
    void client.invalidateQueries({ queryKey: getListPriceProposalsQueryKey() })
    void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
  }
  function close(after?: Came) {
    if (after?.isDecided && asking) setDecided(new Set([...decided, asking.proposal.id]))
    if (after?.voided) setVoided(new Set([...voided, after.voided.receiptId]))
    setCame(after)
    setAsking(undefined)
  }
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">ราคาขายใหม่ที่เสนอไว้ตอนรับเข้า ราคาขายยังไม่เปลี่ยนจนกว่าจะกดรับ · ตัดสินแล้วแก้ไม่ได้</p>
      <div ref={said} role="status" tabIndex={-1} className="flex flex-col gap-2 rounded-sm">
        {came && (came.kind === 'done' ? <p className="font-semibold wrap-anywhere">{came.title}</p> : <Notice quiet kind={came.kind} title={came.title} actions={came.voided && onReceipt && <Button variant="outline" size="sm" onClick={() => onReceipt(came.voided?.receiptId ?? 0)}>เปิดใบ {came.voided.receiptNo}</Button>}>{came.text}</Notice>)}
        <p className="text-sm text-muted-foreground empty:absolute">{!rows ? !error && 'กำลังโหลด…' : `ข้อเสนอที่รอตัดสิน ${rows.length.toLocaleString('en-US')} ข้อ ${error ? '' : hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      </div>
      {rows?.length === 0 && !error && !hasNextPage && <Empty>ไม่มีข้อเสนอราคาที่รอตัดสิน</Empty>}
      {/* A scanner must not open anything here either. */}
      {!!rows?.length && <div {...guard}><DataTable label="ข้อเสนอราคาขาย" columns={columns} rows={rows} rowKey={({ id }) => `${id}`} /></div>}
      {error && <Notice kind={rows ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onFocus={keepFocus} onClick={() => void (isFetchNextPageError ? fetchNextPage() : refetch())}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดข้อเสนอราคาไม่ได้ จึงไม่ทราบว่ามีหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onFocus={keepFocus} onClick={() => void fetchNextPage()}>ดูเพิ่ม</Button></div>}
      {asking && (
        <DecideProposal key={`${asking.isTaken}`} {...asking} onLook={look} onDecline={(proposal) => setAsking({ ...asking, proposal, isTaken: false })} onClose={close}
          focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} />
      )}
    </Page>
  )
}

const small = 'block text-sm font-normal text-muted-foreground wrap-anywhere'
const column = columnsOf<Row>()
const columns = column.columns([
  column.display({ id: 'name', header: 'สินค้าและหน่วย', cell: ({ row: { original } }) => (
    <span className="block wrap-anywhere md:min-w-44">
      {nameOf(original)}
      {!isUsable(original) && <span className="mt-1 block"><StatusBadge kind="block">รับไม่ได้</StatusBadge><span className={small}>หน่วยนี้{unitNowOf(original)}</span></span>}
    </span>
  ) }),
  column.display({ id: 'now', header: 'ราคาตอนนี้', meta: { number: true }, cell: ({ row: { original } }) => <>{nowOf(original)}{original.next && <span className={`${small} max-w-44 whitespace-normal md:ml-auto`}>{nextOf(original)}</span>}</> }),
  column.display({ id: 'price', header: 'ราคาที่เสนอ', meta: { number: true }, cell: ({ row: { original } }) => {
    const [kind, words] = unusualOf(original)
    return <><span className="font-semibold">{bahtOf(original.priceSatang)}</span><span className="mt-1 block">{kind === 'none' ? <span className={small}>{words}</span> : <StatusBadge kind={kind}>{words}</StatusBadge>}</span></>
  } }),
  column.display({ id: 'who', header: 'ผู้เสนอ', cell: ({ row: { original: { keyedBy, savedBy } } }) => <span className="wrap-anywhere">{keyedBy ?? UNKNOWN}<span className={small}>บันทึกล่าสุด {savedBy ?? UNKNOWN}</span></span> }),
  column.display({ id: 'receipt', header: 'ใบรับ', cell: ({ row: { original } }) => <span className="wrap-anywhere">{original.receiptNo}<span className={small}>{formatDate(original.proposedAt)}</span></span> }),
  column.display({ id: 'decide', header: 'ตัดสิน', cell: ({ row: { original } }) => (
    <span className="inline-flex gap-2">
      {isUsable(original) && <Button variant="secondary" size="sm" aria-label={`รับ ${wholeName(original)}`} onFocus={original.onFocus} onClick={() => original.ask(true)}>รับ</Button>}
      <Button variant="outline" size="sm" aria-label={`ไม่รับ ${wholeName(original)}`} onFocus={original.onFocus} onClick={() => original.ask(false)}>ไม่รับ</Button>
    </span>
  ) }),
])
