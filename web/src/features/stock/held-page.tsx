import { useInfiniteQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { HeldLot, LotMove } from '@/api/api.gen.schemas'
import { getListHeldLotsQueryKey, getListLotMovesQueryKey, listHeldLots, listLotMoves } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { conditionOf, isOfReturn, toReadFirst, wayOf } from './lot-words'
import { MoveLot, whoReleases, type Way } from './move-lot'

const rule = `${whoReleases} · Lot ที่หมดอายุแล้วไม่มีใครปล่อยได้`
const asked = { retry: false, networkMode: 'always', refetchOnWindowFocus: false } as const
type HeldPageProps = { title: string; staffId: number; /** A pharmacist of this shop. */ mayRelease: boolean; /** Not there: this person opens no bills. */ onBill?: (id: number) => void }

/** What is kept apart in this shop (test/scenarios/STK-05.md, from S20 on). Nothing here guesses which move what is left came with. */
export function HeldPage({ title, staffId, mayRelease, onBill }: HeldPageProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [open, setOpen] = useState<{ lot: HeldLot; way: Way }>()
  const [saved, setSaved] = useState<string>()
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListHeldLotsQueryKey(), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listHeldLots(pageParam ? { page: pageParam } : undefined, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    ...asked,
  })
  const lots = data?.pages.flatMap((page) => page.lots)
  // Something may have come back since this page was loaded.
  const move = (lot: HeldLot, way: Way) => { keepFocus(); setSaved(undefined); setOpen({ lot, way }); if (way === 'release') void refetch() }
  const now = lots?.find(({ id }) => id === open?.lot.id)
  const doubt = isFetching ? 'กำลังดูข้อมูลล่าสุด' : error ? 'ดูข้อมูลล่าสุดไม่ได้' : now ? undefined : 'ไม่พบ Lot นี้ในรายการล่าสุด'
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">ของในสาขานี้ที่แยกไว้ไม่ให้ขาย · กักของเพิ่มจากหน้า Lot และวันหมดอายุ</p>
      {mayRelease ? <p className="text-md">{rule}</p> : <Notice kind="warn" quiet title="คุณปล่อยยากลับไปขายไม่ได้">{rule}</Notice>}
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{lots ? `แสดง ${lots.length} Lot ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}` : !error && 'กำลังโหลด…'}</p>
      {lots?.length === 0 && !error && <Empty>ไม่มีของที่กักหรือรอทำลาย</Empty>}
      {!!lots?.length && (
        <ul className="flex flex-col gap-3">
          {lots.map((lot) => (
            <li key={lot.id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
              <div className="flex flex-col gap-1 wrap-anywhere">
                <h2 className="font-semibold">{productName(lot)}</h2>
                <p className="flex flex-wrap items-center gap-2 text-md">Lot {lot.lotNo ?? UNKNOWN} · หมดอายุ {formatDate(lot.expiresOn)}{lot.isExpired && <StatusBadge kind="block">หมดอายุแล้ว</StatusBadge>}</p>
                <p className="font-semibold tabular-nums">กัก {lot.quarantined.toLocaleString('en-US')} · รอทำลาย {lot.toDestroy.toLocaleString('en-US')} {lot.baseUnit}</p>
              </div>
              <Moves lot={lot} onBill={onBill} />
              <div role="group" aria-label={`ย้าย ${lot.tradeName} Lot ${lot.lotNo ?? UNKNOWN}`} className="flex flex-wrap items-center gap-2">
                {lot.quarantined > 0 && <Button variant="outline" disabledReason={lot.isExpired ? 'ปล่อยไม่ได้ เพราะหมดอายุแล้ว' : undefined} onClick={() => move(lot, 'release')}>ปล่อยกลับไปขาย</Button>}
                {lot.quarantined > 0 && <Button variant="outline" onClick={() => move(lot, 'destroy')}>ย้ายไปรอทำลาย</Button>}
                {lot.toDestroy > 0 && <Button variant="outline" onClick={() => move(lot, 'back')}>ย้ายกลับมากัก</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{lots ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามีของที่กักหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {open && <MoveHeld way={open.way} lot={now ?? open.lot} doubt={doubt} mayRelease={mayRelease} staffId={staffId} onClose={(what) => { setOpen(undefined); setSaved(what) }} />}
    </Page>
  )
}

/** It stays when its lot leaves the list, with what was typed. doubt: why what is known of the lot may not be the latest. */
function MoveHeld({ lot, way, doubt, mayRelease, ...rest }: { lot: HeldLot; way: Way; doubt?: string; mayRelease: boolean; staffId: number; onClose: (said?: string) => void }) {
  const { moves, hasMore } = useMoves(lot, false)
  const notes = way !== 'release' ? [] : [
    ...(doubt ? [`${doubt} จึงยังไม่รู้ว่ามีใบคืนหรือการย้ายเพิ่มหรือไม่`] : []),
    ...toReadFirst(lot, moves, hasMore),
    ...(mayRelease ? [] : [`${whoReleases} ถ้าใช่ เซิร์ฟเวอร์จะไม่ให้ย้าย`]),
  ]
  return <MoveLot {...rest} lot={lot} way={way} available={way === 'back' ? lot.toDestroy : lot.quarantined} notes={notes} />
}

/** The newest came with the lot. The others are asked for when somebody wants them, and then everyone here has them. */
function useMoves(lot: HeldLot, isAll: boolean) {
  const last = lot.moves.at(-1)?.id ?? 0
  const older = useInfiniteQuery({
    queryKey: [...getListLotMovesQueryKey(lot.id), 'before', last],
    queryFn: ({ pageParam, signal }) => loaded(listLotMoves(lot.id, { before: pageParam }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: last,
    getNextPageParam: (page) => page.next,
    enabled: isAll && lot.hasMoreMoves,
    ...asked,
  })
  return { older, moves: [...lot.moves, ...(older.data?.pages.flatMap((page) => page.moves) ?? [])], hasMore: older.data ? older.hasNextPage : lot.hasMoreMoves }
}

function Moves({ lot, onBill }: { lot: HeldLot; onBill?: (id: number) => void }) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [isAll, setIsAll] = useState(false)
  const { older: { data, error, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage, refetch }, moves, hasMore } = useMoves(lot, isAll)
  const more = () => { keepFocus(); if (!isAll) setIsAll(true); else void (data && (hasNextPage || isFetchNextPageError) ? fetchNextPage() : refetch()) }
  return (
    <section aria-label="เหตุและที่มา" className="flex flex-col gap-2 border-t border-border pt-3 text-sm">
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-muted-foreground">แสดงการย้าย {moves.length} ครั้ง {hasMore ? 'ยังมีอีก' : 'ครบแล้ว'}{moves.length > 1 && ' · ไม่ทราบว่าของที่เหลือมาจากครั้งใด'}</p>
      <ol className="flex flex-col gap-2">{moves.map((each) => <Move key={each.id} move={each} unit={lot.baseUnit} onBill={onBill} />)}</ol>
      {error && <Notice kind="warn" title={error.message}>ประวัติที่เห็นอาจไม่ครบ</Notice>}
      {hasMore && <div><Button variant="outline" size="sm" busy={isFetching} onClick={more}>{error ? 'ลองใหม่' : 'ดูครั้งก่อนหน้า'}</Button></div>}
    </section>
  )
}

function Move({ move, unit, onBill }: { move: LotMove; unit: string; onBill?: (id: number) => void }) {
  const { at, byName, qty, reason, customerReturn: back } = move
  return (
    <li className="wrap-anywhere">
      <p><span className="font-semibold">{wayOf(move)} {qty.toLocaleString('en-US')} {unit}</span> · {formatDateTime(at)} · {byName ?? `${UNKNOWN}ว่าใคร หรือโปรแกรมทำ`}</p>
      <p>เหตุ: {reason || UNKNOWN}</p>
      {back && <p>ใบคืน {back.no} ของบิล {back.billNo ?? UNKNOWN} · สภาพที่ลงไว้: <span className="font-semibold">{conditionOf(back.condition)}</span>{back.reason && ` · เหตุผลในใบคืน: ${back.reason}`}</p>}
      {back && onBill && <Button variant="outline" size="sm" className="mt-1" aria-label={`เปิดบิล ${back.billNo ?? UNKNOWN}`} onClick={() => onBill(back.billId)}>เปิดบิล</Button>}
      {!back && isOfReturn(move) && <p>มาจากใบคืน · สภาพที่ลงไว้: {UNKNOWN} เพราะคุณเปิดบิลนั้นไม่ได้</p>}
    </li>
  )
}
