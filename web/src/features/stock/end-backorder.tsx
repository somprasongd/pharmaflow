import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { Backorder, BackorderConflict, BackorderEnd, BackorderEnded } from '@/api/api.gen.schemas'
import { endBackorder, undoBackorderEnd } from '@/api/stock'
import { newKey } from '@/local/new-key'
import { countOf, inTime, resultOf } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { productName } from '@/ui/unknown'
import { showNew } from './backorder-lot'

/** That no receipt will bring it in, or that this was wrong. */
export type Ending = { ends: Backorder } | { undoes: BackorderEnd }

type Sent = { key: string; staffId: number; qty: number; reason: string; /** By the clock of this device. */ at: string }
/** What was sent and has no answer, by what it is about. One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, Map<string, Sent>>()
function unansweredOf(client: QueryClient) {
  const its = all.get(client) ?? new Map<string, Sent>()
  all.set(client, its)
  return its
}
/** The server looked for the key before it said one of these, so nothing was recorded with it before either. Of end_undone nothing is left of what was. */
const sure = ['end_undone', 'backorder_filled', 'nothing_to_undo', 'asked_before', 'request_reused']
/** The key is kept only on this page. */
const lost = 'ถ้าล็อกจอหรือโหลดหน้าใหม่ไปแล้ว ดูที่ “เลิกค้างแล้ว” ว่าบันทึกแล้วหรือยัง'

const ending = { does: 'เลิกค้าง', isUnknown: 'ไม่ทราบว่าเลิกค้างแล้วหรือยัง', reason: 'เหตุผลที่เลิกค้าง', isNothing: 'ไม่มีอะไรให้เลิกค้างแล้ว' }
const undoing = { does: 'ย้อนการเลิกค้าง', isUnknown: 'ไม่ทราบว่าย้อนแล้วหรือยัง', reason: 'เหตุผลที่ย้อน', isNothing: 'ไม่มีอะไรให้ย้อนแล้ว' }

type EndBackorderProps = { its: Ending; staffId: number; focusAfter: () => HTMLElement | null; /** With what to say about it on the page. */ onClose: (said?: string) => void }

/** Opened again, it goes on with what has no answer yet. */
export function EndBackorder({ its, staffId, focusAfter, onClose }: EndBackorderProps) {
  const client = useQueryClient()
  const isUndo = 'undoes' in its
  const one = isUndo ? its.undoes : its.ends
  const words = isUndo ? undoing : ending
  const id = `${words.does} ${one.id}`
  const unanswered = unansweredOf(client)
  const [unsure, setUnsure] = useState(() => unanswered.get(id))
  /** What waits, or would wait again. */
  const [left, setLeft] = useState(isUndo ? its.undoes.canUndoQty : its.ends.qty)
  const [qty, setQty] = useState(`${unsure?.qty ?? left}`)
  const [reason, setReason] = useState(unsure?.reason ?? '')
  const [wrong, setWrong] = useState<{ qty?: string | undefined; reason?: string | undefined }>({})
  const [refused, setRefused] = useState<string>()
  const body = useRef<HTMLDivElement>(null)
  // Only after a press: what is corrected in one field must not take the focus to another.
  const [stop, setStop] = useState<object>()
  useEffect(() => {
    const place = stop && ['[aria-invalid=true]', '[role=alert], [role=status]'].map((at) => body.current?.querySelector<HTMLElement>(at)).find(Boolean)
    place?.scrollIntoView({ block: 'nearest' })
    place?.focus()
  }, [stop])
  const isUnsure = !!unsure
  useEffect(() => {
    if (!isUnsure) return
    const ask = (event: Event) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isUnsure])
  const mayConfirm = isUnsure || left > 0
  // The button that was pressed may be gone with the answer.
  useEffect(() => {
    if (!mayConfirm && document.activeElement === document.body) body.current?.focus()
  }, [mayConfirm])

  const n = (count: number) => `${count.toLocaleString('en-US')} ${one.baseUnit}`
  const count = countOf(qty)

  function requested(): Sent | undefined {
    const why = reason.trim()
    const missing = {
      ...(!count ? { qty: 'ใส่จำนวนเต็มตั้งแต่ 1 ไม่ต้องใส่จุลภาค' } : count > left && { qty: `ค้างแค่ ${n(left)}` }),
      ...(!why && { reason: `ใส่${words.reason}` }),
    }
    setWrong(missing)
    if (count && !Object.keys(missing).length) return { key: newKey(), staffId, qty: count, reason: why, at: new Date().toISOString() }
    setStop({})
  }
  async function send() {
    const mine = unsure ?? requested()
    if (!mine) return
    setRefused(undefined)
    unanswered.set(id, mine) // now, as the page may be left before the answer
    const options = { signal: inTime(), headers: { 'Idempotency-Key': mine.key } }
    const answer = await (isUndo ? undoBackorderEnd(one.id, { staffId: mine.staffId, reason: mine.reason }, options) : endBackorder(one.id, { staffId: mine.staffId, qty: mine.qty, reason: mine.reason }, options)).catch(() => undefined)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    const isSure = isDone || (!isLost && (!unsure || sure.includes(problem.code ?? '')))
    if (isSure && unanswered.get(id) === mine) unanswered.delete(id)
    if (!isLost) void showNew(client)
    if (isDone) {
      const did = n((answer!.data as BackorderEnded).qty)
      return onClose(isUndo ? `ย้อนแล้ว: ${one.tradeName} กลับมาค้าง ${did}` : `เลิกค้างแล้ว ${did}: ${one.tradeName} · ถ้าเลิกผิด ย้อนได้ที่ “เลิกค้างแล้ว”`)
    }
    setUnsure(isSure ? undefined : mine)
    if (isLost) return setStop({})
    const now = problem.code === 'nothing_to_undo' ? 0 : (problem as Partial<BackorderConflict>).available
    if (now !== undefined) setLeft(now)
    const of = (name: string) => problem.fields?.find(({ field }) => field === name)?.message
    setWrong({ qty: now && mine.qty > now ? `ค้างแค่ ${n(now)}` : of('qty'), reason: of('reason') })
    setRefused(now === undefined || isUndo ? problem.message : problem.code === 'end_undone' ? `การเลิกค้างนี้บันทึกไปแล้ว แต่มีคนย้อนในภายหลัง ตอนนี้ค้าง ${n(now)}${now ? ' เลิกใหม่ได้' : ''}` : `ตอนนี้ค้าง ${n(now)} อาจมีคนบอก Lot หรือเลิกค้างไปก่อน หรือลูกค้าคืนแล้ว`)
    setStop({})
  }
  function close() {
    if (!unsure) return onClose()
    void showNew(client)
    onClose(`${words.isUnknown}: ${one.tradeName} ${n(unsure.qty)} · ถ้ายังมีปุ่ม${words.does} เปิดแล้วส่งอีกครั้งได้ บันทึกครั้งเดียว · ${lost}`)
  }

  return (
    <ConfirmDialog title={`${words.does}: ${productName(one)}`} confirm={unsure ? 'ส่งอีกครั้ง' : mayConfirm ? `${isUndo ? 'ย้อน' : words.does}${count ? ` ${n(count)}` : ''}` : undefined} cancel={mayConfirm ? 'ไม่ทำ' : 'ปิด'} onConfirm={send} onCancel={close} focusAfter={focusAfter}
      description={mayConfirm && (isUndo ? `${n(left)} กลับมาค้าง และอยู่ใน “ยังค้าง” อีกครั้ง · ขาย ${formatDateTime(one.soldAt)}` : <>
        <span className="block font-semibold text-foreground">ค้าง {n(left)} · ขาย {formatDateTime(one.soldAt)}</span>
        ใช้เมื่อไม่มีใบรับใดจะมาแล้ว · ทุนของส่วนนี้จะเป็น “ไม่ทราบ” และใบรับที่มาทีหลังจะไม่ตัดให้
      </>)}>
      <div ref={body} tabIndex={-1} className="flex flex-col gap-4">
        {unsure && <Notice kind="unknown" title={words.isUnknown}>ส่งเมื่อ {formatDateTime(unsure.at)} และไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ บันทึกครั้งเดียว · {lost}</Notice>}
        {refused && mayConfirm && <Notice kind="block" title={refused}>{!unsure && 'ครั้งนี้ยังไม่ได้บันทึก'}</Notice>}
        {!mayConfirm && <Notice kind="warn" title={words.isNothing}>{refused} · ครั้งนี้ไม่ได้บันทึก</Notice>}
        {mayConfirm && !isUndo && <TextField label={`จำนวนที่เลิกค้าง (${one.baseUnit})`} hint={`ค้าง ${n(left)} · เลิกบางส่วนได้`} autoComplete="off" inputMode="numeric" value={qty} error={wrong.qty} readOnly={isUnsure} onChange={(next) => { setQty(next); setWrong({ ...wrong, qty: undefined }) }} />}
        {mayConfirm && <TextField label={words.reason} hint="แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือเรื่องของลูกค้า" autoComplete="off" maxLength={200} value={reason} error={wrong.reason} readOnly={isUnsure} onChange={(next) => { setReason(next); setWrong({ ...wrong, reason: undefined }) }} />}
      </div>
    </ConfirmDialog>
  )
}
