import { ChevronLeft, LogOut } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { OwnerAccount, PersonToUnlock, Problem } from '@/api/api.gen.schemas'
import { setPin, signOutDevice, unlockDevice, useGetLockScreen } from '@/api/org'
import { inTime, noAnswer, useAttempt } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { PinPad } from '@/ui/pin-pad'
import { Avatar } from './avatar'
import { useLeftAlone } from './left-alone'
import { NewPin } from './new-pin'
import { refusalOf, type Own } from './own-unlock'
import { GiveCode, OwnerDialog, OwnPin } from './owner-dialog'

/** sent: the server is asked now. left: it said so. refused: it did not let them. lost: nobody knows. */
export type Leaving = 'sent' | 'left' | 'refused' | 'lost'

type WhoProps = {
  /** Somebody is about to enter their PIN. */
  onChoose?: () => void
  /** Somebody unlocked it, or the device left the shop. unlocked: who did. */
  onChange: (unlocked?: number) => Promise<void>
  /** Somebody leaves the shop account. sent: it is sent once this is done. left and lost come before onChange. */
  onLeaving?: (step: Leaving) => Promise<void> | void
  /** No answer came to the PIN of this person, so the server may have unlocked. */
  onLost: (staff: number) => Promise<void>
  /** That happened just now. */
  isPinLost?: boolean
  /** Whom this device can unlock by itself, when there is anybody. */
  own?: Own | undefined
  /** What whoever leaves the shop account has to know before. */
  beforeLeaving?: ReactNode
}

/** The locked screen. */
export function Who({ onChoose, onChange, onLeaving, onLost, isPinLost, own, beforeLeaving }: WhoProps) {
  // The server may be in the shop, so it also answers when the browser says that there is no internet.
  const { data: answer, isPending, refetch } = useGetLockScreen({ query: { retry: false, networkMode: 'always', enabled: !own?.isAway } })
  const [person, setPerson] = useState<PersonToUnlock>()
  const [isLeaving, setLeaving] = useState(false)
  const screen = answer?.status === 200 ? answer.data : undefined
  const isOwn = !!own && (own.isAway || (!isPending && !screen))
  const people = isOwn ? own.people : screen?.people

  if (person) return <Unlock person={person} onBack={() => setPerson(undefined)} onDone={onChange} onLost={onLost} own={own} isOwn={isOwn} />
  return (
    <>
      {/* Room for the focus ring of the title. */}
      <div className="flex flex-col items-start gap-2">
        <Title>ใครใช้เครื่องนี้</Title>
        {screen && !isOwn && <p className="text-sm text-muted-foreground">เครื่อง {screen.device} · {screen.shop}</p>}
      </div>
      {isPinLost && <Notice kind="unknown" title="ใส่ PIN เมื่อครู่ไม่สำเร็จ">ไม่ได้คำตอบจากเซิร์ฟเวอร์ จอจึงล็อกไว้ เลือกชื่อแล้วใส่ใหม่</Notice>}
      {isOwn && <Notice kind="warn" title="ติดต่อเซิร์ฟเวอร์ไม่ได้ แต่ขายต่อได้">เลือกชื่อแล้วใส่ PIN ตามปกติ งานอื่นรอจนต่อเซิร์ฟเวอร์ได้ · ไม่เห็นชื่อ แปลว่าต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน</Notice>}
      {!isOwn && isPending && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {!isOwn && !isPending && !screen && <Notice kind="unknown" title="โหลดรายชื่อไม่ได้" actions={<Button variant="outline" onClick={() => void refetch()}>ลองใหม่</Button>}>ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์อยู่</Notice>}
      {!isOwn && people?.length === 0 && <Empty>วันนี้ไม่มีพนักงานที่ใช้เครื่องนี้ได้ ให้เจ้าของตรวจวันสุดท้ายของบทบาท</Empty>}
      <ul className="grid grid-cols-2 gap-2">
        {people?.map((each) => (
          <li key={each.id} className="flex">
            <button type="button" onClick={() => { onChoose?.(); setPerson(each) }} className="flex min-h-control-lg min-w-0 flex-1 flex-col items-center gap-2 rounded-md border border-input bg-card p-3 text-center font-display font-semibold transition-colors hover:bg-secondary hover:text-secondary-foreground"><Avatar name={each.name} /><span className="max-w-full wrap-anywhere">{each.name}</span></button>
          </li>
        ))}
      </ul>
      {isOwn ? <p className="text-sm text-muted-foreground">ออกจากบัญชีร้านได้เมื่อต่อเซิร์ฟเวอร์ได้</p>
        : <Button variant="ghost" className="self-start" onClick={() => setLeaving(true)}><LogOut className="size-5" />ออกจากบัญชีร้าน</Button>}
      {isLeaving && <Leave tell={(step) => onLeaving?.(step)} onDone={() => onChange()} onCancel={() => setLeaving(false)}>{beforeLeaving}</Leave>}
    </>
  )
}

/** Without an answer it may have left the shop too, so onDone asks the server also then. */
function Leave({ tell, onDone, onCancel, children }: { children: ReactNode; tell: (step: Leaving) => Promise<void> | void; onDone: () => Promise<void>; onCancel: () => void }) {
  const isBusy = useRef(false)
  useLeftAlone(() => isBusy.current, onCancel)
  async function leave(account: OwnerAccount) {
    // Before it is sent: the page may be gone when the answer comes.
    await tell('sent')
    const answer = await signOutDevice(account, inTime()).catch(async (lost) => { void tell('lost'); await onDone(); throw lost })
    void tell(answer.status < 300 ? 'left' : answer.status < 500 ? 'refused' : 'lost')
    return answer
  }
  return <OwnerDialog title="ออกจากบัญชีร้านบนเครื่องนี้" description="ไม่มีใครใช้เครื่องนี้ได้จนกว่าเจ้าของจะเข้าใช้ร้านใหม่ ใส่บัญชีของเจ้าของเพื่อยืนยัน" confirm="ออกจากบัญชี" request={leave} onDone={onDone} onCancel={onCancel} onBusy={(is) => { isBusy.current = is }}>{children}</OwnerDialog>
}

/** isOwn: this device looks at the PIN, and nothing else can be done. */
function Unlock({ person, onBack, onDone, onLost, own, isOwn }: Pick<WhoProps, 'onLost' | 'own'> & { person: PersonToUnlock; isOwn: boolean; onBack: () => void; onDone: (unlocked: number) => Promise<void> }) {
  // One for the PIN and the code: a pause holds for both.
  const attempt = useAttempt()
  const [view, setView] = useState<'pin' | 'code' | 'owner' | 'mine'>('pin')
  /** No answer came to a new PIN, and what to do when it does not open the screen. */
  const [unsure, setUnsure] = useState<string>()
  const isOwnerBusy = useRef(false)
  useLeftAlone(() => attempt.busy || isOwnerBusy.current, onBack)

  function show(next: typeof view) {
    if (!attempt.secondsLeft) attempt.setRefusal(undefined)
    setView(next)
  }
  async function unlock(pin: string) {
    await attempt.send(async () => {
      if (own?.isAway) {
        const tried = await own.unlock(person.id, pin)
        return tried.is === 'open' ? { status: 204, data: undefined } : { status: 403, data: refusalOf(tried) }
      }
      const answer = await unlockDevice({ staffId: person.id, pin }, inTime()).catch(() => undefined)
      if (!answer || (answer.status >= 300 && !(answer.data as Partial<Problem> | undefined)?.message)) {
        // The same PIN, so that nobody enters it twice. What else is said of it may be of an older one.
        const isIn = (await own?.unlock(person.id, pin))?.is === 'open'
        return { status: isIn ? 204 : 503, data: undefined }
      }
      if (answer.status < 300) await onDone(person.id)
      // The server does not say who is an owner here, so this is for both.
      else if (answer.data?.code === 'no_pin') answer.data.message = 'ยังไม่ได้ตั้ง PIN เจ้าของตั้งเองได้ที่ปุ่มข้างล่าง คนอื่นขอรหัสตั้ง PIN จากเจ้าของ'
      return answer
    }, () => onLost(person.id))
  }
  async function setWithCode(code: string, newPin: string) {
    setUnsure(undefined)
    const refused = await attempt.send(() => setPin(person.id, { code, newPin }, inTime()))
    if (refused === noAnswer) {
      // The code works once, so sending it again could be a wrong try.
      setUnsure(view === 'mine' ? 'กด “ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน” แล้วตั้งใหม่ ซึ่งทำได้จำกัดครั้งใน 24 ชั่วโมง' : 'ใส่รหัสอีกครั้ง')
      show('pin')
    }
    if (!refused) {
      show('pin')
      await unlock(newPin)
    }
    return refused
  }

  return (
    <>
      <div className="flex items-center gap-2">
        {/* Off while the PIN is checked: the program would open for this person while another one types. */}
        <IconButton label="เลือกคนอื่น" busy={attempt.busy} onClick={onBack}><ChevronLeft className="size-5" /></IconButton>
        <Avatar name={person.name} />
        <Title>{person.name}</Title>
      </div>
      {view === 'pin' && (
        <>
          {unsure && <Notice kind="unknown" title="ไม่รู้ว่าตั้ง PIN สำเร็จหรือไม่">ไม่ได้คำตอบจากเซิร์ฟเวอร์ ลองใส่ PIN ใหม่ก่อน ถ้าไม่ผ่านจึง{unsure}</Notice>}
          <PinPad label="ใส่ PIN 6 หลัก" attempt={attempt} onFull={unlock} />
          {isOwn ? <p className="text-center text-sm text-muted-foreground">ตั้ง PIN หรือใช้รหัสจากเจ้าของได้เมื่อต่อเซิร์ฟเวอร์ได้</p> : <div className="flex flex-col items-center">
            <Button variant="ghost" busy={attempt.busy} onClick={() => show('mine')}>ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน</Button>
            <Button variant="ghost" busy={attempt.busy} onClick={() => show('code')}>ตั้ง PIN ด้วยรหัสจากเจ้าของ</Button>
          </div>}
        </>
      )}
      {/* The pad takes every digit on the page, so it is not there while the owner types. */}
      {view === 'owner' && <GiveCode person={person} onGiven={attempt.endPause} onBusy={(is) => { isOwnerBusy.current = is }} onClose={() => show('code')} />}
      {view === 'mine' && <OwnPin person={person} attempt={attempt} onSend={setWithCode} onBusy={(is) => { isOwnerBusy.current = is }} onClose={() => show('pin')} />}
      {view === 'code' && (
        <>
          <NewPin attempt={attempt} proof={{ label: 'ใส่รหัสตั้ง PIN 8 หลัก', length: 8 }} onSend={setWithCode} />
          <div className="flex flex-col items-center">
            <Button variant="ghost" busy={attempt.busy} onClick={() => show('owner')}>ออกรหัสด้วยบัญชีเจ้าของ</Button>
            <Button variant="ghost" busy={attempt.busy} onClick={() => show('pin')}>กลับไปใส่ PIN</Button>
          </div>
        </>
      )}
    </>
  )
}

/** Gets the focus: the button that led here is gone. */
function Title({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  return <h1 ref={title} tabIndex={-1} className="min-w-0 text-2xl font-semibold wrap-anywhere">{children}</h1>
}
