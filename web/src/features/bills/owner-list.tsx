import { useInfiniteQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { BackorderEnd, ListForOwnerParams, LotChoice, OwnerListAsked, OwnerListItem, OwnerListPerson, OwnerListShift, SalesScope } from '@/api/api.gen.schemas'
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
import { called, count, satang } from '@/ui/said'
import { unfitText } from '@/ui/unfit-words'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { BillDetails } from './bill-details'
import { ofScope, paperRights, type PaperRights } from './bill-words'
import { cameWords, claimOf, filtersIn, giverOf, isNotCompared, personOf, searchOf, topics, weekTo, whatOf, type Filters } from './owner-words'
import { useReturns } from './use-returns'

/** search: the filters and the open bill as they stand in the address. inPlace: going back does not find what is shown now. rights: all of this person, so that nothing stays from before they changed. onShift: only for who may open the page of the shifts. */
type OwnerListProps = { title: string; search: string; onSearch: (search: string, inPlace?: boolean) => void; rights: string; me?: PaperRights['me']; /** Whose bills this person sees. Undefined: the server did not say. */ scope?: SalesScope | undefined; onQueue: () => void; onBackorders?: (() => void) | undefined; onShift: ((id: string) => void) | undefined }
/** Who can be chosen. Everybody who gave or confirmed something is in every answer, and a seller of what another name stands on only with that row. */
type Names = Record<'staffId' | 'overriderId' | 'confirmerId' | 'adderId' | 'sellerId', Record<string, string>>
const nobody: Names = { staffId: {}, overriderId: {}, confirmerId: {}, adderId: {}, sellerId: {} }

/** What the owner may look at afterwards. Nobody has to close any of it (docs/adr/0040-block-warn-or-review-later.md). */
export function OwnerList({ title, search, onSearch, rights, scope, me, onQueue, onBackorders, onShift }: OwnerListProps) {
  /** A day that somebody is still typing. */
  const [days, setDays] = useState<Partial<Pick<Filters, 'from' | 'to'>>>({})
  const [wrong, setWrong] = useState<Record<string, string>>({})
  const [seen, setSeen] = useState(nobody)
  const [seenWith, setSeenWith] = useState(rights)
  if (seenWith !== rights) { setSeenWith(rights); setSeen(nobody) } // a name may be known only from what was sold below its cost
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
          <p>ของที่คนขายยืนยันว่ากล่องในมือยังไม่หมดอายุก็อยู่ในนี้ ตอนขายในระบบมีของไม่พอ และมีล็อตหมดอายุ ถูกกัก หรือข้อมูลผิด โปรแกรมไม่รู้วันบนกล่องจริง</p>
          <p>สินค้าที่เพิ่มระหว่างขายก็อยู่ในนี้ ขึ้นครั้งเดียวในบิลแรกที่มาถึงเซิร์ฟเวอร์ ชื่อและราคาที่ตั้งเป็นตามที่คนขายพิมพ์</p>
          <p>ไว้ดูย้อนหลัง บิลเหล่านี้ขายไปแล้วและไม่ได้ถูกกั้น ไม่ต้องปิดทีละข้อ</p>
          <p>ยกเว้นเรื่อง "ขายต่อทั้งที่ถูกกั้น" ซึ่งโปรแกรมกั้นไว้เพราะเรื่องยา แล้วมีคนใส่ PIN ยืนยันให้ขายต่อ หน้านี้ไม่บอกว่ากั้นเพราะอะไรหรือยาตัวใด เพราะเป็นข้อมูลสุขภาพของลูกค้า · คนที่มีสิทธิ์ดูข้อมูลสุขภาพเปิดดูเหตุผลได้ในบิลนั้น ถ้ามีบันทึกไว้ นอกนั้นให้ถามคนที่ยืนยัน · ยาที่ถูกกั้นอาจถูกเอาออกก่อนรับเงินแล้วก็ได้</p>
          <p>ช่วงวันที่นับบิลที่ขายหรือมาถึงเซิร์ฟเวอร์ในวันนั้น บิลที่มาถึงล่าสุดอยู่บนสุด</p>
        </div>
        <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-3">
          {day('from', 'ตั้งแต่วันที่', 'ไม่เลือก: ดู 7 วัน')}
          {day('to', 'ถึงวันที่', 'ไม่เลือก: ถึงวันนี้')}
          <SelectField label="เรื่อง" value={asked.topic} onChange={(topic) => filter({ topic, staffId: '' })}
            options={[['', 'ทุกเรื่อง'], ...Object.entries(topics).flatMap(([id, name]): [string, string][] => (name && (seesCosts || id !== 'below_cost') ? [[id, name]] : []))]} />
          {asked.topic === 'in_date' ? who('staffId', 'คนยืนยันของ', undefined, 'confirmerId') : asked.topic === 'override' ? who('staffId', 'คนยืนยันให้ขายต่อ', undefined, 'overriderId') : asked.topic === 'new_product' ? who('staffId', 'คนเพิ่มสินค้า', undefined, 'adderId') : asked.topic !== 'below_cost' && who('staffId', 'คนลดหรือแก้ราคา')}
          {who('sellerId', 'คนขาย', hasSellers ? undefined : 'รายชื่ออาจไม่ครบ มีเฉพาะคนในรายการที่โหลดแล้ว')}
        </div>
        <Items asked={asked} rights={rights} scope={scope} onSeen={setSeen} onWhole={setHasSellers} onWrong={setWrong} onNoRight={onNoRight} onOpen={open} onShift={onShift} />
      </div>
      {bill && <BillDetails key={bill} id={Number(bill)} rights={rights} seesHealth={rights.split(' ').includes('view-health')} paper={paperRights((right) => rights.split(' ').includes(right), me)} onQueue={onQueue} onBackorders={onBackorders} onNoRight={onNoRight} onClose={close} giver={undefined} returns={returns}
        focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : page.current?.querySelector('input') ?? null)} />}
    </Page>
  )
}

type ItemsProps = { asked: Omit<Filters, 'bill'>; rights: string; scope: SalesScope | undefined; onSeen: (add: (before: Names) => Names) => void; onWhole: (isWhole: boolean) => void; onWrong: (wrong: Record<string, string>) => void; onNoRight: () => void; onOpen: (id: string) => void; onShift: OwnerListProps['onShift'] }
/** has: what there is then. */
const onlyOf = (scope: SalesScope | undefined, has: string) => ofScope(scope, ` · คุณเห็นเฉพาะบิลของตัวเอง ${has}`, ` · ถ้าร้านตั้งให้คุณเห็นเฉพาะบิลของตัวเอง ${has}`)
/** Of the sums. */
const ofAll = (scope: SalesScope | undefined) => `ของช่วงวันที่ที่กำลังดู ไม่เปลี่ยนตามคนที่กรองหรือเรื่องที่เลือก${onlyOf(scope, 'ยอดนี้มีเฉพาะบิลที่คุณขาย')}`
/** Of what people did after the sale. */
const ofDoers = (scope: SalesScope | undefined, its: { count: number; latest: unknown[] } | undefined, which = 'ล่าสุด') => `ของช่วงวันที่ที่กำลังดู ไม่เปลี่ยนตามคนที่กรองหรือเรื่องที่เลือก${onlyOf(scope, 'มีเฉพาะที่คุณทำเอง')}${its && its.count > its.latest.length ? ` · แสดง ${count(its.latest.length)} ครั้ง${which}จาก ${count(its.count)} ครั้ง เลือกช่วงวันให้สั้นลงเพื่อดูครั้งอื่น` : ''}`
/** One bill can have several, and two people may have gone past what stopped it. */
const keyOf = ({ billId, topic, line, staffId }: OwnerListItem) => `${billId} ${topic} ${line} ${staffId}`
const whose = ({ staffId, isUnproven }: OwnerListPerson) => `${staffId} ${isUnproven}`

function Items({ asked: typed, rights, scope, onSeen, onWhole, onWrong, onNoRight, onOpen, onShift }: ItemsProps) {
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
  // Who gave something without a claim sold it too. Only a row tells who sold the rest, and not all rows are here. What was below its cost names the seller, or nobody does, and who went past what stopped a bill need not have sold it.
  const hasAll = !!last && (last.people.every(({ topic, staffId, isUnproven }) => topic === 'below_cost' || (topic !== 'override' && staffId !== null && !isUnproven)) || (!hasNextPage && !typed.topic && !typed.sellerId))
  useEffect(() => { onWhole(hasAll) }, [hasAll, onWhole])
  useEffect(() => {
    if (!data) return
    const [items, people] = [data.pages.flatMap((each) => each.items), data.pages.flatMap((each) => each.people)]
    const named = (all: [id: number | null, name: string | null][]) => Object.fromEntries(all.flatMap(([id, name]) => (id === null ? [] : [[id, personOf(id, name)]])))
    const sellers = named([...people.filter(({ topic, isUnproven }) => topic !== 'override' && !isUnproven).map(({ staffId, staffName }) => [staffId, staffName] as [number | null, string | null]), ...items.map(({ sellerId, sellerName }) => [sellerId, sellerName] as [number | null, string | null])])
    const of = (its: OwnerListPerson['topic']) => named(people.filter(({ topic }) => topic === its).map(({ staffId, staffName }) => [staffId, staffName]))
    onSeen((before) => ({ staffId: { ...before.staffId, ...of('discount') }, overriderId: { ...before.overriderId, ...of('override') }, confirmerId: { ...before.confirmerId, ...of('in_date') }, adderId: { ...before.adderId, ...of('new_product') }, sellerId: { ...before.sellerId, ...sellers } }))
  }, [data, onSeen])
  if (code === 'forbidden') return null

  const its = (one: OwnerListPerson['topic']) => last?.people.filter(({ topic }) => topic === one) ?? []
  const { asked: perSeller = [], shifts, backorderEnds: ends, lotChoices: chosen } = data?.pages[0] ?? {}
  const rows = data && [...new Map(data.pages.flatMap(({ items }) => items).map((each) => [keyOf(each), each])).values()]
  return (
    <>
      <Sums title="ยอดรวมต่อคน" note={ofAll(scope)} columns={sums} rows={its('discount')} rowKey={whose} />
      <Sums title="ยืนยันให้ขายต่อทั้งที่ถูกกั้นต่อคน" note={ofAll(scope)} columns={confirmSums} rows={its('override')} rowKey={whose} />
      <Sums title="ยืนยันว่าของยังไม่หมดอายุต่อคน" note={ofAll(scope)} columns={confirmSums} rows={its('in_date')} rowKey={whose} />
      <Sums title="เพิ่มสินค้าจากหน้าขายต่อคน" note={ofAll(scope)} columns={addedSums} rows={its('new_product')} rowKey={whose} />
      <Sums title="ขายต่ำกว่าทุนต่อคนขาย" note={`ยอดหลังส่วนลดน้อยกว่าทุนของล็อตที่ตัด แยกจากยอดที่ลด ไม่บวกกัน · ${ofAll(scope)}`} columns={belowSums} rows={its('below_cost')} rowKey={whose} />
      <Sums title="การถามประวัติต่อคนขาย" note={`นับบิลที่มียาหรือสมุนไพรตามทะเบียนสินค้าตอนนี้ และตามที่บันทึกตอนขายว่าถามหรือไม่ · "ไม่ทราบ" คือบิลไม่ได้บอก เช่นบิลเก่า หรือมีสินค้าที่เซิร์ฟเวอร์ไม่รู้จัก ไม่ได้แปลว่าถามแล้ว · ${ofAll(scope)}`} columns={asking} rows={perSeller} rowKey={({ sellerId }) => `${sellerId}`} />
      <Sums title="รอบที่โปรแกรมเปิดให้" columns={opened} rows={shifts?.latest ?? []} rowKey={({ id }) => `${id}`} onSelect={onShift}
        note={`ไม่มีใครเปิดรอบก่อนรับเงินบิลแรก จึงไม่ทราบเงินเริ่มต้นจนกว่าจะมีคนนับ · ของช่วงวันที่ที่กำลังดู ไม่เปลี่ยนตามคนที่กรองหรือเรื่องที่เลือก${onlyOf(scope, 'มีเฉพาะรอบที่เปิดในชื่อคุณ')}${shifts && shifts.count > shifts.latest.length ? ` · แสดง ${count(shifts.latest.length)} รอบล่าสุดจาก ${count(shifts.count)} รอบ เลือกช่วงวันให้สั้นลงเพื่อดูรอบอื่น` : ''}`} />
      <Sums title="เลิกค้างรับเข้า" columns={endings} rows={ends?.latest ?? []} rowKey={({ id }) => `${id}`}
        note={`ของที่ขายไปก่อนรับเข้า แล้วมีคนบอกว่าจะไม่มีใบรับมา หรือย้อนที่บอกไว้ · สต็อกไม่ขยับ ทุนของส่วนที่เลิกเป็น "ไม่ทราบ" · ${ofDoers(scope, ends)}`} />
      <Sums title="เลือก Lot ให้ของค้างทั้งที่มีคำเตือน" columns={choices} rows={chosen?.latest ?? []} rowKey={({ id }) => `${id}`}
        note={`ของที่ขายไปก่อนรับเข้า แล้วมีคนบอกว่ามาจาก Lot ที่โปรแกรมไม่เลือกให้เอง โดยรับทราบคำเตือนแล้ว · นับวันที่เลือก ไม่ใช่วันที่ขาย · เลข Lot เป็นเลขตอนนี้ · ครั้งที่เตือนเรื่องอื่นนอกจากรับเข้าหลังวันที่ขายขึ้นก่อน · ${ofDoers(scope, chosen, '')}`} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {!rows && !error ? 'กำลังโหลด…' : last && rows && `${typed.from || typed.to ? '' : '7 วันล่าสุด · '}${formatDate(last.from)} ถึง ${formatDate(last.to)} · โหลดแล้ว ${count(rows.length)} ข้อ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}
      </p>
      {rows?.length === 0 && !error && (
        <Empty>
          <p className="font-semibold">ไม่มีรายการ{typed.topic && `เรื่อง${topics[typed.topic]}`}{typed.staffId || typed.sellerId ? 'ของคนที่เลือก' : ''}ในช่วงวันที่ที่กำลังดู</p>
          {typed.topic && <p>ดูเรื่องอื่นได้ที่ช่อง "เรื่อง"</p>}
          <p>รายการเก่ากว่าช่วงนี้ให้เลือกวัน · ส่วนลดที่ไม่เกินเพดานหรือมีคนยืนยันแล้ว และบิลที่เครื่องยังส่งไม่ถึงเซิร์ฟเวอร์ ไม่อยู่ในนี้</p>
          {scope !== 'all' && <p>{ofScope(scope, 'คุณเห็นเฉพาะบิลที่ตัวเองขาย', 'คนที่ร้านตั้งให้เห็นเฉพาะบิลของตัวเอง เห็นเฉพาะบิลที่ตัวเองขาย')}</p>}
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

/** Above the list. Without rows there is nothing to say. */
function Sums<Row extends object>({ title, note, ...table }: { title: string; note: string } & Omit<ComponentProps<typeof DataTable<Row>>, 'label'>) {
  if (!table.rows.length) return null
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{note}</p>
      <DataTable label={title} {...table} />
    </section>
  )
}

/** A second line in one cell. */
const Under = ({ children }: { children: ReactNode }) => <span className="block font-sans text-sm font-normal whitespace-normal text-muted-foreground">{children}</span>
const Giver = ({ its }: { its: Pick<OwnerListPerson, 'topic' | 'staffId' | 'staffName' | 'isUnproven'> }) => <span className="wrap-anywhere">{giverOf(its)}{its.isUnproven && <Under>{claimOf(its)}</Under>}</span>
const number = { number: true }

const sum = columnsOf<OwnerListPerson>()
const sums = sum.columns([
  sum.display({ id: 'who', header: 'คนลดหรือแก้ราคา', cell: ({ row: { original } }) => <Giver its={original} /> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
  sum.display({ id: 'amount', header: 'ยอดที่ลด', meta: number, cell: ({ row: { original: { amountSatang, isAmountPartial } } }) => <>{satang(amountSatang)}{isAmountPartial && <Under>มีข้อที่ไม่ทราบว่าลดหรือไม่ หรือลดเท่าไร{amountSatang !== null && ' ยอดจริงอาจมากกว่านี้'}</Under>}</> }),
])

const confirmSums = sum.columns([
  sum.display({ id: 'who', header: 'คนยืนยัน', cell: ({ row: { original } }) => <Giver its={original} /> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
])

const addedSums = sum.columns([
  sum.display({ id: 'who', header: 'คนเพิ่มสินค้า', cell: ({ row: { original } }) => <Giver its={original} /> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
])

const belowSums = sum.columns([
  sum.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original } }) => <span className="wrap-anywhere">{giverOf(original)}</span> }),
  sum.accessor('billCount', { header: 'จำนวนบิล', meta: number, cell: ({ getValue }) => count(getValue()) }),
  sum.display({ id: 'amount', header: 'ต่ำกว่าทุน', meta: number, cell: ({ row: { original: { amountSatang, isAmountPartial } } }) => <>{satang(amountSatang)}{isAmountPartial && <Under>มีข้อที่ไม่ทราบจำนวนเงิน</Under>}</> }),
])

const seller = columnsOf<OwnerListAsked>()
const asking = seller.columns([
  seller.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original: { sellerId, sellerName } } }) => <span className="wrap-anywhere">{giverOf({ staffId: sellerId, staffName: sellerName })}</span> }),
  seller.accessor('billCount', { header: 'บิลที่มียาทั้งหมด', meta: number, cell: ({ getValue }) => count(getValue()) }),
  seller.accessor('noneCount', { header: 'ไม่ได้ถาม', meta: number, cell: ({ getValue }) => count(getValue()) }),
  seller.accessor('someCount', { header: 'ถามบางเรื่อง', meta: number, cell: ({ getValue }) => count(getValue()) }),
  seller.accessor('unknownCount', { header: 'ไม่ทราบ', meta: number, cell: ({ getValue }) => count(getValue()) }),
])

const shift = columnsOf<OwnerListShift>()
const opened = shift.columns([
  shift.display({ id: 'at', header: 'เครื่องและเวลาที่เปิด', cell: ({ row: { original: { deviceName, openedAt, receivedAt } } }) => <span className="wrap-anywhere">{deviceName}<Under>{formatDateTime(openedAt)}</Under>{cameWords({ soldAt: openedAt, receivedAt }) && <Under>{cameWords({ soldAt: openedAt, receivedAt })}</Under>}</span> }),
  shift.display({ id: 'who', header: 'เปิดในชื่อ', cell: ({ row: { original } }) => <span className="wrap-anywhere">{giverOf(original)}</span> }),
  shift.display({ id: 'counted', header: 'เงินเริ่มต้น', cell: ({ row: { original: { isCounted } } }) => (isCounted ? 'มีคนนับหลังเปิดแล้ว' : 'ยังไม่ได้รับว่ามีการนับ') }),
])

const end = columnsOf<BackorderEnd>()
const endings = end.columns([
  end.display({ id: 'what', header: 'สินค้า', cell: ({ row: { original } }) => <span className="wrap-anywhere">{productName(original)}<Under>ขาย {formatDateTime(original.soldAt)}</Under></span> }),
  end.display({ id: 'qty', header: 'เลิกหรือย้อน', cell: ({ row: { original: { undoes, qty, baseUnit } } }) => `${undoes === undefined ? 'เลิกค้าง' : 'ย้อนการเลิก'} ${count(qty)} ${baseUnit}` }),
  end.display({ id: 'who', header: 'ใคร เมื่อไร', cell: ({ row: { original } }) => <span className="wrap-anywhere">{giverOf(original)}<Under>{formatDateTime(original.at)}</Under></span> }),
  end.accessor('reason', { header: 'เหตุผล', cell: ({ getValue }) => <span className="wrap-anywhere whitespace-normal">{getValue()}</span> }),
])

const choice = columnsOf<LotChoice>()
const choices = choice.columns([
  choice.display({ id: 'what', header: 'สินค้าและ Lot', cell: ({ row: { original } }) => <span className="wrap-anywhere">{productName(original)}<Under>Lot {original.lotNo ?? UNKNOWN}</Under><Under>ขาย {formatDateTime(original.soldAt)}</Under></span> }),
  choice.display({ id: 'qty', header: 'จำนวน', cell: ({ row: { original: { qty, undoneQty, baseUnit } } }) => <>{count(qty)} {baseUnit}{undoneQty > 0 && <Under>ถอนแล้ว{undoneQty < qty && ` ${count(undoneQty)} ${baseUnit}`}</Under>}</> }),
  choice.display({ id: 'who', header: 'ใครเลือก เมื่อไร', cell: ({ row: { original } }) => <span className="wrap-anywhere">{giverOf(original)}<Under>{formatDateTime(original.at)}</Under></span> }),
  choice.display({ id: 'why', header: 'โปรแกรมเตือนว่า', cell: ({ row: { original } }) => <ul className="list-disc pl-5 text-left wrap-anywhere whitespace-normal">{original.unfit.map((why) => <li key={why}>{unfitText(why, original, original)}</li>)}</ul> }),
])

const item = columnsOf<OwnerListItem>()
const columns = item.columns([
  item.display({ id: 'no', header: 'เลขบิล', cell: ({ row: { original } }) => <span className="wrap-anywhere">{called(original.no) || `${UNKNOWN}เลข`}<Under>{whatOf(original)}</Under></span> }),
  item.display({ id: 'soldAt', header: 'เวลาขาย', cell: ({ row: { original } }) => <>{formatDateTime(original.soldAt)}{cameWords(original) && <Under>{cameWords(original)}</Under>}</> }),
  item.display({ id: 'giver', header: 'คนลด แก้ราคา ยืนยัน หรือเพิ่มสินค้า', cell: ({ row: { original } }) => (original.topic === 'below_cost' ? '–' : <Giver its={original} />) }),
  item.display({ id: 'seller', header: 'คนขาย', cell: ({ row: { original } }) => <span className="wrap-anywhere">{personOf(original.sellerId, original.sellerName)}</span> }),
  item.display({ id: 'amount', header: 'จำนวนเงิน', meta: number, cell: ({ row: { original } }) => <>{original.topic === 'in_date' || original.topic === 'override' ? '–' : satang(original.amountSatang)}{original.topic === 'below_cost' && <Under>ต่ำกว่าทุน</Under>}{original.topic === 'new_product' && <Under>ราคาต่อหน่วยที่ตั้ง</Under>}{isNotCompared(original) && <Under>เทียบกับราคาปกติไม่ได้ จึงไม่รู้ว่าลดหรือไม่ เท่าไร</Under>}</> }),
])
