import { useQuery } from '@tanstack/react-query'
import { CircleQuestionMark, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Problem, UnconfirmedAnswerKind, UnconfirmedTopic, Unlock } from '@/api/api.gen.schemas'
import { answerUnconfirmed, closeUnconfirmed, getListStaffQueryKey, getListUnconfirmedQueryKey, listRights, listStaff, listUnconfirmed, openUnconfirmed } from '@/api/org'
import { inTime, useAttempt, type Refusal } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { PinPad } from '@/ui/pin-pad'
import { isResultUnknown } from '@/ui/stored-file'
import { UNKNOWN } from '@/ui/unknown'
import { textIn } from './settings-info'
import { loaded } from './shop-form'
import { NoRight } from './shop-page'
import { formOf, holds } from './staff-form'
import { AttachFile, ShowFile, StoredFiles } from './topic-files'

/** Undefined when that did not work. */
type Reload = () => Promise<UnconfirmedTopic[] | undefined>
/** isUnsure: nobody knows whether the server did it. now: the topic as it is after that, or undefined. */
type Result = { refused?: Refusal; isUnsure: boolean; now?: UnconfirmedTopic }
/** With a version it is done, and only true while the topic has that version. */
type Said = { kind?: 'block' | 'unknown'; title: string; text?: string; version?: number }

const answers: [UnconfirmedAnswerKind, string][] = [['can', 'ทำได้'], ['conditional', 'มีเงื่อนไข'], ['cannot', 'ทำไม่ได้']]
/** The words of the server stand at the pad, where another PIN can be typed. After anything else what holds now is loaded. */
const aboutPin = ['wrong_pin', 'pin_paused', 'no_pin', 'not_pharmacist', 'not_found']
const unsure = 'ไม่ได้คำตอบจากเซิร์ฟเวอร์ ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่'
const lookFirst = (now?: UnconfirmedTopic) => (now ? 'โหลดสถานะตอนนี้มาแล้ว ดูก่อนกดอีกครั้ง' : 'โหลดสถานะตอนนี้ไม่ได้ กด “ลองใหม่” ด้านบนเพื่อดูก่อน')
const changedSince: Said = { kind: 'unknown', title: 'เซิร์ฟเวอร์รับแล้ว แต่มีคนเปลี่ยนเรื่องนี้ต่อจากนั้น', text: 'ดูสถานะตอนนี้ด้านบน' }
/** isOpen: what it has to be now, or somebody else was quicker than the loading. */
const done = (title: string, now?: UnconfirmedTopic, isOpen = now?.isOpen): Said => (now ? (now.isOpen === isOpen ? { title, version: now.version } : changedSince) : { kind: 'unknown', title: 'เซิร์ฟเวอร์รับแล้ว แต่โหลดสถานะตอนนี้ไม่ได้', text: 'กด “ลองใหม่” ด้านบนเพื่อดู' })

const notKnown = 'border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground'

/** What nobody has confirmed that a shop may do. Only for who may manage it: the server refuses anybody else. isOpen: somebody looks at it. */
export function Topics({ isOpen }: { isOpen: boolean }) {
  const { data, error, dataUpdatedAt, isFetching, refetch } = useQuery({ queryKey: [...getListUnconfirmedQueryKey(), 'page'], queryFn: () => loaded(listUnconfirmed(inTime())), retry: false, networkMode: 'always', enabled: isOpen })
  const onReload: Reload = async () => { const { isSuccess, data: fresh } = await refetch(); return isSuccess ? fresh : undefined }
  if (error?.cause === 'forbidden') return <NoRight />
  return (
    <>
      {!data && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {error && <Notice kind="unknown" title="ไม่ทราบว่าเรื่องใดเปิดหรือปิดอยู่" actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{error.message}</Notice>}
      {data && <p className="text-muted-foreground">เรื่องราคาและส่วนลดของยามีผลที่เครื่องขายเมื่อเครื่องนั้นรับข้อมูลใหม่ · ทรามาดอลยังขายไม่ได้แม้เปิดแล้ว เพราะโปรแกรมยังไม่มีกติกาของยานี้</p>}
      {data?.map((topic) => <Topic key={topic.key} topic={topic} isUnknown={!!error} loadedAt={dataUpdatedAt} onReload={onReload} />)}
    </>
  )
}

/** Sends one thing at a time, and then loads what holds now. Nothing is sent again without somebody who presses. */
function useAsk(key: string, onReload: Reload) {
  const attempt = useAttempt()
  // Whoever locked the screen or left the page asks nothing more: somebody else may be there by now.
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  /** Undefined: not sent. */
  async function ask(request: () => Promise<{ status: number; data: unknown }>): Promise<Result | undefined> {
    let result: Result | undefined
    const load = async (isUnsure: boolean) => { result = { isUnsure, now: isGone.current ? undefined : (await onReload())?.find((each) => each.key === key) } }
    const refused = await attempt.send(async () => {
      const answer = await request()
      const { code = '' } = (answer.data ?? {}) as Partial<Problem>
      if (aboutPin.includes(code)) result = { isUnsure: false }
      else await load(isResultUnknown(answer))
      return answer
    }, async () => { if (!result) await load(true) })
    return result && { ...result, refused }
  }
  return { ask, attempt }
}

/** loadedAt: when the topic was last loaded. What was said before that is about an older state. */
type TopicProps = { topic: UnconfirmedTopic; isUnknown: boolean; loadedAt: number; onReload: Reload }

function Topic({ topic, isUnknown, loadedAt, onReload }: TopicProps) {
  const id = useId()
  const { ask, attempt: { busy } } = useAsk(topic.key, onReload)
  // On its own: the pause after too many files must not stop closing the topic.
  const sender = useAsk(topic.key, onReload)
  const [asking, setAsking] = useState<'open' | 'answer' | 'file'>()
  const [showing, setShowing] = useState<{ id: number; words: string }>()
  const [said, setSaid] = useState<Said & { at: number }>()
  const place = useRef<HTMLDivElement>(null)
  // After the dialog, which gives the focus back to its button in a microtask of its own.
  useEffect(() => { if (said) queueMicrotask(() => place.current?.focus()) }, [said])
  const { key, title, isOpen, isConfirmed, lastAnswer, answers: [last] } = topic
  const say = (what: Said) => setSaid({ ...what, at: Date.now() })

  function start(what: typeof asking) {
    setSaid(undefined)
    setAsking(what)
  }
  function end(what: Said) {
    setAsking(undefined)
    say(what)
  }
  async function close() {
    start(undefined)
    const result = await ask(() => closeUnconfirmed({ key }, inTime()))
    if (!result) return
    const { refused, now } = result
    say(result.isUnsure ? { kind: 'unknown', title: unsure, text: lookFirst(now) } : refused ? { kind: 'block', title: refused.message, text: 'ครั้งนี้ไม่ได้ปิด' } : done('ปิดแล้ว', now, false))
  }
  async function attach(answer: number, request: Parameters<typeof sender.ask>[0]) {
    const result = await sender.ask(request)
    if (!result) return
    const { refused, isUnsure, now } = result
    if (!refused) end(now && now.answers[0]?.id !== answer ? { kind: 'unknown', title: 'เซิร์ฟเวอร์เก็บไฟล์แล้ว แต่มีคนบันทึกคำตอบใหม่ต่อจากนั้น', text: 'ไฟล์อยู่กับคำตอบก่อนหน้า ดูคำตอบล่าสุดด้านบน' } : done('แนบไฟล์แล้ว', now))
    else if (isUnsure) end({ kind: 'unknown', title: unsure, text: now ? 'โหลดสถานะตอนนี้มาแล้ว ถ้าไฟล์ขึ้นในรายการแล้ว ไม่ต้องแนบอีก' : lookFirst() })
    else if (refused.code === 'changed') end({ kind: 'block', title: 'มีคนแนบไฟล์หรือบันทึกคำตอบไปก่อน หรือครั้งก่อนของคุณสำเร็จแล้ว', text: `ครั้งนี้ไม่ได้แนบ ${lookFirst(now)}` })
  }
  return (
    <article aria-labelledby={id} className="flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={id} className="font-display font-semibold">{title}</h3>
        <span className={`rounded-sm border px-2 text-sm ${isUnknown ? notKnown : isOpen ? 'border-input font-semibold' : 'border-border text-muted-foreground'}`}>{isUnknown ? UNKNOWN : isOpen ? 'เปิดอยู่' : 'ปิดอยู่'}</span>
        {(!isConfirmed || isUnknown) && <span className={`inline-flex items-center gap-1 rounded-sm border px-2 text-sm font-semibold ${notKnown}`}><CircleQuestionMark className="size-4" />ยังไม่ยืนยัน</span>}
      </div>
      {!isUnknown && <State topic={topic} />}
      {!isUnknown && last && <StoredFiles title={title} files={last.files} onShow={setShowing} />}
      <details>
        <summary className="min-h-control-sm cursor-pointer content-center self-start text-link">ระวังอะไร และถามใคร</summary>
        <Warning topic={isUnknown ? { ...topic, isConfirmed: false } : topic} />
      </details>
      {/* Always there, so a screen reader hears the words arrive. */}
      <div ref={place} tabIndex={-1} className={said ? 'rounded-md' : 'absolute'}>
        <p role="status" className="text-md">{!isUnknown && said?.version === topic.version && said.title}</p>
        {said?.kind && loadedAt <= said.at && <Notice kind={said.kind} title={said.title}>{said.text}</Notice>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* What nobody knows can always be closed: that is what is safe. */}
        {isOpen || isUnknown
          ? <Button variant="outline" aria-label={`ปิด ${title}`} busy={busy} onClick={() => void close()}>{busy ? 'กำลังปิด…' : 'ปิด'}</Button>
          : <Button variant="outline" aria-label={`เปิด ${title}`} disabledReason={lastAnswer === 'cannot' ? 'คำตอบล่าสุดคือทำไม่ได้ เปิดได้เมื่อบันทึกคำตอบใหม่ว่าทำได้หรือมีเงื่อนไข' : undefined} onClick={() => start('open')}>เปิด</Button>}
        {!isUnknown && <Button variant="outline" aria-label={`บันทึกคำตอบ ${title}`} busy={busy} onClick={() => start('answer')}>บันทึกคำตอบ</Button>}
        {!isUnknown && last && <Button variant="outline" aria-label={`แนบไฟล์ ${title}`} busy={busy} onClick={() => { if (!sender.attempt.secondsLeft) sender.attempt.setRefusal(undefined); start('file') }}>แนบไฟล์</Button>}
      </div>
      {asking === 'open' && <OpenTopic topic={topic} onReload={onReload} onEnd={end} onCancel={() => setAsking(undefined)} />}
      {asking === 'answer' && <AnswerTopic topic={topic} loadedAt={loadedAt} onReload={onReload} onEnd={end} onCancel={() => setAsking(undefined)} onClose={() => void close()} />}
      {asking === 'file' && <AttachFile topic={topic} attempt={sender.attempt} onSend={attach} onCancel={() => setAsking(undefined)} />}
      {showing && <ShowFile {...showing} onClose={() => setShowing(undefined)} />}
    </article>
  )
}

/** Who did what, and what the shop was told. */
function State({ topic: { isOpen, whileClosed, isConfirmed, missing, lastChange, answers: [last] } }: { topic: UnconfirmedTopic }) {
  return (
    <div className="flex flex-col gap-1 text-md wrap-anywhere">
      {!isOpen && <p>ตอนนี้: {whileClosed}</p>}
      <p>{lastChange ? `${isOpen ? 'เปิด' : 'ปิด'}โดย ${lastChange.by} · ${formatDateTime(lastChange.at)}${lastChange.reason ? ` · เหตุผล: ${lastChange.reason}` : ''}` : 'ยังไม่เคยมีใครเปิด'}</p>
      {!last && <p>ยังไม่มีคำตอบ</p>}
      {last && (
        <>
          {/* With a letter it says that there is one and no more: whether that makes it legal is not for the program to say. */}
          <p>{isConfirmed ? <strong>มีคำตอบเป็นหนังสือ จาก {last.answeredBy} เมื่อ {formatDate(last.answeredOn)}</strong> : <>คำตอบล่าสุดที่ร้านได้มา: <strong>{textIn(answers, last.answer)}</strong></>}{last.condition && ` · เงื่อนไข: ${last.condition}`}</p>
          {!isConfirmed && (
            <p><strong>ยังขึ้นว่า “ยังไม่ยืนยัน” เพราะ:</strong> {[
              ...(last.answer === 'cannot' ? ['คำตอบล่าสุดคือทำไม่ได้'] : []),
              ...(missing.includes('letterNo') ? ['ไม่มีเลขที่หนังสือ ให้บันทึกคำตอบใหม่พร้อมเลขที่ก่อน แล้วแนบไฟล์กับคำตอบใหม่'] : []),
              ...(missing.includes('file') ? ['ยังไม่มีไฟล์ของหนังสือ'] : []),
            ].join(' · ') || UNKNOWN}</p>
          )}
          <p>ข้อความที่ร้านบันทึก: {last.message}</p>
          <p className="text-sm">{!isConfirmed && `ใครตอบ: ${last.answeredBy} · วันที่ได้คำตอบ: ${formatDate(last.answeredOn)} · `}เลขที่หนังสือ: {last.letterNo ?? UNKNOWN} · บันทึกโดย {last.savedBy}</p>
        </>
      )}
    </div>
  )
}

/** The words are those of the server. */
function Warning({ topic: { isConfirmed, careful, unknown, ask, sources } }: { topic: UnconfirmedTopic }) {
  return (
    <Notice kind="warn" title={isConfirmed ? 'ที่ต้องระวังในเรื่องนี้' : 'ยังไม่มีคนยืนยันเรื่องนี้'} quiet>
      <p><strong>ระวัง:</strong> {careful}</p>
      <p><strong>ยังไม่รู้:</strong> {unknown}</p>
      <p><strong>ถามใคร:</strong> {ask}</p>
      <p className="wrap-anywhere"><strong>แหล่งอ้างอิง:</strong> {sources.map(({ name, url }, at) => <span key={url}>{at > 0 && ' · '}<a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-3">{name} (เปิดหน้าต่างใหม่)</a></span>)}</p>
    </Notice>
  )
}

type AskProps = Pick<TopicProps, 'topic' | 'onReload'> & { onEnd: (what: Said) => void; onCancel: () => void }

function OpenTopic({ topic, onReload, onEnd, onCancel }: AskProps) {
  // The one that somebody reads here. A newer one is refused, and then shown.
  const [{ key, version, title, whileClosed }] = useState(topic)
  const [reason, setReason] = useState('')

  function onResult({ refused, isUnsure, now }: Result) {
    if (!refused) onEnd(done('เปิดแล้ว', now, true))
    else if (isUnsure) onEnd({ kind: 'unknown', title: unsure, text: lookFirst(now) })
    else if (['changed', 'already_open', 'answered_no'].includes(refused.code)) onEnd({ kind: 'block', title: refused.code === 'changed' ? 'มีคนแก้เรื่องนี้ไปก่อน' : refused.message, text: `ครั้งนี้ไม่ได้เปิด ${lookFirst(now)}` })
    else return refused
  }
  return (
    <Decide topic={topic} title={`เปิด: ${title}`} confirm="เปิดเรื่องนี้" startAtTop onReload={onReload} onResult={onResult} onCancel={onCancel}
      missing={(): Record<string, string> => (reason.trim() ? {} : { reason: 'ใส่เหตุผล' })}
      request={(pharmacist, options) => openUnconfirmed({ key, version, reason, pharmacist }, options)}
      about={<><Warning topic={topic} /><p>ถ้าปิดไว้: {whileClosed}</p></>}
      decided={[`เหตุผลที่เปิด: ${reason}`]}
    >
      {(wrong) => <TextField label="เหตุผลที่เปิด" autoComplete="off" hint="เก็บไว้พร้อมชื่อและเวลา ห้ามใส่ข้อมูลลูกค้า" value={reason} onChange={setReason} error={wrong.reason} />}
    </Decide>
  )
}

/** onClose: closes the topic instead. */
function AnswerTopic({ topic, loadedAt, onReload, onEnd, onCancel, onClose }: AskProps & { loadedAt: number; onClose: () => void }) {
  const [seen, setSeen] = useState(topic)
  const [form, setForm] = useState({ answer: '', condition: '', answeredBy: '', answeredOn: '', letterNo: '', message: '' })
  const [problem, setProblem] = useState<{ at: number; kind: 'block' | 'unknown'; title: string; text: string; mayBeOpen: boolean; isLoaded: boolean }>()
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => { if (problem) place.current?.focus() }, [problem])
  // Loaded again since: only that it is still open, against the answer, has to be said on.
  const isReloaded = !!problem && loadedAt > problem.at
  const shown = problem && (!isReloaded || (problem.mayBeOpen && topic.isOpen)) ? problem : undefined
  const isKnown = isReloaded || !!problem?.isLoaded
  const { answer, condition, answeredBy, answeredOn, letterNo, message } = form
  const put = (name: keyof typeof form) => (value: string) => setForm((now) => ({ ...now, [name]: value }))

  function missing() {
    setProblem(undefined)
    const empty = Object.entries({ answer: 'เลือกคำตอบ', condition: 'เขียนเงื่อนไข', answeredBy: 'ใส่ว่าใครตอบ', answeredOn: 'ใส่วันที่ได้คำตอบ', message: 'ใส่ข้อความของคำตอบ' })
    return Object.fromEntries(empty.filter(([name]) => !form[name as keyof typeof form].trim() && (name !== 'condition' || answer === 'conditional')))
  }
  function onResult({ refused, isUnsure, now }: Result) {
    if (!refused) return onEnd(done('บันทึกคำตอบแล้ว', now))
    const { code } = refused
    if (!isUnsure && code !== 'changed' && code !== 'newer_answer') return refused
    // Sent again after no answer, the old version finds out whether somebody else was in between.
    if (now && !isUnsure) setSeen(now)
    const mayBeOpen = code === 'newer_answer' && answer === 'cannot' && now?.isOpen !== false
    const text = code === 'newer_answer' ? '' : now ? 'ดูสถานะตอนนี้ก่อน ที่พิมพ์ไว้ยังอยู่ ถ้ายังต้องบันทึก กดอีกครั้ง' : 'โหลดสถานะตอนนี้ไม่ได้ ที่พิมพ์ไว้ยังอยู่'
    setProblem({ at: Date.now(), kind: isUnsure ? 'unknown' : 'block', title: isUnsure ? unsure : `ไม่ได้บันทึก ${code === 'changed' ? 'มีคนแก้เรื่องนี้ไปก่อน' : refused.message}`, text, mayBeOpen, isLoaded: !!now })
  }
  return (
    <Decide topic={topic} title={`บันทึกคำตอบ: ${topic.title}`} confirm="บันทึกคำตอบ" startAtTop={!!shown} onReload={onReload} onResult={onResult} onCancel={onCancel} missing={missing}
      request={(pharmacist, options) => answerUnconfirmed({ key: topic.key, version: seen.version, answer: answer as UnconfirmedAnswerKind, condition: answer === 'conditional' ? condition : null, letterNo: letterNo.trim() || null, answeredBy, answeredOn, message, pharmacist }, options)}
      about={<p>เรื่องนี้ขึ้นว่า “ยังไม่ยืนยัน” จนกว่าจะมีเลขที่หนังสือและไฟล์ของคำตอบนี้ แนบไฟล์ได้หลังบันทึก · ถ้าคำตอบคือทำไม่ได้ ป้ายยังอยู่แม้แนบครบ</p>}
      decided={[
        `คำตอบที่ได้: ${textIn(answers, answer)}`,
        ...(answer === 'conditional' ? [`เงื่อนไข: ${condition}`] : []),
        `ใครตอบ: ${answeredBy} · วันที่ได้คำตอบ: ${formatDate(answeredOn)} · เลขที่หนังสือ: ${letterNo.trim() || UNKNOWN}`,
        `ข้อความของคำตอบ: ${message}`,
      ]}
    >
      {(wrong) => (
        <>
          {shown && (
            <div ref={place} tabIndex={-1} className="rounded-md">
              <Notice kind={shown.kind} title={shown.title} actions={shown.mayBeOpen && <Button variant="outline" onClick={onClose}>ปิดเรื่องนี้ตอนนี้</Button>}>
                {shown.mayBeOpen && <p><strong>{isKnown ? 'เรื่องนี้ยังเปิดอยู่' : 'ไม่ทราบว่าเรื่องนี้ยังเปิดอยู่หรือไม่'}</strong></p>}
                {shown.text && <p>{shown.text}</p>}
                {isKnown && <State topic={topic} />}
              </Notice>
            </div>
          )}
          <SelectField label="คำตอบที่ได้" options={[['', 'เลือกคำตอบ'], ...answers]} value={answer} hint={answer === 'cannot' ? 'บันทึกแล้วเรื่องนี้ปิดทันที' : undefined} onChange={put('answer')} error={wrong.answer} />
          {answer === 'conditional' && <TextField label="เงื่อนไข" autoComplete="off" value={condition} onChange={put('condition')} error={wrong.condition} />}
          <TextField label="ใครตอบ" autoComplete="off" hint="หน่วยงานหรือคนที่ตอบร้าน" value={answeredBy} onChange={put('answeredBy')} error={wrong.answeredBy} />
          <TextField label="วันที่ได้คำตอบ" type="date" value={answeredOn} hint={answeredOn > '2400' ? 'ปีในช่องนี้เป็น ค.ศ. เช่น 2026 คือ พ.ศ. 2569' : answeredOn ? `คือ ${formatDate(answeredOn)}` : undefined} onChange={put('answeredOn')} error={wrong.answeredOn} />
          <TextField label="เลขที่หนังสือ" autoComplete="off" hint="เว้นว่างถ้าไม่ทราบ" value={letterNo} onChange={put('letterNo')} error={wrong.letterNo} />
          <TextField label="ข้อความของคำตอบ" autoComplete="off" value={message} onChange={put('message')} error={wrong.message} />
        </>
      )}
    </Decide>
  )
}

type DecideProps = Omit<AskProps, 'onEnd'> & {
  title: string
  confirm: string
  startAtTop?: boolean
  /** What to read before it, also for the pharmacist. */
  about: ReactNode
  /** Everything that was filled in: it is saved in the name of the pharmacist. */
  decided: string[]
  /** What is not filled in, by the name of the field. */
  missing: () => Record<string, string>
  request: (pharmacist: Unlock | undefined, options: RequestInit) => Promise<{ status: number; data: unknown }>
  /** Returns the refusal that the form has to show. */
  onResult: (result: Result) => Refusal | void
  children: (wrong: Record<string, string>) => ReactNode
}

/** The form, and then the PIN of a pharmacist when the topic needs one. */
function Decide({ topic, title, confirm, startAtTop, about, decided, missing, request, onReload, onResult, onCancel, children }: DecideProps) {
  const { ask, attempt } = useAsk(topic.key, onReload)
  const [pharmacist, setPharmacist] = useState({ id: '', name: '' })
  const [isAtPin, setAtPin] = useState(false)
  const [wrong, setWrong] = useState<Record<string, string>>({})
  const [refusal, setRefusal] = useState<Refusal>()
  // The PIN is only in the request, and that ends here when the dialog goes, also when the screen locks.
  const leaving = useRef<AbortController>(undefined)
  useEffect(() => () => leaving.current?.abort(), [])
  // The warning is long, and with a keyboard nobody has to scroll to the pad.
  const pad = useRef<HTMLDivElement>(null)
  useEffect(() => { if (attempt.refusal) pad.current?.scrollIntoView({ block: 'nearest' }) }, [attempt.refusal])

  async function send(by?: Unlock, options = inTime()) {
    const result = await ask(() => request(by, options))
    if (!result || (result.refused && aboutPin.includes(result.refused.code))) return
    attempt.setRefusal(undefined)
    const mine = onResult(result) || undefined
    setAtPin(false)
    setRefusal(mine)
    setWrong(Object.fromEntries(mine?.fields?.map(({ field, message }) => [field, message]) ?? []))
  }
  async function submit() {
    const empty = { ...missing(), ...(topic.needsPharmacist && !pharmacist.id && { pharmacist: 'เลือกเภสัชกรก่อน' }) }
    setWrong(empty)
    setRefusal(undefined)
    if (Object.keys(empty).length) return
    if (topic.needsPharmacist) setAtPin(true)
    else await send()
  }
  function sendPin(pin: string) {
    leaving.current = new AbortController()
    return send({ staffId: Number(pharmacist.id), pin }, { signal: AbortSignal.any([leaving.current.signal, inTime().signal]) })
  }

  if (isAtPin) return (
    <Dialog key="pin" open onOpenChange={() => { if (!attempt.busy) onCancel() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{title}</DialogTitle>
          <IconButton label="ปิด" busy={attempt.busy} onClick={onCancel}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {about}
          <div className="wrap-anywhere">{decided.map((line) => <p key={line}>{line}</p>)}</div>
          <div ref={pad}><PinPad label={`PIN 6 หลักของ ${pharmacist.name}`} attempt={attempt} onFull={sendPin} /></div>
        </div>
        <DialogFooter><Button variant="outline" busy={attempt.busy} onClick={() => setAtPin(false)}>ย้อนกลับ</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return (
    <ConfirmDialog title={title} confirm={topic.needsPharmacist ? 'ให้เภสัชกรใส่ PIN' : confirm} startAtTop={startAtTop} onConfirm={submit} onCancel={onCancel}>
      {about}
      {children(wrong)}
      {topic.needsPharmacist && <Pharmacists value={pharmacist.id} error={wrong.pharmacist} onChange={(id, name) => { attempt.endPause(); setPharmacist({ id, name }) }} />}
      {refusal && <Notice kind="block" title={refusal.message} />}
    </ConfirmDialog>
  )
}

/** Who may do it by what the list of staff says. The server decides. */
function Pharmacists({ value, error: wrong, onChange }: { value: string; error?: string; onChange: (id: string, name: string) => void }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getListStaffQueryKey(), 'pharmacists'],
    queryFn: async () => {
      const [people, rights] = await Promise.all([loaded(listStaff(inTime())), loaded(listRights(inTime()))])
      const right = rights.find(({ id }) => id === 'enable-unverified-clinical')
      return people.filter((each) => right && each.now?.active && holds(formOf(each), right, right.licensed && !formOf(each).licenseNo)).map((each): [string, string] => [`${each.id}`, formOf(each).name])
    },
    retry: false,
    networkMode: 'always',
  })
  if (error) return <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดรายชื่อเภสัชกรไม่ได้</Notice>
  if (!data) return <p role="status" className="text-muted-foreground">กำลังโหลดรายชื่อเภสัชกร…</p>
  if (!data.length) return <Notice kind="warn" title="ยังไม่มีเภสัชกรที่ทำเรื่องนี้ได้ในสาขานี้">ต้องมีบทบาทเภสัชกรและเลขใบประกอบวิชาชีพที่หน้าพนักงาน</Notice>
  return <SelectField label="เภสัชกรที่จะใส่ PIN" options={[['', 'เลือกเภสัชกร'], ...data]} value={value} error={wrong} onChange={(id) => onChange(id, textIn(data, id))} />
}
