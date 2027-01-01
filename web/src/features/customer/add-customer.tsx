import { X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { CustomerInList, CustomersFound, FieldProblem } from '@/api/api.gen.schemas'
import { addCustomer, findCustomers } from '@/api/customer'
import { newKey } from '@/local/new-key'
import { inTime, resultOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { phoneOf } from './phone'

type AddCustomerProps = { focusAfter: () => HTMLElement | null; onCancel: () => void; onOpen: (customer: Pick<CustomerInList, 'key' | 'name'>, isNew: boolean) => void }
type Message = { kind: 'block' | 'unknown'; title: string; text: string | undefined }

export function AddCustomer({ focusAfter, onCancel, onOpen }: AddCustomerProps) {
  /** The same for every press, so what is sent again is no second file. */
  const [key] = useState(() => newKey())
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  const [message, setMessage] = useState<Message>()
  /** The files that have this phone already. The next press saves it anyway. */
  const [same, setSame] = useState<CustomersFound>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const field = wrong.length > 0 && form.current?.querySelector<HTMLElement>('[aria-invalid=true]')
    if (field) field.focus()
    else if (message || same) notice.current?.focus()
  }, [wrong, message, same])

  async function save() {
    setWrong([])
    setMessage(undefined)
    // What is no whole phone the server refuses by itself.
    if (!same && phoneOf(phone).length >= 9) {
      const answer = await findCustomers({ q: phone }, { signal: inTime() }).catch(() => undefined)
      if (answer?.status !== 200) return setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก เพราะตรวจเบอร์ซ้ำไม่ได้', text: resultOf(answer).problem.message ?? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ การเพิ่มลูกค้าต้องต่อกับเซิร์ฟเวอร์' })
      if (answer.data.customers.length > 0) return setSame(answer.data)
    }
    const { isDone, isUnsure, problem } = resultOf(await addCustomer({ key, name, phone: phone.trim() || null }, { signal: inTime() }).catch(() => undefined))
    if (isDone) return onOpen({ key, name }, true)
    if (isUnsure) return setMessage({ kind: 'unknown', title: 'ไม่ทราบว่าบันทึกแล้วหรือยัง', text: 'ที่พิมพ์ไว้ยังอยู่ กดอีกครั้งได้ จะไม่ได้แฟ้มซ้ำ' })
    setWrong(problem.fields ?? [])
    if (!problem.fields?.length) setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก', text: problem.message })
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (running.current) return
    running.current = true
    setBusy(true)
    await save()
    running.current = false
    setBusy(false)
  }
  const errorOf = (field: string) => wrong.find((each) => each.field === field)?.message
  const close = () => { if (!running.current) onCancel() }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent finalFocus={focusAfter} className="sm:max-w-[32rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">เพิ่มลูกค้า</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onSubmit={(event) => void submit(event)}>
          <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
            <Saving value={busy}>
              <TextField label="ชื่อ" hint="ใส่แค่ชื่อ อย่าใส่เรื่องแพ้ยาหรือโรค" autoComplete="off" value={name} onChange={setName} error={errorOf('name')} />
              <TextField label="เบอร์" hint="เว้นว่างได้ถ้าไม่ทราบ" inputMode="tel" autoComplete="off" value={phone} onChange={(next) => { setPhone(next); setSame(undefined) }} error={errorOf('phone')} />
            </Saving>
            <div ref={notice} tabIndex={-1} className="flex flex-col gap-3 rounded-md empty:hidden">
              {same && (
                <Notice kind="warn" title={`มีแฟ้มที่ใช้เบอร์นี้แล้ว ${same.isMore ? 'มากกว่า ' : ''}${same.customers.length} ราย`}
                  actions={same.customers.map((each) => <Button key={each.key} variant="outline" busy={busy} className="wrap-anywhere whitespace-normal" onClick={() => onOpen(each, false)}>เปิดแฟ้ม {each.name}</Button>)}>
                  ถ้าเป็นคนเดียวกันให้เปิดแฟ้มเดิม ถ้าเป็นคนละคน เช่น คนในบ้านใช้เบอร์เดียวกัน กด “บันทึกเป็นคนใหม่” ได้
                </Notice>
              )}
              {message && <Notice kind={message.kind} title={message.title}>{message.text}</Notice>}
            </div>
          </div>
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
            <Button variant="outline" busy={busy} onClick={close}>ไม่บันทึก</Button>
            <Button type="submit" busy={busy}>{same ? 'บันทึกเป็นคนใหม่' : 'เพิ่มลูกค้า'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
