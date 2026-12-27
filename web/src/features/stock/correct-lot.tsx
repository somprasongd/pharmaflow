import { useInfiniteQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { Lot, LotChange, LotConflict, LotCorrected, LotCorrection, LotField } from '@/api/api.gen.schemas'
import { correctLot, getGetLotQueryKey, getLot } from '@/api/stock'
import { inTime, isLikeBarcode, loaded, resultOf, staysTyped } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime, formatExpiry, isDay, wrongYear } from '@/ui/dates'
import { CheckboxField, DateField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Part } from '@/ui/part'
import { codeOf } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'

const names: Record<LotField, string> = { lotNo: 'เลข Lot', madeOn: 'วันผลิต', expiresOn: 'วันหมดอายุ' }
const fields = Object.keys(names) as LotField[]
const shown = (field: LotField, value: string | null) => (field === 'lotNo' ? value ?? UNKNOWN : formatDate(value))
/** The years that the server takes. */
const isGoodDay = (typed: string) => isDay(typed) && typed > '2000' && typed < '2400'
/** The database refuses such a day now. A lot from before may have one. */
const isOldYear = (field: LotField, value: string | null) => field !== 'lotNo' && !!value && value < '2000'

/** Empty and not known are one here, and so are the spaces around it, as on the server. */
const plain = (value?: string | null) => value?.trim() ?? ''

/** Null: this person says that nobody knows it. Not there: not touched. */
type Typed = Partial<Record<LotField, string | null>>
type Wrong = Partial<Record<LotField | 'reason' | 'seen', string>>
/** What has to be read and answered before anything is sent again. day: the one that the server wants to hear back. isLater: this person saved, and then somebody else did. */
type Ask = { code: 'changed'; isLater: boolean; /** Of this person, as far as anybody can tell: an earlier save got no answer. */ isMaybeMine?: boolean } | { code: 'lot_expired' | 'lot_sellable_again'; day: string }

/** What to send, and what cannot be sent as it was typed. */
function requestOf(lot: Lot, typed: Typed, reason: string) {
  const wrong: Wrong = {}
  const request: LotCorrection = { version: lot.version, reason: reason.trim() }
  const clear: LotField[] = []
  for (const field of fields) {
    const [now, value] = [lot[field], typed[field]]
    if (value === undefined || value === (now ?? '')) {
      if (isOldYear(field, now)) wrong[field] = `ปีเดิมผิด ใส่วันจากกล่อง หรือกด “ไม่ทราบ${names[field]}”`
    } else if (value === null) {
      if (now !== null) clear.push(field)
    } else if (!value.trim()) {
      if (now !== null) wrong[field] = `ช่องว่างไม่ใช่การล้างค่า ถ้าไม่ทราบ ให้กด “ไม่ทราบ${names[field]}” ถ้าไม่แก้ ให้ใส่ค่าเดิม`
    } else if (field !== 'lotNo' && !isGoodDay(value)) wrong[field] = 'ใส่วัน เดือน และปีให้ครบ ปีเป็น ค.ศ. 4 หลัก เช่น 2027'
    else request[field] = value
  }
  if (clear.length > 0) request.clear = clear
  const isNothing = clear.length === 0 && fields.every((field) => !request[field] && !wrong[field])
  if (!request.reason) wrong.reason = 'ใส่เหตุผลที่แก้'
  return { request, wrong, isNothing }
}

/** Every list that shows the values of a lot, or what waits because they are not known. */
const showNew = (client: QueryClient) => client.invalidateQueries({ predicate: ({ queryKey: [path] }) => /^\/api\/(goods-receipts|expiring-lots|pending|products\/\d+\/lots)/.test(`${path}`) })

type CorrectLotProps = { lotId: number; /** Of the product. */ name: string; /** With what to say about it on the page. */ onClose: (said?: string) => void; /** Shows the receipts that were voided. Not there: the receipt of the lot is under this dialog. */ onVoided?: () => void }

/** For who receives goods. Nothing that has to be answered is ever answered here for a person. */
export function CorrectLot({ lotId, name, onClose, onVoided }: CorrectLotProps) {
  const client = useQueryClient()
  const savedText = `บันทึก Lot แล้ว: ${name}`
  const history = useInfiniteQuery({
    queryKey: [...getGetLotQueryKey(lotId), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(getLot(lotId, pageParam ? { before: pageParam } : undefined, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it is as it is then
  })
  const { data, error, isFetching, refetch } = history
  /** As this person sees it. Only an answer to what they sent puts another one here. */
  const [lot, setLot] = useState<Lot>()
  if (!lot && data?.pages[0]) setLot(data.pages[0].lot)
  const [typed, setTyped] = useState<Typed>({})
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<Wrong>({})
  const [ask, setAsk] = useState<Ask>()
  const [isSeen, setIsSeen] = useState(false)
  const [refused, setRefused] = useState<string>()
  const [isUnsure, setIsUnsure] = useState(false)
  /** What was typed at each save without an answer: the lot may be so now. */
  const [unanswered, setUnanswered] = useState<Typed[]>([])
  const [done, setDone] = useState<LotCorrected>()
  /** Its receipt was voided, so nothing can be saved any more. */
  const [isVoided, setIsVoided] = useState(false)

  const notes = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLDivElement>(null)
  // On a small screen somebody may have scrolled down to the button.
  useEffect(() => { if (ask || refused || isUnsure || done || isVoided) notes.current?.scrollIntoView({ block: 'start' }) }, [ask, refused, isUnsure, done, isVoided])
  const [stops, setStops] = useState(0)
  useEffect(() => { if (stops > 0) form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [stops])
  function stop(at: Wrong) {
    setWrong(at)
    setStops((times) => times + 1)
  }

  function put(field: LotField, value: string | null | undefined) {
    // It may be cleared by now, so the old value is typed again and not just left as it is.
    setTyped({ ...typed, [field]: value === undefined && unanswered.some((each) => each[field] === null) ? lot?.[field] ?? undefined : value })
    setWrong({ ...wrong, [field]: undefined })
    setRefused(undefined)
    // The question was about what stood here before.
    if (ask?.code === 'changed') return
    setAsk(undefined)
    setIsSeen(false)
  }

  async function save() {
    if (isVoided) { close(); return onVoided?.() }
    if (!lot) return void refetch()
    const { request, wrong: found, isNothing } = requestOf(lot, typed, reason)
    setRefused(isNothing ? 'ไม่มีช่องใดต่างจากค่าตอนนี้ จึงไม่มีอะไรให้บันทึก' : undefined)
    if (isNothing) return unanswered.length > 0 ? lookNow(lot) : undefined
    if (Object.keys(found).length > 0) return stop(found)
    if (ask && !isSeen) return stop({ seen: 'กดช่องนี้ก่อน จึงจะบันทึกได้' })
    setWrong({})
    if (ask?.code === 'lot_expired') request.expiredSeen = ask.day
    if (ask?.code === 'lot_sellable_again') request.sellableAgainSeen = ask.day
    const answer = await correctLot(lotId, request, { signal: inTime() }).catch(() => undefined)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    if (isLost) setUnanswered([...unanswered, typed])
    if (isLost) return setIsUnsure(true)
    if (isDone) {
      const saved = answer?.data as LotCorrected
      void showNew(client)
      if (saved.lot.version > request.version + 1) return look(saved.lot, { code: 'changed', isLater: true })
      if (!saved.isChanged) {
        look(saved.lot)
        return setRefused('ไม่มีอะไรเปลี่ยน ค่าที่ส่งเหมือนค่าตอนนี้ จึงไม่ได้เก็บเหตุผล')
      }
      if (saved.sameLots.length === 0) return onClose(savedText)
      setDone(saved)
      setTyped({})
      setReason('')
      return look(saved.lot)
    }
    if (problem.code === 'lot_voided') return setIsVoided(true)
    const { lot: now } = (answer?.data ?? {}) as Partial<LotConflict>
    if (now && problem.code === 'changed') {
      void showNew(client)
      return look(now, { code: 'changed', isLater: false })
    }
    if (now && problem.code === 'lot_expired') return look(now, { code: 'lot_expired', day: request.expiresOn ?? '' })
    if (now && problem.code === 'lot_sellable_again') return look(now, { code: 'lot_sellable_again', day: now.expiresOn ?? '' })
    setRefused(`${isUnsure ? '' : 'ยังไม่ได้บันทึก '}${problem.message}`)
    stop(Object.fromEntries((problem.fields ?? []).map(({ field, message }) => [/^clear\.(\d+)$/.test(field) ? request.clear?.[Number(field.slice(6))] ?? field : field, message])))
  }
  /** All is as it was when it was opened, but what was sent without an answer may be there. */
  async function lookNow({ version }: Lot) {
    const { data: loadedNow, isError } = await refetch()
    const now = loadedNow?.pages[0]?.lot
    if (isError || !now) return setRefused('โหลดค่าตอนนี้ไม่ได้ จึงไม่ทราบว่าที่ส่งก่อนหน้าบันทึกแล้วหรือยัง กดบันทึกเพื่อลองอีกครั้ง')
    if (now.version === version) return look(now)
    setRefused(undefined)
    void showNew(client)
    look(now, { code: 'changed', isLater: false, isMaybeMine: true })
  }
  /** Shows what the server has now. What was typed stays, but not a field that is back at what it was: that would undo what somebody else did. */
  function look(now: Lot, next?: Ask) {
    const isMine = (field: LotField) => staysTyped(plain(typed[field]), plain(now[field]), [lot?.[field], ...unanswered.flatMap((each) => (each[field] === undefined ? [] : [each[field]]))].map(plain))
    setTyped((all) => Object.fromEntries(Object.entries(all).filter(([field]) => isMine(field as LotField))))
    setUnanswered([])
    if (now.version !== lot?.version) void refetch()
    setLot(now)
    setAsk(next)
    setIsSeen(false)
    setIsUnsure(false)
  }
  function close() {
    if (isUnsure || isVoided) void showNew(client)
    if (isVoided) return onClose(`แก้ Lot ไม่ได้ เพราะใบรับถูกยกเลิกแล้ว: ${name}`)
    onClose(isUnsure ? `ไม่ทราบว่าบันทึก Lot แล้วหรือยัง: ${name} เปิดดูประวัติก่อนแก้อีกครั้ง` : done && savedText)
  }

  const changes = data?.pages.flatMap((page) => page.changes) ?? []
  const last = changes.find(({ version }) => version === lot?.version)
  const seenBox = (label: string) => <CheckboxField label={label} error={wrong.seen} checked={isSeen} onChange={(next) => { setIsSeen(next); setWrong({}) }} />
  return (
    <ConfirmDialog title={`แก้ Lot: ${name}`} confirm={isVoided ? (onVoided ? 'ดูใบที่ยกเลิก' : 'ดูใบล่าสุด') : lot ? 'บันทึก' : 'ลองใหม่'} cancel={done ? 'ปิด' : 'ไม่ทำ'} onConfirm={save} onCancel={close}>
      {!lot && (error ? <Notice kind="warn" title={error.message}>โหลดค่าตอนนี้ไม่ได้ จึงยังแก้ไม่ได้</Notice> : <p role="status">กำลังโหลด…</p>)}
      {lot && (
        <div ref={form} className="flex flex-col gap-4">
          <div ref={notes} className="flex flex-col gap-4 empty:hidden">
            {isVoided && <Notice kind="block" title="ใบรับของ Lot นี้ถูกยกเลิกแล้ว จึงแก้ Lot ไม่ได้">{isUnsure ? 'ไม่ทราบว่าที่ส่งก่อนหน้าบันทึกก่อนใบถูกยกเลิกหรือไม่' : 'ที่พิมพ์ครั้งนี้ไม่ได้บันทึก'} ถ้ามีใบหรือร่างที่มาแทน ให้แก้ที่นั่น จดที่พิมพ์ไว้ก่อนปิด</Notice>}
            {isUnsure && !isVoided && <Notice kind="unknown" title="ไม่ทราบว่าบันทึกแล้วหรือยัง">ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดบันทึกอีกครั้งได้ บันทึกครั้งเดียว</Notice>}
            {refused && <Notice kind="block" title={refused} />}
            {ask?.code === 'changed' && (
              <Notice kind="block" title={ask.isMaybeMine ? 'Lot นี้ถูกแก้แล้ว อาจเป็นที่คุณส่งก่อนหน้า ที่เห็นในช่องยังไม่ได้บันทึก' : ask.isLater ? 'มีคนแก้ Lot นี้ต่อจากที่คุณส่ง ค่าตอนนี้เป็นของคนหลัง' : 'มีคนแก้ Lot นี้ไปก่อน ที่คุณพิมพ์ยังไม่ได้บันทึก'}>
                <p>{last ? `${last.by ?? UNKNOWN} แก้เมื่อ ${formatDateTime(last.at)}` : isFetching ? 'กำลังโหลดว่าใครแก้…' : 'โหลดไม่ได้ว่าใครแก้'}</p>
                {fields.map((field) => <p key={field} className="wrap-anywhere">{names[field]} ตอนนี้: {shown(field, lot[field])}</p>)}
                {seenBox('ดูค่าตอนนี้แล้ว ให้บันทึกที่ฉันแก้ไว้แทน')}
              </Notice>
            )}
            {ask?.code === 'lot_expired' && <Notice kind="block" title={`วันหมดอายุใหม่ ${formatDate(ask.day)} ผ่านไปแล้ว ยังไม่ได้บันทึก`}><p>ถ้าบันทึก จะขาย Lot นี้ไม่ได้</p>{seenBox(`ตรวจกับกล่องแล้ว หมดอายุ ${formatDate(ask.day)} จริง`)}</Notice>}
            {ask?.code === 'lot_sellable_again' && (
              <Notice kind="block" title={`Lot นี้หมดอายุไปแล้วเมื่อ ${formatDate(ask.day)} ยังไม่ได้บันทึก`}>
                <p>ถ้าบันทึก Lot นี้จะกลับมาขายได้{typed.expiresOn ? `จนถึง ${formatDate(typed.expiresOn)}` : ' โดยโปรแกรมไม่รู้ว่าหมดอายุเมื่อไร'}</p>
                {seenBox(`ตรวจกับกล่องแล้ว วันเดิม ${formatDate(ask.day)} ไม่ถูก ให้กลับมาขายได้`)}
              </Notice>
            )}
            {done && <Same {...done} />}
            {fields.filter((field) => isOldYear(field, lot[field])).map((field) => <Notice key={field} kind="warn" title={`ปีของ${names[field]}เดิมผิด ต้องแก้ด้วยจึงจะบันทึกได้`}>ใส่วันจากกล่อง ถ้าอ่านไม่ออก อย่าเดา ให้กด “ไม่ทราบ{names[field]}”</Notice>)}
          </div>
          {fields.map((field) => <OneField key={field} field={field} now={lot[field]} typed={typed[field]} error={wrong[field]} onChange={(value) => put(field, value)} />)}
          {typed.expiresOn === null && lot.expiresOn && !lot.isExpired && <Notice kind="warn" title="โปรแกรมจะไม่รู้ว่า Lot นี้หมดอายุเมื่อไร">Lot นี้ยังขายได้ต่อ และจะถูกจ่ายเป็นลำดับสุดท้าย</Notice>}
          <TextField label="เหตุผล" hint="เก็บไว้กับค่าเดิม แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือข้อมูลของลูกค้า" autoComplete="off" maxLength={200} value={reason} error={wrong.reason} onChange={(next) => { setReason(next); setWrong({ ...wrong, reason: undefined }) }} />
          <History changes={changes} of={history} />
        </div>
      )}
    </ConfirmDialog>
  )
}

/** Empty is not the same as not known: who means that says so with the box. */
function OneField({ field, now, typed, error, onChange }: { field: LotField; now: string | null; typed: string | null | undefined; error?: string; onChange: (value: string | null | undefined) => void }) {
  const name = names[field]
  const read = !typed ? undefined : field === 'lotNo' ? (isLikeBarcode(codeOf(typed)) ? 'ยาวเท่าเลขบาร์โค้ด ดูว่าไม่ได้ยิงผิดช่อง' : undefined) : wrongYear(typed) ?? (isGoodDay(typed) ? `${formatDate(typed)} บนกล่องคือ ${formatExpiry(typed)}` : undefined)
  const own = { label: name, error, autoComplete: 'off', hint: [read, `ตอนนี้: ${shown(field, now)}`].filter(Boolean).join(' · ') }
  const value = typed ?? now ?? ''
  return (
    <div className="flex flex-col">
      {typed === null ? <TextField {...own} value={null} /> : field === 'lotNo' ? <TextField {...own} autoFocus maxLength={50} value={value} onChange={onChange} /> : <DateField {...own} value={value} onChange={onChange} />}
      {(now !== null || typed === null) && <CheckboxField label={`ไม่ทราบ${name}`} checked={typed === null} onChange={(next) => onChange(next ? null : undefined)} />}
    </div>
  )
}

/** They stay apart: nobody knows that they are one. */
function Same({ lot, sameLots, hasMoreSameLots }: LotCorrected) {
  return (
    <Notice kind="warn" title="บันทึกแล้ว เลขตรงกับ Lot อื่นของสินค้านี้ ยอดไม่รวมกัน">
      <ul className="list-disc pl-5">
        {sameLots.map(({ id, lotNo, expiresOn, receivedAt, isExpiryDifferent }) => (
          <li key={id} className="wrap-anywhere">
            {lotNo} รับเข้า {formatDate(receivedAt)} · หมดอายุ {formatDate(expiresOn)} {isExpiryDifferent === null ? (expiresOn ? 'เทียบไม่ได้ เพราะไม่ทราบวันของ Lot นี้' : 'เทียบกับ Lot นี้ไม่ได้ เพราะไม่ทราบวัน') : isExpiryDifferent ? 'ต่างกัน อาจมีวันผิด' : 'เหมือนกัน'}{lotNo !== lot.lotNo && ' · เขียนเลขไม่เหมือนกัน อาจเป็น Lot เดียวกัน'}
          </li>
        ))}
      </ul>
      {hasMoreSameLots && <p>ยังมีอีก แสดงเฉพาะ {sameLots.length} Lot ล่าสุด</p>}
    </Notice>
  )
}

type HistoryProps = { changes: LotChange[]; of: { error: Error | null; isFetching: boolean; hasNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown; refetch: () => unknown } }

function History({ changes, of: { error, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage, refetch } }: HistoryProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  return (
    <Part title="ประวัติการแก้">
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground">{changes.length === 0 ? 'ยังไม่เคยแก้ตั้งแต่รับเข้า' : `เห็น ${changes.length} ครั้ง ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      {changes.length > 0 && (
        <ol className="flex flex-col gap-3 text-sm">
          {changes.map(({ version, at, by, reason, before, after }) => (
            <li key={version} className="wrap-anywhere">
              <p className="font-semibold">{formatDateTime(at)} · {by ?? UNKNOWN}</p>
              {fields.filter((field) => before[field] !== after[field]).map((field) => <p key={field}>{names[field]}: <bdi>{shown(field, before[field])}</bdi> → <bdi>{shown(field, after[field])}</bdi></p>)}
              <p>เหตุผล: {reason}</p>
            </li>
          ))}
        </ol>
      )}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>ประวัติที่เห็นอาจไม่ครบ</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" size="sm" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูครั้งก่อนหน้า</Button></div>}
    </Part>
  )
}
