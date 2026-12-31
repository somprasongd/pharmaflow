import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ListShiftsParams, Shift, ShiftPage } from '@/api/api.gen.schemas'
import { getListDevicesQueryKey, listDevices } from '@/api/org'
import { getListShiftsQueryKey, listShifts } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate, formatDateTime, isReady, wrongYear } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { CheckboxField, DateField, SelectField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { Acknowledge } from './acknowledge'
import { ShiftDetails } from './shift-details'
import { atClose, count, countedWith, differenceOf, deviceOf, filtersIn, keptWords, looksOf, openerOf, openNote, personOf, removedWords, returnedWords, searchOf, stateOf, type Filters } from './shift-words'

/**
 * search: the filters and the open shift as they stand in the address. inPlace: going back does not find what is shown now. seesExpected: only so that
 * nothing stays from before a right changed, as what to show is what the server sent. mayManage: only these may ask for the list of devices. mayAcknowledge: who manages the cash.
 */
type ShiftsPageProps = { title: string; search: string; onSearch: (search: string, inPlace?: boolean) => void; seesExpected: boolean; mayManage: boolean; mayAcknowledge: boolean }
type Names = Record<string, string>

/** The shifts of every device of this shop, the newest first (test/scenarios/PAY-03.md, from S100 on). */
export function ShiftsPage({ title, search, onSearch, seesExpected, mayManage, mayAcknowledge }: ShiftsPageProps) {
  /** A day that somebody is still typing. */
  const [days, setDays] = useState<Partial<Pick<Filters, 'from' | 'to'>>>({})
  const [wrong, setWrong] = useState<Record<string, string>>({})
  /** The devices of what was loaded so far: who may not manage the shop gets no list of them. */
  const [seen, setSeen] = useState<Names>({})
  const page = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(page)
  const opener = useRef<Element>(null)
  /** The shift that was opened from the list, which is what the browser goes back to. */
  const opened = useRef<string>(undefined)
  const guard = useScanGuard()
  const rights = `${seesExpected} ${mayManage}`
  /** The rights with which the server refused. With others it is asked again. */
  const [refused, setRefused] = useState<string>()
  const devices = useQuery({ queryKey: [...getListDevicesQueryKey(), 'of shifts'], queryFn: () => loaded(listDevices({ signal: inTime() })), enabled: mayManage, retry: false, networkMode: 'always', refetchOnWindowFocus: false })

  const filters = filtersIn(search)
  const { shift, ...asked } = filters
  const filter = (change: Partial<Filters>) => onSearch(searchOf({ ...filters, ...change }))
  const day = (name: 'from' | 'to', label: string) => (
    <DateField label={label} value={days[name] ?? filters[name]} error={wrongYear(days[name] ?? '') ?? wrong[name]} onChange={(value) => {
      const isWhole = !value || isReady(value)
      setDays({ ...days, [name]: isWhole ? undefined : value })
      if (isWhole) filter({ [name]: value })
    }} />
  )
  if (refused === rights) return <Page title={title}><Empty icon={Lock}><p className="font-semibold">คุณไม่มีสิทธิ์ดูรายการนี้แล้ว</p><p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p></Empty></Page>
  const onNoRight = () => setRefused(rights)
  const open = (id: string) => { [opener.current, opened.current] = [document.activeElement, id]; filter({ shift: id }) }
  function close() {
    const isFromList = opened.current === shift
    opened.current = undefined // a second press must not go back once more
    if (isFromList) history.back()
    else onSearch(searchOf({ ...filters, shift: '' }), true)
  }
  const names: Names = { ...seen, ...Object.fromEntries(((mayManage && devices.data) || []).map(({ id, name, code }) => [id, deviceOf({ deviceName: name, deviceCode: code })])) }
  // A choice from the address stays to be seen while its name is not known: the list is of that one.
  if (asked.deviceId) names[asked.deviceId] ??= `${UNKNOWN}ชื่อ (เลข ${asked.deviceId})`
  return (
    <Page title={title}>
      <div ref={page} tabIndex={-1} {...guard} className="flex flex-col gap-4 rounded-lg">
        <p className="text-md text-muted-foreground">เปิด นับ และปิดรอบทำที่เครื่องขาย ไม่ใช่หน้านี้ กดคำของรอบขายบนแถบสถานะในหน้าขาย</p>
        <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-[repeat(3,minmax(0,16rem))]">
          {day('from', 'ตั้งแต่วันที่')}
          {day('to', 'ถึงวันที่')}
          <SelectField label="เครื่อง" hint={!mayManage ? 'มีเฉพาะเครื่องในรายการที่โหลดแล้ว' : devices.error ? 'โหลดรายชื่อไม่ได้ มีเฉพาะเครื่องในรายการที่โหลดแล้ว' : undefined} options={[['', 'ทุกเครื่อง'], ...Object.entries(names)]} value={asked.deviceId} onChange={(deviceId) => filter({ deviceId })} />
        </div>
        {mayManage && devices.error && <div><Button variant="outline" busy={devices.isFetching} onClick={() => { keepFocus(); void devices.refetch() }}>โหลดรายชื่อเครื่องใหม่</Button></div>}
        <CheckboxField label="เฉพาะที่ยังไม่ปิด" checked={!!asked.closed} onChange={(on) => filter({ closed: on ? 'false' : '' })} />
        <CheckboxField label="เฉพาะที่ตัดยอดแล้วรอนับ" checked={!!asked.waiting} onChange={(on) => filter({ waiting: on ? 'true' : '' })} />
        <ShiftList asked={asked} rights={rights} mayAcknowledge={mayAcknowledge} onSeen={setSeen} onWrong={setWrong} onNoRight={onNoRight} onOpen={open} />
      </div>
      {shift && <ShiftDetails key={shift} id={Number(shift)} rights={rights} mayAcknowledge={mayAcknowledge} onNoRight={onNoRight} onClose={close}
        focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : page.current?.querySelector('input') ?? null)} />}
    </Page>
  )
}

type ShiftListProps = { asked: Omit<Filters, 'shift'>; rights: string; mayAcknowledge: boolean; onSeen: (add: (before: Names) => Names) => void; onWrong: (wrong: Record<string, string>) => void; onNoRight: () => void; onOpen: (id: string) => void }

function ShiftList({ asked: typed, rights, mayAcknowledge, onSeen, onWrong, onNoRight, onOpen }: ShiftListProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [came, setCame] = useState<string>()
  const asked = Object.fromEntries(Object.entries(typed).filter(([, value]) => value))
  // What was asked and the rights are in the key, and nothing is kept: no answer stands under another question, or before who may not see it.
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListShiftsQueryKey(), 'pages', rights, asked],
    // The next page is of the days of the answer before, also after midnight.
    queryFn: ({ pageParam, signal }) => loaded(listShifts({ ...asked, ...pageParam } as ListShiftsParams, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: {} as Pick<ListShiftsParams, 'from' | 'to' | 'page'>,
    getNextPageParam: ({ next, from, to }) => (next === undefined ? undefined : { page: next, from, to }),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { code, fields } = problemOf(error)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  useEffect(() => { onWrong(Object.fromEntries((fields ?? []).map(({ field, message }) => [field, message]))) }, [fields, onWrong])
  useEffect(() => {
    const more = data?.pages.flatMap(({ shifts, kept }) => [...shifts, ...kept]).map((each) => [each.deviceId, deviceOf(each)])
    if (more) onSeen((before) => ({ ...before, ...Object.fromEntries(more) }))
  }, [data, onSeen])
  if (code === 'forbidden') return null

  const [first] = data?.pages ?? []
  const rows = data && [...new Map(data.pages.flatMap(({ shifts }) => shifts).map((each) => [each.id, each])).values()]
  // Without the sums in one page, this person lost the right to see them since the page before.
  const isSeen = !!rows?.length && rows.every(({ cash }) => cash)
  const shown = isSeen ? rows : rows?.map((each) => ({ ...each, cash: undefined }))
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">
        {!rows && !error ? 'กำลังโหลด…' : first && rows && `รอบที่เริ่ม ${formatDate(first.from)} ถึง ${formatDate(first.to)} · โหลดแล้ว ${count(rows.length)} รอบ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}${(typed.closed || typed.waiting) && !typed.from && rows.length ? ' · รอบเก่ากว่าช่วงนี้ให้เลือกวัน' : ''}`}
      </p>
      <p role="status" className="font-semibold empty:absolute">{came}</p>
      {first && <Elsewhere kept={first.kept} acknowledge={mayAcknowledge ? { onCame: setCame, onPress: keepFocus } : undefined} outside={rows?.length && !isSeen ? undefined : first.outside} />}
      {rows?.length === 0 && !error && (
        <Empty>
          <p className="font-semibold">{typed.waiting ? 'ไม่มีรอบที่รอนับ' : typed.closed ? 'ไม่มีรอบที่ยังไม่ปิด' : 'ไม่มีรอบขาย'}{typed.deviceId && 'ของเครื่องที่เลือก'}ในช่วงวันที่ที่กำลังดู</p>
          <p>รอบเก่ากว่าช่วงนี้ให้เลือกวัน · รายการที่เครื่องยังส่งไม่ถึงเซิร์ฟเวอร์ไม่อยู่ในนี้</p>
        </Empty>
      )}
      {!!shown?.length && <DataTable label="รายการรอบขาย" columns={isSeen ? withCash : columns} rows={shown} rowKey={({ id }) => `${id}`} onSelect={onOpen} />}
      {error && <Notice kind={rows ? 'warn' : 'unknown'} title={fields?.[0]?.message ?? error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการรอบขายไม่ได้ จึงไม่ทราบว่ามีรอบหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </>
  )
}

type Acknowledged = Omit<Parameters<typeof Acknowledge>[0], 'id' | 'of'>

/** What came and is in no shift. */
function Elsewhere({ kept, acknowledge, outside }: { kept: ShiftPage['kept']; /** Undefined: this person may not. */ acknowledge?: Acknowledged; outside: ShiftPage['outside'] }) {
  return (
    <>
      {kept.length > 0 && (
        <Notice kind="warn" title="มีรายการที่เครื่องส่งมาแล้วแต่ไม่อยู่ในรอบใด ต้องให้คนดู">
          <ul className="flex list-disc flex-col gap-3 pl-5 wrap-anywhere">{kept.map(({ why, count: n, lastAt, lastId, ...device }) => (
            <li key={`${device.deviceId} ${why}`}>
              {deviceOf(device)}: {keptWords(why)} {count(n)} รายการ ล่าสุดมาถึง {formatDateTime(lastAt)}
              {acknowledge && <Acknowledge id={lastId} of={`${deviceOf(device)}: ${keptWords(why)}`} {...acknowledge} />}
            </li>
          ))}</ul>
          <p className="mt-3">นับจากทุกวัน ไม่ใช่เฉพาะช่วงที่กำลังดู · ดูที่เครื่องนั้นและแจ้งคนที่ดูแลระบบ {acknowledge ? 'แล้วกดรับทราบ รายการที่มาหลังจากนี้ยังขึ้น' : 'แล้วให้คนที่จัดการเงินเข้า–ออกได้กดรับทราบ'}</p>
        </Notice>
      )}
      {!!outside?.billCount && (
        <Notice kind="warn" title={`มีบิลที่ไม่อยู่ในรอบใด ${count(outside.billCount)} ใบในช่วงวันที่ที่กำลังดู`}>
          {outside.unknownCount < outside.billCount && <p>เงินสดรวม {satang(outside.cashSatang)}{outside.unknownCount > 0 && ' ไม่รวมใบที่ไม่ทราบเงินสด'}</p>}
          {outside.unknownCount > 0 && <p>{UNKNOWN}ว่าเป็นเงินสดเท่าไร {count(outside.unknownCount)} ใบ</p>}
          <p>รายการเปิดรอบอาจยังมาไม่ถึง ให้ต่อเน็ตเครื่องนั้นแล้วรอให้ส่งครบ · หรือขายตอนไม่มีรอบเปิดอยู่ หรือนาฬิกาของเครื่องผิด · จึงยังไม่รวมในยอดของรอบใด</p>
        </Notice>
      )}
      {outside?.returns && (
        <Notice kind="warn" title={`มีใบคืนที่ไม่อยู่ในรอบใด ${count(outside.returns.count)} ใบในช่วงวันที่ที่กำลังดู`}>
          <p>คืนให้ลูกค้า {returnedWords(outside.returns)}</p>
          <p>อาจคืนตอนไม่มีรอบเปิดอยู่ หรือไม่ได้คืนที่เครื่องขาย · เงินสดส่วนนี้ยังไม่หักจากรอบใด ถ้าหยิบจากลิ้นชัก เงินที่นับได้จะน้อยกว่าที่ควรมี</p>
        </Notice>
      )}
    </>
  )
}

/** Its own money is not all that was counted, as the next shift had begun. */
const isOwnLater = ({ countedInId, differenceIn }: Shift) => !!countedInId && !differenceIn
const lines = 'flex flex-col items-start gap-1 wrap-anywhere max-md:items-end'
const small = 'text-sm text-muted-foreground'
/** A second value in one cell: a column for each does not fit on the screen of a counter. */
const Under = ({ children }: { children: ReactNode }) => <span className={`block font-sans ${small}`}>{children}</span>
const column = columnsOf<Shift>()
const number = { number: true }
const shown = [
  column.display({ id: 'opened', header: 'เครื่องและเวลาเปิด', cell: ({ row: { original: { openedAt, beganAt, ...device } } }) => <span className="wrap-anywhere">{deviceOf(device)} · {openedAt === null ? `${UNKNOWN}เวลาเปิด รายการแรก ${formatDateTime(beganAt)}` : formatDateTime(openedAt)}</span> }),
  column.display({ id: 'opener', header: 'คนเปิด', cell: ({ row: { original } }) => <span className={`${lines} md:min-w-32`}><span>{openerOf(original)}</span>{openNote(original) && <span className={small}>{openNote(original)}</span>}</span> }),
  column.display({ id: 'state', header: 'สถานะ', cell: ({ row: { original } }) => (
    <span className={`${lines} md:min-w-36`}>
      {original.isClosed ? <><span>{stateOf(original)} {formatDateTime(original.closedAt)}</span><span>{personOf(original.closedById, original.closedByName)}</span></> : <span>{stateOf(original)}</span>}
      {countedWith(original) && <span className={small}>{countedWith(original)}</span>}
      {original.acknowledged && <span className={small}>รับทราบแล้ว</span>}
      {original.cash?.floatSatang === null && <StatusBadge kind="unknown">ยังไม่รู้เงินเริ่มต้น</StatusBadge>}
      {!!original.cash?.unsure.length && <StatusBadge kind="unknown">ยอดยังไม่แน่</StatusBadge>}
      {looksOf(original).length > 0 && <StatusBadge kind="warn">มีเรื่องให้ดู</StatusBadge>}
    </span>
  ) }),
  column.display({ id: 'counted', header: 'นับได้', meta: number, cell: ({ row: { original } }) => <>{isOwnLater(original) ? original.cash && satang(original.cash.countedSatang ?? null) : countedWith(original) ? 'นับรวม' : atClose(original, original.countedSatang)}{isOwnLater(original) && <Under>ทั้งลิ้นชัก {satang(original.countedSatang)}</Under>}{original.isClosed && !countedWith(original) && <Under>นำออก {removedWords(original)}</Under>}</> }),
]
const columns = column.columns(shown)
const withCash = column.columns([...shown,
  column.display({ id: 'expected', header: 'ควรมี', meta: number, cell: ({ row: { original: shift, original: { cash } } }) => cash && <>{satang(cash.expectedSatang)}<Under>เงินสดสุทธิ {satang(cash.netSatang)}</Under>{cash.isFloatFromCount && !openNote(shift) && <Under>เงินเริ่มต้นมาจากการนับ</Under>}</> }),
  column.display({ id: 'difference', header: 'ผลต่าง', meta: number, cell: ({ row: { original } }) => {
    if (!original.cash) return null
    if (countedWith(original)) return 'นับรวม' // which one is in the column of its state, as a number does not go on to another line
    const { kind, words, now } = differenceOf(original, original.cash)
    return kind ? <><StatusBadge kind={kind}>{words}</StatusBadge>{now && <Under>{now}</Under>}</> : words
  } }),
])
