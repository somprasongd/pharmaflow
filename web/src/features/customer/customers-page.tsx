import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus, Users } from 'lucide-react'
import { useRef, useState } from 'react'
import type { CustomerInList } from '@/api/api.gen.schemas'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { AddCustomer } from './add-customer'
import { AlikeCustomers, mayBeSaved } from './alike-customers'
import { CustomerDialog } from './customer-dialog'
import { FindCustomers, found } from './find-customers'

/** mayMerge: they are a pharmacist with a licence number, as the server decides it (lockToMerge in internal/modules/customer/merge.go). */
export function CustomersPage({ title, mayMerge, isAlike, onAlike }: { title: string; mayMerge: boolean; /** It shows the files that may be of one customer. */ isAlike: boolean; onAlike: (is: boolean) => void }) {
  const [open, setOpen] = useState<{ customer: Pick<CustomerInList, 'key' | 'name'>; isNew: boolean }>()
  const [isAdding, setIsAdding] = useState(false)
  const [isBarred, setIsBarred] = useState(false)
  const client = useQueryClient()
  const opener = useRef<Element>(null)
  const said = useRef<HTMLParagraphElement>(null)

  const from = () => { opener.current = document.activeElement }
  const lookAgain = () => void client.invalidateQueries({ queryKey: found })
  const onBarred = () => setIsBarred(true)
  if (isBarred) return <Page title={title}><Notice kind="block" title="คุณไม่มีสิทธิ์ดูลูกค้าแล้ว">ให้เจ้าของเปิดสิทธิ์ แล้วเปิดหน้านี้ใหม่{(isAlike || mayMerge) && ` · ${mayBeSaved}`}</Notice></Page>
  // Going back to this page opens no file again: every look is in the trace.
  if (isAlike && (open || isAdding)) { setOpen(undefined); setIsAdding(false) }
  return (
    <Page title={isAlike ? 'แฟ้มที่อาจเป็นคนเดียวกัน' : title}>
      <div className="flex flex-wrap gap-2">
        {!isAlike && <Button onClick={() => { from(); setIsAdding(true) }}><Plus className="size-5" />เพิ่มลูกค้า</Button>}
        {/* One button for both ways, so it keeps the focus. */}
        {(isAlike || mayMerge) && <Button key="alike" variant="outline" onClick={() => onAlike(!isAlike)}>{isAlike ? <><ArrowLeft className="size-5" />หน้าลูกค้า</> : <><Users className="size-5" />แฟ้มที่อาจเป็นคนเดียวกัน</>}</Button>}
      </div>
      {isAlike && (mayMerge ? <AlikeCustomers onBarred={onBarred} /> : <Notice kind="block" title="รายการนี้สำหรับเภสัชกรที่มีเลขใบประกอบ">ให้เภสัชกรเข้าใช้แล้วเปิดจากงานค้าง · {mayBeSaved}</Notice>)}
      {!isAlike && <FindCustomers said={said} onBarred={onBarred} onSelect={(customer) => { from(); setOpen({ customer, isNew: false }) }} />}
      {isAdding && <AddCustomer onBarred={onBarred} focusAfter={() => (opener.current instanceof HTMLElement ? opener.current : null)} onCancel={() => { setIsAdding(false); lookAgain() }} onOpen={(customer, isNew) => { setIsAdding(false); setOpen({ customer, isNew }); lookAgain() }} />}
      {open && <CustomerDialog key={open.customer.key} id={open.customer.key} name={open.customer.name} isNew={open.isNew} mayMerge={mayMerge} focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : said.current)} onChanged={lookAgain} onBarred={onBarred} onClose={() => setOpen(undefined)} />}
    </Page>
  )
}
