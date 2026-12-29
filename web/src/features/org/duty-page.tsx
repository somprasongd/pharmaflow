import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, useState, type ComponentProps } from 'react'
import type { PharmacistPost, PharmacistPostInput } from '@/api/api.gen.schemas'
import { getListPharmacistPostsQueryKey, listPharmacistPosts } from '@/api/org'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { UNKNOWN } from '@/ui/unknown'
import { DutyDialog, postNames, workingIn, type Duty } from './duty-dialog'

// Who is the pharmacist in charge of this shop, and who stands in (test/scenarios/SYS-04.md, from S12 on).

function usePosts() {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getListPharmacistPostsQueryKey(), 'page'],
    // Null: without the right. That stays so when the next answer gets lost, and nothing from before comes back.
    queryFn: () => loaded(listPharmacistPosts({ signal: inTime() })).catch((why: Error) => { if (problemOf(why).code === 'forbidden') return null; throw why }),
    // The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
    retry: false, networkMode: 'always',
    // Who is in charge changes at midnight, by the clock of the server.
    refetchInterval: 60_000,
  })
  const onReload = async () => { const { isSuccess, data: fresh } = await refetch(); return (isSuccess && fresh) || undefined }
  const failed = error && data !== null && <Notice kind={data ? 'warn' : 'unknown'} title={data ? 'โหลดรายการล่าสุดไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : `${UNKNOWN}ว่าวันนี้ใครเป็นเภสัชกรผู้มีหน้าที่`} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{error.message}</Notice>
  return { data, isLoading: data === undefined && !error, isForbidden: data === null, failed, onReload }
}

/** onRecord: to where it can be saved, when that is not here. onStaff: not there when this person may not open that page. */
function Nobody({ hasPharmacists, onRecord, onStaff }: { hasPharmacists: boolean; onRecord?: () => void; onStaff?: () => void }) {
  const action = hasPharmacists ? onRecord && <Button variant="outline" onClick={onRecord}>ไปบันทึกผู้มีหน้าที่</Button> : onStaff && <Button variant="outline" onClick={onStaff}>ไปหน้าพนักงาน</Button>
  return (
    <Notice kind="warn" title="วันนี้ยังไม่มีเภสัชกรผู้มีหน้าที่ สาขานี้ขายยาอันตรายและยาควบคุมพิเศษไม่ได้" actions={action}>
      {hasPharmacists ? 'บันทึกผู้มีหน้าที่ปฏิบัติการ หรือผู้แทนที่แจ้งแล้ว' : `สาขานี้ยังไม่มีเภสัชกรที่ทำงานอยู่และมีเลขใบประกอบวิชาชีพ ${onStaff ? 'เพิ่ม' : 'ให้เจ้าของเพิ่ม'}ที่หน้าพนักงานก่อน`}
    </Notice>
  )
}

/** For the page of the shop. Only for who may record it. */
export function DutyToday({ onRecord, onStaff }: { onRecord: () => void; onStaff: () => void }) {
  const { data, failed } = usePosts()
  if (!data) return failed
  const working = workingIn(data)
  if (!working.length) return <>{failed}<Nobody hasPharmacists={data.pharmacists.length > 0} onRecord={onRecord} onStaff={onStaff} /></>
  return (
    <>
      {failed}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-md">
        <p className="wrap-anywhere">เภสัชกรผู้มีหน้าที่วันนี้: {[...new Set(working.map(({ staff }) => staff))].join(', ')}</p>
        <Button variant="outline" size="sm" onClick={onRecord}>ดูหรือบันทึกผู้มีหน้าที่</Button>
      </div>
    </>
  )
}

export function DutyPage({ title, onStaff }: { title: string; onStaff?: () => void }) {
  const { data, isLoading, isForbidden, failed, onReload } = usePosts()
  const [asking, setAsking] = useState<Duty & { opener: Element | null }>()
  const [done, setDone] = useState('')
  const said = useRef<HTMLParagraphElement>(null)
  const unsure = useRef<PharmacistPostInput>(undefined)
  const [ask, open] = useMemo(() => {
    const show = (duty: Duty) => { setDone(''); setAsking({ ...duty, opener: document.activeElement }) }
    return [show, [...columns, actions(show)]]
  }, [])
  const rows = data?.posts.map((each): Row => ({ ...each, isUsable: data.pharmacists.some(({ id }) => id === each.post.staffId), endedBy: data.posts.find(({ replacesId }) => replacesId === each.id) })) ?? []
  const [now, later, over, replaced] = (['now', 'later', 'over', 'replaced'] as const).map((state) => rows.filter((each) => each.state === state)) as [Row[], Row[], Row[], Row[]]
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">ของสาขานี้ ใครเป็นผู้มีหน้าที่ปฏิบัติการหรือผู้แทน ช่วงใด และแจ้งเมื่อไร</p>
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm font-semibold wrap-anywhere empty:absolute">{done}</p>
      {isLoading && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {isForbidden && <Notice kind="block" title="ไม่มีสิทธิ์บันทึกเภสัชกรผู้มีหน้าที่แล้ว">ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</Notice>}
      {failed}
      {data && (
        <>
          {!workingIn(data).length && <Nobody hasPharmacists={data.pharmacists.length > 0} {...(onStaff && { onStaff })} />}
          {data.pharmacists.length > 0 && <div className="flex flex-wrap gap-2"><Button onClick={() => ask({ type: 'in_charge' })}>บันทึกผู้มีหน้าที่</Button><Button variant="outline" onClick={() => ask({ type: 'substitute' })}>บันทึกผู้แทน</Button></div>}
          <h2 className="text-lg font-semibold">ตอนนี้</h2>
          <DataTable label="ผู้มีหน้าที่และผู้แทนตอนนี้" columns={open} rows={now} rowKey={rowKey} />
          {later.length > 0 && <><h2 className="text-lg font-semibold">จะเริ่ม</h2><DataTable label="ผู้มีหน้าที่และผู้แทนที่จะเริ่ม" columns={open} rows={later} rowKey={rowKey} /></>}
          <Folded title="ช่วงที่ผ่านมา" label="ผู้มีหน้าที่และผู้แทนช่วงที่ผ่านมา" columns={columns} rows={over} />
          <Folded title="ที่แก้หรือยกเลิกแล้ว" label="รายการที่แก้หรือยกเลิกแล้ว" columns={ended} rows={replaced} />
          {asking && <DutyDialog {...asking} known={data} unsureRef={unsure} onReload={onReload} onCancel={() => setAsking(undefined)} onDone={(what) => { setAsking(undefined); setDone(`${what} · ${asking.isCancel ? 'เครื่องขายยังนับรายการนี้จนกว่าจะดึงข้อมูลครั้งถัดไป' : 'เครื่องขายได้รายการนี้เมื่อดึงข้อมูลครั้งถัดไป'}`) }}
            focusAfter={() => (asking.opener instanceof HTMLElement && asking.opener.isConnected && asking.opener !== document.body ? asking.opener : said.current)} />}
        </>
      )}
    </Page>
  )
}

function Folded({ title, ...table }: { title: string; label: string; columns: ComponentProps<typeof DataTable<Row>>['columns']; rows: Row[] }) {
  return table.rows.length > 0 && (
    <details>
      <summary className="cursor-pointer py-1.5 font-display font-semibold text-link underline underline-offset-3">{title} ({table.rows.length})</summary>
      <div className="pt-2"><DataTable {...table} rowKey={rowKey} /></div>
    </details>
  )
}

type Row = PharmacistPost & { /** Whether who it is may be in one at all now. */ isUsable: boolean; /** What took its place, or cancelled it. */ endedBy: PharmacistPost | undefined }
const rowKey = ({ id }: Row) => `${id}`
const small = 'block text-sm font-normal text-muted-foreground wrap-anywhere'
const column = columnsOf<Row>()
const columns = column.columns([
  column.accessor('staff', { header: 'เภสัชกร', cell: ({ getValue, row: { original: { post, replacesStaff, state, isUsable } } }) => (
    <span className="block wrap-anywhere">
      {getValue()}
      <span className={small}>{postNames[post.type]}{post.type === 'substitute' && ` แทน ${replacesStaff ?? UNKNOWN}`}</span>
      {!isUsable && (state === 'now' || state === 'later') && <span className="mt-1 block"><StatusBadge kind="warn">ใช้ไม่ได้</StatusBadge><span className={small}>ไม่ใช่เภสัชกรของสาขานี้ที่ทำงานอยู่และมีเลขใบประกอบ</span></span>}
    </span>
  ) }),
  column.accessor(({ post }) => formatDate(post.startsOn), { id: 'starts', header: 'วันเริ่ม' }),
  column.accessor(({ post }) => formatDate(post.endsOn), { id: 'ends', header: 'วันสิ้นสุด' }),
  column.accessor(({ post }) => formatDate(post.notifiedOn), { id: 'notified', header: 'วันที่แจ้ง', cell: ({ getValue, row: { original: { post } } }) => <>{getValue()}<span className={small}>เลขอ้าง {post.noticeRef ?? UNKNOWN}</span></> }),
  column.accessor('savedBy', { header: 'บันทึกโดย', cell: ({ getValue, row: { original } }) => <span className="block wrap-anywhere">{getValue()}<span className={small}>{formatDateTime(original.savedAt)}</span></span> }),
])
const ended = [...columns, column.display({ id: 'ended', header: 'เลิกนับเพราะ', cell: ({ row: { original: { endedBy } } }) => endedBy && (
  <span className="block wrap-anywhere">
    {endedBy.state === 'cancelled' ? 'ยกเลิก' : 'แก้'}: {endedBy.reason}
    <span className={small}>{endedBy.savedBy} {formatDateTime(endedBy.savedAt)}</span>
  </span>
) })]
const actions = (ask: (duty: Duty) => void) => column.display({ id: 'actions', header: () => <span className="sr-only">ทำอะไรได้</span>, cell: ({ row: { original: was } }) => {
  const button = (text: string, isCancel: boolean) => <Button variant="outline" size="sm" aria-label={`${text} ${was.staff} ${postNames[was.post.type]} ตั้งแต่ ${formatDate(was.post.startsOn)}`} onClick={() => ask({ type: was.post.type, was, isCancel })}>{text}</Button>
  return <span className="flex justify-end gap-2">{button('แก้', false)}{button('ยกเลิก', true)}</span>
} })
