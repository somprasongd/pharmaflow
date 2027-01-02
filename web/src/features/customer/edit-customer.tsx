import { useRef, useState } from 'react'
import type { Customer, CustomerInList } from '@/api/api.gen.schemas'
import { changeCustomer, findCustomers } from '@/api/customer'
import { useGone } from '@/ui/after-press'
import { inTime, plainText, resultOf } from '@/ui/answers'
import { EditForm, type Doubt } from '@/ui/edit-form'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { isWhole, phoneOf } from '@/local/phone'
import type { Left } from './customer-dialog'

const names = { name: 'ชื่อ', phone: 'เบอร์' }
export type Typed = Record<keyof typeof names, string>
export const wordsOf = ({ name, phone }: Typed) => `ที่พิมพ์ไว้: ชื่อ “${name}” เบอร์ ${phone || UNKNOWN}`

/** Who has a phone. Without the name of the merged file that has it, it looks like somebody else. */
export const byFile = ({ name, foundAs }: CustomerInList, said = name) => (foundAs === undefined ? said : `${said} (พบจากแฟ้ม “${foundAs}” ที่รวมอยู่กับแฟ้มนี้)`)

/** What was typed, as the server keeps it (clean in internal/modules/customer/customer.go). Only to compare: the server decides. */
export const asKept = (field: keyof Typed, typed: string) => (field === 'name' ? plainText(typed) : phoneOf(typed))

/** Which files were in this one and are not any more, or nothing. */
export function splitSince(was: Customer, now: Customer | undefined) {
  const gone = now?.key === was.key ? (was.merged ?? []).filter((each) => !now.merged?.some(({ key }) => key === each.key)) : []
  return gone.length > 0 ? `${gone.map(({ name }) => `“${name}”`).join(', ')} ถูกแยกออกจากแฟ้มนี้แล้ว` : undefined
}

/** Whether another file has this phone. That is no error: a family shares one. */
async function doubt({ phone }: Typed, seen: Customer, onBarred: () => void): Promise<Doubt | undefined> {
  const digits = phoneOf(phone)
  if (phone === seen.phone || digits === seen.phone || !isWhole(phone)) return undefined // what is no whole phone the server refuses by itself
  const answer = await findCustomers({ q: phone }, { signal: inTime() }).catch(() => undefined)
  const { problem } = resultOf(answer)
  if (problem.code === 'forbidden') onBarred()
  if (answer?.status !== 200) return { kind: 'block', title: 'ยังไม่ได้บันทึก เพราะตรวจเบอร์ซ้ำไม่ได้', lines: [problem.message ?? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ การแก้แฟ้มต้องต่อกับเซิร์ฟเวอร์'] }
  const { customers, isMore } = answer.data
  const others = customers.filter(({ key }) => key !== seen.key)
  if (others.length === 0) return undefined
  return {
    kind: 'warn', title: `มีแฟ้มอื่นที่ใช้เบอร์นี้แล้ว ${isMore ? 'มากกว่า ' : ''}${others.length} ราย`, confirm: 'บันทึกทั้งที่เบอร์ซ้ำ',
    lines: [others.map((each) => byFile(each, `“${each.name}”`)).join(', '), 'ถ้าเป็นคนละคน เช่น คนในบ้านใช้เบอร์เดียวกัน กด “บันทึกทั้งที่เบอร์ซ้ำ” ได้'],
  }
}

type EditCustomerProps = { seen: Customer; /** What somebody typed before this file became the main one of that. */ left: Left | undefined; /** What the server has now. */ look: () => Promise<Customer | undefined>; /** The file counts as another one. isHere: look gave that one already. */ onMerged: (left: Left, isHere: boolean) => void; onBarred: () => void; onDone: () => void; onCancel: (isOld: boolean) => void }

export function EditCustomer({ seen, left, look, onMerged, onBarred, onDone, onCancel }: EditCustomerProps) {
  const isGone = useGone()
  /** Something was sent that no look showed since. */
  const isUnsure = useRef(false)
  /** Somebody split a file from this one: what was typed may be for that person. */
  const [apart, setApart] = useState<{ title: string; now: Customer }>()
  async function send({ name, phone }: Typed, { version }: Customer) {
    const answer = await changeCustomer(seen.key, { version, name, phone: phone.trim() || null }, { signal: inTime() }).catch(() => undefined)
    const { isUnsure: isLost, problem } = resultOf(answer)
    isUnsure.current = isLost
    if (!answer) throw new Error('no answer') // the form says what that means
    if (isGone.current) return answer
    if (problem.code === 'merged') onMerged({ key: seen.key, typed: { name, phone }, isUnsure: false }, false)
    if (problem.code === 'forbidden') onBarred()
    return answer
  }
  /** By the key of a file that was merged the server gives the main one. Its name and phone have no place in this form. */
  async function lookHere(typed: Typed) {
    const now = await look()
    if (now && now.key !== seen.key && !isGone.current) {
      onMerged({ key: seen.key, typed, isUnsure: isUnsure.current }, true)
      return undefined
    }
    if (!now || isGone.current) return now
    isUnsure.current = false
    const title = splitSince(seen, now)
    setApart(title ? { title, now } : undefined)
    return now
  }
  return (
    <EditForm title={`แก้ชื่อหรือเบอร์: ${seen.name}`} confirm="บันทึก" names={names} seen={seen} valuesOf={({ name, phone }) => ({ name, phone: phone ?? '' })} asKept={asKept} doubt={(typed, now) => doubt(typed, now, onBarred)} look={lookHere} onDone={onDone} onCancel={onCancel} send={send}>
      {(draft, put, errorOf) => (
        <>
          {apart && <Notice kind="warn" title={apart.title}><span className="wrap-anywhere">ฟอร์มนี้แก้แฟ้มของ “{apart.now.name}” เบอร์ {apart.now.phone ?? UNKNOWN} ดูก่อนว่าที่พิมพ์ไว้เป็นของคนนี้</span></Notice>}
          {left && <p className="wrap-anywhere">{wordsOf(left.typed)}</p>}
          <TextField label={names.name} hint="ใส่แค่ชื่อ อย่าใส่เรื่องแพ้ยาหรือโรค" autoComplete="off" value={draft.name} onChange={(name) => put({ name })} error={errorOf('name')} />
          <TextField label={names.phone} hint="เว้นว่างได้ถ้าไม่ทราบ" inputMode="tel" autoComplete="off" value={draft.phone} onChange={(phone) => put({ phone })} error={errorOf('phone')} />
          <p className="text-sm text-muted-foreground">ค่าเดิมยังอยู่ในประวัติของแฟ้ม คนที่เปิดแฟ้มได้เห็นทุกคน</p>
        </>
      )}
    </EditForm>
  )
}
