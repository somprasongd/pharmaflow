import { ArrowLeft, ReceiptText, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { KeptBill } from '@/local/bill'
import { isServerThere, returnHereStore, type ReturnableHere } from '@/local/return-here'
import type { Till } from '@/local/sale-data'
import { openStore } from '@/local/store'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { Part } from '@/ui/part'
import { ReturnDialog } from '@/ui/return-dialog'
import { count } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { endsWith, goodsIn, maySellOf, paidIn, returnsHere, toGive, whyFailed, whyNot } from './bills-here-words'
import { timeOf } from './till-words'
import { useStray } from './use-scans'

// The bills that are still on this device, and the one way to give money back for them while the server is away (test/scenarios/BIL-03.md, from S111 on).

/** Older ones are found by their number. */
const most = 50
type Store = ReturnType<typeof returnHereStore>
type NotHere = Exclude<Awaited<ReturnType<Store['look']>>, ReturnableHere>
type AllHere = Awaited<ReturnType<Store['list']>>

/** The store of this device for as long as this is shown, and what is in it. isOpen: whether it still is. */
function useBills({ shopId, deviceId }: Till) {
  const [list, setList] = useState<AllHere>()
  const [store, setStore] = useState<Store & { isOpen: () => boolean }>()
  useEffect(() => {
    const opened = openStore()
    const its = returnHereStore(opened)
    let isOpen = true
    let last: Promise<unknown> = Promise.resolve()
    const giveBack: Store['giveBack'] = (asked) => { const given = its.giveBack(asked); last = given.catch(() => {}); return given }
    const mine = { ...its, giveBack, isOpen: () => isOpen }
    const stop = its.watchEvents(() => void its.list({ shopId, deviceId }).then((all) => { if (isOpen) { setList(all); setStore(mine) } }))
    // What is being kept is finished first, or refused, as nobody has the screen any more.
    return () => { isOpen = false; stop(); void last.finally(() => opened.db.close()) }
  }, [shopId, deviceId])
  return { list, store }
}

interface BillsHereProps {
  till: Till; staffId: number
  mayRefund: boolean; mayDispense: boolean
  now: () => number
  onBills?: ((id?: number) => void) | undefined
  onOpen: () => void
  /** What was scanned over this. */
  children?: ReactNode
}
export function BillsHere({ onOpen, ...its }: BillsHereProps) {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { onOpen(); setOpen(true) }}>บิลของเครื่องนี้</Button>
      {isOpen && <BillsDialog {...its} onClose={() => setOpen(false)} />}
    </>
  )
}

const timeIn = ({ content: { soldAt } }: KeptBill) => { const at = Date.parse(soldAt); return Number.isNaN(at) ? `${UNKNOWN}เวลา` : timeOf(at) }

function BillsDialog({ till, staffId, mayRefund, mayDispense, now, onBills, onClose, children }: Omit<BillsHereProps, 'onOpen'> & { onClose: () => void }) {
  const { list, store } = useBills(till)
  const [typed, setTyped] = useState('')
  const [bill, setBill] = useState<KeptBill>()
  /** What of the bill can come back, or why nothing can. Undefined: not known yet. */
  const [seen, setSeen] = useState<ReturnableHere | NotHere>()
  const [isThere, setThere] = useState<boolean>()
  const [doing, setDoing] = useState<'return' | 'void'>()
  const box = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(box)
  const looks = useRef(0)
  const isStray = useStray()
  /** A server that does not answer takes a while, so it is asked before somebody has chosen a bill. */
  useEffect(() => {
    let isOver = false
    void isServerThere().then((is) => { if (!isOver) setThere(is) })
    return () => { isOver = true }
  }, [])

  async function look(id: string) {
    if (!store) return
    const n = ++looks.current
    const isHere = () => n === looks.current && store.isOpen()
    void isServerThere().then((is) => { if (isHere()) setThere(is) })
    const is = await store.look(id, now())
    if (isHere()) setSeen(is)
  }
  function choose(its?: KeptBill) {
    keepFocus()
    looks.current++
    setSeen(undefined)
    setBill(its)
    if (its) void look(its.id)
  }

  const data = seen && !('is' in seen) ? seen : undefined
  const isLeft = data?.lines.some((l) => l.leftQty > 0)
  const mayGive = mayRefund && isThere === false && data && isLeft
  const found = list && 'bills' in list ? list.bills.filter(({ bill: each }) => endsWith(typed)(each)) : []
  const toBills = onBills && <Button variant="outline" onClick={() => onBills(bill?.serverId)}>ไปหน้าบิล</Button>
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop className="sm:max-w-[36rem]!" finalFocus={() => document.querySelector<HTMLElement>('[role=combobox]')} onKeyDown={(event) => { if (isStray(event) && event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }}>
        <DialogHeader>
          {bill && <IconButton label="กลับไปรายการบิล" onClick={() => choose()}><ArrowLeft className="size-5" /></IconButton>}
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{bill ? `บิล ${bill.no}` : 'บิลของเครื่องนี้'}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={box} tabIndex={-1} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {children}
          {!bill ? <>
            <DialogDescription className="text-sm text-muted-foreground">เฉพาะบิลที่ขายจากเครื่องนี้และยังเก็บอยู่ เลือกบิลเพื่อดูของหรือคืนสินค้า</DialogDescription>
            <TextField label="เลขท้ายบิล" inputMode="numeric" autoComplete="off" value={typed} onChange={setTyped} />
            {!list ? <p role="status">กำลังอ่านบิล…</p> : 'is' in list ? <Notice kind="unknown" title="อ่านบิลในเครื่องนี้ไม่ได้">{whyFailed(list)}</Notice> : <>
              {list.unreadable > 0 && <Notice kind="warn" title={`มีบิล ${count(list.unreadable)} ใบที่อ่านไม่ได้ จึงไม่อยู่ในรายการ`}>บิลยังเก็บอยู่ในเครื่องนี้</Notice>}
              {!found.length && <Empty icon={ReceiptText}>{list.bills.length ? 'ไม่พบเลขนี้ในบิลที่เครื่องนี้เก็บไว้ อาจขายจากเครื่องอื่นหรือนานแล้ว ดูที่หน้าบิล' : 'เครื่องนี้ยังไม่มีบิล'}</Empty>}
              <ul aria-label="บิลของเครื่องนี้" className="flex flex-col empty:hidden">
                {found.slice(0, most).map(({ bill: each, returnedSatang }) => (
                  <li key={each.id} className="border-b border-border">
                    <Button variant="ghost" className="h-auto! w-full justify-between! gap-3 rounded-none! px-2! py-3 text-left whitespace-normal!" onClick={() => choose(each)}>
                      <span className="min-w-0"><span className="block font-semibold wrap-anywhere">{each.no}</span><span className="block text-sm font-normal text-muted-foreground">{timeIn(each)} · {count(each.content.lines.length)} รายการ{returnedSatang !== null && ` · คืนที่เครื่องนี้แล้ว ${bahtOf(returnedSatang)} บาท`}</span></span>
                      <span className="shrink-0 font-semibold tabular-nums">{bahtOf(each.content.total)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
              {found.length > most && <p className="text-sm text-muted-foreground">แสดง {most} ใบล่าสุดจาก {count(found.length)} ใบ ใส่เลขท้ายบิลเพื่อหาใบที่เก่ากว่า</p>}
            </>}
          </> : <>
            <DialogDescription>{timeIn(bill)} · ยอดบิล {bahtOf(bill.content.total)} บาท</DialogDescription>
            <ul aria-label="ของในบิล" className="flex flex-col gap-2">{bill.content.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span className="min-w-0 wrap-anywhere">{l.name} · {count(l.qty)} {l.unitName}</span><span className="shrink-0 tabular-nums">{l.total === null ? UNKNOWN : bahtOf(l.total - (l.discount ?? 0))}</span></li>)}</ul>
            {!!data?.returns.length && <Part title="คืนที่เครื่องนี้แล้ว"><ul className="flex flex-col gap-2">{data.returns.map((r, i) => <li key={i}>{timeOf(r.at)} · คืนเงิน {bahtOf(r.amountSatang)} บาท{r.isVoid && ' · ยกเลิกทั้งบิล'} · {!r.isSent ? 'รอส่ง' : r.isKept ? 'เซิร์ฟเวอร์เก็บไว้ในคิวตรวจบิล รอคนตรวจ' : 'ส่งถึงเซิร์ฟเวอร์แล้ว'}</li>)}</ul></Part>}
            {!seen || (isThere === undefined && isLeft) ? <p role="status">กำลังดูว่าคืนได้หรือไม่…</p>
              : 'is' in seen ? <Notice kind="block" title="คืนบิลนี้ที่เครื่องนี้ไม่ได้" actions={toBills}>{seen.is === 'failed' ? whyFailed(seen) : whyNot[seen.because]}</Notice>
              : !isLeft ? <p>คืนครบแล้ว</p>
              : !mayRefund ? <p>คืนเงินต้องให้คนที่มีสิทธิ์คืนเงินทำ ล็อกจอแล้วให้คนนั้นใส่ PIN</p>
              : isThere && <Notice kind="warn" title="ต่อเซิร์ฟเวอร์ได้ คืนที่หน้าบิล" actions={toBills}>หน้าบิลเห็นใบคืนจากทุกเครื่อง</Notice>}
          </>}
        </div>
        {mayGive && <DialogFooter><Button variant="outline" onClick={() => setDoing('void')}>ยกเลิกทั้งบิล</Button><Button onClick={() => setDoing('return')}>คืนสินค้า</Button></DialogFooter>}
        {doing && bill && data && store && <ReturnDialog billId={bill.serverId ?? 0} billNo={bill.no} lines={goodsIn(bill)} payments={paidIn(bill)} data={toGive(data, now())} maySell={maySellOf(data, mayDispense)} isVoid={doing === 'void'} giver={{ staffId, shopId: till.shopId, now }} returns={returnsHere(store, { till, bill: bill.id, isOpen: store.isOpen })}
          onChanged={() => void look(bill.id)} onClose={() => { setDoing(undefined); void look(bill.id) }} focusAfter={() => box.current} />}
      </DialogContent>
    </Dialog>
  )
}
