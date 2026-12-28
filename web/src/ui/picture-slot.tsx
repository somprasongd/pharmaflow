import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Countdown, noAnswer, useAttempt, type Refusal } from './attempt'
import { Button } from './button'
import { ConfirmDialog } from './confirm-dialog'
import { FileButton } from './file-button'
import { Notice } from './notice'
import { pictureTypes, type Unusable } from './shrink'
import { forFile, isResultUnknown, Picture } from './stored-file'

type Answer = { status: number; data: unknown }
/** replaces: the picture that was on the page then, 0 for none. Another one that came since is not replaced without a word. */
type Chosen = { picture: Blob; replaces: number; /** As the page gave it then, so it tells the server what somebody saw when they picked, and not what was loaded since. */ change: Change }
type Change = (picture: Blob, replaces: number, signal: AbortSignal) => Promise<Answer>
/** The number of the picture that the server has now, 0 for none. Undefined when that did not work. */
type Reload = () => Promise<number | undefined>

type PictureSlotProps = {
  /** Its name in every sentence, such as โลโก้. */
  what: string
  /** The picture of now, 0 for none. Another picture has another number. */
  id: number
  /** What the picture of now shows, for who cannot see it. */
  words: string
  /** For useQuery: where the picture with this number is. */
  stored: (id: number) => { queryKey: readonly unknown[]; queryFn: (asked: { signal: AbortSignal }) => Promise<Blob> }
  /** Without it there is only the picture. Say on the page why it went, when it goes. */
  mayChange: boolean
  /** Which files it takes. */
  hint: string
  /** Also a button for the camera, on a device for fingers. */
  hasCamera?: boolean
  /** What to send of a file that somebody picked. */
  prepare: (file: File) => Promise<Blob | Unusable>
  change: Change
  remove: (id: number) => Promise<Answer>
  /** Who does not have it any more after that. */
  removal: string
  onReload: Reload
  /** Of the pictures here. As for Picture. */
  height?: number
  className?: string
  /** A question about the picture of now, next to it. Only while it stands: then nothing says any more that the picture was changed. isShown: somebody can see it. */
  children?: (isShown: boolean) => ReactNode
}

/** One picture of something: shows it, and lets somebody pick another one, see it before it goes, and take it away. */
export function PictureSlot({ what, id, words, stored, mayChange, hint, hasCamera, prepare, change, remove, removal, onReload, height, className, children }: PictureSlotProps) {
  const hintId = useId()
  const [chosen, setChosen] = useState<Chosen>()
  const [isOpening, setIsOpening] = useState(false)
  const [wrong, setWrong] = useState<Unusable>()
  const [removing, setRemoving] = useState<number>()
  /** Why it could not be taken away. Not with the refusals of a picture, which can still hold a pause. */
  const [stuck, setStuck] = useState<Refusal>()
  const [done, say] = useState({ text: '' })
  const setDone = (text: string) => say({ text })
  /** What was said before the page asked about the picture. It does not come back with the answer. */
  const [overtaken, setOvertaken] = useState<typeof done>()
  /** The picture that somebody could look at, or was told that it does not open. */
  const [seen, setSeen] = useState<{ id: number; isShown: boolean }>()
  const attempt = useAttempt()
  const { refusal, busy, secondsLeft } = attempt
  const sending = useRef<AbortController>(undefined)
  const endedAt = useRef(-Infinity)
  const isGone = useRef(false)
  const message = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const question = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  /** Its own dialog had the focus, and closes with what came of it. */
  const wasAsking = useRef(false)
  const problem = wrong ?? (refusal && inWords(refusal, what))
  // Whoever locks the screen or leaves the page sends nothing more.
  useEffect(() => {
    isGone.current = false
    return () => { isGone.current = true; sending.current?.abort() }
  }, [])
  /** Not away from whoever went on to something else meanwhile: what they type or scan would go nowhere. The words are read out all the same. */
  const goTo = useCallback((place: HTMLElement | null) => {
    const { activeElement: at } = document
    if (wasAsking.current || !at || at.contains(slot.current) || slot.current?.contains(at)) place?.focus()
    wasAsking.current = false
  }, [])
  useEffect(() => { if (wrong || refusal) goTo(message.current) }, [wrong, refusal, goTo])
  const changedWords = `เปลี่ยน${what}แล้ว`
  if (children && id > 0 && done.text === changedWords && overtaken !== done) setOvertaken(done)
  useEffect(() => { if (done.text) goTo((done.text === changedWords && question.current) || said.current) }, [done, changedWords, goTo])

  function start() {
    setDone('')
    setStuck(undefined)
    setWrong(undefined)
    // During the pause it stays, with the time that is left.
    if (!secondsLeft) attempt.setRefusal(undefined)
  }

  /** Asks nothing for somebody who is not there any more. */
  const reload = async () => (isGone.current ? undefined : onReload())

  async function pick(file: File) {
    start()
    setChosen(undefined)
    setIsOpening(true)
    const picture = await prepare(file)
    setIsOpening(false)
    if (picture instanceof Blob) setChosen({ picture, replaces: id, change })
    else setWrong(picture)
  }

  async function send({ picture, replaces, change: changeAsSeen }: Chosen) {
    let isSent = false
    let isUnsure = true
    let now: number | undefined
    const look = async () => { now = await reload() }
    const stop = new AbortController()
    const refused = await attempt.send(async () => {
      isSent = true
      sending.current = stop
      start()
      const answer = await changeAsSeen(picture, replaces, AbortSignal.any([stop.signal, forFile()]))
      isUnsure = isResultUnknown(answer)
      // Without the right, the buttons go with the new answer.
      if (answer.status < 300 || answer.status === 403 || answer.status === 409 || isUnsure) await look()
      return answer
    }, look)
    if (!isSent) return
    endedAt.current = performance.now()
    if (!refused) {
      setChosen(undefined)
      return setDone(now === undefined ? `เปลี่ยน${what}แล้ว แต่โหลดใหม่ไม่ได้ ที่เห็นอาจเป็นรูปเก่า` : changedWords)
    }
    const isChanged = isOtherNow(refused)
    const isOther = now !== undefined && now !== replaces
    if (now !== undefined && (isChanged || (isUnsure && isOther))) setChosen({ picture, replaces: now, change: changeAsSeen })
    if (isChanged) attempt.setRefusal(now === undefined ? changedUnseen : changed)
    else if (isUnsure) attempt.setRefusal(isOther ? maybeMine : stop.signal.aborted ? stopped : { code: 'unsure', message: refused.message })
  }

  /** The button to stop was in the same place just before: a second press on it must not throw the picture away. */
  function drop() {
    if (performance.now() - endedAt.current < 1000) return
    start()
    setChosen(undefined)
    setDone('ไม่ใช้รูปที่เลือกแล้ว')
  }

  async function takeAway(shown: number) {
    start()
    const answer = await remove(shown).catch(() => undefined)
    const refused = answer && answer.status < 300 ? undefined : (answer?.data as Refusal | undefined)?.message ? (answer?.data as Refusal) : noAnswer
    const isChanged = isOtherNow(refused)
    const isUnsure = isResultUnknown(answer)
    const now = !refused || isChanged || isUnsure || answer?.status === 403 ? await reload() : undefined
    if (refused && !isChanged && !(isUnsure && now === 0)) return setStuck(isUnsure ? { code: 'unsure', message: refused.message } : refused)
    wasAsking.current = true
    setRemoving(undefined)
    if (isChanged) attempt.setRefusal(now === undefined ? changedUnseen : changed)
    else setDone(now === undefined ? `เอา${what}ออกแล้ว แต่โหลดใหม่ไม่ได้ ที่เห็นอาจเป็นรูปเก่า` : `เอา${what}ออกแล้ว`)
  }

  const look = { height, className }
  const files = { variant: 'outline' as const, accept: pictureTypes.join(), busy: busy || isOpening, 'aria-describedby': hintId, onPick: (file: File) => void pick(file) }
  return (
    <div ref={slot} className="contents">
      {id ? <Stored key={id} {...{ id, what, words, stored, onReload, look }} onSeen={setSeen} /> : <p>ยังไม่มี{what}</p>}
      {id > 0 && children && <div ref={question} tabIndex={-1} className="rounded-md">{children(seen?.id === id && seen.isShown)}</div>}
      {mayChange && (
        <>
          {chosen && (
            <div className="flex flex-col gap-1">
              <p className="font-display text-sm font-semibold">รูปที่เลือก ยังไม่ได้ส่ง</p>
              <Picture blob={chosen.picture} words="ตัวอย่างรูปที่เลือก ยังไม่ได้ส่ง" {...look} />
            </div>
          )}
          {problem && <div ref={message} tabIndex={-1} className="rounded-md"><Notice kind="block" title={problem.title}>{problem.next}<Countdown seconds={secondsLeft} /></Notice></div>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {chosen && <Button busy={busy} disabledReason={secondsLeft ? 'รอให้ครบเวลาก่อน' : id && chosen.replaces === id && seen?.id !== id ? `รอให้${what}ตอนนี้ขึ้นก่อน` : undefined} onClick={() => void send(chosen)}>ส่งขึ้นเป็น{what}</Button>}
            {chosen && <Button variant="outline" onClick={() => (busy ? sending.current?.abort() : drop())}>{busy ? 'หยุดส่ง' : 'ไม่ใช้รูปนี้'}</Button>}
            {hasCamera && <FileButton {...files} isCamera className="pointer-fine:hidden">{chosen ? 'ถ่ายใหม่' : 'ถ่ายรูป'}</FileButton>}
            <FileButton {...files}>{chosen ? 'เลือกรูปอื่น' : id ? 'เลือกรูปใหม่' : 'เลือกรูป'}</FileButton>
            {id > 0 && !chosen && <Button variant="outline" busy={isOpening} onClick={() => { start(); setRemoving(id) }}>เอา{what}ออก</Button>}
            <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{busy ? 'กำลังส่งรูป…' : isOpening ? 'กำลังเปิดรูป…' : overtaken !== done && done.text}</p>
          </div>
          <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>
          {removing && (
            <ConfirmDialog title={`เอา${what}ออก`} description={removal} confirm="เอาออก" onConfirm={() => takeAway(removing)} onCancel={() => { start(); setRemoving(undefined) }}>
              {stuck && <Notice kind="block" title={stuck.message}>{stuck.code === 'unsure' ? 'ไม่ทราบว่าเอาออกแล้วหรือยัง กดอีกครั้งได้ ไม่มีผลสองครั้ง' : `${what}ยังอยู่ ลองอีกครั้งได้`}</Notice>}
            </ConfirmDialog>
          )}
        </>
      )}
    </div>
  )
}

/** The server has another picture than the page shows: logo_changed, picture_changed. */
const isOtherNow = (refused?: Refusal) => !!refused?.code.endsWith('_changed')
const stopped: Refusal = { code: 'stopped', message: 'หยุดส่งแล้ว' }
const changed: Refusal = { code: 'changed', message: '' }
const changedUnseen: Refusal = { ...changed, code: 'changed-unseen' }
/** Changed, and no answer came to this one. */
const maybeMine: Refusal = { ...changed, code: 'maybe-mine' }

/** What went wrong with a picture that was sent, and what to do next. */
function inWords({ code, message, fields }: Refusal, what: string): Unusable {
  const changedFirst = `${what}เปลี่ยนไปก่อนแล้ว ครั้งนี้จึงยังไม่ได้ทำอะไร`
  if (fields?.length || code === 'not_this_type') return { title: fields?.[0]?.message ?? message, next: `${what}ยังไม่เปลี่ยน เลือกรูปอื่น` }
  switch (code) {
    case 'unsure': return { title: message, next: `ไม่ทราบว่าเปลี่ยนแล้วหรือยัง ดู${what}ตอนนี้ด้านบน แล้วกดส่งอีกครั้งได้ ไม่ทับรูปที่คนอื่นเปลี่ยน` }
    case 'maybe-mine': return { title: `${what}เปลี่ยนแล้ว อาจเป็นรูปที่ส่งครั้งนี้`, next: `ไม่ได้คำตอบว่าครั้งนี้สำเร็จหรือไม่ ดู${what}ตอนนี้ด้านบนก่อน ถ้าใช่รูปที่ต้องการแล้ว ไม่ต้องส่งอีก` }
    case 'changed': return { title: changedFirst, next: `อาจมีคนเปลี่ยน หรือครั้งก่อนของคุณสำเร็จแล้ว ดู${what}ตอนนี้ด้านบนก่อน ถ้ายังต้องการเปลี่ยน ให้กดอีกครั้ง` }
    case 'changed-unseen': return { title: changedFirst, next: `โหลด${what}ตอนนี้ไม่ได้ กดอีกครั้งเพื่อลองใหม่ ยังไม่ทับรูปที่คุณไม่ได้เห็น` }
    case 'stopped': return { title: message, next: `ถ้ารูปไปถึงครบก่อนหยุด ${what}อาจเปลี่ยนแล้ว ดู${what}ตอนนี้ด้านบน รูปที่เลือกยังอยู่ ส่งอีกครั้งได้` }
    case 'too_many_logos':
    case 'too_many_pictures': return { title: message, next: `${what}ยังไม่เปลี่ยน รูปที่เลือกยังอยู่` }
    default: return { title: message, next: `${what}ยังไม่เปลี่ยน รูปที่เลือกยังอยู่ กดส่งอีกครั้งได้` }
  }
}

type StoredProps = Pick<PictureSlotProps, 'id' | 'what' | 'words' | 'stored'> & { onReload: Reload; look: Pick<PictureSlotProps, 'height' | 'className'>; onSeen: (seen: { id: number; isShown: boolean }) => void }

function Stored({ id, what, words, stored, onReload, look, onSeen }: StoredProps) {
  const { data, error, isFetching, refetch } = useQuery({ ...stored(id), retry: false, networkMode: 'always', staleTime: Infinity }) // another picture has another number
  const tell = useCallback((isShown: boolean) => onSeen({ id, isShown }), [id, onSeen])
  useEffect(() => { if (error) tell(false) }, [error, tell])
  if (data) return (
    <div className="flex flex-col gap-1">
      <p className="font-display text-sm font-semibold">{what}ตอนนี้</p>
      <Picture blob={data} words={words} onShown={tell} {...look} />
    </div>
  )
  if (!error) return <p role="status" className="text-muted-foreground">กำลังโหลดรูป…</p>
  // The picture may be another one by now.
  return <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void onReload().then(() => refetch())}>โหลดใหม่</Button>}>มี{what}แล้ว แต่เปิดรูปไม่ได้</Notice>
}
