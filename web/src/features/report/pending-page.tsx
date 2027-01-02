import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from 'react'
import type { PendingWork, Problem } from '@/api/api.gen.schemas'
import { getListPendingQueryKey, listPending } from '@/api/report'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { called } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'

/** A refusal is an error, so what was loaded before stays and is said to be old. */
async function load(signal: AbortSignal): Promise<PendingWork[]> {
  // What the browser says when nothing answers is in English.
  const answer = await listPending({ signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) }).catch(() => undefined)
  if (answer?.status !== 200) throw new Error((answer?.data as Partial<Problem> | undefined)?.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้')
  return answer.data
}

/** What waits for this person. The server is asked again with every other page and when somebody comes back to the window, never by the clock. isOff: it does not know who is here. */
export function usePending(path: string, isOff = false) {
  const pending = useQuery({ queryKey: getListPendingQueryKey(), queryFn: ({ signal }) => load(signal), retry: false, networkMode: 'always', enabled: !isOff })
  const { refetch } = pending
  const askedOn = useRef(path)
  useEffect(() => {
    if (askedOn.current === path) return
    askedOn.current = path
    if (!isOff) void refetch()
  }, [path, isOff, refetch])
  // Of two windows side by side both are seen all the time, and useQuery hears only of one that was hidden.
  useEffect(() => {
    if (isOff) return
    const onFocus = () => { void refetch({ cancelRefetch: false }) }
    addEventListener('focus', onFocus)
    return () => removeEventListener('focus', onFocus)
  }, [isOff, refetch])
  return pending
}

type Link = { href: string; onClick: (event: MouseEvent) => void }
type LinkTo = (address: string) => Link | undefined

/** The server leaves out what this person may not do. linkTo: undefined for what is not a page of the program. here: what waits on this device, and the server knows nothing of. isHere: there is some, or nobody knows. */
export function PendingPage({ title, pending: { data, error, isFetching, refetch }, linkTo, here, isHere = false }: { title: string; pending: UseQueryResult<PendingWork[]>; linkTo: LinkTo; here?: ReactNode; isHere?: boolean }) {
  const place = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(place)
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">กดแล้วไปที่จุดแก้ แก้เสร็จหรือกดรับทราบแล้วรายการหายเอง · หน้าที่เปิดอาจแสดงมากกว่าจำนวนที่นับ เพราะมีรายการอื่นรวมอยู่ด้วย</p>
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{isFetching ? (data ? 'กำลังนับใหม่…' : 'กำลังโหลด…') : data && !error && `${data.length + (isHere ? 1 : 0)} เรื่อง`}</p>
      <div ref={place} tabIndex={-1} className="flex max-w-4xl flex-col gap-4 rounded-lg">
        {error && (
          <Notice kind={data?.length ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onFocus={keepFocus} onClick={() => void refetch()}>ลองใหม่</Button>}>
            {data?.length ? 'นับใหม่ไม่ได้ ที่เห็นอาจไม่ใช่ล่าสุด' : 'จึงไม่ทราบว่ามีงานค้างหรือไม่'}
          </Notice>
        )}
        {here}
        {data?.length === 0 && !error && !isHere && (
          <Empty icon={CircleCheck}>
            <p className="font-semibold">ไม่มีงานค้าง</p>
            <p>นับเฉพาะงานที่คุณมีสิทธิ์ทำ</p>
          </Empty>
        )}
        <Group title="ทำวันนี้" work={data?.filter(({ isUrgent }) => isUrgent)} linkTo={linkTo} onFocus={keepFocus} />
        <Group title="ทำเมื่อว่าง" work={data?.filter(({ isUrgent }) => !isUrgent)} linkTo={linkTo} onFocus={keepFocus} />
      </div>
    </Page>
  )
}

/** onFocus: of a row, which goes when its work is done. */
function Group({ title, work, linkTo, onFocus }: { title: string; work: PendingWork[] | undefined; linkTo: LinkTo; onFocus: () => void }) {
  const id = useId()
  if (!work?.length) return null
  return (
    <section aria-labelledby={id} className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <h2 id={id} className="border-b border-border px-4 py-3 text-lg font-semibold">{title}</h2>
      <ul className="divide-y divide-border">{work.map((one) => <li key={one.kind}><Row work={one} link={linkTo(one.openAt)} onFocus={onFocus} />{!!one.items?.length && <Items work={one} linkTo={linkTo} onFocus={onFocus} />}</li>)}</ul>
    </section>
  )
}

/** Those of a kind that is told one by one. A name in them is what somebody typed. */
function Items({ work: { kind, items = [], count, note }, linkTo, onFocus }: { work: PendingWork; linkTo: LinkTo; onFocus: () => void }) {
  const isMore = count !== null && count > items.length
  return (
    <ul className="flex flex-col pb-2 pl-8">
      {items.map(({ title, detail, since, openAt, badge, isElsewhere }) => {
        // To that part of the bill (bill-prescription.tsx).
        const link = linkTo(kind === 'bill.prescription_incomplete' ? `${openAt}#prescription` : openAt)
        const said = <><span className="font-semibold">{called(title)}</span>{badge && <span className="block"><StatusBadge kind="warn">{called(badge)}</StatusBadge></span>}<span className="block text-sm text-muted-foreground">{called(detail)}{!isElsewhere && ` · ตั้งแต่ ${formatDateTime(since)}`}</span></>
        const its = 'block min-h-control-sm px-4 py-1.5 wrap-anywhere'
        return <li key={openAt}>{link ? <a {...link} onFocus={onFocus} className={`${its} -outline-offset-2 hover:bg-accent`}>{said}</a> : <div className={its}>{said}</div>}</li>
      })}
      {(isMore || note) && <li className="px-4 py-1.5 text-sm text-muted-foreground">{[isMore && `แสดง ${items.length} รายการ${note ? 'แรก' : 'ที่ค้างนานที่สุด'} จากทั้งหมด ${count.toLocaleString('en-US')}`, note].filter(Boolean).join(' · ')}</li>}
    </ul>
  )
}

const row = 'flex min-h-control-lg items-center gap-3 px-4 py-2.5'

function Row({ work: { title, isUrgent, count }, link, onFocus }: { work: PendingWork; link: Link | undefined; onFocus: () => void }) {
  const said = (
    <>
      {isUrgent ? <TriangleAlert className="size-5 shrink-0" /> : <ChevronRight className="size-5 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-semibold">{title}</span>
        {count === null && <span className="block text-sm text-muted-foreground">นับไม่ได้ตอนนี้</span>}
        {!link && <span className="block text-sm text-muted-foreground">เปิดจากที่นี่ไม่ได้ โหลดโปรแกรมใหม่แล้วลองอีกครั้ง</span>}
      </span>
      {count === null
        ? <span className="shrink-0 rounded-sm border border-dashed border-unknown-border bg-unknown-surface px-2 py-0.5 font-display text-sm font-semibold text-unknown-foreground">{UNKNOWN}</span>
        : <span className="shrink-0 rounded-sm bg-secondary px-2 py-0.5 font-display text-sm font-semibold text-secondary-foreground tabular-nums">{count.toLocaleString('en-US')}<span className="sr-only"> รายการ</span></span>}
    </>
  )
  return link ? <a {...link} onFocus={onFocus} className={`${row} -outline-offset-2 hover:bg-accent`}>{said}</a> : <div className={row}>{said}</div>
}
