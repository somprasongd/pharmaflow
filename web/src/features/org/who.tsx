import { ChevronLeft, LogOut } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PersonToUnlock } from '@/api/api.gen.schemas'
import { signOutDevice, useGetLockScreen } from '@/api/org'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { AccountFields } from './account-fields'
import { Refused, useAttempt } from './attempt'
import { Avatar } from './avatar'
import { PinPad } from './pin-pad'

type WhoProps = {
  /** Somebody unlocked it, or the device left the shop. */
  onChange: () => Promise<void>
  onLost: () => void
  /** That happened just now. */
  isPinLost?: boolean
}

/** The locked screen. */
export function Who({ onChange, onLost, isPinLost }: WhoProps) {
  // The server may be in the shop, so it also answers when the browser says that there is no internet.
  const { data: answer, isPending, refetch } = useGetLockScreen({ query: { retry: false, networkMode: 'always' } })
  const [person, setPerson] = useState<PersonToUnlock>()
  const [isLeaving, setLeaving] = useState(false)
  const screen = answer?.status === 200 ? answer.data : undefined

  if (person) return <Unlock person={person} onBack={() => setPerson(undefined)} onDone={onChange} onLost={onLost} />
  return (
    <>
      <div>
        <Title>ใครใช้เครื่องนี้</Title>
        {screen && <p className="text-sm text-muted-foreground">เครื่อง {screen.device} · {screen.shop}</p>}
      </div>
      {isPinLost && <Notice kind="unknown" title="ใส่ PIN เมื่อครู่ไม่สำเร็จ">ไม่ได้คำตอบจากเซิร์ฟเวอร์ จอจึงล็อกไว้ เลือกชื่อแล้วใส่ใหม่</Notice>}
      {isPending && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {!isPending && !screen && <Notice kind="unknown" title="โหลดรายชื่อไม่ได้" actions={<Button variant="outline" onClick={() => void refetch()}>ลองใหม่</Button>}>ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์อยู่</Notice>}
      {screen?.people.length === 0 && <Empty>วันนี้ไม่มีพนักงานที่ใช้เครื่องนี้ได้ ให้เจ้าของตรวจวันสุดท้ายของบทบาท</Empty>}
      <ul className="grid grid-cols-2 gap-2">
        {screen?.people.map((each) => (
          <li key={each.id} className="flex">
            <button type="button" onClick={() => setPerson(each)} className="flex min-h-control-lg min-w-0 flex-1 flex-col items-center gap-2 rounded-md border border-input bg-card p-3 text-center font-display font-semibold transition-colors hover:bg-secondary hover:text-secondary-foreground"><Avatar name={each.name} /><span className="max-w-full wrap-anywhere">{each.name}</span></button>
          </li>
        ))}
      </ul>
      <Button variant="ghost" className="self-start" onClick={() => setLeaving(true)}><LogOut className="size-5" />ออกจากบัญชีร้าน</Button>
      {isLeaving && <SignOut onDone={onChange} onCancel={() => setLeaving(false)} />}
    </>
  )
}

function Unlock({ person, onBack, onDone, onLost }: { person: PersonToUnlock; onBack: () => void; onDone: () => Promise<void>; onLost: () => void }) {
  const attempt = useAttempt()
  return (
    <>
      <div className="flex items-center gap-2">
        {/* Off while the PIN is checked: the program would open for this person while another one types. */}
        <IconButton label="เลือกคนอื่น" busy={attempt.busy} onClick={onBack}><ChevronLeft className="size-5" /></IconButton>
        <Avatar name={person.name} />
        <Title>{person.name}</Title>
      </div>
      <PinPad staffId={person.id} attempt={attempt} onDone={onDone} onLost={onLost} />
    </>
  )
}

/** Gets the focus: the button that led here is gone. */
function Title({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  return <h1 ref={title} tabIndex={-1} className="min-w-0 text-2xl font-semibold wrap-anywhere">{children}</h1>
}

function SignOut({ onDone, onCancel }: { onDone: () => Promise<void>; onCancel: () => void }) {
  const [account, setAccount] = useState({ login: '', password: '' })
  const { send, refusal, secondsLeft } = useAttempt()
  const leave = async () => {
    await send(async () => {
      const answer = await signOutDevice(account)
      if (answer.status < 300) await onDone()
      return answer
    })
  }
  return (
    <ConfirmDialog title="ออกจากบัญชีร้านบนเครื่องนี้" description="ไม่มีใครใช้เครื่องนี้ได้จนกว่าเจ้าของจะเข้าใช้ร้านใหม่ ใส่บัญชีของเจ้าของเพื่อยืนยัน" confirm="ออกจากบัญชี" onConfirm={leave} onCancel={onCancel}>
      <AccountFields value={account} onChange={setAccount} refusal={refusal} />
      <Refused refusal={refusal} secondsLeft={secondsLeft} shown={['login', 'password']} />
    </ConfirmDialog>
  )
}
