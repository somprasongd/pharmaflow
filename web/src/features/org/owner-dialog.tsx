import { useState, type ReactNode } from 'react'
import type { OwnerAccount, PersonToUnlock, PinCode } from '@/api/api.gen.schemas'
import { issuePinCode, liftPinPause } from '@/api/org'
import { inTime, noAnswer, Refused, useAttempt, wrongWith } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { AccountFields } from './account-fields'

type OwnerDialogProps<Answer> = {
  title: string
  description: ReactNode
  confirm: string
  request: (account: OwnerAccount) => Promise<Answer>
  /** The server did it. */
  onDone: (answer: Answer) => void | Promise<void>
  onCancel: () => void
  onBusy?: (isBusy: boolean) => void
  /** Also asks why. */
  reason?: { value: string; onChange: (value: string) => void; hint: string }
  /** No answer came: finds out what is known, in words. */
  onLost?: () => Promise<ReactNode>
}

/** Something that takes the account of an owner. The server says who may. */
export function OwnerDialog<Answer extends { status: number; data: unknown }>({ title, description, confirm, request, onDone, onCancel, onBusy, reason, onLost }: OwnerDialogProps<Answer>) {
  const [account, setAccount] = useState({ login: '', password: '' })
  const { send, refusal, secondsLeft } = useAttempt()
  const [lost, setLost] = useState<ReactNode>()
  const run = async () => {
    onBusy?.(true)
    await send(async () => {
      const answer = await request(account)
      if (answer.status < 300) await onDone(answer)
      return answer
    }, onLost && (async () => setLost(await onLost())))
    onBusy?.(false)
  }
  return (
    <ConfirmDialog title={title} description={description} confirm={confirm} onConfirm={run} onCancel={onCancel}>
      {reason && <TextField label="เหตุผล" autoComplete="off" {...reason} error={wrongWith(refusal, 'reason')} />}
      <AccountFields value={account} onChange={setAccount} refusal={refusal} />
      {refusal === noAnswer && lost ? lost : <Refused refusal={refusal} secondsLeft={secondsLeft} shown={['login', 'password', ...(reason ? ['reason'] : [])]} />}
    </ConfirmDialog>
  )
}

/** A code to set a PIN with. It is only here, for as long as this is open. onGiven: the server has ended a pause too. */
export function GiveCode({ person, onGiven, onClose, onBusy }: { person: PersonToUnlock; onGiven?: () => void; onClose: () => void; onBusy?: (isBusy: boolean) => void }) {
  const [given, setGiven] = useState<PinCode>()
  if (!given) {
    return (
      <OwnerDialog
        title={`ออกรหัสตั้ง PIN: ${person.name}`}
        description="ใส่บัญชีของเจ้าของทุกสาขาที่เขาทำงาน รหัสที่ออกไว้ก่อนจะใช้ไม่ได้ และถ้าถูกพักอยู่จะใส่ใหม่ได้ทันที"
        confirm="ออกรหัส"
        request={(account) => issuePinCode(person.id, account, inTime())}
        onDone={({ status, data }) => { if (status === 200) setGiven(data); onGiven?.() }}
        onCancel={onClose}
        onBusy={onBusy}
      />
    )
  }
  return (
    <Dialog key="code" open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">รหัสตั้ง PIN: {person.name}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 px-5 py-4">
          <p className="text-center font-display text-3xl font-semibold tabular-nums">{given.code.replace(/(?=.{4}$)/, ' ')}</p>
          <DialogDescription>ใช้ได้ครั้งเดียวภายใน {given.minutes} นาที แสดงครั้งนี้เท่านั้น ให้เขาเลือกชื่อที่จอล็อก แล้วกด “ตั้ง PIN ด้วยรหัสจากเจ้าของ” และตั้ง PIN เอง</DialogDescription>
          <Button onClick={onClose}>ปิดรหัส</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function LiftPause({ person, onDone, onCancel }: { person: PersonToUnlock; onDone: () => void; onCancel: () => void }) {
  return (
    <OwnerDialog
      title={`ปลดพัก PIN: ${person.name}`}
      description="ใส่บัญชีของเจ้าของสาขานี้ เขาจะใส่ PIN เดิมได้ทันที แต่ผิดอีกครั้งจะถูกพักนานกว่าเดิม ถ้าลืม PIN ให้ออกรหัสตั้ง PIN แทน"
      confirm="ปลดพัก"
      request={(account) => liftPinPause(person.id, account, inTime())}
      onDone={onDone}
      onCancel={onCancel}
    />
  )
}
