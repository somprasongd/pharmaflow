import { useInfiniteQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { BackorderConflict, BackorderFill, BackorderFillUndone, BackorderUndoRequest, UndoHeldWhy } from '@/api/api.gen.schemas'
import { getListBackorderFillsQueryKey, listBackorderFills, undoBackorderFill } from '@/api/stock'
import { newKey } from '@/local/new-key'
import { inTime, loaded, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { showNew } from './backorder-lot'
import { mainText } from './backorder-words'

type FilledProps = { staffId: number; /** May put goods back into their lots. */ mayUndo: boolean; /** Not there: this person opens no bills. */ onBill: ((id: number) => void) | undefined }

const n = (count: number, { baseUnit }: BackorderFill) => `${count.toLocaleString('en-US')} ${baseUnit}`
const lotOf = ({ lotNo }: BackorderFill) => `Lot ${lotNo ?? UNKNOWN}`

/** What was sold before it was known from which lot, and has one now: the last first. */
export function FilledBackorders({ staffId, mayUndo, onBill }: FilledProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [open, setOpen] = useState<BackorderFill>()
  const [saved, setSaved] = useState<string>()
  const [search, setSearch] = useState('')
  const q = usePaused(search)
  const { data, error, isFetching, isPlaceholderData, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListBackorderFillsQueryKey(), 'pages', q],
    queryFn: ({ pageParam, signal }) => loaded(listBackorderFills({ ...(q && { q }), ...(pageParam && { before: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    placeholderData: (before) => before,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  const isOld = isPlaceholderData || search.trim() !== q
  const rows = data?.pages.flatMap(({ fills }) => fills)
  return (
    <>
      <p className="text-md text-muted-foreground">ของที่ขายไปก่อน และรู้ Lot แล้ว · ถ้าผิด Lot {mayUndo ? 'ถอนได้' : 'คนที่ปรับสต็อกได้ถอนให้ได้'} ของกลับเข้า Lot เดิมและรายการกลับไปค้าง</p>
      <TextField type="search" label="ค้นสินค้า" hint="ใส่ชื่อ หรือบางส่วนของชื่อ" autoComplete="off" maxLength={100} value={search} onChange={setSearch} />
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!error && (!rows ? 'กำลังโหลด…' : isOld ? 'กำลังค้น…' : `แสดง ${rows.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`)}</p>
      {rows?.length === 0 && !error && !isOld && <Empty>{q ? `ไม่พบ “${q}” ในรายการที่ปิดแล้ว` : 'ยังไม่มีรายการที่ปิดแล้ว'}</Empty>}
      {!!rows?.length && (
        <ul aria-busy={isOld} className="flex flex-col gap-3">
          {rows.map((one) => <Row key={one.id} one={one} onBill={onBill} onUndo={mayUndo && one.canUndo > 0 ? () => { keepFocus(); setSaved(undefined); setOpen(one) } : undefined} />)}
        </ul>
      )}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามีรายการที่ปิดแล้วหรือไม่'}</Notice>}
      {hasNextPage && !error && !isOld && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {open && <UndoFill fill={rows?.find(({ id }) => id === open.id) ?? open} staffId={staffId} onClose={(what) => { setOpen(undefined); setSaved(what) }} />}
    </>
  )
}

/** Why there is nothing to undo: what became of it. */
const whyNot = ({ undone }: BackorderFill) => !undone ? 'ลูกค้าคืนเข้า Lot นี้ครบแล้ว จึงไม่มีอะไรให้ถอน'
  : `${undone.isByHand ? `${undone.byName ?? `${UNKNOWN}ว่าใคร`} ถอนเมื่อ` : 'ถอนเพราะยกเลิกใบรับเมื่อ'} ${formatDateTime(undone.at)}${undone.reason ? ` · เหตุผล: ${undone.reason}` : ''}`

function Row({ one, onUndo, onBill }: { one: BackorderFill; onUndo: (() => void) | undefined } & Pick<FilledProps, 'onBill'>) {
  const { qty, soldAt, filledAt, expiresOn, isExpired, receipt, byName, bill, canUndo, undone, main } = one
  const name = productName(one)
  return (
    <li data-id={one.id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{name}</h2>
        <p className="font-semibold tabular-nums">{n(qty, one)} · {lotOf(one)}</p>
        {main && <p className="text-md">ตัดจาก {mainText(main)}</p>}
        <p className="text-md">หมดอายุ {formatDate(expiresOn)}{isExpired && ' (หมดอายุแล้ว)'} · ขาย {formatDateTime(soldAt)}{bill && !onBill && ` · บิล ${bill.billNo ?? UNKNOWN}`}</p>
        <p className="text-md">ปิด {formatDateTime(filledAt)} · {receipt ? `โปรแกรมปิดให้ตอนยืนยันใบ ${receipt.receiptNo ?? UNKNOWN}` : `${byName ?? `${UNKNOWN}ว่าใคร`} เลือก Lot`}</p>
      </div>
      {undone && <div><StatusBadge kind="warn">{undone.qty < qty ? `ถอนแล้ว ${n(undone.qty, one)}` : 'ถอนแล้ว'}</StatusBadge></div>}
      {canUndo === 0 && <p className="text-md">{whyNot(one)}</p>}
      <div role="group" aria-label={`${name} ${n(qty, one)} ${lotOf(one)} ปิด ${formatDateTime(filledAt)}`} className="flex flex-wrap gap-2 empty:hidden">
        {onUndo && <Button variant="secondary" aria-label={`ถอนออกจาก Lot ${name} ${n(qty, one)} ${lotOf(one)} ขาย ${formatDateTime(soldAt)}`} onClick={onUndo}>ถอนออกจาก Lot</Button>}
        {bill && onBill && <Button variant="outline" onClick={() => onBill(bill.billId)}>เปิดบิล {bill.billNo ?? `ที่${UNKNOWN}เลข`}</Button>}
      </div>
    </li>
  )
}

/** Where the goods would go, as somebody sees it before the press. */
type Goes = Pick<BackorderFill, 'undoesTo' | 'heldBecause'>
const heldBecause: Record<UndoHeldWhy, string> = {
  lot_expired: ' Lot นี้หมดอายุแล้ว',
  lot_held: 'ของที่เหลือของ Lot นี้ถูกกักหรือรอทำลายอยู่',
  same_lot_held: 'อีก Lot หนึ่งที่เลขและวันหมดอายุเดียวกันถูกกักหรือรอทำลายอยู่',
  same_lot_was_held: 'อีก Lot หนึ่งที่เลขและวันหมดอายุเดียวกันถูกกักหรือรอทำลายอยู่ตอนที่ใบรับของ Lot นั้นถูกยกเลิกหรือแก้',
}
const whereTo = ({ undoesTo, heldBecause: why }: Goes) => undoesTo === 'quarantined' ? `เข้าที่กัก ${why === 'lot_expired' ? 'ปล่อยกลับไปขายไม่ได้' : 'ขายไม่ได้จนกว่าจะปล่อย'}${why ? ` เพราะ${heldBecause[why]}` : ''}` : 'กลับเข้า Lot นี้และขายได้ทันที'
/** Whether somebody who undid the wrong one can choose the same goods again. */
const again = ({ undoesTo, heldBecause: why }: Goes) => undoesTo !== 'quarantined' ? 'แต่คนเลือกเองได้' : why === 'lot_expired' ? 'และเลือกของส่วนนี้คืนไม่ได้' : 'คนเลือกของส่วนนี้คืนได้หลังปล่อยจากที่กัก'

type Sent = { key: string; request: BackorderUndoRequest; goes: Goes; /** By the clock of this device. */ at: string }
/** What was sent and has no answer, by fill. One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, Map<number, Sent>>()
/** The server looked for the key before it said one of these, so nothing was recorded with it before either. */
const sure = ['undo_other', 'asked_before', 'request_reused']

/** The key is kept only on this page. What was undone is never undone again, so the list tells. */
const lost = 'ถ้าล็อกจอหรือโหลดหน้าใหม่ไปแล้ว ดูในรายการนี้ว่าถอนแล้วหรือยัง'

/** fill: as the list has it now. Opened again, it goes on with what has no answer yet. */
function UndoFill({ fill, staffId, onClose }: { fill: BackorderFill; staffId: number; onClose: (said?: string) => void }) {
  const client = useQueryClient()
  const [unanswered] = useState(() => all.get(client) ?? new Map<number, Sent>())
  const [unsure, setUnsure] = useState(() => unanswered.get(fill.id))
  // What a refusal said counts until the list knows something newer.
  const [told, setTold] = useState<{ when: string; left: number; goes: Goes }>()
  const listed = `${fill.canUndo} ${fill.undoesTo}`
  const now = told?.when === listed ? told : { left: fill.canUndo, goes: fill }
  const { left } = now
  const goes = unsure?.goes ?? now.goes
  const qty = unsure?.request.qty ?? left
  const [reason, setReason] = useState(unsure?.request.reason ?? '')
  const [wrong, setWrong] = useState<string>()
  const [refused, setRefused] = useState<string>()
  const body = useRef<HTMLDivElement>(null)
  const isUnsure = !!unsure
  useEffect(() => {
    if (!isUnsure) return
    const ask = (event: Event) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isUnsure])
  useEffect(() => { if (refused || isUnsure) body.current?.scrollIntoView({ block: 'start' }) }, [refused, isUnsure])
  const mayConfirm = isUnsure || left > 0
  // The button that was pressed may be gone with the answer.
  useEffect(() => {
    if (!mayConfirm && document.activeElement === document.body) body.current?.focus()
  }, [mayConfirm])

  async function send() {
    const why = reason.trim()
    if (!unsure && !why) {
      setWrong('ใส่เหตุผลที่ถอน')
      return body.current?.querySelector('input')?.focus()
    }
    const mine = unsure ?? { key: newKey(), request: { staffId, qty, to: goes.undoesTo, reason: why }, goes, at: new Date().toISOString() }
    setRefused(undefined)
    all.set(client, unanswered.set(fill.id, mine)) // now, as the page may be left before the answer
    const answer = await undoBackorderFill(fill.id, mine.request, { signal: inTime(), headers: { 'Idempotency-Key': mine.key } }).catch(() => undefined)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    const isSure = isDone || (!isLost && (!unsure || sure.includes(problem.code ?? '')))
    if (isSure && unanswered.get(fill.id) === mine) unanswered.delete(fill.id)
    if (!isLost) void showNew(client)
    const { to, available, undoesTo, heldBecause: held } = (answer?.data ?? {}) as Partial<BackorderFillUndone & BackorderConflict>
    if (isDone) return onClose(`ถอนแล้ว ${n(mine.request.qty, fill)}: ${fill.tradeName} กลับเข้า ${lotOf(fill)}${to === 'quarantined' ? ' ในที่กัก' : ''} และรายการกลับไปค้าง`)
    setUnsure(isSure ? undefined : mine)
    if (isLost) return
    const other: Goes = undoesTo ? { undoesTo, ...(held && { heldBecause: held }) } : mine.goes
    if (available !== undefined) setTold({ when: listed, left: available, goes: other })
    setWrong(problem.fields?.find(({ field }) => field === 'reason')?.message)
    setRefused(available ? [
      available !== mine.request.qty && `ตอนนี้ถอนได้ ${n(available, fill)} อาจมีลูกค้าคืนไปก่อน`,
      other.undoesTo !== mine.request.to && (other.undoesTo === 'quarantined' ? 'ตอนนี้ของจะเข้าที่กัก ไม่ใช่ขายได้ทันที' : 'ตอนนี้ของจะขายได้ทันที ไม่ใช่เข้าที่กัก'),
    ].filter(Boolean).join(' · ') : problem.message)
  }
  function close() {
    if (!unsure) return onClose()
    void showNew(client)
    onClose(`ไม่ทราบว่าถอนแล้วหรือยัง: ${fill.tradeName} ${n(unsure.request.qty, fill)} · ถ้ายังถอนได้ เปิดแล้วส่งอีกครั้งได้ ถอนครั้งเดียว · ${lost}`)
  }

  return (
    <ConfirmDialog title={`ถอนออกจาก ${lotOf(fill)}: ${productName(fill)}`} confirm={unsure ? 'ส่งอีกครั้ง' : mayConfirm ? `ถอน ${n(qty, fill)}` : undefined} cancel={mayConfirm ? 'ไม่ทำ' : 'ปิด'} onConfirm={send} onCancel={close}
      description={mayConfirm && <>{n(qty, fill)} {whereTo(goes)} · รายการกลับไปค้าง บิลไม่เปลี่ยน{!fill.isMerged && ` · โปรแกรมจะไม่ปิดให้ด้วย Lot นี้อีก ${again(goes)}`}</>}>
      <div ref={body} tabIndex={-1} className="flex flex-col gap-4">
        {unsure && <Notice kind="unknown" title="ไม่ทราบว่าถอนแล้วหรือยัง">ส่งเมื่อ {formatDateTime(unsure.at)} และไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ ถอนครั้งเดียว · {lost}</Notice>}
        {refused && mayConfirm && <Notice kind="block" title={refused}>{!unsure && 'ครั้งนี้ยังไม่ได้ถอน'}</Notice>}
        {!mayConfirm && <Notice kind="warn" title="ไม่มีอะไรให้ถอนแล้ว">{fill.canUndo > 0 ? refused : `${whyNot(fill)} · ครั้งนี้ไม่ได้ถอน`}</Notice>}
        {mayConfirm && fill.isMerged && <Notice kind="warn" title="ถอนแล้วต้องใช้ Lot ของตัวหลัก">สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว รายการจะค้างจนกว่าจะมีของของตัวหลัก</Notice>}
        {mayConfirm && qty < fill.qty && <p className="text-md">ปิดไว้ {n(fill.qty, fill)} ถอนได้เท่านี้ เพราะลูกค้าคืนเข้า Lot นี้แล้วบางส่วน</p>}
        {mayConfirm && <TextField label="เหตุผลที่ถอน" hint="แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือเรื่องของลูกค้า" autoComplete="off" maxLength={200} value={reason} error={wrong} readOnly={isUnsure} onChange={(next) => { setReason(next); setWrong(undefined) }} />}
      </div>
    </ConfirmDialog>
  )
}
