import { X } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { FieldProblem } from '@/api/api.gen.schemas'
import { useAnswerFocus, useGone, useTooSoon } from '@/ui/after-press'
import { resultOf, staysTyped } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { UNKNOWN } from '@/ui/unknown'

/** What stands in the fields. Empty: not known. */
export type Draft<Name extends string = string> = Record<Name, string>
type Answer = { status: number; data: unknown }
/** confirm: what the button says for a press that saves it all the same. Without it that press asks again. */
export type Doubt = { kind: 'block' | 'warn'; title: string; lines: string[]; confirm?: string }
type Message = { kind: 'block' | 'unknown' | 'warn'; title: string; lines: string[]; /** What the server has now stands in the form. */ isLoaded?: boolean }

type EditFormProps<Name extends string, Seen> = {
  title: string
  confirm: string
  /** What each field is called, also in what is said about it. */
  names: Record<Name, string>
  /** What the form begins with, and what is compared when somebody else saved first. */
  seen: Seen
  valuesOf: (seen: Seen) => Draft<Name>
  /** What can be told before anything is sent. */
  check?: (draft: Draft<Name>) => FieldProblem[]
  /** Asked before it is sent, about what may be a mistake and is no error. */
  doubt?: (draft: Draft<Name>, seen: Seen) => Promise<Doubt | undefined>
  send: (draft: Draft<Name>, seen: Seen) => Promise<Answer>
  /** What the server has now, or undefined when it cannot be loaded. Without it the same thing may simply be sent again. */
  look?: (draft: Draft<Name>) => Promise<Seen | undefined>
  /** What was typed, as the server keeps it. Only to compare, and never asked of what the server sent. */
  asKept?: (name: Name, typed: string) => string
  /** The server already has what was typed. Without it: when every field is as there. */
  isThere?: (now: Seen, draft: Draft<Name>) => boolean
  children: (draft: Draft<Name>, put: (part: Partial<Draft<Name>>) => void, errorOf: (name: Name) => string | undefined) => ReactNode
  onDone: (data: unknown, draft: Draft<Name>) => void
  /** isOld: something was sent, and nobody knows what the server has now. */
  onCancel: (isOld: boolean) => void
}

const said = (value: string) => (value ? `“${value}”` : UNKNOWN)

/** Sends once for each press, and never by itself again. What was typed stays until it is saved or somebody throws it away. */
export function EditForm<Name extends string, Seen>({ title, confirm, names, seen: begun, valuesOf, check, doubt, send, look, asKept = (_, typed) => typed, isThere, children, onDone, onCancel }: EditFormProps<Name, Seen>) {
  const all = Object.keys(names) as Name[]
  const [seen, setSeen] = useState(begun)
  const [draft, setDraft] = useState(() => valuesOf(begun))
  /** What was sent since the last look, and nobody knows whether the server did it. */
  const [sent, setSent] = useState<Draft<Name>[]>([])
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  const [message, setMessage] = useState<Message>()
  /** Somebody read the doubt about what stands in the form. What the button says then. */
  const [anyway, setAnyway] = useState<string>()
  /** Nobody knows what the server has now, so nothing is sent until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  /** Something was sent, and nobody knows whether the server did it. */
  const [isUnsure, setIsUnsure] = useState(false)
  /** What was typed is there already, so nothing is lost with it. */
  const [isSaved, setIsSaved] = useState(false)
  const [isLeaving, setIsLeaving] = useState(false)
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const values = valuesOf(seen)
  const isDirty = all.some((name) => draft[name] !== values[name])

  // A form without a doubt takes the next press at once, also after somebody else saved first (BUY-03/S27).
  const isTooSoon = useTooSoon(anyway ?? (doubt && message?.isLoaded && message))
  const isGone = useGone()
  const { onKeyDownCapture, pressed, answered } = useAnswerFocus(form, notice)

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    pressed()
    setBusy(true)
    try { await work() } finally {
      running.current = false
      setBusy(false)
      answered()
    }
  }

  const save = () => run(async () => {
    if (mustLook || isTooSoon()) return
    const problems = check?.(draft) ?? []
    setWrong(problems)
    setMessage(undefined)
    if (problems.length > 0) return
    const unsaid = anyway ? undefined : await doubt?.(draft, seen)
    if (isGone.current) return
    if (unsaid) {
      setAnyway(unsaid.confirm)
      return setMessage(unsaid)
    }
    const { isDone, isUnsure: isUnknown, problem, data } = await ask()
    if (isGone.current) return // what comes next would be asked for in the name of who is there now
    if (isDone) return onDone(data, draft)
    if (isUnknown) {
      setSent((old) => [...old, draft])
      setIsUnsure(true)
      setMustLook(!!look)
      setAnyway(undefined) // or the next letter would take what is said away, and the button to load with it
      return setMessage({ kind: 'unknown', title: 'ไม่ทราบว่าบันทึกแล้วหรือยัง', lines: [look ? 'ที่พิมพ์ไว้ยังอยู่ โหลดค่าตอนนี้มาดูก่อน จึงจะบันทึกได้อีก' : 'ที่พิมพ์ไว้ยังอยู่ กดอีกครั้งได้ ถ้ามีชื่อนี้แล้วจะเปิดตัวเดิม ไม่เพิ่มซ้ำ'] })
    }
    if (problem.code === 'changed' && look) return compare(true)
    const fields = (problem.fields ?? []).map((each) => ({ ...each, field: each.field.replace(/^(details|fields)\./, '') }))
    setWrong(fields)
    const others = fields.filter(({ field }) => !(field in names)).map((each) => each.message)
    if (others.length > 0 || fields.length === 0) setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก', lines: others.length > 0 ? others : [problem.message ?? ''] })
  })

  async function ask() {
    const answer = await send(draft, seen).catch(() => undefined)
    return { ...resultOf(answer), data: answer?.data }
  }

  /** Puts what the server has now in every field but those that somebody typed here, and says what somebody else changed. */
  async function compare(isRefused: boolean) {
    const now = await look?.(draft)
    const refused = 'มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก'
    if (!now) {
      setMustLook(true)
      return setMessage((old) => ({ ...(isRefused || !old ? { kind: 'block', title: refused } : old), lines: ['ที่พิมพ์ไว้ยังอยู่ แต่โหลดค่าตอนนี้ไม่ได้ ลองโหลดอีกครั้ง'] }))
    }
    const next = valuesOf(now)
    const kept = (typed: Draft<Name>) => Object.fromEntries(all.map((name) => [name, typed[name] === values[name] ? values[name] : asKept(name, typed[name])])) as Draft<Name>
    const mine = kept(draft)
    const before = [values, ...sent.map(kept)]
    const isOwn = (name: Name) => staysTyped(mine[name], next[name], before.map((each) => each[name]))
    const merged = Object.fromEntries(all.map((name) => [name, isOwn(name) ? draft[name] : next[name]])) as Draft<Name>
    // What this form sent itself is no change by somebody else.
    const others = all.filter((name) => next[name] !== values[name] && mine[name] !== next[name])
    const isTyped = before.some((each) => all.some((name) => mine[name] !== each[name]))
    setSeen(now)
    setSent([])
    setDraft(merged)
    setAnyway(undefined)
    setMustLook(false)
    setIsUnsure(false)
    setIsSaved(isTyped && (isThere ? isThere(now, merged) : all.every((name) => merged[name] === next[name])))
    const lines = others.map((name) => `${names[name]}: ตอนนี้เป็น ${said(next[name])}${merged[name] === next[name] ? '' : ` แต่คุณพิมพ์ ${said(merged[name])}`}`)
    setMessage({ kind: isRefused ? 'block' : 'warn', title: isRefused ? refused : 'โหลดค่าตอนนี้แล้ว ยังไม่ตรงกับที่คุณพิมพ์', lines, isLoaded: true })
  }

  function put(part: Partial<Draft<Name>>) {
    setIsSaved(false)
    if (anyway) { setAnyway(undefined); setMessage(undefined) }
    setDraft((old) => ({ ...old, ...part }))
  }
  // It says that nothing differs only until the next letter. What somebody else changed is said longer.
  const shown: Message | undefined = !message?.isLoaded ? message : isSaved
    ? { kind: 'warn', title: 'ค่าตอนนี้ตรงกับที่คุณพิมพ์แล้ว ไม่ต้องบันทึกอีก', lines: [...message.lines, 'กด “ไม่บันทึก” เพื่อปิดฟอร์มนี้ได้'] }
    : { ...message, lines: [...message.lines, 'ที่พิมพ์ไว้ยังอยู่ ตรวจก่อน ถ้ายังต้องการ ให้กดบันทึกอีกครั้ง'] }
  const close = () => { if (!running.current) { if (!isSaved && (isDirty || isUnsure)) setIsLeaving(true); else onCancel(isUnsure || mustLook) } }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[38rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{title}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onKeyDownCapture={onKeyDownCapture} onSubmit={(event) => { event.preventDefault(); void save() }}>
          <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
            <Saving value={busy}>{children(draft, put, (name) => wrong.find(({ field }) => field === name)?.message)}</Saving>
          </div>
          {shown && (
            <div ref={notice} tabIndex={-1} className="mx-5 mb-3 max-h-[40dvh] shrink-0 overflow-y-auto rounded-md">
              <Notice kind={shown.kind} title={shown.title} actions={mustLook && <Button variant="outline" busy={busy} onClick={() => void run(() => compare(false))}>โหลดค่าตอนนี้</Button>}>
                {shown.lines.map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}
              </Notice>
            </div>
          )}
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
            <Button variant="outline" busy={busy} onClick={close}>ไม่บันทึก</Button>
            <Button type="submit" busy={busy || mustLook}>{anyway ?? confirm}</Button>
          </DialogFooter>
        </form>
        {/* Not inside the form: what it sends would send the form too. */}
        {isLeaving && <ConfirmDialog title={isUnsure ? 'ไม่ทราบว่าบันทึกแล้วหรือยัง' : 'ยังไม่ได้บันทึก'} description="ออกแล้วที่พิมพ์ไว้จะหาย" confirm="ทิ้งที่พิมพ์ไว้" cancel="กลับไปแก้ต่อ" onConfirm={() => onCancel(isUnsure || mustLook)} onCancel={() => setIsLeaving(false)} />}
      </DialogContent>
    </Dialog>
  )
}
