import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { HeldLot, LotMoveConflict, LotMoveRequest } from '@/api/api.gen.schemas'
import { moveLot } from '@/api/stock'
import { newKey } from '@/local/new-key'
import { countOf, inTime, resultOf, same } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useMoves } from './lot-moves'
import { movedBy, movedWhat } from './lot-words'

export type Way = keyof typeof ways
const ways = {
  hold: { from: 'sellable', to: 'quarantined', name: 'กัก', about: 'ของที่กักขายไม่ได้จนกว่าจะปล่อย' },
  release: { from: 'quarantined', to: 'sellable', name: 'ปล่อยกลับไปขาย', about: 'ขายได้ทันทีที่ปล่อย' },
  destroy: { from: 'quarantined', to: 'to_destroy', name: 'ย้ายไปรอทำลาย', about: 'ของยังอยู่ในร้านและขายไม่ได้ ถ้าจะปล่อยกลับไปขายต้องย้ายกลับมากักก่อน' },
  back: { from: 'to_destroy', to: 'quarantined', name: 'ย้ายกลับมากัก', about: 'ของยังขายไม่ได้จนกว่าจะปล่อย' },
} as const
export const whoReleases = 'ยาหรือของที่อาจเป็นยา ปล่อยได้เฉพาะเภสัชกรของสาขาที่มีเลขใบอนุญาต'

/** The server looked for the key before it said one of these, so nothing was moved with it before either. */
const isSure = (code?: string) => ['not_enough', 'lot_expired', 'lot_voided', 'needs_pharmacist', 'asked_before', 'request_reused'].includes(code ?? '')

/** Every list that shows how much there is of a lot, and where. */
const showNew = (client: QueryClient) => client.invalidateQueries({ predicate: ({ queryKey: [path] }) => /^\/api\/(held-lots|expiring-lots|lots\/\d+\/moves|pending|products(\/.*)?)$/.test(`${path}`) })

type Sent = { key: string; request: LotMoveRequest; /** The first time, by the clock of this device. */ at: string }
/** What was sent, until it is known what came of it. One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, Map<string, Sent>>()
function unansweredOf(client: QueryClient) {
  const its = all.get(client) ?? new Map<string, Sent>()
  all.set(client, its)
  return its
}

type MoveLotProps = { lot: Pick<HeldLot, 'id' | 'tradeName' | 'strengthText' | 'lotNo' | 'expiresOn' | 'baseUnit' | 'isExpired'>; way: Way; /** How much there is to move, as the page shows it. */ available: number; /** Who is here. */ staffId: number; /** What to read before pressing. */ notes?: string[]; /** With what to say about it on the page. */ onClose: (said?: string) => void }

/** Opened again for the same lot, it goes on with what has no answer yet, so nothing is moved twice. The lock ends that: whoever uses the device next never sends it as their own. */
export function MoveLot({ lot, way, available, staffId, notes = [], onClose }: MoveLotProps) {
  const client = useQueryClient()
  const { from, to, name, about } = ways[way]
  const [unanswered, place] = [unansweredOf(client), `${lot.id} ${way}`]
  const [before] = useState(() => unanswered.get(place))
  const [asker] = useState(before?.request.staffId ?? staffId)
  const sent = useRef(before)
  // What a refusal said counts until the page knows something newer.
  const [told, setTold] = useState<{ when: number; left: number }>()
  const left = told?.when === available ? told.left : available
  const [qty, setQty] = useState(`${before?.request.qty ?? ''}`)
  const [reason, setReason] = useState(before?.request.reason ?? '')
  const [wrong, setWrong] = useState<{ qty?: string; reason?: string }>({})
  const [refused, setRefused] = useState<string>()
  /** When it was sent first. isOlder: from a dialog before this one, and since then somebody may want to move more. */
  const [unsure, setUnsure] = useState(before && { at: before.at, isOlder: true })
  const isUnsure = !!unsure
  /** What came of an older one. */
  const [past, setPast] = useState<string>()
  useEffect(() => {
    if (!isUnsure) return
    // Going back in the program keeps it. Leaving the program does not.
    const ask = (event: Event) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isUnsure])
  // Whoever saw no answer may have closed this, or the screen was locked: then only the last move tells that it was done.
  const { older: { error, isFetching, refetch }, moves: [last] } = useMoves(lot.id, undefined, true)
  const body = useRef<HTMLDivElement>(null)
  // What is to be read stands above the button, and comes into view also when it changes while the dialog is open.
  const toRead = useRef<HTMLDivElement>(null)
  const allToRead = [refused, isUnsure && name, ...notes].filter(Boolean).join('\n')
  useEffect(() => { if (allToRead) toRead.current?.scrollIntoView({ block: 'nearest' }) }, [allToRead])
  // Only after a press: what is corrected in one field must not take the focus to another.
  const [stops, setStops] = useState(0)
  useEffect(() => { if (stops > 0) body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [stops])
  useEffect(() => { if (past) body.current?.querySelector('input')?.focus() }, [past])

  const n = (count: number) => `${count.toLocaleString('en-US')} ${lot.baseUnit}`
  const its = `${lot.tradeName} Lot ${lot.lotNo ?? UNKNOWN}`
  const count = countOf(qty)
  const ready = ['เสียหาย', 'ถูกเรียกคืน', lot.isExpired ? 'หมดอายุแล้ว' : 'ใกล้หมดอายุ']
  function put(words: string) {
    setReason(words)
    setWrong({ ...wrong, reason: undefined })
  }

  async function send() {
    const why = reason.trim()
    setWrong({ ...(!count && { qty: 'ใส่จำนวนเต็มตั้งแต่ 1 ไม่ต้องใส่จุลภาค' }), ...(!why && { reason: 'ใส่เหตุผลที่ย้าย' }) })
    if (!count || !why) return setStops((times) => times + 1)
    const request = { staffId: asker, from, to, qty: count, reason: why }
    // Another one for each try, also with the same key: an answer that comes late ends only its own.
    const mine = sent.current = { key: sent.current && same(sent.current.request, request) ? sent.current.key : newKey(), request, at: unsure?.at ?? new Date().toISOString() }
    unanswered.set(place, mine) // now, as the page may be left before the answer
    setPast(undefined)
    const answer = await moveLot(lot.id, request, { signal: inTime(), headers: { 'Idempotency-Key': mine.key } }).catch(() => undefined)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    if (unanswered.get(place) === mine && (isDone || (!isLost && (isSure(problem.code) || !isUnsure)))) unanswered.delete(place)
    if (!isLost) void showNew(client)
    if (isDone && !unsure) return onClose(`${name}แล้ว ${n(count)}: ${its}`)
    if (isDone) {
      // Nobody knows with which try it was moved, so it is never said as if it were just now.
      const what = `รายการที่ส่งเมื่อ ${formatDateTime(mine.at)} ย้ายแล้ว: ${name} ${n(count)}`
      if (!unsure?.isOlder) return onClose(`${what} · ${its}`)
      sent.current = undefined
      setPast(what)
      setUnsure(undefined)
      setRefused(undefined)
      setQty('')
      return setReason('')
    }
    if (isLost) {
      setUnsure(unsure ?? { at: mine.at, isOlder: false })
      void refetch()
      return setRefused(undefined)
    }
    if (isSure(problem.code)) setUnsure(undefined)
    if (problem.code === 'request_reused') sent.current = undefined
    const now = (answer?.data as Partial<LotMoveConflict> | undefined)?.available
    if (now !== undefined) setTold({ when: available, left: now })
    setRefused(now === undefined ? problem.message : `ตอนนี้มีแค่ ${n(now)} อาจมีคนย้ายหรือขายไปก่อน`)
    const under = (field: string) => problem.fields?.find((each) => each.field === field)?.message
    setWrong({ qty: under('qty'), reason: under('reason') })
    setStops((times) => times + 1)
  }
  function close() {
    if (!isUnsure) return onClose(past && `${past} · ${its}`)
    void showNew(client)
    onClose(`ไม่ทราบว่า${name}แล้วหรือยัง: ${its} ดูยอดและประวัติที่หน้าของที่กักก่อนย้ายอีกครั้ง`)
  }

  return (
    <ConfirmDialog title={`${name}: ${its}`} description={<><span className="block font-semibold text-foreground wrap-anywhere">ความแรง {lot.strengthText ?? UNKNOWN} · หมดอายุ {formatDate(lot.expiresOn)}</span>{about}</>} confirm={isUnsure ? 'ส่งอีกครั้ง' : count ? `${name} ${n(count)}` : name} onConfirm={send} onCancel={close}>
      <div ref={body} className="flex flex-col gap-4">
        <p role="status" className="font-semibold wrap-anywhere empty:absolute">{past && `${past} · ถ้าจะย้ายเพิ่ม ใส่รายการใหม่`}</p>
        <p role="status" className="text-sm wrap-anywhere">{isFetching ? 'กำลังดูการย้ายล่าสุดของ Lot นี้…' : error ? 'ไม่ทราบว่ามีใครเพิ่งย้าย Lot นี้หรือไม่ ดูการย้ายล่าสุดไม่ได้' : last ? `ย้ายล่าสุด: ${movedWhat(last, lot.baseUnit)} · ${movedBy(last)}` : isUnsure ? 'ยังไม่เห็นการย้ายของ Lot นี้ในประวัติ' : 'Lot นี้ยังไม่เคยย้ายเข้าหรือออกจากที่กักและรอทำลาย'}</p>
        <TextField label={`จำนวน (${lot.baseUnit})`} hint={`ตอนนี้มี ${n(left)}`} autoFocus autoComplete="off" inputMode="numeric" value={qty} error={wrong.qty} readOnly={isUnsure} onChange={(next) => { setQty(next); setWrong({ ...wrong, qty: undefined }) }} />
        <div className="flex flex-col gap-2">
          {way === 'hold' && <div role="group" aria-label="เลือกเหตุผล" className="flex flex-wrap gap-2">
            {ready.map((words) => <Button key={words} size="sm" variant={reason === words ? 'default' : 'outline'} aria-pressed={reason === words} busy={isUnsure} onClick={() => put(words)}>{words}</Button>)}
            <Button size="sm" variant="outline" busy={isUnsure} onClick={() => { put(''); body.current?.querySelector<HTMLElement>('input[name=reason]')?.focus() }}>อื่น ๆ</Button>
          </div>}
          <TextField label="เหตุผล" name="reason" hint="แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือเรื่องของลูกค้า" autoComplete="off" maxLength={200} value={reason} error={wrong.reason} readOnly={isUnsure} onChange={put} />
        </div>
        <div ref={toRead} className="flex flex-col gap-4 empty:hidden">
          {unsure && <Notice kind="unknown" title={`ไม่ทราบว่า${name}แล้วหรือยัง`}>รายการนี้ส่งเมื่อ {formatDateTime(unsure.at)} จำนวน {count ? n(count) : UNKNOWN} และไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ ย้ายครั้งเดียว{unsure.isOlder && ' · ถ้าจะย้ายเพิ่ม ให้รู้ผลรายการนี้ก่อน'}</Notice>}
          {refused && <Notice kind="block" title={refused}>{!isUnsure && 'ครั้งนี้ยังไม่ได้ย้าย'}</Notice>}
          {notes.length > 0 && <Notice kind="warn" title="อ่านก่อนกดปล่อย"><ul className="list-disc pl-5 wrap-anywhere">{notes.map((note) => <li key={note}>{note}</li>)}</ul></Notice>}
        </div>
      </div>
    </ConfirmDialog>
  )
}
