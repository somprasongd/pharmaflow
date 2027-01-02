import { CirclePause, X } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { readKept, type NotMoved, type WaitingRow } from '@/local/cart-store'
import type { OpenBills } from '@/local/open-bill'
import type { SaleSet } from '@/local/sale-data'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'
import { amountOf } from './sale-words'
import { notMovedWords, timeOf } from './till-words'
import type { Sale } from './use-sale'

interface ParkedDialogProps {
  bills: OpenBills
  /** null: nobody can read which they are. */
  rows: readonly WaitingRow[] | null
  products: SaleSet['products']
  totalOf: Sale['totalOf']
  staffName: (id: number) => string
  /** Whoever is here may read a name that is of a file. */
  seesCustomers: boolean
  /** null: it is on the screen now. */
  onBack: (id: string) => Promise<NotMoved | 'busy' | null>
  /** Something is on the screen, and is put aside when another one comes back. */
  isOpen: boolean
  /** What was scanned over this. */
  children?: ReactNode
  focusAfter: () => HTMLElement | null
  onClose: () => void
}

/** After one is thrown away the next one comes up to its place, so for a moment nothing there can be pressed: somebody may press twice. */
const pause = () => new Promise<null>((done) => { setTimeout(() => done(null), 600) })
/** The bills that wait, the last one first: one press brings one back, and two throw one away (test/scenarios/POS-08.md). */
export function ParkedDialog({ bills, rows, products, totalOf, staffName, seesCustomers, onBack, isOpen, children, focusAfter, onClose }: ParkedDialogProps) {
  const [asked, setAsked] = useState<string>()
  const [isBusy, setBusy] = useState(false)
  const [why, setWhy] = useState<{ title: string; text: string }>()
  const list = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(list)
  async function press(title: string, act: () => Promise<NotMoved | 'busy' | null>, done = () => {}) {
    keepFocus()
    setBusy(true)
    const did = await act()
    setBusy(false)
    setAsked(undefined)
    setWhy(did === null ? undefined : { title, text: notMovedWords(did) })
    if (did === null) done()
  }
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[36rem]!" finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">บิลที่พักไว้</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={list} tabIndex={-1} className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
          <DialogDescription className={isOpen ? 'text-sm text-muted-foreground' : 'sr-only'}>{isOpen ? 'เรียกใบใดกลับมา บิลที่อยู่บนจอจะถูกพักไว้แทน' : 'เลือกใบที่จะขายต่อ'}</DialogDescription>
          {why && <Notice kind="block" title={why.title}>{why.text}</Notice>}
          {children}
          {!rows ? <Notice kind="unknown" title="อ่านบิลที่พักไว้ในเครื่องนี้ไม่ได้">ปิดแท็บอื่นของโปรแกรมนี้ แล้วโหลดหน้าใหม่</Notice> : !rows.length && <Empty icon={CirclePause}>ไม่มีบิลที่พักไว้</Empty>}
          <ul aria-label="บิลที่พักไว้" className="flex flex-col empty:hidden">
            {rows?.map((row) => {
              const { open, missing } = readKept(row, products)
              const [name, by, isAsked] = [bills.nameOfWaiting(row, seesCustomers) ?? 'ไม่มีชื่อ', row.waits?.by ?? null, asked === row.id]
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border py-3">
                  <div className="min-w-40 flex-1">
                    <p className="font-semibold wrap-anywhere">{name}</p>
                    <p className="text-sm wrap-anywhere text-muted-foreground">{[open?.cart.lines.map((l) => open.names.get(l.productId)).join(', '), missing.length && `ไม่อยู่ในเครื่องแล้ว: ${missing.join(', ')}`, timeOf(row.waits?.at ?? row.at), by === null ? 'ค้างจากหน้าที่ปิดไป' : `พักโดย ${staffName(by)}`].filter(Boolean).join(' · ')}</p>
                  </div>
                  <span className="font-semibold tabular-nums">{amountOf(open && !missing.length ? totalOf(open.cart) : null)}</span>
                  <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    {isAsked && <><span className="mr-auto text-sm font-semibold">ทิ้งบิลนี้ เรียกกลับไม่ได้อีก</span><Button size="sm" variant="outline" busy={isBusy} onClick={() => void press('ยังไม่ได้ทิ้งบิล', async () => (await bills.discard(row.id)) ?? pause())}>ทิ้งเลย</Button></>}
                    {!isAsked && <Button size="sm" variant="secondary" busy={isBusy} aria-label={`เรียกกลับ ${name} ${open?.names.get(open.cart.lines[0]!.productId) ?? ''}`} onClick={() => void press('ยังไม่ได้เรียกบิลกลับ', () => onBack(row.id), onClose)}>เรียกกลับ</Button>}
                    {/* The same button in the same place, so that the second of two presses at once throws nothing away. */}
                    <Button key="ask" size="sm" variant="outline" busy={isBusy} onClick={() => setAsked(isAsked ? undefined : row.id)}>{isAsked ? 'ไม่ทิ้ง' : 'ทิ้ง'}</Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  )
}
