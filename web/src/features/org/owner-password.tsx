import { useEffect, useRef, useState } from 'react'
import { changeOwnerPassword } from '@/api/org'
import { inTime, Refused, useAttempt, wrongWith } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { AccountFields } from './account-fields'

/** The end of an address that opens the page here. */
export const passwordHash = '#owner-password'

/** For the owner whose account is typed, who need not be the one who works here. The server says who may. */
export function OwnerPassword() {
  const [isOpen, setOpen] = useState(false)
  const [result, setResult] = useState<'changed' | 'lost'>()
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => { if (location.hash === passwordHash) place.current?.scrollIntoView({ block: 'center' }) }, [])
  const end = (how: typeof result) => { setResult(how); setOpen(false) }
  return (
    <div ref={place} className="flex flex-col items-start gap-3">
      <p role="status" className="text-md empty:absolute">{result === 'changed' && 'เปลี่ยนรหัสผ่านแล้ว ครั้งต่อไปใช้รหัสใหม่ · รหัสตั้ง PIN ที่บัญชีนี้ออกไว้และยังไม่ได้ใช้ ใช้ไม่ได้แล้ว'}</p>
      {result === 'lost' && <Notice kind="unknown" title="เซิร์ฟเวอร์ไม่ได้บอกผล จึงไม่ทราบว่าเปลี่ยนรหัสผ่านแล้วหรือยัง">ครั้งต่อไปที่เข้าใช้ร้านหรือต้องใส่รหัสผ่าน ให้ลองรหัสใหม่ก่อน ถ้าไม่ผ่านจึงใช้รหัสเดิม</Notice>}
      <Button variant="outline" onClick={() => { setResult(undefined); setOpen(true) }}>เปลี่ยนรหัสผ่าน</Button>
      {isOpen && <ChangePassword onEnd={end} onCancel={() => setOpen(false)} />}
    </div>
  )
}

function ChangePassword({ onEnd, onCancel }: { onEnd: (how: 'changed' | 'lost') => void; onCancel: () => void }) {
  const [account, setAccount] = useState({ login: '', password: '' })
  const [next, setNext] = useState({ password: '', again: '' })
  const { send, refusal, setRefusal, secondsLeft } = useAttempt()

  async function change() {
    if (secondsLeft) return
    if (next.password !== next.again) return setRefusal({ code: '', message: '', fields: [{ field: 'again', message: 'รหัสผ่านใหม่สองครั้งไม่ตรงกัน' }] })
    await send(async () => {
      const answer = await changeOwnerPassword({ ...account, newPassword: next.password }, inTime())
      if (answer.status < 300) onEnd('changed')
      // It may have been saved before something broke. Busy is said before anything is done.
      else if (answer.status >= 500 && answer.data?.code !== 'busy') onEnd('lost')
      // The same code for both: the server does not say which.
      else if (answer.data?.code === 'forbidden') answer.data.message = 'บัญชีนี้ไม่ใช่เจ้าของสาขานี้ หรือคนที่ปลดล็อกอยู่ไม่มีสิทธิ์จัดการร้านแล้ว'
      return answer
    }, async () => onEnd('lost'))
  }
  // Without value, as in AccountFields: React would write it into the page as an attribute.
  return (
    <ConfirmDialog title="เปลี่ยนรหัสผ่านของเจ้าของ" description="ใส่บัญชีของเจ้าของสาขานี้ รหัสเดิมใช้ไม่ได้ทันทีที่เปลี่ยน ทุกสาขาที่ใช้บัญชีนี้ใช้รหัสใหม่" confirm="เปลี่ยนรหัสผ่าน" onConfirm={change} onCancel={onCancel}>
      <AccountFields passwordLabel="รหัสผ่านเดิม" value={account} onChange={setAccount} refusal={refusal} />
      <TextField label="รหัสผ่านใหม่" type="password" autoComplete="off" hint="อย่างน้อย 15 ตัวอักษร ใช้ประโยคที่จำง่ายได้" defaultValue="" onChange={(password) => setNext({ ...next, password })} error={wrongWith(refusal, 'newPassword')} />
      <TextField label="รหัสผ่านใหม่อีกครั้ง" type="password" autoComplete="off" defaultValue="" onChange={(again) => setNext({ ...next, again })} error={wrongWith(refusal, 'again')} />
      <Refused refusal={refusal} secondsLeft={secondsLeft} shown={['login', 'password', 'newPassword', 'again']} />
    </ConfirmDialog>
  )
}
