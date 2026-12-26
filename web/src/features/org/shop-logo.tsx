import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Shop } from '@/api/api.gen.schemas'
import { changeShopLogo, getFile, getGetFileQueryKey } from '@/api/files'
import { removeShopLogo } from '@/api/org'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { FileButton } from '@/ui/file-button'
import { Notice } from '@/ui/notice'
import { Countdown, inTime, noAnswer, useAttempt, type Refusal } from './attempt'
import { card } from './card'
import { loaded } from './shop-form'
import { useShop } from './shop-page'

/** The server takes the same, and looks into the file too: internal/platform/files/accept.go. */
const types = ['image/jpeg', 'image/png', 'image/webp']
const maxSize = 10 * 1024 * 1024
/** The server stops after a minute, and says so. */
const forFile = () => AbortSignal.timeout(75_000)

/** Undefined when that did not work. */
type Reload = () => Promise<Shop | undefined>
/** replaces: the logo that was on the page then, 0 for none. Another one that came since is not replaced without a word. */
type Chosen = { file: File; replaces: number }

/** What is wrong with the shop itself, and that somebody has no right any more, stands above: ShopForms. */
export function ShopLogo() {
  const { data: shop, refetch } = useShop()
  const load = async () => { const { isSuccess, data } = await refetch(); return isSuccess ? data : undefined }
  return shop && <LogoCard shop={shop} onReload={load} />
}

function LogoCard({ shop: { printed, forms }, onReload }: { shop: Shop; onReload: Reload }) {
  const { logoId } = printed
  const id = useId()
  const [chosen, setChosen] = useState<Chosen>()
  const [wrong, setWrong] = useState('')
  const [removing, setRemoving] = useState<number>()
  /** Why it could not be taken away. Not with the refusals of a picture, which can still hold a pause. */
  const [stuck, setStuck] = useState<Refusal>()
  const [done, setDone] = useState('')
  /** The logo that somebody could look at, or was told that it does not open. */
  const [seen, setSeen] = useState<number>()
  const attempt = useAttempt()
  const { refusal, busy, secondsLeft } = attempt
  const sending = useRef<AbortController>(undefined)
  const endedAt = useRef(-Infinity)
  const isGone = useRef(false)
  const message = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const problem = wrong ? { title: wrong, next: 'ยังไม่ได้ส่งอะไร เลือกรูปอื่น' } : refusal && inWords(refusal)
  // Whoever locks the screen or leaves the page sends nothing more.
  useEffect(() => {
    isGone.current = false
    return () => { isGone.current = true; sending.current?.abort() }
  }, [])
  useEffect(() => { if (wrong || refusal) message.current?.focus() }, [wrong, refusal])
  useEffect(() => { if (done) said.current?.focus() }, [done])

  function start() {
    setDone('')
    setStuck(undefined)
    setWrong('')
    // During the pause it stays, with the time that is left.
    if (!secondsLeft) attempt.setRefusal(undefined)
  }

  /** Asks nothing for somebody who is not there any more. */
  const reload = async () => (isGone.current ? undefined : onReload())

  async function pick(file: File) {
    start()
    setChosen(undefined)
    if (!types.includes(file.type)) return setWrong('ไฟล์นี้ไม่ใช่รูป JPEG, PNG หรือ WebP')
    if (file.size > maxSize) return setWrong('รูปนี้ใหญ่เกิน 10 MB')
    const isPicture = await createImageBitmap(file).then((bitmap) => { bitmap.close(); return true }, () => false)
    if (!isPicture) return setWrong('เปิดรูปนี้ไม่ได้ ไฟล์อาจเสียหรือไม่ใช่รูป')
    setChosen({ file, replaces: logoId ?? 0 })
  }

  async function send({ file, replaces }: Chosen) {
    let isSent = false
    let isUnsure = true
    let now: Shop | undefined
    const look = async () => { now = await reload() }
    const stop = new AbortController()
    const refused = await attempt.send(async () => {
      isSent = true
      sending.current = stop
      start()
      const answer = await changeShopLogo(file, { replaces }, { headers: { 'Content-Type': file.type }, signal: AbortSignal.any([stop.signal, forFile()]) })
      isUnsure = isResultUnknown(answer)
      // Without the right, the buttons go with the new answer.
      if (answer.status < 300 || answer.status === 403 || answer.status === 409 || isUnsure) await look()
      return answer
    }, look)
    if (!isSent) return
    endedAt.current = performance.now()
    if (!refused) {
      setChosen(undefined)
      return setDone(now ? 'เปลี่ยนโลโก้แล้ว' : 'เปลี่ยนโลโก้แล้ว แต่โหลดใหม่ไม่ได้ ที่เห็นอาจเป็นรูปเก่า')
    }
    const current = now && (now.printed.logoId ?? 0)
    const isOther = current !== undefined && current !== replaces
    if (current !== undefined && (refused.code === 'logo_changed' || (isUnsure && isOther))) setChosen({ file, replaces: current })
    if (refused.code === 'logo_changed') attempt.setRefusal(current === undefined ? changedUnseen : changed)
    else if (isUnsure) attempt.setRefusal(isOther ? maybeMine : stop.signal.aborted ? stopped : { code: 'unsure', message: refused.message })
  }

  /** The button to stop was in the same place just before: a second press on it must not throw the picture away. */
  function drop() {
    if (performance.now() - endedAt.current < 1000) return
    start()
    setChosen(undefined)
    setDone('ไม่ใช้รูปที่เลือกแล้ว')
  }

  async function remove(shown: number) {
    start()
    const answer = await removeShopLogo({ logoId: shown }, inTime()).catch(() => undefined)
    const refused = answer && answer.status < 300 ? undefined : (answer?.data as Refusal | undefined)?.message ? (answer?.data as Refusal) : noAnswer
    const isChanged = refused?.code === 'logo_changed'
    const isUnsure = isResultUnknown(answer)
    const now = !refused || isChanged || isUnsure || answer?.status === 403 ? await reload() : undefined
    if (refused && !isChanged && !(isUnsure && now && !now.printed.logoId)) return setStuck(isUnsure ? { code: 'unsure', message: refused.message } : refused)
    setRemoving(undefined)
    if (isChanged) attempt.setRefusal(now ? changed : changedUnseen)
    else setDone(now ? 'เอาโลโก้ออกแล้ว' : 'เอาโลโก้ออกแล้ว แต่โหลดใหม่ไม่ได้ ที่เห็นอาจเป็นรูปเก่า')
  }

  const notice = problem && <Notice kind="block" title={problem.title}>{problem.next}<Countdown seconds={secondsLeft} /></Notice>
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="text-lg font-semibold">โลโก้ของร้าน</h2>
      <p className="text-md text-muted-foreground">ตอนนี้แสดงที่หน้านี้เท่านั้น ยังไม่พิมพ์บนใบเสร็จ</p>
      {logoId ? <Logo key={logoId} id={logoId} words={`โลโก้ของ ${printed.name} ตอนนี้`} onReload={onReload} onSeen={setSeen} /> : <p>ยังไม่มีโลโก้</p>}
      {forms && (
        <>
          {chosen && (
            <div className="flex flex-col gap-1">
              <p className="font-display text-sm font-semibold">รูปที่เลือก ยังไม่ได้ส่ง</p>
              <Picture blob={chosen.file} words="ตัวอย่างรูปที่เลือก ยังไม่ได้ส่ง" />
            </div>
          )}
          {notice && <div ref={message} tabIndex={-1} className="rounded-md">{notice}</div>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {chosen && <Button busy={busy} disabledReason={secondsLeft ? 'รอให้ครบเวลาก่อน' : logoId && chosen.replaces === logoId && seen !== logoId ? 'รอให้โลโก้ตอนนี้ขึ้นก่อน' : undefined} onClick={() => void send(chosen)}>ส่งขึ้นเป็นโลโก้</Button>}
            {chosen && <Button variant="outline" onClick={() => (busy ? sending.current?.abort() : drop())}>{busy ? 'หยุดส่ง' : 'ไม่ใช้รูปนี้'}</Button>}
            <FileButton variant="outline" accept={types.join()} busy={busy} aria-describedby={`${id}hint`} onPick={(file) => void pick(file)}>{chosen ? 'เลือกรูปอื่น' : logoId ? 'เลือกรูปใหม่' : 'เลือกรูป'}</FileButton>
            {logoId && !chosen && <Button variant="outline" onClick={() => { start(); setRemoving(logoId) }}>เอาโลโก้ออก</Button>}
            <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{busy ? 'กำลังส่งรูป…' : done}</p>
          </div>
          <p id={`${id}hint`} className="text-xs text-muted-foreground">รูป JPEG, PNG หรือ WebP ไม่เกิน 10 MB</p>
          {removing && (
            <ConfirmDialog title="เอาโลโก้ของร้านออก" description="ทุกเครื่องของสาขานี้จะไม่เห็นโลโก้นี้อีก ถ้าจะใช้ใหม่ต้องส่งรูปขึ้นอีกครั้ง" confirm="เอาออก" onConfirm={() => remove(removing)} onCancel={() => { start(); setRemoving(undefined) }}>
              {stuck && <Notice kind="block" title={stuck.message}>{stuck.code === 'unsure' ? 'ไม่ทราบว่าเอาออกแล้วหรือยัง กดอีกครั้งได้ ไม่มีผลสองครั้ง' : 'โลโก้ยังอยู่ ลองอีกครั้งได้'}</Notice>}
            </ConfirmDialog>
          )}
        </>
      )}
    </section>
  )
}

const stopped: Refusal = { code: 'stopped', message: 'หยุดส่งแล้ว' }
const changed: Refusal = { code: 'changed', message: 'โลโก้เปลี่ยนไปก่อนแล้ว ครั้งนี้จึงยังไม่ได้ทำอะไร' }
const changedUnseen: Refusal = { ...changed, code: 'changed-unseen' }
/** Changed, and no answer came to this one. */
const maybeMine: Refusal = { code: 'maybe-mine', message: 'โลโก้เปลี่ยนแล้ว อาจเป็นรูปที่ส่งครั้งนี้' }

/** With these the server says that it did nothing. After any other failure of its own nobody knows, as without an answer. */
const surelyNot = ['files_unavailable', 'files_busy', 'upload_slow']
const isResultUnknown = (answer?: { status: number; data: unknown }) => {
  const { message, code } = (answer?.data ?? {}) as Partial<Refusal>
  return !answer || (answer.status >= 300 && !message) || (answer.status >= 500 && !surelyNot.includes(code ?? ''))
}

/** What went wrong with a picture that was sent, and what to do next. */
function inWords(refusal: Refusal): { title: string; next: string } {
  const { code, message, fields } = refusal
  const next = () => {
    if (fields?.length || code === 'not_this_type') return 'โลโก้ยังไม่เปลี่ยน เลือกรูปอื่น'
    switch (code) {
      case 'unsure': return 'ไม่ทราบว่าเปลี่ยนแล้วหรือยัง ดูโลโก้ตอนนี้ด้านบน แล้วกดส่งอีกครั้งได้ ไม่ทับรูปที่คนอื่นเปลี่ยน'
      case 'maybe-mine': return 'ไม่ได้คำตอบว่าครั้งนี้สำเร็จหรือไม่ ดูโลโก้ตอนนี้ด้านบนก่อน ถ้าใช่รูปที่ต้องการแล้ว ไม่ต้องส่งอีก'
      case 'changed': return 'อาจมีคนเปลี่ยน หรือครั้งก่อนของคุณสำเร็จแล้ว ดูโลโก้ตอนนี้ด้านบนก่อน ถ้ายังต้องการเปลี่ยน ให้กดอีกครั้ง'
      case 'changed-unseen': return 'โหลดโลโก้ตอนนี้ไม่ได้ กดอีกครั้งเพื่อลองใหม่ ยังไม่ทับรูปที่คุณไม่ได้เห็น'
      case 'stopped': return 'ถ้ารูปไปถึงครบก่อนหยุด โลโก้อาจเปลี่ยนแล้ว ดูโลโก้ตอนนี้ด้านบน รูปที่เลือกยังอยู่ ส่งอีกครั้งได้'
      case 'too_many_logos': return 'โลโก้ยังไม่เปลี่ยน รูปที่เลือกยังอยู่'
      default: return 'โลโก้ยังไม่เปลี่ยน รูปที่เลือกยังอยู่ กดส่งอีกครั้งได้'
    }
  }
  return { title: fields?.[0]?.message ?? message, next: next() }
}

/** The generated function reads every answer as a Blob, also a refusal. */
async function readable(asked: ReturnType<typeof getFile>) {
  const answer = await asked
  return answer.status === 200 ? answer : { ...answer, data: JSON.parse(await (answer.data as unknown as Blob).text()) as unknown }
}

/** Kept only with the other loaded data, which the gate throws away when the screen locks or somebody else comes. */
function Logo({ id, words, onReload, onSeen }: { id: number; words: string; onReload: Reload; onSeen: (id: number) => void }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getGetFileQueryKey('logo', id) as readonly unknown[],
    queryFn: () => loaded(readable(getFile('logo', id, { signal: forFile() }))),
    retry: false,
    networkMode: 'always',
    staleTime: Infinity, // another picture has another number
  })
  const tell = useCallback(() => onSeen(id), [id, onSeen])
  useEffect(() => { if (error) tell() }, [error, tell])
  if (data) return (
    <div className="flex flex-col gap-1">
      <p className="font-display text-sm font-semibold">โลโก้ตอนนี้</p>
      <Picture blob={data} words={words} onShown={tell} />
    </div>
  )
  if (!error) return <p role="status" className="text-muted-foreground">กำลังโหลดรูป…</p>
  // The logo may be another one by now.
  return <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void onReload().then(() => refetch())}>โหลดใหม่</Button>}>มีโลโก้แล้ว แต่เปิดรูปไม่ได้</Notice>
}

/** Twice the height on the page, for a sharp screen. */
const height = 320
/** Drawn here and not given to the browser as an address, so the page needs no right to show a blob: (pageMay in internal/server). */
/** onShown: it is there, or that it cannot be opened. */
function Picture({ blob, words, onShown }: { blob: Blob; words: string; onShown?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [isBroken, setBroken] = useState(false)
  useEffect(() => {
    let isOver = false
    createImageBitmap(blob).then((bitmap) => {
      const place = canvas.current
      const pen = place?.getContext('2d')
      if (!isOver && place && pen) {
        const scale = Math.min(1, height / bitmap.height, (height * 4) / bitmap.width)
        place.width = Math.max(1, Math.round(bitmap.width * scale))
        place.height = Math.max(1, Math.round(bitmap.height * scale))
        // As on paper, whatever the colours of the screen are: a logo without a background can be black.
        pen.fillStyle = 'white'
        pen.fillRect(0, 0, place.width, place.height)
        pen.imageSmoothingQuality = 'high'
        pen.drawImage(bitmap, 0, 0, place.width, place.height)
      }
      bitmap.close()
    }).catch(() => { if (!isOver) setBroken(true) }).finally(() => { if (!isOver) onShown?.() })
    return () => { isOver = true }
  }, [blob, onShown])
  if (isBroken) return <p>เปิดรูปไม่ได้ ไฟล์อาจเสีย</p>
  return <canvas ref={canvas} role="img" aria-label={words} className="max-h-40 max-w-full self-start rounded-sm border border-border" />
}
