import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { WaitingPicture } from '@/api/api.gen.schemas'
import { decideProductPicture, getGetProductQueryKey, getListProductsQueryKey, getListWaitingPicturesQueryKey, listWaitingPictures } from '@/api/catalog'
import { getListPendingQueryKey } from '@/api/report'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { Picture, storedFile } from '@/ui/stored-file'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { inTime, loaded, problemOf, resultOf } from './words'

/** In milliseconds. The second press of a double click comes sooner, and must not decide about the picture that came up meanwhile. */
const doubleClick = 500
/** With fewer pictures left than this the next page is loaded, so nobody waits for it. */
const fewLeft = 5

/** What came of the last press. */
type Came = {
  kind: 'done' | 'warn' | 'unknown' | 'block'
  title: string
  text?: string
  /** Still to be decided, and pressed again: only as long as this one is on the screen. */
  open?: { id: number; name: string; /** It changed, and what is there now has to be looked at. */ isChanged?: boolean }
}
const mayBeOwn = 'ที่คุณกดครั้งก่อนอาจสำเร็จแล้ว หรือมีคนอื่นกดไปก่อน ดูรูปที่ใช้อยู่ได้ที่รายการสินค้า'

const fileOf = (id: number) => ({ ...storedFile('product_picture', id), retry: false, networkMode: 'always' as const, staleTime: Infinity }) // another picture has another number

/** The pictures of products that somebody sent, one at a time and always in the same place: one press for each. */
export function WaitingPictures({ title }: { title: string }) {
  const client = useQueryClient()
  const { data, error, isFetching, isRefetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListWaitingPicturesQueryKey(), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listWaitingPictures(pageParam ? { after: pageParam } : {}, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false, // what somebody looks at would change under the finger
  })
  /** They never wait again, also when the list cannot be loaded. */
  const [over, setOver] = useState<ReadonlySet<number>>(new Set())
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set())
  const [came, setCame] = useState<Came>()
  const [isSending, setIsSending] = useState(false)
  const [hasNoRight, setHasNoRight] = useState(false)
  /** What is on the screen is old: the server said so, and nobody could load it again. */
  const [isOld, setIsOld] = useState(false)
  /** Pressed without an answer: what is over later may be by this person. */
  const [unsure, setUnsure] = useState<ReadonlySet<number>>(new Set())
  const said = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(said)

  const waiting = data && [...new Map(data.pages.flatMap(({ pictures }) => pictures).map((each) => [each.waitingPictureId, each])).values()].filter(({ waitingPictureId }) => !over.has(waitingPictureId))
  const ahead = waiting?.filter(({ waitingPictureId }) => !skipped.has(waitingPictureId))
  const [now, next] = ahead ?? []

  const mustLoad = !!ahead && ahead.length < fewLeft && hasNextPage && !isFetching && !error
  useEffect(() => { if (mustLoad) void fetchNextPage() }, [mustLoad, fetchNextPage])
  const [soon, soonNow] = [next?.waitingPictureId, next?.pictureId]
  useEffect(() => { for (const id of [soon, soonNow]) if (id) void client.prefetchQuery(fileOf(id)) }, [client, soon, soonNow])

  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  /** What waits now. Undefined when that did not work. Asks nothing after the screen was locked. */
  async function look() {
    if (isGone.current) return undefined
    const { data: fresh, isSuccess } = await refetch()
    setIsOld(!isSuccess)
    return isSuccess ? fresh?.pages : undefined
  }

  async function decide({ productId, waitingPictureId, pictureId, version, ...product }: WaitingPicture, isTaken: boolean) {
    const [name, verb] = [productName(product), isTaken ? 'รับ' : 'ปฏิเสธ']
    setIsSending(true)
    setCame(undefined)
    const answer = await decideProductPicture(productId, { isTaken, waitingPictureId, pictureId: pictureId ?? 0, version }, { signal: inTime() }).catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    const open = { id: waitingPictureId, name }
    const isOver = isDone || problem.code === 'waiting_picture_changed'
    if (isOver) {
      setOver((all) => new Set([...all, waitingPictureId]))
      void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
    }
    if (isDone && isTaken) for (const queryKey of [getListProductsQueryKey(), getGetProductQueryKey(productId)]) void client.invalidateQueries({ queryKey })
    if (isDone) {
      setCame({ kind: 'done', title: isTaken ? `รับรูปของ ${name} แล้ว` : `ไม่รับรูปของ ${name} แล้ว` })
      // Others may have come since the list was loaded.
      if (ahead?.length === 1 && !hasNextPage) await look()
    } else if (isUnsure) {
      setUnsure((all) => new Set([...all, waitingPictureId]))
      setCame({ kind: 'unknown', title: `ไม่ทราบว่า${verb}รูปของ ${name} แล้วหรือยัง`, text: 'ติดต่อเซิร์ฟเวอร์ไม่ได้ กดปุ่มเดิมอีกครั้งได้ ไม่มีผลสองครั้ง', open })
    }
    else if (problem.code === 'forbidden') { setHasNoRight(true); void client.invalidateQueries({ queryKey: getListPendingQueryKey() }) }
    else if (isOver) {
      const pages = await look()
      const isReplaced = pages?.some(({ pictures }) => pictures.some((each) => each.productId === productId && each.waitingPictureId !== waitingPictureId))
      const [what, why] = isReplaced ? ['มีรูปใหม่ส่งมาแทนแล้ว', 'รูปใหม่ขึ้นให้ดูตามลำดับ']
        : pages && !pages.at(-1)?.next ? ['เรียบร้อยไปก่อนแล้ว', 'มีคนกดรับหรือไม่รับไปก่อน']
        : ['ไม่ได้รอแล้ว', 'มีคนกดรับหรือไม่รับไปก่อน หรือมีรูปใหม่มาแทนซึ่งขึ้นให้ดูตามลำดับ']
      setCame(unsure.has(waitingPictureId) ? { kind: 'warn', title: `รูปของ ${name} ไม่ได้รอแล้ว`, text: mayBeOwn } : { kind: 'warn', title: `รูปของ ${name} ${what}`, text: `ครั้งนี้ที่กดจึงไม่มีผล ${why}` })
    } else if (problem.code === 'picture_changed' || problem.code === 'changed') {
      await look()
      setCame({ kind: 'warn', title: `ยังไม่ได้${verb}รูปของ ${name} เพราะ${problem.code === 'changed' ? 'มีคนแก้สินค้า' : 'รูปที่ใช้อยู่เปลี่ยน'}ไปก่อน`, open: { ...open, isChanged: true } })
    } else setCame({ kind: 'block', title: `ยังไม่ได้${verb}รูปของ ${name} ${problem.message}`, open })
    setIsSending(false)
  }

  if (hasNoRight || problemOf(error).code === 'forbidden') return (
    <Page title={title}>
      <Empty icon={Lock}><p className="font-semibold">คุณไม่มีสิทธิ์แก้ทะเบียนสินค้าแล้ว จึงกดรับรูปไม่ได้</p><p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p></Empty>
    </Page>
  )
  const saidOf = came && (came.kind === 'done' ? <p className="text-sm wrap-anywhere">{came.title}</p>
    : came.open && came.open.id !== now?.waitingPictureId ? <Notice quiet kind="warn" title={`รูปของ ${came.open.name} ไม่ได้รอแล้ว`}>{unsure.has(came.open.id) ? mayBeOwn : 'ที่คุณกดไม่มีผล มีคนกดรับหรือไม่รับไปก่อน หรือมีรูปใหม่มาแทน'}</Notice>
    : <Notice quiet kind={came.kind} title={came.title}>{!came.open?.isChanged ? came.text : isOld ? 'โหลดค่าตอนนี้ไม่ได้' : 'ที่เห็นคือค่าตอนนี้ ดูใหม่แล้วกดอีกครั้ง'}</Notice>)
  const left = waiting?.length ?? 0
  return (
    <Page title={title}>
      <p className="text-sm text-muted-foreground">{!waiting || (!left && (isSending || error)) ? !error && 'กำลังโหลด…' : `รออยู่ ${left.toLocaleString('en-US')} รูป${hasNextPage ? ' ยังมีอีก' : ''}${skipped.size && left ? ` · ข้ามไว้ ${left - (ahead?.length ?? 0)}` : ''}`}</p>
      {error && (
        <Notice kind={left ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : look()) }}>ลองใหม่</Button>}>
          {waiting && isFetchNextPageError ? 'ยังมีรูปรออีก แต่โหลดต่อไม่ได้' : !left ? 'โหลดรายการไม่ได้ จึงไม่ทราบว่ามีรูปรอหรือไม่' : 'ที่เห็นอาจไม่ใช่ล่าสุด'}
        </Notice>
      )}
      {now ? <Card now={now} isBusy={isSending || isRefetching} isOld={isOld} said={saidOf} place={said} onReload={look}
        onPress={(isTaken) => { keepFocus(); void decide(now, isTaken) }}
        onSkip={() => { keepFocus(); setCame(undefined); setSkipped(new Set([...skipped, now.waitingPictureId])) }} />
        : <div ref={said} role="status" tabIndex={-1} className="rounded-sm empty:absolute">{saidOf}</div>}
      {!now && waiting && !error && !hasNextPage && !isSending && (left
        ? <Empty action={<Button onClick={() => { keepFocus(); setSkipped(new Set()) }}>ดูที่ข้ามไว้</Button>}>ถึงท้ายรายการแล้ว เหลือที่ข้ามไว้ {left.toLocaleString('en-US')} รูป</Empty>
        : <Empty>ไม่มีรูปสินค้าที่รอกดรับ</Empty>)}
    </Page>
  )
}

type CardProps = {
  now: WaitingPicture
  isBusy: boolean
  isOld: boolean
  said: ReactNode
  place: RefObject<HTMLDivElement | null>
  onReload: () => Promise<unknown>
  onPress: (isTaken: boolean) => void
  onSkip: () => void
}

/** The buttons are the same ones for every picture, so they keep their place and the focus. */
function Card({ now, isBusy, isOld, said, place, onReload, onPress, onSkip }: CardProps) {
  const why = useId()
  /** By the number of the picture: whether somebody can see it, or was told that it does not open. */
  const [seen, setSeen] = useState<Readonly<Record<number, boolean | undefined>>>({})
  const onSeen = useCallback((id: number, isShown?: boolean) => setSeen((all) => ({ ...all, [id]: isShown })), [])
  const key = [now.waitingPictureId, now.pictureId, now.version].join()
  /** The one that is there for long enough. */
  const [settled, setSettled] = useState<string>()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(key), doubleClick)
    return () => clearTimeout(timer)
  }, [key])
  const isNew = settled !== key
  const isSeen = seen[now.waitingPictureId]
  // One that does not open is known too: nobody has to wait for it.
  const isNowKnown = !now.pictureId || seen[now.pictureId] !== undefined
  const cannot = isSeen === false ? 'เปิดรูปที่ส่งมาไม่ได้ จึงยังกดรับไม่ได้' : isOld ? 'โหลดค่าตอนนี้ไม่ได้ จึงยังกดไม่ได้' : undefined
  const changes = [now.isProductChanged && 'ชื่อหรือความแรงของสินค้าถูกแก้', now.isPictureChanged && 'รูปที่ใช้อยู่ถูกเปลี่ยน'].filter(Boolean)
  const isWaiting = isBusy || isNew || isOld
  return (
    // No box of its own: the buttons may then stay in place also when the name and what is said need more room than is below the title.
    <section aria-label="รูปที่รอกดรับ" {...useScanGuard()} className="contents">
      <div className="flex min-h-[calc(100dvh-15rem)] flex-col gap-3 rounded-t-lg border border-b-0 border-border bg-card p-4">
        <div>
          <p className="text-sm text-muted-foreground wrap-anywhere">{[now.nameTh, now.genericName].filter(Boolean).join(' · ')}</p>
          <p className="text-sm text-muted-foreground wrap-anywhere">ส่งโดย {now.sentBy ?? UNKNOWN} · {formatDateTime(now.sentAt)}</p>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Compared key={now.waitingPictureId} what="รูปที่ส่งมา" look="h-56" id={now.waitingPictureId} onSeen={onSeen} onReload={onReload} />
          <Compared key={`now ${now.pictureId}`} what="รูปที่ใช้อยู่" look="h-40" id={now.pictureId} onSeen={onSeen} onReload={onReload} />
        </div>
      </div>
      {/*
        * Always at the bottom of the screen: the pictures above take at least the rest of it, and nothing comes below. What is said and a long
        * name grow upwards, so nothing moves the buttons. The name is the last thing above or next to them: whoever can press sees
        * which product it is, on the lowest screen and however far it is scrolled.
        */}
      <div className="sticky bottom-0 -mt-4 -mb-4 flex flex-col gap-2 rounded-b-lg border border-border bg-card p-4 md:-mb-6 md:flex-row-reverse md:items-end md:justify-end md:gap-4">
        <div className="flex min-w-0 flex-col md:flex-1">
          <h2 aria-live="polite" className="order-last text-lg font-semibold wrap-anywhere">{productName(now)}</h2>
          <div ref={place} role="status" tabIndex={-1} className="rounded-sm not-empty:mb-2 empty:absolute">{said}</div>
          <div id={why} className="flex flex-col gap-2 not-empty:mb-2 empty:absolute">
            {changes.length > 0 && <Notice kind="warn" title={`หลังส่งรูปนี้ ${changes.join(' และ')} เทียบก่อนกด`} />}
            {cannot && <Notice kind="block" title={cannot} />}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button aria-describedby={why} busy={isWaiting || !isSeen || !isNowKnown} onClick={() => onPress(true)}>รับรูปนี้</Button>
          <Button variant="outline" aria-describedby={why} busy={isWaiting || isSeen === undefined || !isNowKnown} onClick={() => onPress(false)}>ไม่รับ</Button>
          <Button variant="outline" busy={isBusy || isNew} onClick={onSkip}>ข้ามไปก่อน</Button>
        </div>
      </div>
    </section>
  )
}

type ComparedProps = { what: string; /** Null: there is none. */ id: number | null; onSeen: (id: number, isShown?: boolean) => void; onReload: () => Promise<unknown> }

/** Always takes the same room, whatever comes. */
function Compared({ what, id, look, onSeen, onReload }: ComparedProps & { look: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="font-display text-sm font-semibold">{what}</figcaption>
      <div className={`flex items-center justify-center overflow-hidden rounded-md bg-muted md:h-[min(25rem,38dvh)] ${look}`}>
        {id ? <Stored what={what} id={id} onSeen={onSeen} onReload={onReload} /> : <p>ยังไม่มีรูป</p>}
      </div>
    </figure>
  )
}

function Stored({ what, id, onSeen, onReload }: ComparedProps & { id: number }) {
  const { data, error, isFetching, refetch } = useQuery(fileOf(id))
  const tell = useCallback((isShown: boolean) => onSeen(id, isShown), [id, onSeen])
  useEffect(() => { if (error && !data) tell(false) }, [error, data, tell])
  // Shown again later, it counts only when it is there again.
  useEffect(() => () => onSeen(id), [id, onSeen])
  if (data) return <Picture blob={data} words={what} onShown={tell} height={400} className="size-full object-contain" />
  if (!error) return <p role="status" className="text-muted-foreground">กำลังโหลดรูป…</p>
  return <div className="flex flex-col items-center gap-2 p-3 text-center"><p>เปิดรูปไม่ได้ {error.message}</p><Button variant="outline" size="sm" busy={isFetching} onClick={() => void onReload().then(() => refetch())}>โหลดรูปใหม่</Button></div>
}
