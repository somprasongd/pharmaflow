import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { RightInfo, TraceField, TracePage, TraceRow, TraceSave } from '@/api/api.gen.schemas'
import { getListTraceQueryKey, listTrace, useListRights } from '@/api/org'
import { inTime } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { modes, textIn, themes } from './settings-info'
import { loaded } from './shop-form'
import { NoRight } from './shop-page'
import { roleNames } from './staff-form'

/** What was changed in this shop. Only for who may manage it: the server refuses anybody else. isOpen: somebody looks at it. */
export function Trace({ isOpen }: { isOpen: boolean }) {
  // The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
  const query = { retry: false, networkMode: 'always', enabled: isOpen } as const
  const client = useQueryClient()
  const queryKey = [...getListTraceQueryKey(), 'pages']
  const { data, error, isFetching, isFetchingNextPage, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    ...query,
    queryKey,
    queryFn: ({ pageParam }) => loaded(listTrace(pageParam ? { page: pageParam } : undefined, inTime())),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    refetchOnWindowFocus: false, // it would load every page again
  })
  const { data: rights, refetch: refetchRights } = useListRights({ query })
  const columns = useMemo(() => columnsWith(rights?.status === 200 ? rights.data : []), [rights])
  // A save has no number of its own: the server sends none.
  const saves = useMemo(() => data?.pages.flatMap((page) => page.saves).map((save, at) => ({ ...save, key: `${at}` })), [data])
  if (error?.cause === 'forbidden') return <NoRight />

  function reload() {
    // Only the newest page: it would load all of them again, one after the other.
    client.setQueryData<InfiniteData<TracePage, string>>(queryKey, (all) => all && { pages: all.pages.slice(0, 1), pageParams: all.pageParams.slice(0, 1) })
    void refetch()
    if (rights?.status !== 200) void refetchRights()
  }
  const again = () => (isFetchNextPageError ? void fetchNextPage() : reload())
  const problem = error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={again}>ลองใหม่</Button>}>{isFetchNextPageError ? 'โหลดรายการที่เก่ากว่านี้ไม่ได้' : saves ? 'โหลดรายการล่าสุดไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดร่องรอยไม่ได้'}</Notice>
  return (
    <>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        <li>ยังดูที่นี่ไม่ได้: การแก้ข้อมูลผู้เสียภาษีหรือนิติบุคคลและ VAT · ชื่อ เลขใบประกอบ การเห็นบิล และการปิดหรือเปิดใช้งานของพนักงาน · การออกรหัสและตั้ง PIN · การแก้ที่มีไฟล์แนบ</li>
        <li>ชื่อคนและชื่อเครื่องเป็นชื่อที่ใช้อยู่ตอนนี้ อาจไม่ตรงกับชื่อตอนที่แก้</li>
        <li>“ระบบ” ในกรอบ คือโปรแกรมทำเอง ไม่ใช่คนในสาขานี้กด (ไม่มีกรอบคือชื่อคน) เช่น เจ้าของนำเบราว์เซอร์ที่เคยใช้กับสาขานี้ไปเข้าใช้สาขาอื่น โปรแกรมจึงให้เครื่องของสาขานี้ออกจากการเข้าใช้ เข้าใช้ร้านที่เครื่องนั้นใหม่ได้</li>
      </ul>
      {!saves && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {!isFetchNextPageError && problem}
      {saves && !error && <div><Button variant="outline" size="sm" busy={isFetching} onClick={reload}>โหลดใหม่</Button></div>}
      {saves?.length === 0 && <Empty>ยังไม่มีรายการที่ดูที่นี่ได้</Empty>}
      {saves && saves.length > 0 && <DataTable label="ร่องรอยการใช้งาน" columns={columns} rows={saves} rowKey={({ key }) => key} />}
      {isFetchNextPageError && problem}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => void fetchNextPage()}>ดูเพิ่ม</Button></div>}
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{isFetchingNextPage ? 'กำลังโหลด…' : saves && saves.length > 0 && !hasNextPage && 'ไม่มีรายการเก่ากว่านี้'}</p>
    </>
  )
}

/** On a narrow screen the name of the column stands beside the value, and is not broken in two for a long one. */
const whole = (name: string) => () => <span className="whitespace-nowrap">{name}</span>
const column = columnsOf<TraceSave & { key: string }>()
const columnsWith = (rights: RightInfo[]) => column.columns([
  column.accessor('at', { header: 'เมื่อ', cell: ({ getValue }) => <span className="md:whitespace-nowrap">{formatDateTime(getValue())}</span> }),
  column.display({ id: 'who', header: 'ใคร', cell: ({ row: { original: { who, isSystem, device } } }) => (
    <span className="wrap-anywhere">{isSystem ? <span data-system className="rounded-sm border border-input px-1">ระบบ</span> : who || UNKNOWN}<span className="block text-sm text-muted-foreground">เครื่อง: {device || UNKNOWN}</span></span>
  ) }),
  column.display({ id: 'did', header: whole('ทำอะไร'), cell: ({ row: { original: { did } } }) => did.map(({ sentence, reason }) => (
    <span key={`${sentence} ${reason}`} className="block wrap-anywhere">{sentence}{reason && <span className="block text-sm text-muted-foreground">เหตุผล: {reason}</span>}</span>
  )) }),
  column.display({ id: 'rows', header: whole('รายละเอียด'), cell: ({ row: { original: { rows, moreRows } } }) => (
    <>
      {rows.map((row, at) => <Row key={at} row={row} rights={rights} />)}
      {moreRows > 0 && <span className="block text-muted-foreground">และอีก {moreRows} รายการที่ไม่ได้แสดง</span>}
    </>
  ) }),
])

const changes: Record<string, string> = { insert: 'เพิ่ม', update: 'แก้', delete: 'ลบ', event: '' }

function Row({ row: { change, kind, label, name, fields }, rights }: { row: TraceRow; rights: RightInfo[] }) {
  // The shop and its settings have no name of their own.
  const whose = name || ((kind === 'staff' || kind === 'device') && UNKNOWN)
  // A setting has one value. An answer that the shop got has more, and there is no default for it.
  const isFirst = kind === 'settings' && change === 'insert' && fields.length === 1
  return (
    <div className="not-first:mt-2 wrap-anywhere">
      {`${changes[change] ?? change} ${label}`.trim()}{whose && ` · ${whose}`}
      {isFirst && <span className="block text-sm text-muted-foreground">ตั้งครั้งแรก ก่อนนั้นใช้ค่าเริ่มต้น</span>}
      {fields.length > 0 && <ul className="text-sm">{fields.map((field) => <li key={field.label}><span className="text-muted-foreground">{field.label}:</span> {kind === 'bill' && (change === 'insert' || change === 'event') && field.label === 'เลขภายในของบิล' && field.after ? <a href={`/sale/bills?bill=${field.after}`} className="text-link underline underline-offset-3">{field.after}</a> : valuesOf(field, change, rights)}</li>)}</ul>}
    </div>
  )
}

function valuesOf({ type, isKept, before, after }: TraceField, change: string, rights: RightInfo[]) {
  if (!isKept) return 'เปลี่ยนแล้ว แต่ไม่แสดงค่า'
  const [was, is] = [before, after].map((value) => inWords(type, value, rights))
  // What was added was nothing before, and what is gone is nothing now. Neither was what only happened.
  return change === 'insert' || (change === 'event' && before === null) ? is : change === 'delete' ? was : `${was} → ${is}`
}

/** A code that has no words here stays as it is. */
function inWords(type: string, value: string | null, rights: RightInfo[]) {
  // The last day of a role, as the form for staff says it, the colour mode of a device, and when it was revoked: nothing there means something.
  if (!value) return type === 'day' ? 'ไม่มีกำหนด' : type === 'colorMode' ? 'ยังไม่ได้ตั้ง' : type === 'time' ? 'ยังไม่มี' : UNKNOWN
  switch (type) {
    case 'day': return formatDate(value)
    case 'time': return formatDateTime(value)
    case 'yesNo': return textIn([['true', 'ใช่'], ['false', 'ไม่ใช่']], value)
    case 'role': return textIn(roleNames, value)
    case 'right': return rights.find(({ id }) => id === value)?.name ?? value
    case 'colorMode': return textIn(modes, value)
    case 'setting': return themes.find(({ id }) => id === value)?.name ?? value
    default: return value
  }
}
