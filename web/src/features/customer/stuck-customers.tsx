import { useEffect, useState } from 'react'
import { newCustomerStore, type StuckCustomers as Stuck, type WrongCustomer } from '@/local/new-customer'
import { openStore } from '@/local/store'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'

/** The customers that somebody added on this device and that the server never takes as they are (test/scenarios/CUS-02.md, S50 and S51). */
export function useStuckCustomers(maySee: boolean): Stuck {
  const [its, setIts] = useState<Stuck>({ n: 0 })
  useEffect(() => {
    const opened = openStore()
    const store = newCustomerStore(opened)
    let last = 0
    const stop = store.watchEvents(() => { const mine = ++last; void store.stuck(maySee).then((now) => { if (mine === last && !('is' in now)) setIts(now) }) })
    return () => { last++; stop(); opened.db.close() }
  }, [maySee])
  return its
}

async function inStore<T>(act: (store: ReturnType<typeof newCustomerStore>) => Promise<T>) {
  const opened = openStore()
  try { return await act(newCustomerStore(opened)) } finally { opened.db.close() }
}
const notKept = 'เก็บในเครื่องนี้ไม่ได้ ลองอีกครั้ง'
type One = NonNullable<Stuck['customers']>[number]

export function StuckCustomers({ n, customers }: Stuck) {
  const [open, setOpen] = useState<{ one: One; isFix: boolean }>()
  return (
    <section aria-label="ลูกค้าที่เพิ่มที่เครื่องนี้" className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-lg font-semibold">ลูกค้าที่เพิ่มที่เครื่องนี้ {n.toLocaleString('en-US')} ราย เซิร์ฟเวอร์ไม่รับ</h2>
        <p className="text-sm text-muted-foreground">ชื่ออยู่ในเบราว์เซอร์นี้เท่านั้น บิลไม่ถูกกระทบ{!customers && ' · ให้คนที่มีสิทธิ์ดูลูกค้ามาแก้ที่เครื่องนี้'}</p>
      </div>
      {customers && <ul className="divide-y divide-border">{customers.map((one) => (
        <li key={one.key} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
          <span className="min-w-0 flex-1 wrap-anywhere"><span className="font-semibold">{one.name}</span><span className="block text-sm text-muted-foreground">{one.mayFix ? 'ชื่อหรือเบอร์ใช้ไม่ได้' : 'รหัสนี้มีแฟ้มที่ข้อมูลไม่ตรงกัน หรืออ่านข้อมูลไม่ได้ ค้นชื่อในหน้าลูกค้าก่อน ถ้าไม่มีให้เพิ่มใหม่ แล้วทิ้งรายการนี้'}</span></span>
          {one.mayFix && <Button variant="outline" aria-label={`แก้ ${one.name}`} onClick={() => setOpen({ one, isFix: true })}>แก้</Button>}
          <Button variant="outline" aria-label={`ทิ้ง ${one.name}`} onClick={() => setOpen({ one, isFix: false })}>ทิ้ง</Button>
        </li>
      ))}</ul>}
      {open && (open.isFix ? <Fix one={open.one} onClose={() => setOpen(undefined)} /> : <Drop one={open.one} onClose={() => setOpen(undefined)} />)}
    </section>
  )
}

function Fix({ one, onClose }: { one: One; onClose: () => void }) {
  const [name, setName] = useState(one.name)
  const [phone, setPhone] = useState(one.phone)
  const [wrong, setWrong] = useState<WrongCustomer & { all?: string }>({})
  async function save() {
    const done = await inStore((store) => store.fix(one.key, name, phone))
    if (!done) onClose()
    else setWrong('wrong' in done ? done.wrong : { all: notKept })
  }
  return (
    <ConfirmDialog title="แก้ชื่อหรือเบอร์แล้วส่งใหม่" confirm="บันทึกแล้วส่งใหม่" onConfirm={save} onCancel={onClose}>
      <TextField label="ชื่อ" hint="ใส่แค่ชื่อ อย่าใส่เรื่องแพ้ยาหรือโรค" autoComplete="off" value={name} onChange={setName} error={wrong.name} />
      <TextField label="เบอร์" hint="เว้นว่างได้ถ้าไม่ทราบ" inputMode="tel" autoComplete="off" value={phone} onChange={setPhone} error={wrong.phone} />
      {wrong.all && <Notice kind="block" title={wrong.all} />}
    </ConfirmDialog>
  )
}

function Drop({ one, onClose }: { one: One; onClose: () => void }) {
  const [isFailed, setFailed] = useState(false)
  async function drop() { if (typeof (await inStore((store) => store.drop(one.key))) === 'number') onClose(); else setFailed(true) }
  return (
    <ConfirmDialog title={`ทิ้ง “${one.name}”`} description="ชื่อและเบอร์ที่เพิ่มไว้จะหายไปจากเครื่องนี้ และเอากลับไม่ได้ บิลที่ขายแล้วยังอยู่ แต่จะไม่มีชื่อนี้" confirm="ทิ้งรายนี้" onConfirm={drop} onCancel={onClose}>
      {isFailed && <Notice kind="block" title={notKept} />}
    </ConfirmDialog>
  )
}
