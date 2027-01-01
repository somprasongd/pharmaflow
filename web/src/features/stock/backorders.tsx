import { useInfiniteQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { Backorder, BackorderWhy } from '@/api/api.gen.schemas'
import { getListBackordersQueryKey, listBackorders } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { ChooseLot } from './backorder-lot'
import { mainText, whyOf, whys } from './backorder-words'
import { EndBackorder, type Ending } from './end-backorder'
import { EndedBackorders } from './ended-backorders'
import { FilledBackorders } from './filled-backorders'

type BackordersProps = {
  why: string | null
  onWhy: (why: string) => void
  staffId: number
  /** Opens another page of the program. */
  onGo: (address: string) => void
  /** May correct what there is in stock, so also open the page of what is kept apart, and say that no receipt will come. */
  mayHold: boolean
  /** Not there: this person opens no bills. */
  onBill?: (id: number) => void
}
const all = 'all'
const closed = 'closed'
const ended = 'ended'

/** What was sold before anybody knew from which lot: what still waits, what has one now, or what nobody waits for any more (test/scenarios/BUY-04.md, from S42, S83 and S102 on). */
export function Backorders(props: BackordersProps) {
  const { staffId, mayHold, onBill, onWhy } = props
  // Anybody can type an address.
  const view = props.why === closed || (props.why === ended && mayHold) ? props.why : ''
  const views = useRef<HTMLDivElement>(null)
  const opener = useRef<Element>(null)
  // Here, and not in a view: who may not see that view any more still learns what came of it.
  const [ending, setEnding] = useState<Ending>()
  const [saved, setSaved] = useState<string>()
  const onEnd = (its: Ending) => { opener.current = document.activeElement; setSaved(undefined); setEnding(its) }
  return (
    <>
      <div ref={views} role="group" aria-label="รายการที่จะดู" className="flex flex-wrap gap-2">
        {[['', 'ยังค้าง'], [closed, 'ปิดแล้ว'], ...(mayHold ? [[ended, 'เลิกค้างแล้ว']] : [])].map(([id, name]) => (
          <Button key={id} variant={id === view ? 'secondary' : 'outline'} aria-pressed={id === view} onClick={() => { setSaved(undefined); onWhy(id!) }}>{name}</Button>
        ))}
      </div>
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      {view === closed ? <FilledBackorders staffId={staffId} mayUndo={mayHold} onBill={onBill} /> : view === ended ? <EndedBackorders onUndo={(undoes) => onEnd({ undoes })} /> : <Waiting {...props} onSaid={setSaved} onEnd={(ends) => onEnd({ ends })} />}
      {ending && <EndBackorder its={ending} staffId={staffId} onClose={(said) => { setEnding(undefined); setSaved(said) }}
        focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : views.current?.querySelector<HTMLElement>('[aria-pressed=true]') ?? null)} />}
    </>
  )
}

type WaitingProps = BackordersProps & { onSaid: (said?: string) => void; onEnd: (backorder: Backorder) => void }

function Waiting({ why: typed, onWhy, staffId, onGo, mayHold, onBill, onSaid, onEnd }: WaitingProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const opener = useRef<Element>(null)
  const [open, setOpen] = useState<Backorder>()
  const [search, setSearch] = useState('')
  const q = usePaused(search)
  // Anybody can type an address.
  const why = typed && Object.hasOwn(whys, typed) ? (typed as BackorderWhy) : undefined
  const asked = { ...(q && { q }), ...(why && { why }) }
  const { data, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListBackordersQueryKey(), 'pages', asked],
    queryFn: ({ pageParam, signal }) => loaded(listBackorders({ ...asked, ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    placeholderData: (before) => before,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  // What was there for other words must not look like what these words find.
  const isOld = isPlaceholderData || search.trim() !== q
  const rows = data?.pages.flatMap(({ backorders }) => backorders)
  const counts = data?.pages.at(-1)?.counts ?? []
  const total = counts.reduce((sum, { count }) => sum + count, 0)
  const choices = (Object.keys(whys) as BackorderWhy[]).flatMap((id): [string, string][] => {
    const count = counts.find((each) => each.why === id)?.count ?? 0
    return count || id === why ? [[id, data ? `${whys[id][0]} (${count.toLocaleString('en-US')})` : whys[id][0]]] : []
  })
  return (
    <>
      <p className="text-md text-muted-foreground">ของที่ขายไปแล้ว แต่ยังไม่รู้ว่ามาจาก Lot ใด · บอก Lot แล้วยอดใน Lot นั้นจะลดลง</p>
      <div className="grid gap-4 md:grid-cols-2">
        <TextField type="search" label="ค้นสินค้า" hint="ใส่ชื่อ หรือบางส่วนของชื่อ" autoComplete="off" maxLength={100} value={search} onChange={setSearch} />
        <SelectField label="เหตุที่ยังค้าง" options={[[all, data ? `ทุกเหตุ (${total.toLocaleString('en-US')})` : 'ทุกเหตุ'], ...choices]} value={why ?? all} onChange={(next) => onWhy(next === all ? '' : next)} />
      </div>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!error && (!rows ? 'กำลังโหลด…' : isOld ? 'กำลังค้น…' : `แสดง ${rows.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`)}</p>
      {rows?.length === 0 && !error && !isOld && <Empty>{q ? `ไม่พบ “${q}” ในรายการที่ค้าง${why ? 'ด้วยเหตุนี้' : ''}` : why ? 'ไม่มีรายการที่ค้างด้วยเหตุนี้' : 'ไม่มีของที่ขายไปแล้วและยังไม่รู้ Lot'}</Empty>}
      {!!rows?.length && (
        <ul aria-busy={isOld} className="flex flex-col gap-3">
          {rows.map((one) => <Row key={one.id} one={one} mayHold={mayHold} onGo={onGo} onBill={onBill} onChoose={() => { keepFocus(); opener.current = document.activeElement; onSaid(); setOpen(one) }} onEnd={mayHold ? () => { keepFocus(); onEnd(one) } : undefined} />)}
        </ul>
      )}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามีของที่ค้างหรือไม่'}</Notice>}
      {hasNextPage && !error && !isOld && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {open && <ChooseLot backorder={open} staffId={staffId} focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} onClose={(what) => { setOpen(undefined); onSaid(what) }} />}
    </>
  )
}

function Row({ one, mayHold, onGo, onBill, onChoose, onEnd }: { one: Backorder; onChoose: () => void; onEnd: (() => void) | undefined } & Pick<BackordersProps, 'mayHold' | 'onGo' | 'onBill'>) {
  const { id, qty, baseUnit, soldAt, boxExpiresOn, bill, main } = one
  const [what, next, ...to] = whyOf(one.why)
  const name = productName(one)
  const its = `${name} ขาย ${formatDateTime(soldAt)}`
  return (
    <li data-id={id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{name}</h2>
        <p className="font-semibold tabular-nums">ค้าง {qty.toLocaleString('en-US')} {baseUnit}</p>
        {main && <p className="text-md">นับเป็น {mainText(main)}</p>}
        <p className="text-md">ขาย {formatDateTime(soldAt)} · วันบนกล่อง {formatDate(boxExpiresOn)}{bill && !onBill && ` · บิล ${bill.billNo ?? UNKNOWN}`}</p>
      </div>
      <div><p className="font-semibold">{what}</p><p className="text-md text-muted-foreground">{next}</p></div>
      <div role="group" aria-label={its} className="flex flex-wrap gap-2 empty:hidden">
        {to.includes('choose') && <Button variant="secondary" aria-label={`เลือก Lot ${its}`} onClick={onChoose}>เลือก Lot</Button>}
        {to.includes('receive') && <Button variant="outline" onClick={() => onGo('/stock/receive')}>ไปหน้ารับเข้า</Button>}
        {to.includes('held') && mayHold && <Button variant="outline" onClick={() => onGo('/stock/held')}>ไปหน้าของที่กัก</Button>}
        {to.includes('no day') && <Button variant="outline" onClick={() => onGo('/stock/lots?group=unknown')}>ไปหน้า Lot ที่ไม่ทราบวันหมดอายุ</Button>}
        {bill && onBill && <Button variant="outline" onClick={() => onBill(bill.billId)}>เปิดบิล {bill.billNo ?? `ที่${UNKNOWN}เลข`}</Button>}
        {onEnd && <Button variant="ghost" aria-label={`เลิกค้าง ${its}`} onClick={onEnd}>เลิกค้าง</Button>}
      </div>
    </li>
  )
}
