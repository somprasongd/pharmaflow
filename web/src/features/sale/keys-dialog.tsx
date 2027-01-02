import { X } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { actions, firstKeys, nameOfKey, saleActions, setSaleKeys, whyNotKey, type SaleAction, type SaleKeys } from '@/local/sale-keys'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { personKeys } from './use-keys'

/** All keys of the page to sell on, and the place to change them, for everybody who may sell. seesCustomers: without it the key for them does nothing, and this says so. */
export function KeysDialog({ keys, seesCustomers = false, focusAfter, onClose }: { keys: SaleKeys; seesCustomers?: boolean; focusAfter: () => HTMLElement | null; onClose: () => void }) {
  /** What waits for its new key. */
  const [asked, setAsked] = useState<SaleAction>()
  const [told, setTold] = useState('')
  const [isOfPerson] = useState(personKeys)
  function change(next: SaleKeys, done: string) {
    setAsked(undefined)
    setTold(setSaleKeys(next) ? done : `${done} แต่เบราว์เซอร์นี้ไม่ยอมเก็บค่า จึงใช้ได้จนโหลดหน้าใหม่`)
  }
  function hear(event: KeyboardEvent, does: SaleAction) {
    const isPerson = isOfPerson(event.nativeEvent)
    // Tab leaves it, and then it does not wait any more.
    if (asked !== does || event.key === 'Tab') return
    event.preventDefault()
    // Esc would close the dialog.
    event.stopPropagation()
    if (!isPerson) return
    if (event.key === 'Escape') { setAsked(undefined); return setTold('ไม่ได้เปลี่ยนคีย์') }
    const name = nameOfKey(event.nativeEvent)
    const why = whyNotKey(name, does, keys)
    if (why) setTold(`ยังไม่ได้เปลี่ยน: ${why}`)
    else change({ ...keys, [does]: name }, `${saleActions[does]} ใช้ ${name} แล้ว`)
  }
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">คีย์ลัดของหน้าขาย</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
          <DialogDescription className="text-sm text-muted-foreground">กดที่คีย์เพื่อเปลี่ยน ใช้กับทุกคนที่ขายที่เครื่องนี้ เครื่องอื่นไม่เปลี่ยน</DialogDescription>
          <p role="status" className="font-semibold wrap-anywhere empty:hidden">{told}</p>
          <ul className="flex flex-col gap-1">
            {actions.map((does) => (
              <li key={does} className="flex items-center justify-between gap-3">
                <span>{saleActions[does]}{does === 'customer' && !seesCustomers && <span className="block text-sm text-muted-foreground">คนที่ใช้เครื่องอยู่ไม่มีสิทธิ์ดูลูกค้า</span>}</span>
                <Button
                  data-takes-key={asked === does || undefined} size="sm" variant={asked === does ? 'secondary' : 'outline'} className="min-w-24" aria-label={asked === does ? `กดคีย์ใหม่ของ ${saleActions[does]}` : `${saleActions[does]} ${keys[does]} กดเพื่อเปลี่ยน`}
                  onClick={() => { setAsked(does); setTold('') }} onKeyDown={(event) => hear(event, does)} onBlur={() => setAsked(undefined)}
                >{asked === does ? 'กดคีย์ใหม่' : keys[does]}</Button>
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">ช่องค้นหาว่างอยู่ กดลูกศรขึ้นหรือลงเพื่อเลือกบรรทัดในบิล · Enter ในช่องจำนวนหรือหน่วยใช้ค่าที่เห็นแล้วกลับไปช่องค้นหา Esc กลับเป็นค่าเดิม · Esc ปิดกล่อง</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => change(firstKeys, 'กลับค่าเริ่มต้นแล้ว')}>กลับค่าเริ่มต้น</Button>
          <Button onClick={onClose}>กลับไปขายต่อ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
