import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ComparedCustomer, Customer, CustomerInList, CustomerMergeRefused, Problem } from '@/api/api.gen.schemas'
import { mergeCustomer } from '@/api/customer'
import { useAnswerFocus, useGone, useTooSoon } from '@/ui/after-press'
import { inTime, resultOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { FindCustomers } from './find-customers'
import { HowByKeys, MeantPress } from './meant-press'

// Two files of one customer (test/scenarios/CUS-03.md, from S18 on). To merge two people is worse than to have one twice, so nothing here does it by itself or with a key that somebody did not mean.

type One = Pick<CustomerInList, 'key' | 'name'>
/** What the server showed of both, and which one is the main one in it. */
type Seen = { seen: string; mainKey: string; of: Record<string, ComparedCustomer> }
type Told = { kind: 'block' | 'unknown'; title: string; lines: string[]; action?: ReactNode }

const count = (n: number | null, what: string) => (n === null ? UNKNOWN : `${n.toLocaleString('en-US')} ${what}`)
const topics: [topic: string, its: (one: ComparedCustomer) => string, isOfPerson?: boolean][] = [
  ['ชื่อ', ({ name }) => name, true],
  ['เบอร์', ({ phone }) => phone ?? UNKNOWN, true],
  ['บิลที่คุณดูได้', ({ bills }) => count(bills, 'ใบ')],
  ['แฟ้มที่รวมอยู่แล้ว', ({ files }) => (files ? count(files, 'แฟ้ม') : 'ไม่มี')],
]
/** Two files of one customer often have the same name, so it says which one. own: the one that is open. */
const called = (key: string, name: string | undefined, own: string) => `${key === own ? 'แฟ้มที่เปิดอยู่' : 'แฟ้มที่เลือก'} “${name}”`
/** What is not as somebody saw it. */
function changesIn(before: Seen, now: Seen, own: string) {
  const lines = Object.entries(before.of).flatMap(([key, was]) => topics.flatMap(([topic, its]) => {
    const is = now.of[key]
    return is && its(was) !== its(is) ? [`${topic}ของ${called(key, was.name, own)}: เดิม ${its(was)} ตอนนี้ ${its(is)}`] : []
  }))
  if (before.mainKey !== now.mainKey) lines.push(`แฟ้มหลักเปลี่ยนเป็น${called(now.mainKey, now.of[now.mainKey]?.name, own)} เพราะมีแฟ้มอื่นรวมอยู่`)
  return lines.length > 0 ? lines : ['ที่เห็นยังเหมือนเดิม แต่มีการแก้ รวม หรือแยกระหว่างที่คุณดู']
}

/** Before somebody compares two files, wherever they do. */
export const OnlyTheSame = () => <Notice kind="warn" title="รวมเฉพาะเมื่อเป็นคนเดียวกันจริง">ชื่อหรือเบอร์เหมือนกันยังไม่พอ ไม่แน่ใจให้ถามลูกค้าก่อน รวมผิดคนอันตราย เพราะต่อไปเรื่องแพ้ยาและยาที่กินอยู่ของสองแฟ้มจะใช้ร่วมกัน</Notice>

type MergeCustomerProps = { /** The file that is open. */ of: Customer; /** Somebody chose the other one before this opened. */ chosen?: One | undefined; /** What the server has of it now. */ look: () => Promise<Customer | undefined>; /** isLooked: look gave what came of it. */ onDone: (said: string, isLooked: boolean) => void; /** isOld: the file may not be as it is shown. isUnsure: nobody knows whether they are merged. */ onCancel: (isOld: boolean, isUnsure: boolean) => void; /** They may not do this any more. */ onRefused: () => void; onBarred: () => void }

export function MergeCustomer({ of, chosen, look, onDone, onCancel, onRefused, onBarred }: MergeCustomerProps) {
  const [other, setOther] = useState(chosen)
  const [seen, setSeen] = useState<Seen>()
  const [told, setTold] = useState<Told>()
  /** No answer came to what was confirmed. Until one does nothing else is chosen. */
  const [isUnsure, setIsUnsure] = useState(false)
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const isOld = useRef(false)
  const area = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLParagraphElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const found = useRef<HTMLParagraphElement>(null)
  const isGone = useGone()
  const isTooSoon = useTooSoon(seen)
  const keepFocus = useFocusKept(head)
  const { onKeyDownCapture, pressed, answered } = useAnswerFocus(area, notice)

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    keepFocus()
    pressed()
    setBusy(true)
    setTold(undefined)
    await work()
    running.current = false
    setBusy(false)
    answered()
  }

  /** Asks for both as they are, or with what was seen to merge them. isTurned: the other one could not be the main one. */
  async function ask(one: One, mainKey: string, confirmed?: Seen, isTurned = false): Promise<void> {
    const key = mainKey === of.key ? one.key : of.key
    const isSent = !!confirmed && !isTurned
    const answer = await mergeCustomer(key, { intoKey: mainKey, ...(isSent && { seen: confirmed.seen }) }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return // what comes next would be for who is there now
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    if (isDone && isSent) return onDone('รวมแล้ว', false)
    if (confirmed) isOld.current = true
    if (isLost && isSent) return setIsUnsure(true)
    setIsUnsure(false)
    if (isLost) {
      if (confirmed) setSeen(undefined)
      return setTold({ kind: 'unknown', title: seen && !confirmed ? 'ยังสลับแฟ้มหลักไม่ได้ ที่เห็นยังเป็นแบบเดิม' : 'ยังเทียบสองแฟ้มไม่ได้', lines: ['ยังไม่ได้รวม เพราะไม่ได้คำตอบจากเซิร์ฟเวอร์'], action: again(one, mainKey) })
    }
    if (answer?.status === 403) return problem.code === 'pharmacist_only' ? onRefused() : onBarred()
    const { seen: mark, file, into } = problem as Partial<CustomerMergeRefused>
    if (mark && file && into) {
      const now = { seen: mark, mainKey, of: { [key]: file, [mainKey]: into } }
      setSeen(now)
      return confirmed && setTold({ kind: 'block', title: 'ข้อมูลเปลี่ยนระหว่างที่ดู ครั้งนี้จึงยังไม่ได้รวม', lines: [...changesIn(confirmed, now, of.key), 'ดูค่าตอนนี้ด้านบนอีกครั้ง ถ้ายังเป็นคนเดียวกันแน่ ให้กดรวมใหม่'] })
    }
    if (isDone || problem.code === 'merged' || problem.code === 'main_merged') {
      // The server does not say with which one. The file that is open does, and it may be the other of these two.
      const now = await look()
      if (isGone.current) return
      isOld.current = !now
      setSeen(undefined)
      const isOne = now && [now, ...(now.merged ?? [])].some((each) => each.key === one.key)
      if (isDone || isOne) return onDone(`มีคนรวมสองแฟ้มนี้ไปก่อนแล้ว${isOne ? ` แฟ้มหลักคือ${now.key === of.key ? 'แฟ้มที่เปิดไว้' : now.key === one.key ? 'แฟ้มที่เลือก' : 'แฟ้มอื่น'} “${now.name}” ซึ่งแสดงอยู่นี้` : ''}`, true)
      return setTold(now ? whyNot(problem, one, mainKey) : { kind: 'unknown', title: 'มีแฟ้มที่รวมไปแล้ว แต่ยังไม่ทราบว่ารวมกับแฟ้มใด', lines: ['ครั้งนี้จึงยังไม่ได้รวม'], action: again(one, mainKey) })
    }
    if (problem.code === 'is_main' && !isTurned) return ask(one, key, confirmed, true)
    isOld.current = true
    setSeen(undefined)
    setTold(whyNot(problem, one, mainKey))
  }
  const again = (one: One, mainKey: string) => <Button variant="outline" onClick={() => void run(() => ask(one, mainKey))}>ลองใหม่</Button>

  /** What stops it, and what to do then. */
  function whyNot({ code, message }: Partial<Problem>, one: One, mainKey: string): Told {
    const kind = 'block'
    switch (code) {
      case 'merged': case 'main_merged': return (code === 'merged') === (mainKey !== of.key) // the open one is what was to be merged, or the main one
        ? { kind, title: 'แฟ้มที่เปิดอยู่รวมกับแฟ้มอื่นไปแล้ว', lines: ['ครั้งนี้จึงยังไม่ได้รวม ไปดูแฟ้มหลักของแฟ้มนี้ก่อน แล้วรวมจากที่นั่น'], action: <Button variant="outline" onClick={() => onCancel(false, false)}>ไปแฟ้มหลัก</Button> }
        : { kind, title: `${called(one.key, one.name, of.key)} รวมกับแฟ้มอื่นไปแล้ว`, lines: ['ครั้งนี้จึงยังไม่ได้รวม กด “เลือกแฟ้มอื่น” แล้วค้นชื่อเดิม จะพบแฟ้มหลักที่ใช้อยู่ตอนนี้'] }
      case 'is_main': return { kind, title: 'สองแฟ้มนี้มีแฟ้มอื่นรวมอยู่ทั้งคู่ จึงยังรวมไม่ได้', lines: ['เลือกว่าจะใช้แฟ้มใดเป็นแฟ้มหลัก แล้วแยกทุกแฟ้มออกจากอีกแฟ้มก่อน จากนั้นรวมเข้าแฟ้มหลักทีละแฟ้ม'] }
      case 'same_customer': return { kind, title: 'เป็นแฟ้มเดียวกัน', lines: ['กด “เลือกแฟ้มอื่น” แล้วเลือกอีกแฟ้มของลูกค้าคนนี้'] }
      case 'customer_not_found': return { kind, title: 'ไม่พบแฟ้มใดแฟ้มหนึ่งแล้ว', lines: ['จึงยังไม่ได้รวม กด “เลือกแฟ้มอื่น” แล้วค้นใหม่ ถ้ายังไม่พบ ให้ปิดแล้วค้นแฟ้มที่เปิดอยู่ใหม่'] }
      default: return { kind, title: 'ยังไม่ได้รวม', lines: [message ?? UNKNOWN], action: again(one, mainKey) }
    }
  }

  function pick(one?: One) {
    keepFocus()
    setOther(one)
    setSeen(undefined)
    setTold(undefined)
    if (one) void run(() => ask(one, of.key))
  }
  const isAsked = useRef(false)
  useEffect(() => {
    if (!chosen || isAsked.current) return
    isAsked.current = true
    void run(() => ask(chosen, of.key))
  })
  const close = () => { if (!running.current) onCancel(isOld.current, isUnsure) }
  const main = seen?.of[seen.mainKey]
  const mergeName = isUnsure ? 'กดรวมอีกครั้ง' : 'เป็นคนเดียวกัน รวมแฟ้ม'
  const restKey = seen && Object.keys(seen.of).find((key) => key !== seen.mainKey)
  return (
    <MeantPress isTooSoon={isTooSoon}><Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[42rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">รวมกับแฟ้มอื่น: {of.name}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={area} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รวมแฟ้มลูกค้า" onKeyDownCapture={onKeyDownCapture}>
          <p ref={head} role="status" tabIndex={-1} className="rounded-sm font-semibold wrap-anywhere">{!other ? 'ค้นอีกแฟ้มของลูกค้าคนเดียวกัน' : seen ? 'เทียบสองแฟ้มให้แน่ก่อนรวม' : busy ? 'กำลังเทียบสองแฟ้ม…' : `แฟ้มที่เลือก: ${other.name}`}</p>
          {!other && <FindCustomers said={found} own={of.key} onBarred={onBarred} onSelect={pick} />}
          {other && seen && main && (
            <>
              {/* First, as the button to merge is there before somebody scrolls. */}
              <OnlyTheSame />
              <Compared seen={seen} keys={[of.key, other.key]} />
              <p className="wrap-anywhere">รวมแล้วใช้ชื่อ <strong>{main.name}</strong> เบอร์ <strong>{main.phone ?? UNKNOWN}</strong> · บิลของทั้งสองแฟ้มขึ้นที่แฟ้มหลัก · ไม่มีแฟ้มใดถูกลบ แยกกลับได้</p>
            </>
          )}
          {other && !isUnsure && (
            <div className="flex flex-wrap items-center gap-2">
              {main && restKey && <Button variant="outline" size="sm" busy={busy} disabledReason={main.files > 0 ? `สลับไม่ได้ เพราะ${called(seen.mainKey, main.name, of.key)} มีแฟ้มอื่นรวมอยู่ จึงต้องเป็นแฟ้มหลัก` : undefined} onClick={() => void run(() => ask(other, restKey))}>สลับแฟ้มหลัก</Button>}
              <Button variant="outline" size="sm" busy={busy} onClick={() => pick()}>เลือกแฟ้มอื่น</Button>
            </div>
          )}
          <div ref={notice} tabIndex={-1} className="rounded-md empty:hidden">
            {isUnsure && !busy && <Notice kind="unknown" title="ไม่ทราบว่ารวมแล้วหรือยัง">กดรวมอีกครั้งได้ ไม่รวมซ้ำ หรือปิดแล้วดูที่แฟ้ม</Notice>}
            {told && <Notice kind={told.kind} title={told.title} actions={told.action}>{told.lines.map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}</Notice>}
          </div>
        </div>
        <DialogFooter>
          {other && seen && <HowByKeys name={mergeName} />}
          <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
          <Button variant="outline" busy={busy} onClick={close}>{isUnsure ? 'ปิด' : 'ไม่รวม'}</Button>
          {/* Not the look of what comes next. */}
          {other && seen && <Button type="submit" variant="outline" busy={busy} onClick={() => { if (!isTooSoon()) void run(() => ask(other, seen.mainKey, seen)) }}>{mergeName}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog></MeantPress>
  )
}

/** The two next to each other, also on a phone. Each stays on its side when the main one is the other. */
function Compared({ seen: { mainKey, of }, keys }: { seen: Seen; keys: [open: string, other: string] }) {
  return (
    <table aria-label="เทียบสองแฟ้ม" className="w-full table-fixed text-left">
      <thead><tr className="align-top">
        {keys.map((key, i) => <th key={key} scope="col" className="px-2 pb-2 font-semibold first:pl-0">{i ? 'แฟ้มที่เลือก' : 'แฟ้มที่เปิดอยู่'}<span className={`block text-sm ${key === mainKey ? 'text-link' : 'font-normal text-muted-foreground'}`}>{key === mainKey ? 'แฟ้มหลัก ใช้ต่อ' : 'รวมเข้าแฟ้มหลัก'}</span></th>)}
      </tr></thead>
      {topics.map(([topic, its, isOfPerson]) => {
        const both = keys.map((key) => (of[key] ? its(of[key]) : UNKNOWN))
        const isOther = isOfPerson && both[0] !== both[1] && !both.includes(UNKNOWN)
        return (
          <tbody key={topic}>
            <tr><th scope="rowgroup" colSpan={2} className="border-t border-border pt-2 text-sm text-muted-foreground">{topic} {isOther && <StatusBadge kind="warn">ต่างกัน</StatusBadge>}</th></tr>
            <tr>{both.map((text, i) => <td key={keys[i]} className="w-1/2 px-2 pt-1 pb-2 align-top wrap-anywhere first:pl-0">{text}</td>)}</tr>
          </tbody>
        )
      })}
    </table>
  )
}
