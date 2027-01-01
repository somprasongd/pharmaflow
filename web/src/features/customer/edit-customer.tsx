import type { Customer } from '@/api/api.gen.schemas'
import { changeCustomer, findCustomers } from '@/api/customer'
import { inTime, plainText, resultOf, withDigits } from '@/ui/answers'
import { EditForm, type Doubt } from '@/ui/edit-form'
import { TextField } from '@/ui/form-fields'

const names = { name: 'ชื่อ', phone: 'เบอร์' }
type Typed = Record<keyof typeof names, string>

/** What was typed, as the server keeps it (clean in internal/modules/customer/customer.go). Only to compare: the server decides. */
function asKept(field: keyof Typed, typed: string) {
  const text = plainText(typed)
  return field === 'name' ? text : withDigits(text).replace(/[\s\-–().]/g, '').replace(/^\+660*/, '0').replace(/^\+/, '')
}

/** Whether another file has this phone. That is no error: a family shares one. */
async function doubt({ phone }: Typed, seen: Customer): Promise<Doubt | undefined> {
  const digits = asKept('phone', phone)
  if (digits === (seen.phone ?? '') || digits.length < 9) return undefined // what is no whole phone the server refuses by itself
  const answer = await findCustomers({ q: phone }, { signal: inTime() }).catch(() => undefined)
  if (answer?.status !== 200) return { kind: 'block', title: 'ยังไม่ได้บันทึก เพราะตรวจเบอร์ซ้ำไม่ได้', lines: [resultOf(answer).problem.message ?? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ การแก้แฟ้มต้องต่อกับเซิร์ฟเวอร์'] }
  const { customers, isMore } = answer.data
  const others = customers.filter(({ key }) => key !== seen.key)
  if (others.length === 0) return undefined
  return {
    kind: 'warn', title: `มีแฟ้มอื่นที่ใช้เบอร์นี้แล้ว ${isMore ? 'มากกว่า ' : ''}${others.length} ราย`, confirm: 'บันทึกทั้งที่เบอร์ซ้ำ',
    lines: [others.map(({ name }) => `“${name}”`).join(', '), 'ถ้าเป็นคนละคน เช่น คนในบ้านใช้เบอร์เดียวกัน กด “บันทึกทั้งที่เบอร์ซ้ำ” ได้'],
  }
}

type EditCustomerProps = { seen: Customer; /** What the server has now. */ look: () => Promise<Customer | undefined>; onDone: () => void; onCancel: () => void }

export function EditCustomer({ seen, look, onDone, onCancel }: EditCustomerProps) {
  return (
    <EditForm title={`แก้ชื่อหรือเบอร์: ${seen.name}`} confirm="บันทึก" names={names} seen={seen} valuesOf={({ name, phone }) => ({ name, phone: phone ?? '' })} asKept={asKept} doubt={doubt} look={look} onDone={onDone} onCancel={onCancel}
      send={({ name, phone }, { version }) => changeCustomer(seen.key, { version, name, phone: phone.trim() || null }, { signal: inTime() })}>
      {(draft, put, errorOf) => (
        <>
          <TextField label={names.name} hint="ใส่แค่ชื่อ อย่าใส่เรื่องแพ้ยาหรือโรค" autoComplete="off" value={draft.name} onChange={(name) => put({ name })} error={errorOf('name')} />
          <TextField label={names.phone} hint="เว้นว่างได้ถ้าไม่ทราบ" inputMode="tel" autoComplete="off" value={draft.phone} onChange={(phone) => put({ phone })} error={errorOf('phone')} />
          <p className="text-sm text-muted-foreground">ค่าเดิมยังอยู่ในประวัติของแฟ้ม คนที่เปิดแฟ้มได้เห็นทุกคน</p>
        </>
      )}
    </EditForm>
  )
}
