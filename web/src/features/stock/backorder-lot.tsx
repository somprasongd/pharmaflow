import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { Backorder, BackorderConflict, BackorderFilled, BackorderFillRequest } from '@/api/api.gen.schemas'
import { fillBackorder, getListBackorderLotsQueryKey, listBackorderLots } from '@/api/stock'
import { newKey } from '@/local/new-key'
import { countOf, inTime, loaded, problemOf, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime } from '@/ui/dates'
import { FieldError } from '@/ui/field'
import { CheckboxField, TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { unfitText } from '@/ui/unfit-words'
import { productName, UNKNOWN } from '@/ui/unknown'
import { mainText } from './backorder-words'

/** The server looked for the key before it said one of these, so nothing was recorded with it before either. Of fill_undone nothing is left of what was. */
const sure = ['fill_undone', 'backorder_filled', 'not_enough', 'unfit_other', 'backorder_merged', 'lot_not_found', 'asked_before', 'request_reused']
/** Every list that shows how much there is of a lot, or what waits for one. */
export const showNew = (client: QueryClient) => client.invalidateQueries({ predicate: ({ queryKey: [path] }) => /^\/api\/(backorders|backorder-fills|backorder-ends|held-lots|expiring-lots|pending|product-balances|products(\/.*)?|bills(\/.*)?)$/.test(`${path}`) })

type Sent = { key: string; request: BackorderFillRequest; /** By the clock of this device. */ at: string; /** As it was chosen. */ lotNo: string | null }
/** What was sent and has no answer, by backorder. One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, Map<number, Sent>>()
function unansweredOf(client: QueryClient) {
  const its = all.get(client) ?? new Map<number, Sent>()
  all.set(client, its)
  return its
}

/** The key is kept only on this page, so after that another try is a new one. */
const lost = 'ถ้าล็อกจอหรือโหลดหน้าใหม่ไปแล้ว ให้ดูจำนวนที่ค้างก่อนเลือกใหม่'

type ChooseLotProps = { backorder: Backorder; /** Who is here. */ staffId: number; /** What opened it may be gone by then: somebody else was first. */ focusAfter: () => HTMLElement | null; /** With what to say about it on the page. */ onClose: (said?: string) => void }

/** From which lot goods came that were sold before it was known. Nothing is chosen for somebody, also when there is one lot. Opened again, it goes on with what has no answer yet. */
export function ChooseLot({ backorder, staffId, focusAfter, onClose }: ChooseLotProps) {
  const client = useQueryClient()
  const unanswered = unansweredOf(client)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getListBackorderLotsQueryKey(backorder.id),
    queryFn: ({ signal }) => loaded(listBackorderLots(backorder.id, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it is as it is then
  })
  const now = data?.backorder ?? backorder
  const [unsure, setUnsure] = useState(() => unanswered.get(backorder.id))
  const [chosen, setChosen] = useState<number>()
  const [qty, setQty] = useState('')
  /** Of which lot, and with which reasons: with others nobody has read them yet. */
  const [accepted, setAccepted] = useState<string>()
  const [wrong, setWrong] = useState<{ lot?: string; qty?: string; accepted?: string }>({})
  const [refused, setRefused] = useState<{ said: string; /** What the lots say too when nothing waits any more. */ isFilled: boolean }>()
  const body = useRef<HTMLDivElement>(null)
  // Only after a press: what is corrected in one field must not take the focus to another.
  const [stop, setStop] = useState<{ at: string }>()
  useEffect(() => {
    const place = stop && body.current?.querySelector<HTMLElement>(stop.at)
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

  const n = (count: number) => `${count.toLocaleString('en-US')} ${now.baseUnit}`
  const lot = data?.lots.find(({ lotId }) => lotId === chosen)
  const reasons = lot && `${lot.lotId} ${lot.unfit.join()}`
  const count = countOf(qty)
  const isGone = problemOf(error).code === 'backorder_filled'
  const mayConfirm = isUnsure || (!!data?.lots.length && !error)
  // The button that was pressed may be gone with the answer.
  useEffect(() => {
    if (!mayConfirm && document.activeElement === document.body) body.current?.focus()
  }, [mayConfirm])

  function choose(id: number) {
    setChosen(id)
    setQty(`${Math.min(now.qty, data?.lots.find(({ lotId }) => lotId === id)?.qty ?? 0)}`)
    setAccepted(undefined)
    setWrong({})
    setRefused(undefined)
  }
  function requested(): Sent | undefined {
    const its = {
      ...(!lot && { lot: 'เลือก Lot ที่ขายไปก่อน' }),
      ...(lot && (!count ? { qty: 'ใส่จำนวนเต็มตั้งแต่ 1 ไม่ต้องใส่จุลภาค' } : count > now.qty ? { qty: `ค้างแค่ ${n(now.qty)}` } : count > lot.qty ? { qty: `Lot นี้มีแค่ ${n(lot.qty)}` } : {})),
      ...(lot?.unfit.length && accepted !== reasons && { accepted: 'อ่านข้อที่ต้องดู แล้วติ๊กช่องนี้ถ้าใช่ Lot นี้' }),
    }
    setWrong(its)
    if (lot && count && !Object.keys(its).length) return { key: newKey(), request: { staffId, lotId: lot.lotId, qty: count, unfit: lot.unfit }, at: new Date().toISOString(), lotNo: lot.lotNo }
    setStop({ at: lot ? '[aria-invalid=true]' : '[role=radio]' })
  }
  async function send() {
    const mine = unsure ?? requested()
    if (!mine) return
    setRefused(undefined)
    unanswered.set(backorder.id, mine) // now, as the page may be left before the answer
    const answer = await fillBackorder(backorder.id, mine.request, { signal: inTime(), headers: { 'Idempotency-Key': mine.key } }).catch(() => undefined)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    const isSure = isDone || (!isLost && (!unsure || sure.includes(problem.code ?? '')))
    if (isSure && unanswered.get(backorder.id) === mine) unanswered.delete(backorder.id)
    if (!isLost) void showNew(client)
    const apart = (answer?.data as Partial<BackorderFilled> | undefined)?.toKeepApart
    if (isDone) return onClose(`บอก Lot แล้ว ${n(mine.request.qty)}: ${backorder.tradeName} มาจาก Lot ${mine.lotNo ?? UNKNOWN}${apart ? ` · ต้องย้าย ${apart.toLocaleString('en-US')} ${(now.main ?? now).baseUnit} จาก Lot นี้ไปที่กัก เพราะลูกค้าเคยคืนของที่ขายต่อไม่ได้หรือยังไม่ตรวจ แต่สต็อกนับเป็นของขายได้ · กักที่หน้า Lot และวันหมดอายุ ถ้าทำเองไม่ได้ ให้แจ้งคนที่ปรับสต็อกได้` : ''}`)
    setUnsure(isSure ? undefined : mine)
    if (isLost) return
    void refetch()
    const left = (answer?.data as Partial<BackorderConflict> | undefined)?.available
    const said = left === undefined ? problem.message : problem.code === 'fill_undone' ? `การเลือก Lot นี้บันทึกไปแล้ว แต่ถูกถอนในภายหลัง ตอนนี้ค้าง ${n(left)}${left ? ' เลือกใหม่ได้' : ''}` : problem.code === 'not_enough' ? `ตอนนี้ Lot นี้มีแค่ ${n(left)} อาจมีคนขายหรือย้ายไปก่อน` : `ตอนนี้ค้างแค่ ${n(left)} อาจมีคนบอก Lot หรือลูกค้าคืนไปก่อน`
    setRefused(said ? { said, isFilled: problem.code === 'backorder_filled' } : undefined)
    setStop({ at: '[role=alert]' })
  }
  function close() {
    if (unsure || isGone) void showNew(client)
    if (!unsure) return onClose()
    onClose(`ไม่ทราบว่าบอก Lot แล้วหรือยัง: ${backorder.tradeName} ${n(unsure.request.qty)} · ถ้ายังอยู่ในรายการ เปิดแล้วส่งอีกครั้งได้ บันทึกครั้งเดียว · ${lost}`)
  }

  return (
    <ConfirmDialog title={`เลือก Lot: ${productName(backorder)}`} description={<><span className="block font-semibold text-foreground">ค้าง {isGone ? '0' : n(now.qty)} · วันบนกล่อง {formatDate(now.boxExpiresOn)}</span>{now.main && <span className="block">นับเป็น {mainText(now.main)}</span>}ขาย {formatDateTime(now.soldAt)}</>}
      confirm={unsure ? 'ส่งอีกครั้ง' : mayConfirm ? (lot && count ? `มาจาก Lot นี้ ${n(count)}` : 'มาจาก Lot นี้') : undefined} cancel={mayConfirm ? 'ไม่ทำ' : 'ปิด'} onConfirm={send} onCancel={close} focusAfter={focusAfter}>
      <div ref={body} tabIndex={-1} className="flex flex-col gap-4">
        {unsure ? (
          <Notice kind="unknown" title="ไม่ทราบว่าบอก Lot แล้วหรือยัง">ส่งเมื่อ {formatDateTime(unsure.at)} ว่า {n(unsure.request.qty)} มาจาก Lot {unsure.lotNo ?? UNKNOWN} และไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ บันทึกครั้งเดียว · {lost}</Notice>
        ) : (
          <>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{isFetching && (data ? 'กำลังดูข้อมูลล่าสุด…' : 'กำลังโหลด Lot…')}</p>
            {error && (isGone ? <Notice kind="warn" title="รายการนี้ไม่ค้างแล้ว">มีคนบอก Lot หรือลูกค้าคืนไปก่อน</Notice>
              : <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลด Lot ล่าสุดไม่ได้ จึงยังเลือกไม่ได้</Notice>)}
            {data?.lots.length === 0 && !error && <Notice kind="warn" title="ตอนนี้ไม่มี Lot ที่เลือกได้">ของสินค้านี้หมดหรือถูกกัก{now.main && ' และนับรวมของตัวหลักแล้ว'}</Notice>}
            {!!data?.lots.length && !error && (
              <div className="flex flex-col gap-1">
                <RadioCards aria-label="Lot ที่ขายไป" isList value={lot ? `${lot.lotId}` : ''} onChange={(id) => choose(Number(id))}>
                  {/* What speaks against a lot the least is first. */}
                  {data.lots.toSorted((a, b) => a.unfit.length - b.unfit.length).map((each) => (
                    <RadioCard key={each.lotId} value={`${each.lotId}`}>
                      <span className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
                        <span className="font-semibold">Lot {each.lotNo ?? UNKNOWN}</span>
                        <span className="text-md">หมดอายุ {formatDate(each.expiresOn)} · รับเข้า {formatDate(each.receivedOn)}{!each.receivedOn && ` (เข้าระบบ ${formatDate(each.recordedOn)})`} · เหลือ {n(each.qty)}</span>
                        {(each.isExpired || each.unfit.length > 0) && <span className="flex flex-wrap gap-1">{each.isExpired && <StatusBadge kind="block">หมดอายุแล้ว</StatusBadge>}{each.unfit.length > 0 && <StatusBadge kind="warn">{`มีข้อที่ต้องดู ${each.unfit.length} ข้อ`}</StatusBadge>}</span>}
                      </span>
                    </RadioCard>
                  ))}
                </RadioCards>
                {wrong.lot && !lot && <FieldError role="alert">{wrong.lot}</FieldError>}
              </div>
            )}
            {lot && !error && <TextField label={`จำนวนที่มาจาก Lot นี้ (${now.baseUnit})`} hint={`ค้าง ${n(now.qty)} · Lot นี้เหลือ ${n(lot.qty)}`} autoComplete="off" inputMode="numeric" value={qty} error={wrong.qty} onChange={(next) => { setQty(next); setWrong({ ...wrong, qty: undefined }) }} />}
            {lot && !error && lot.unfit.length > 0 && (
              <>
                <Notice kind="warn" title="โปรแกรมไม่เลือก Lot นี้ให้เอง เพราะ"><ul className="list-disc pl-5 wrap-anywhere">{lot.unfit.map((why) => <li key={why}>{unfitText(why, now, lot)}</li>)}</ul></Notice>
                <CheckboxField label="ดูของหรือถามคนขายแล้ว มาจาก Lot นี้" error={wrong.accepted} checked={accepted === reasons} onChange={(is) => { setAccepted(is ? reasons : undefined); setWrong({ ...wrong, accepted: undefined }) }} />
              </>
            )}
          </>
        )}
        {refused && !(isGone && refused.isFilled) && <Notice kind="block" title={refused.said}>{!unsure && 'ครั้งนี้ยังไม่ได้บันทึก'}</Notice>}
      </div>
    </ConfirmDialog>
  )
}
