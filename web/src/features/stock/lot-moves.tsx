import { useInfiniteQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { HeldLot, LotMove } from '@/api/api.gen.schemas'
import { getListLotMovesQueryKey, listLotMoves } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { conditionOf, isOfCorrection, isOfReturn, movedBy, movedWhat } from './lot-words'

/** The newest moves, when they came with the lot. */
type Known = Pick<HeldLot, 'moves' | 'hasMoreMoves'>

/** What did not come with the lot is asked for when somebody wants it, and then everyone here has it. */
export function useMoves(lotId: number, known: Known | undefined, isAll: boolean) {
  const last = known?.moves.at(-1)?.id ?? 0
  const older = useInfiniteQuery({
    queryKey: [...getListLotMovesQueryKey(lotId), 'before', last],
    queryFn: ({ pageParam, signal }) => loaded(listLotMoves(lotId, pageParam ? { before: pageParam } : undefined, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: last,
    getNextPageParam: (page) => page.next,
    enabled: isAll && (known?.hasMoreMoves ?? true),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  return { older, moves: [...(known?.moves ?? []), ...(older.data?.pages.flatMap((page) => page.moves) ?? [])], hasMore: older.data ? older.hasNextPage : known?.hasMoreMoves ?? true }
}

type MovesProps = { lot: Pick<HeldLot, 'id' | 'baseUnit' | 'quarantined' | 'toDestroy'>; /** Not there: all are asked for at once. */ known?: Known; /** Not there: this person opens no bills. */ onBill?: (id: number) => void }

/** Who moved some of a lot, when, how much and why. */
export function Moves({ lot, known, onBill }: MovesProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [isAll, setIsAll] = useState(!known)
  const { older: { data, error, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage, refetch }, moves, hasMore } = useMoves(lot.id, known, isAll)
  const isKnown = !!(known ?? data)
  // When all of it was asked for again and did not come, the page after the last would hide that the newest are not there.
  const more = () => { keepFocus(); if (!isAll) setIsAll(true); else void ((error ? isFetchNextPageError : hasNextPage) ? fetchNextPage() : refetch()) }
  return (
    <section aria-label="เหตุและที่มา" className="flex flex-col gap-2 border-t border-border pt-3 text-sm">
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-muted-foreground empty:absolute">
        {!isKnown ? !error && 'กำลังโหลดประวัติ…' : moves.length === 0 && !error ? 'ไม่มีการย้ายเข้าหรือออกจากที่กักและรอทำลาย' : `แสดงการย้าย ${moves.length} ครั้ง ${hasMore ? 'ยังมีอีก' : error ? 'อาจไม่ครบ' : 'ครบแล้ว'}`}{moves.length > 1 && lot.quarantined + lot.toDestroy > 0 && ' · ไม่ทราบว่าของที่เหลือมาจากครั้งใด'}
      </p>
      <ol className="flex flex-col gap-2 empty:hidden">{moves.map((each) => <Move key={each.id} move={each} unit={lot.baseUnit} onBill={onBill} />)}</ol>
      {error && <Notice kind="warn" title={error.message}>{isKnown ? 'ประวัติที่เห็นอาจไม่ครบ' : 'จึงยังไม่รู้ว่า Lot นี้เคยถูกย้ายหรือไม่'}</Notice>}
      {(error || (isKnown && hasMore)) && <div><Button variant="outline" size="sm" busy={isFetching} onClick={more}>{error ? 'ลองใหม่' : 'ดูครั้งก่อนหน้า'}</Button></div>}
    </section>
  )
}

function Move({ move, unit, onBill }: { move: LotMove; unit: string; onBill?: (id: number) => void }) {
  const { reason, customerReturn: back, origin } = move
  return (
    <li className="wrap-anywhere">
      <p><span className="font-semibold">{movedWhat(move, unit)}</span> · {movedBy(move)}</p>
      <p>เหตุ: {reason || UNKNOWN}</p>
      {back && <p>ใบคืน {back.no} ของบิล {back.billNo ?? UNKNOWN} · สภาพที่ลงไว้: <span className="font-semibold">{conditionOf(back.condition)}</span>{(back.reason || back.isReasonUnknown) && ` · เหตุผลในใบคืน: ${back.reason || UNKNOWN}`}</p>}
      {back && onBill && <Button variant="outline" size="sm" className="mt-1" aria-label={`เปิดบิล ${back.billNo ?? UNKNOWN}`} onClick={() => onBill(back.billId)}>เปิดบิล</Button>}
      {!back && isOfReturn(move) && <p>มาจากใบคืน · สภาพที่ลงไว้: {UNKNOWN} เพราะคุณเปิดบิลนั้นไม่ได้</p>}
      {!origin && isOfCorrection(move) && <p>{UNKNOWN}เหตุเดิมก่อนแก้ใบรับ</p>}
      {origin && (
        <div className="mt-1 flex flex-col gap-1 border-l-2 border-border pl-3">
          <p className="font-semibold">{origin.isSure ? 'เหตุเดิมก่อนแก้ใบรับ' : 'เหตุเดิมก่อนแก้ใบรับ ไม่แน่ว่าเป็นข้อใด ที่อาจใช่:'}</p>
          <ul aria-label="เหตุเดิม" className="flex flex-col gap-2">{origin.causes.map((each) => <Move key={each.id} move={each} unit={unit} onBill={onBill} />)}</ul>
          {origin.hasMore && <p>ยังมีเหตุอื่นที่ไม่ได้แสดง</p>}
        </div>
      )}
    </li>
  )
}
