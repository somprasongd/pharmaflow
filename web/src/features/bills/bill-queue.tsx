import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { BillQueueEntry, BillQueuePage, SalesScope } from '@/api/api.gen.schemas'
import { getListPendingQueryKey } from '@/api/report'
import { getListBillQueueQueryKey, listBillQueue } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { count } from '@/ui/said'
import { Tabs } from '@/ui/tabs'
import { useFocusKept } from '@/ui/use-focus-kept'
import { ofScope } from './bill-words'
import { CloseEntry, type Came } from './close-entry'
import { ClosedList, partyIn } from './closed-list'
import { entryName, factsOf, hasRecorded, isOnlyReturns, isOnlyUnchecked, whysOf, wordsIn } from './queue-entry'

type Props = { /** Whose bills this person sees. Undefined: the server did not say. */ scope?: SalesScope | undefined; /** Otherwise nothing here may tell that there is something this person does not see. */ seesCosts: boolean; /** For whom a printed label was. */ seesPeople?: boolean; /** All of it. Who does not is told only that there is some. */ seesHealth?: boolean; /** Not there for who may not open the page of bills. */ onBill?: ((id: number) => void) | undefined }
/** seesClosed: may read what was typed when something was closed, as the server decides it. search: which part is open, as it stands in the address. */
type PageProps = Props & { title: string; seesClosed?: boolean; search?: string; onSearch?: (search: string, inPlace?: boolean) => void }
const closed = 'closed'

/** What people have to look at about the bills of this shop (docs/design/06-offline-printing.md section 2). */
export function BillQueue({ title, seesClosed = false, search = '', onSearch = () => {}, ...props }: PageProps) {
  const client = useQueryClient()
  const [hasNoRight, setHasNoRight] = useState(false)
  useEffect(() => {
    if (!hasNoRight) return
    client.removeQueries({ queryKey: getListBillQueueQueryKey() }) // after the list went, or it would ask again
    void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
  }, [client, hasNoRight])
  // Anew with another right: nothing stays that came with the one before.
  const queue = <Queue key={`${props.seesCosts} ${props.seesHealth} ${props.scope}`} {...props} onNoRight={() => setHasNoRight(true)} />
  const typed = new URLSearchParams(search)
  const view = seesClosed && typed.get('view') === closed ? closed : 'waiting'
  const toClosed = (party = '') => `?view=${closed}${party && `&party=${party}`}`
  // Only what is shown is loaded, and nothing stays of what is not. Who may not see what was closed gets no tabs, in the same place: a dialog that is open stays.
  if (!hasNoRight) return (
    <Page title={title}>
      <Tabs label="ส่วนของคิวตรวจบิล" value={view} onChange={(next) => onSearch(next === closed ? toClosed() : '')} tabs={[
        { id: 'waiting', title: 'รอตรวจ', isHidden: !seesClosed, content: view !== closed && queue },
        { id: closed, title: 'ปิดแล้ว', isHidden: !seesClosed, content: view === closed && <ClosedList party={partyIn(typed.get('party'))} onParty={(party) => onSearch(toClosed(party), true)} onBill={props.onBill} /> },
      ]} />
    </Page>
  )
  return <Page title={title}><Empty icon={Lock}><p className="font-semibold">คุณไม่มีสิทธิ์คืนเงินหรือยกเลิกบิลแล้ว จึงดูคิวตรวจบิลไม่ได้</p><p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p></Empty></Page>
}

function Queue({ scope, seesCosts, seesPeople = false, seesHealth = false, onBill, onNoRight }: Props & { onNoRight: () => void }) {
  const client = useQueryClient()
  const said = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(said)
  const guard = useScanGuard()
  const opener = useRef<Element>(null)
  const [open, setOpen] = useState<BillQueueEntry>()
  const [came, setCame] = useState<Came>()
  /** Without a scope nothing says it before somebody tries to close one. */
  const [seesOnlyOwn, setSeesOnlyOwn] = useState(scope === 'own')
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListBillQueueQueryKey(), 'pages', seesCosts, seesHealth, scope],
    queryFn: ({ pageParam, signal }) => loaded(listBillQueue(pageParam ? { page: pageParam } : {}, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const isRefused = problemOf(error).code === 'forbidden'
  useEffect(() => { if (isRefused) onNoRight() }, [isRefused, onNoRight])
  if (isRefused) return null

  const entries = data && [...new Map(data.pages.flatMap((page) => page.entries).map((entry) => [entry.ref, entry])).values()]
  /** As the first page said it. What was closed since may have left fewer. */
  const total = data?.pages[0]?.total ?? 0
  const look = () => { for (const queryKey of [getListBillQueueQueryKey(), getListPendingQueryKey()]) void client.invalidateQueries({ queryKey }) }
  /** The same entry with what is in it now. Null: it is not in the pages that were loaded. Undefined: nobody knows. An entry keeps its since while it waits, also when it becomes a bill. */
  async function find(was: BillQueueEntry) {
    const { data: fresh, isSuccess } = await refetch()
    if (!isSuccess || !fresh) return undefined
    const all = fresh.pages.flatMap((page) => page.entries)
    const same = all.filter(({ billId, since }) => (was.billId === null ? since === was.since : billId === was.billId))
    return same.length === 1 ? same[0] : null
  }
  function close(after?: Came) {
    // At once and for as long as it is kept, also when the queue cannot be loaded again.
    if (after?.isGone) client.setQueriesData<InfiniteData<BillQueuePage>>({ queryKey: getListBillQueueQueryKey() }, (all) => all && { ...all, pages: without(all.pages, [open?.ref, after.isGone]) })
    if (after) look()
    setCame(after)
    setOpen(undefined)
  }
  const group = { onFocus: keepFocus, onOpen: (entry: BillQueueEntry) => { opener.current = document.activeElement; setCame(undefined); setOpen(entry) } }
  const only = entries?.filter(isOnlyUnchecked) ?? []
  return (
    <>
      <p className="text-md text-muted-foreground">บิลและของที่เครื่องขายส่งมาซึ่งต้องมีคนดู ปิดรายการแล้วบิลและ Stock ไม่เปลี่ยน · บิลที่มีแต่เรื่องของในระบบไม่พอไม่อยู่ที่นี่ คนที่มีสิทธิ์รับเข้าดูได้ที่แท็บค้างรับเข้าในหน้าใบรับ{seesOnlyOwn ? <span className="font-semibold text-foreground"> · คุณเห็นเฉพาะบิลที่ตัวเองขาย และปิดรายการไม่ได้</span> : ofScope(scope, '', ' · คนที่ร้านตั้งให้เห็นเฉพาะบิลของตัวเอง เห็นที่นี่เฉพาะบิลที่ตัวเองขาย และปิดรายการไม่ได้')}</p>
      <div ref={said} role="status" tabIndex={-1} className="flex flex-col gap-2 rounded-sm">
        {came && (came.kind === 'done' ? <p className="wrap-anywhere"><span className="font-semibold">{came.title}</span> · {came.text}</p> : <Notice quiet kind={came.kind} title={came.title}>{came.text}</Notice>)}
        <p className="text-sm text-muted-foreground empty:absolute">{!entries ? !error && 'กำลังโหลด…' : `โหลดแล้ว ${count(entries.length)} รายการ${hasNextPage && total > entries.length ? ` จากทั้งหมด ${count(total)} รายการ` : ''} ${error ? '' : hasNextPage ? 'ยังมีอีก และยังไม่ได้แยกกลุ่ม' : 'ครบแล้ว'}`}</p>
      </div>
      {entries?.length === 0 && !error && !hasNextPage && <Empty>ไม่มีรายการที่รอคนตรวจ</Empty>}
      {!!entries?.length && (
        <div {...guard} className="flex max-w-4xl flex-col gap-6">
          <Group {...group} title="ควรดูก่อน" about="เช่น เงินไม่ตรง เนื้อหาไม่ตรง หรือยังไม่เป็นบิลหรือใบคืน" entries={entries.filter((entry) => !only.includes(entry))} />
          {only.length > 0 && <Group {...group} title="มีแต่เรื่องที่โปรแกรมยังไม่ได้ตรวจ" about="ไม่ได้แปลว่าผิด และไม่ได้แปลว่าผ่าน" entries={only} />}
        </div>
      )}
      {error && <Notice kind={entries ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onFocus={keepFocus} onClick={() => void (isFetchNextPageError ? fetchNextPage() : refetch())}>ลองใหม่</Button>}>{entries ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดคิวตรวจบิลไม่ได้ จึงไม่ทราบว่ามีรายการหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onFocus={keepFocus} onClick={() => void fetchNextPage()}>ดูเพิ่ม</Button></div>}
      {open && (
        <CloseEntry entry={open} seesCosts={seesCosts} seesPeople={seesPeople} seesHealth={seesHealth} onBill={onBill} mayClose={!seesOnlyOwn} onFind={find} onOnlyOwn={() => setSeesOnlyOwn(true)} onNoRight={onNoRight} onClose={close}
          focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} />
      )}
    </>
  )
}

/** The total goes down with them, also when the queue cannot be loaded again. */
function without(pages: BillQueuePage[], refs: (string | undefined)[]) {
  const left = pages.map((page) => ({ ...page, entries: page.entries.filter(({ ref }) => !refs.includes(ref)) }))
  const gone = new Set(pages.flatMap(({ entries }) => entries.map(({ ref }) => ref)).filter((ref) => refs.includes(ref))).size
  return left.map((page) => (page.total === undefined ? page : { ...page, total: page.total - gone }))
}

/** Only of what was loaded: never say that the queue has no other. */
function Group({ title, about, entries, onOpen, onFocus }: { title: string; about: string; entries: BillQueueEntry[]; onOpen: (entry: BillQueueEntry) => void; onFocus: () => void }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <div className="border-b border-border px-4 py-3">
        <h2 id={id} className="text-lg font-semibold">{title} {entries.length.toLocaleString('en-US')} รายการ</h2>
        <p className="text-sm text-muted-foreground">{entries.length ? about : 'ไม่มีในรายการที่โหลดแล้ว'}</p>
      </div>
      <ul className="divide-y divide-border">
        {entries.map((entry) => (
          <li key={entry.ref} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="font-semibold">{entryName(entry)} {entry.billId === null && <StatusBadge kind="unknown">{hasRecorded(entry) ? 'มีใบที่บันทึกแล้ว ต้องเทียบ' : isOnlyReturns(entry) ? 'ยังไม่เป็นใบคืน' : 'ยังไม่เป็นบิล'}</StatusBadge>}</p>
              <p className="text-sm text-muted-foreground">{factsOf(entry).map(([name, value]) => `${name} ${value}`).join(' · ')}{entry.lastClosing && ' · เคยมีคนปิดแล้ว'}</p>
              <ul className="list-disc pl-5 text-md">{whysOf(entry).map((why) => <li key={why}>{wordsIn(entry, why)[0]}</li>)}</ul>
            </div>
            <Button variant="outline" size="sm" aria-label={`ดูรายการ ${entryName(entry)}`} onFocus={onFocus} onClick={() => onOpen(entry)}>ดูรายการ</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
