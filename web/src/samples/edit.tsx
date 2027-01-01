import { useState } from 'react'
import { Button } from '@/ui/button'
import { EditForm } from '@/ui/edit-form'
import { TextField } from '@/ui/form-fields'

/** Nothing goes anywhere. The first press asks about the name, as the form of a customer does about a phone. */
export function EditSample() {
  const [isOpen, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <section>
      <Button variant="outline" onClick={() => setOpen(true)}>กล่องแก้ข้อมูล</Button>
      {isOpen && (
        <EditForm
          title="แก้ข้อมูลตัวอย่าง" confirm="บันทึก" names={{ name: 'ชื่อ' }} seen={{ name: 'ชื่อสมมติ' }} valuesOf={(seen) => seen} onDone={close} onCancel={close} send={async () => ({ status: 204, data: undefined })}
          doubt={async ({ name }) => ({ kind: 'warn', title: 'มีชื่อนี้แล้ว 1 ราย', lines: [`“${name}” ถ้าเป็นคนละราย บันทึกได้`], confirm: 'บันทึกทั้งที่ชื่อซ้ำ' })}
        >
          {({ name }, put, errorOf) => <TextField label="ชื่อ" value={name} onChange={(next) => put({ name: next })} error={errorOf('name')} />}
        </EditForm>
      )}
    </section>
  )
}
