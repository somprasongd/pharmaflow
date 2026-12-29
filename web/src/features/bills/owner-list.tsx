import { useInfiniteQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ListForOwnerParams, OwnerListItem, OwnerListPerson } from '@/api/api.gen.schemas'
import { getListForOwnerQueryKey, listForOwner } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate, formatDateTime, isReady, wrongYear } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { DateField, SelectField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BillDetails } from './bill-details'
import { count } from './bill-words'
import { cameWords, claimed, filtersIn, giverOf, isNotCompared, personOf, searchOf, topics, weekTo, whatOf, type Filters } from './owner-words'
import { useReturns } from './return-told'

/** search: the filters and the open bill as they stand in the address. inPlace: going back does not find what is shown now. rights: all of this person, so that nothing stays from before they changed. */
type OwnerListProps = { title: string; search: string; onSearch: (search: string, inPlace?: boolean) => void; rights: string; onQueue: () => void }
/** Who can be chosen. Everybody who gave or confirmed something is in every answer, and a seller of what another name stands on only with that row. */
type Names = Record<'staffId' | 'confirmerId' | 'sellerId', Record<string, string>>

/** What the owner may look at afterwards. Nobody has to close any of it (docs/adr/0040-block-warn-or-review-later.md). */
export function OwnerList({ title, search, onSearch, rights, onQueue }: OwnerListProps) {
  /** A day that somebody is still typing. */
  const [days, setDays] = useState<Partial<Pick<Filters, 'from' | 'to'>>>({})
  const [wrong, setWrong] = useState<Record<string, string>>({})
  const [seen, setSeen] = useState<Names>({ staffId: {}, confirmerId: {}, sellerId: {} })
  /** Every seller there can be is in seen. */
  const [hasSellers, setHasSellers] = useState(false)
  /** The rights with which the server refused. With others it is asked again. */
  const [refused, setRefused] = useState<string>()
  const page = useRef<HTMLDivElement>(null)
  const opener = useRef<Element>(null)
  /** The bill that was opened from the list, which is what the browser goes back to. */
  const opened = useRef<string>(undefined)
  const guard = useScanGuard()
  /** Goods are returned from the page of the bills. */
  const returns = useReturns(false)

  const seesCosts = rights.split(' ').includes('view-cost')
  const filters = filtersIn(search, seesCosts)
  // Who sold something below its cost, or said that goods had not expired, is not who gave a discount: the choice of a giver leaves only discounts.
  const { bill, ...asked } = { ...filters, topic: filters.topic || (filters.staffId && 'discount') }
  const filter = (change: Partial<Filters>) => onSearch(searchOf({ ...filters, ...change }))
  const day = (name: 'from' | 'to', label: string, hint: string) => (
    <DateField label={label} hint={hint} value={days[name] ?? filters[name]} error={wrongYear(days[name] ?? '') ?? wrong[name]} onChange={(value) => {
      const isWhole = !value || isReady(value)
      setDays({ ...days, [name]: isWhole ? undefined : value })
      if (isWhole) filter({ [name]: value })
    }} />
  )
  // A choice from the address stays to be seen while its name is not known: the list is of that one.
  const who = (name: 'staffId' | 'sellerId', label: string, hint?: string, from: keyof Names = name) => (
    <SelectField label={label} hint={hint} value={asked[name]} onChange={(id) => filter({ [name]: id })}
      options={[['', 'ทุกคน'], ...Object.entries({ ...(asked[name] && { [asked[name]]: personOf(Number(asked[name]), null) }), ...seen[from] })]} />
  )
  if (refused === rights) return <Page title={title}><Empty icon={Lock}><p className="font-semibold">คุณไม่มีสิทธิ์ดูรายการนี้แล้ว</p><p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p></Empty></Page>
  const onNoRight = () => setRefused(rights)
  const open = (id: string) => { [opener.current, opened.current] = [document.activeElement, id]; filter({ bill: id }) }
  function close() {
    const isFromList = opened.current === bill
    opened.current = undefined // a second press must not go back once more
    if (isFromList) history.back()
    else onSearch(searchOf({ ...filters, bill: '' }), true)
  }
  return (
    <Page title={title}>
      <div ref={page} {...guard} className="flex flex-col gap-4">
        <div className="text-md text-muted-foreground">
          <p>ส่วนลดและราคาที่แก้ลงเกินเพดานโดยไม่มีคนยืนยัน กับราคาที่แก้แต่เทียบกับราคาปกติไม่ได้ จึงไม่รู้ว่าลดหรือไม่</p>
          {seesCosts && <p>ของที่ขายต่ำกว่าทุนก็อยู่ในนี้ แต่ของที่ไม่ทราบทุนแม้บางส่วนไม่ได้ตรวจ จึงไม่ขึ้นรายการ</p>}
          <p>ของที่คนขายยืนยันว่ากล่องในมือยังไม่หมดอายุก็อยู่ในนี้ ตอนขายในระบบมีของไม่พอ และมีล็อตหมดอายุหรือล็อตที่ข้อมูลผิด โปรแกรมไม่รู้วันบนกล่องจริง</p>
          <p>ไว้ดูย้อนหลัง บิลเหล่านี้ขายไปแล้วและไม่ได้ถูกกั้น ไม่ต้องปิดทีละข้อ</p>
          <p>ช่วงวันที่นับบิลที่ขายหรือมาถึงเซิร์ฟเวอร์ในวันนั้น บิลที่มาถึงล่าสุดอยู่บนสุด</p>
        </div>
        <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-3">
          {day('from', 'ตั้งแต่วันที่', 'ไม่เลือก: ดู 7 วัน')}
          {day('to', 'ถึงวันที่', 'ไม่เลือก: ถึงวันนี้')}
          <SelectField label="เรื่อง" value={asked.topic} onChange={(topic) => filter({ topic, staffId: '' })}
            options={[['', 'ทุกเรื่อง'], ...Object.entries(topics).flatMap(([id, name]): [string, string][] => (name && (seesCosts || id !== 'below_cost') ? [[id, name]] : []))]} />
          {asked.topic === 'in_date' ? who('staffId', 'คนยืนยันของ', undefined, 'confirmerId') : asked.topic !== 'below_cost' && who('staffId', 'คนลดหรือแก้ราคา')}
          {who('sellerId', 'คนขาย', hasSellers ? undefined : 'รายชื่ออาจไม่ครบ มีเฉพาะคนในรายการที่โหลดแล้ว')}
        </div>
        <Items asked={asked} rights={rights} onSeen={setSeen} onWhole={setHasSellers} onWrong={setWrong} onNoRight={onNoRight} onOpen={open} />
      </div>
      {bill && <BillDetails key={bill} id={Number(bill)} rights={rights} onQueue={onQueue} onNoRight={onNoRight} onClose={close} giver={undefined} returns={returns}
        focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : page.current?.querySelector('input') ?? null)} />}
    </Page>
  )
}

type ItemsProps = { asked: Omit<Filters, 'bill'>; rights: string; onSeen: (add: (before: Names) => Names) => void; onWhole: (isWhole: boolean) => void; onWrong: (wrong: Record<string, string>) => void; onNoRight: () => void; onOpen: (id: string) => void }
/** Of the sums. */
const ofAll = 'ของช่วงวันที่ที่กำลังดู ไม่เปลี่ยนตามคนที่กรองหรือเรื่องที่เลือก · ถ้าร้านตั้งให้คุณเห็นเฉพาะบิลของตัวเอง ยอดนี้มีเฉพาะบิลที่คุณขาย'
/** One bill can have several. */
const keyOf = ({ billId, topic, line }: OwnerListItem) => `${billId} ${topic} ${line}`

function Items({ asked: typed, rights, onSeen, onWhole, onWrong, onNoRight, onOpen }: ItemsProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  /** Below the rows. Who asked for more still sees where the new ones begin: the page does not scroll there, and not to the top. */
  const end = useRef<HTMLDivElement>(null)
  const keepPlace = useFocusKept(end, { preventScroll: true })
  const asked = Object.fromEntries(Object.entries(typed).filter(([, value]) => value))
  // What was asked and the rights are in the key, and nothing is kept: no answer stands under another question, or before who may not see it.
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListForOwnerQueryKey(), 'pages', rights, asked],
    // The next page is of the days of the answer before, also after midnight.
    queryFn: ({ pageParam, signal }) => loaded(listForOwner({ from: weekTo(typed.to, Date.now()), ...asked, ...pageParam } as ListForOwnerParams, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: {} as Pick<ListForOwnerParams, 'from' | 'to' | 'page'>,
    getNextPageParam: ({ next, from, to }) => (next === undefined ? undefined : { page: next, from, to }),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { code, fields } = problemOf(error)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  useEffect(() => { onWrong(Object.fromEntries((fields ?? []).map(({ field, message }) => [field, message]))) }, [fields, onWrong])
  const last = data?.pages.at(-1)
  // Who gave something without a claim sold it too. Only a row tells who sold the rest, and not all rows are here. What was below its cost names the seller, or nobody does.
  const hasAll = !!last && (last.people.every(({ topic, staffId, isUnproven }) => topic === 'below_cost' || (staffId !== null && !isUnproven)) || (!hasNextPage && !typed.topic && !typed.sellerId))
  useEffect(() => { onWhole(hasAll) }, [hasAll, onWhole])
  useEffect(() => {
    if (!data) return
    const [items, people] = [data.pages.flatMap((each) => each.items), data.pages.flatMap((each) => each.people)]
    const named = (all: [id: number | null, name: string | null][]) => Object.fromEntries(all.flatMap(([id, name]) => (id === null ? [] : [[id, personOf(id, name)]])))
    const sellers = named([...people.filter(({ isUnproven }) => !isUnproven).map(({ staffId, staffName }) => [staffId, staffName] as [number | null, string | null]), ...items.map(({ sellerId, sellerName }) => [sellerId, sellerName] as [number | null, string | null])])
    const of = (its: OwnerListPerson['topic']) => named(people.filter(({ topic }) => topic === its).map(({ staffId, staffName }) => [staffId, staffName]))
    onSeen((before) => ({ staffId: { ...before.staffId, ...of('discount') }, confirmerId: { ...before.confirmerId, ...of('in_date') }, sellerId: { ...before.sellerId, ...sellers } }))
  }, [data, onSeen])
  if (code === 'forbidden') return null

  const [given, inDate, below] = (['discount', 'in_date', 'below_cost'] as const).map((its) => last?.people.filter(({ topic }) => topic === its) ?? []) as [OwnerListPerson[], OwnerListPerson[], OwnerListPerson[]]
  const rows = data && [...new Map(data.pages.flatMap(({ items }) => items).map((each) => [keyOf(each), each])).values()]
  return (
    <>
      {!!given.length && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">ยอดรวมต่อคน</h2>
          <p className="text-sm text-muted-foreground">{ofAll}</p>
          <DataTable label="ยอดรวมต่อคน" columns={sums} rows={given} rowKey={({ staffId, isUnproven }) => `${staffId} ${isUnproven}`} />
        </section>
      )}
      {!!inDate.length && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">ยืนยันว่าของยังไม่หมดอายุต่อคน</h2>
          <p className="text-sm text-muted-foreground">{ofAll}</p>
          <DataTable label="ยืนยันว่าของยังไม่หมดอายุต่อคน" columns={inDateSums} rows={inDate} rowKey={({ staffId, isUnproven }) => `${staffId} ${isUnproven}`} />
        </section>
      )}
      {!!below.length && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">ขายต่ำกว่าทุนต่อคนขาย</h2>
          <p className="text-sm text-muted-foreground">ยอดหลังส่วนลดน้อยกว่าทุนของล็อตที่ตัด แยกจากยอดที่ลด ไม่บวกกัน · {ofAll}</p>
          <DataTable label="ขายต่ำกว่าทุนต่อคนขาย" columns={belowSums} rows={below} rowKey={({ staffId }) => `${staffId}`} />
        </section>
      )}
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {!rows && !error ? 'กำลังโหลด…' : last && rows && `${typed.from || typed.to ? '' : '7 วันล่าสุด · '}${formatDate(last.from)} ถึง ${formatDate(last.to)} · โหลดแล้ว ${count(rows.length)} ข้อ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {rows?.length === 0 && !error && (
        <Empty>
          <p className="font-semibold">ไม่มีรายการ{typed.topic && `เรื่อง${topics[typed.topic]}`}{typed.staffId || typed.sellerId ? 'ของคนที่เลือก' : ''}ในช่วงวันที่ที่กำลังดู</p>
          {typed.topic && <p>ดูเรื่องอื่นได้ที่ช่อง "เรื่อง"</p>}
          <p>รายการเก่ากว่าช่วงนี้ให้เลือกวัน · ส่วนลดที่ไม่เกินเพดานหรือมีคนยืนยันแล้ว และบิลที่เครื่องยังส่งไม่ถึงเซิร์ฟเวอร์ ไม่อยู่ในนี้</p>
          <p>คนที่ร้านตั้งให้เห็นเฉพาะบิลของตัวเอง เห็นเฉพาะบิลที่ตัวเองขาย</p>
        </Empty>
      )}
      {!!rows?.length && <DataTable label="รายการให้เจ้าของดู" columns={columns} rows={rows} rowKey={keyOf} onSelect={(key) => onOpen(key.split(' ')[0]!)} />}
      <div ref={end} tabIndex={-1} className="flex flex-col items-start gap-3 rounded-sm text-sm text-muted-foreground empty:hidden">
        {error && <Notice kind={rows ? 'warn' : 'unknown'} title={fields?.[0]?.message ?? error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { (rows ? keepPlace : keepFocus)(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>
          {rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงไม่ทราบว่ามีรายการหรือไม่'}{!code && ' · ดูว่าเครื่องนี้ต่อเน็ตของร้านอยู่หรือไม่'}
        </Notice>}
        {hasNextPage && !error && <Button variant="outline" busy={isFetching} onClick={() => { keepPlace(); void fetchNextPage() }}>ดูเพิ่ม</Button>}
        {!!rows?.length && !hasNextPage && !error && 'หมดรายการแล้ว'}
      </div>
    </>
  )
}

/** A second line in one cell. */
const Under = ({ children }: { children: ReactNode }) => <span className="block font-sans text-sm font-normal whitespace-normal text-muted-foreground">{children}</span>
const Giver = ({ its }: { its: Pick<OwnerListPerson, 'staffId' | 'staffName' | 'isUnproven'> }) => <span className="wrap-anywhere">{giverOf(its)}{its.isUnproven && <Under>{claimed}</Under>}</span>
const number = { number: true }

const sum = columnsOf<OwnerListPerson>()
const sums = sum.columns([
  sum.display({ id: 'who', header: 'คนลดหรือแก้ราคา', cell: ({ row: { original } }) => <Giver its={original} /> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
  sum.display({ id: 'amount', header: 'ยอดที่ลด', meta: number, cell: ({ row: { original: { amountSatang, isAmountPartial } } }) => <>{satang(amountSatang)}{isAmountPartial && <Under>มีข้อที่ไม่ทราบว่าลดหรือไม่ หรือลดเท่าไร{amountSatang !== null && ' ยอดจริงอาจมากกว่านี้'}</Under>}</> }),
])

const inDateSums = sum.columns([
  sum.display({ id: 'who', header: 'คนยืนยัน', cell: ({ row: { original } }) => <Giver its={original} /> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
])

const belowSums = sum.columns([
  sum.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original } }) => <span className="wrap-anywhere">{giverOf(original)}</span> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
  sum.display({ id: 'amount', header: 'ต่ำกว่าทุน', meta: number, cell: ({ row: { original: { amountSatang, isAmountPartial } } }) => <>{satang(amountSatang)}{isAmountPartial && <Under>มีข้อที่ไม่ทราบจำนวนเงิน</Under>}</> }),
])

const item = columnsOf<OwnerListItem>()
const columns = item.columns([
  item.display({ id: 'no', header: 'เลขบิล', cell: ({ row: { original } }) => <span className="wrap-anywhere">{called(original.no) || `${UNKNOWN}เลข`}<Under>{whatOf(original)}</Under></span> }),
  item.display({ id: 'soldAt', header: 'เวลาขาย', cell: ({ row: { original } }) => <>{formatDateTime(original.soldAt)}{cameWords(original) && <Under>{cameWords(original)}</Under>}</> }),
  item.display({ id: 'giver', header: 'คนลด แก้ราคา หรือยืนยันของ', cell: ({ row: { original } }) => (original.topic === 'below_cost' ? '–' : <Giver its={original} />) }),
  item.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original } }) => <span className="wrap-anywhere">{personOf(original.sellerId, original.sellerName)}</span> }),
  item.display({ id: 'amount', header: 'จำนวนเงิน', meta: number, cell: ({ row: { original } }) => <>{original.topic === 'in_date' ? '–' : satang(original.amountSatang)}{original.topic === 'below_cost' && <Under>ต่ำกว่าทุน</Under>}{isNotCompared(original) && <Under>เทียบกับราคาปกติไม่ได้ จึงไม่รู้ว่าลดหรือไม่ เท่าไร</Under>}</> }),
])
