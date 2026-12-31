import { ArrowLeft, ReceiptText, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { KeptBill } from '@/local/bill'
import { isServerThere, returnHereStore, type BillHere, type ReturnableHere, type Viewer } from '@/local/return-here'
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
import { whoseWords } from '@/ui/return-told'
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
function useBills({ shopId, deviceId }: Till, { staffId, salesScope }: Viewer) {
  const [list, setList] = useState<AllHere>()
  const [store, setStore] = useState<Store & { isOpen: () => boolean }>()
  useEffect(() => {
    const opened = openStore()
    const its = returnHereStore(opened)
    let isOpen = true
    let last: Promise<unknown> = Promise.resolve()
    const giveBack: Store['giveBack'] = (asked) => { const given = its.giveBack(asked); last = given.catch(() => {}); return given }
    const mine = { ...its, giveBack, isOpen: () => isOpen }
    const stop = its.watchEvents(() => void its.list({ shopId, deviceId }, { staffId, salesScope }).then((all) => { if (isOpen) { setList(all); setStore(mine) } }))
    // What is being kept is finished first, or refused, as nobody has the screen any more.
    return () => { isOpen = false; stop(); void last.finally(() => opened.db.close()) }
  }, [shopId, deviceId, staffId, salesScope])
  return { list, store }
}

interface BillsHereProps {
  till: Till; by: Viewer; staffName: (id: number) => string | null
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

function BillsDialog({ till, by, staffName, mayRefund, mayDispense, now, onBills, onClose, children }: Omit<BillsHereProps, 'onOpen'> & { onClose: () => void }) {
  const { list, store } = useBills(till, by)
  const [typed, setTyped] = useState('')
  const [chosen, setChosen] = useState<BillHere>()
  /** What of the bill can come back, or why nothing can. Undefined: not known yet. */
  const [seen, setSeen] = useState<ReturnableHere | NotHere>()
  const [isThere, setThere] = useState<boolean>()
  /** Only closing it ends it, also when nothing can come back any more: it may say that no money is to be given. */
  const [doing, setDoing] = useState<{ isVoid: boolean; data: ReturnableHere }>()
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
    const is = await store.look(id, now(), by)
    if (!isHere()) return
    setSeen(is)
    if (!('is' in is)) setDoing((was) => was && { ...was, data: is })
  }
  function choose(its?: BillHere) {
    keepFocus()
    looks.current++
    setSeen(undefined)
    setChosen(its)
    if (its) void look(its.bill.id)
  }

  const { bill, serverId } = (list && 'bills' in list && list.bills.find((each) => each.bill.id === chosen?.bill.id)) || (chosen ?? {})
  const isWaiting = serverId === undefined && (bill?.state === 'waiting' || bill?.state === 'again')
  const isAll = by.salesScope === 'all'
  const data = seen && !('is' in seen) ? seen : undefined
  const isLeft = data?.lines.some((l) => l.leftQty > 0)
  const mayGive = mayRefund && isThere === false && data && isLeft
  const found = list && 'bills' in list ? list.bills.filter(({ bill: each }) => endsWith(typed)(each)) : []
  const toBills = onBills && <Button variant="outline" onClick={() => onBills(serverId)}>ไปหน้าบิล</Button>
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
            <DialogDescription className="text-sm text-muted-foreground">เฉพาะบิลที่{isAll ? '' : 'คุณ'}ขายจากเครื่องนี้และยังเก็บอยู่ เลือกบิลเพื่อดูของหรือคืนสินค้า</DialogDescription>
            {!by.salesScope && <Notice kind="unknown" title="ไม่ทราบว่าคุณเห็นบิลของคนอื่นได้หรือไม่ จึงแสดงเฉพาะบิลที่คุณขาย">ต่อเซิร์ฟเวอร์ให้ได้ก่อน แล้วเปิดหน้าต่างนี้ใหม่</Notice>}
            <TextField label="เลขท้ายบิล" inputMode="numeric" autoComplete="off" value={typed} onChange={setTyped} />
            {!list ? <p role="status">กำลังอ่านบิล…</p> : 'is' in list ? <Notice kind="unknown" title="อ่านบิลในเครื่องนี้ไม่ได้">{whyFailed(list)}</Notice> : <>
              {list.unreadable > 0 && <Notice kind="warn" title={`มีบิล ${count(list.unreadable)} ใบที่อ่านไม่ได้ จึงไม่อยู่ในรายการ`}>บิลยังเก็บอยู่ในเครื่องนี้</Notice>}
              {!found.length && <Empty icon={ReceiptText}>{list.bills.length ? `ไม่พบเลขนี้ในบิลที่${isAll ? '' : 'คุณขายและ'}เครื่องนี้เก็บไว้` : isAll ? 'เครื่องนี้ยังไม่มีบิล' : 'เครื่องนี้ไม่มีบิลที่คุณขาย'} · บิลอื่นต้องต่อเซิร์ฟเวอร์ แล้วคืนที่หน้าบิล</Empty>}
              <ul aria-label="บิลของเครื่องนี้" className="flex flex-col empty:hidden">
                {found.slice(0, most).map((one) => { const { bill: each, returnedSatang } = one; return (
                  <li key={each.id} className="border-b border-border">
                    <Button variant="ghost" className="h-auto! w-full justify-between! gap-3 rounded-none! px-2! py-3 text-left whitespace-normal!" onClick={() => choose(one)}>
                      <span className="min-w-0"><span className="block font-semibold wrap-anywhere">{each.no}</span><span className="block text-sm font-normal text-muted-foreground">{timeIn(each)} · {count(each.content.lines.length)} รายการ{returnedSatang !== null && ` · คืนที่เครื่องนี้แล้ว ${bahtOf(returnedSatang)} บาท`}</span></span>
                      <span className="shrink-0 font-semibold tabular-nums">{bahtOf(each.content.total)}</span>
                    </Button>
                  </li>
                ) })}
              </ul>
              {found.length > most && <p className="text-sm text-muted-foreground">แสดง {most} ใบล่าสุดจาก {count(found.length)} ใบ ใส่เลขท้ายบิลเพื่อหาใบที่เก่ากว่า</p>}
            </>}
          </> : <>
            <DialogDescription>{timeIn(bill)} · ยอดบิล {bahtOf(bill.content.total)} บาท</DialogDescription>
            <ul aria-label="ของในบิล" className="flex flex-col gap-2">{bill.content.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span className="min-w-0 wrap-anywhere">{l.name} · {count(l.qty)} {l.unitName}</span><span className="shrink-0 tabular-nums">{l.total === null ? UNKNOWN : bahtOf(l.total - (l.discount ?? 0))}</span></li>)}</ul>
            {!!data?.returns.length && <Part title="คืนที่เครื่องนี้แล้ว"><ul className="flex flex-col gap-2">{data.returns.map((r, i) => <li key={i}>{timeOf(r.at)} · คืนเงิน {bahtOf(r.amountSatang)} บาท{r.isVoid && ' · ยกเลิกทั้งบิล'} · {!r.isSent ? 'รอส่ง' : r.isKept ? 'เซิร์ฟเวอร์เก็บไว้ในคิวตรวจบิล รอคนตรวจ' : 'ส่งถึงเซิร์ฟเวอร์แล้ว'} · กดคืนโดย {staffName(r.staffId) ?? UNKNOWN}{r.over && <p className="font-semibold">{whoseWords(r.over)}</p>}</li>)}</ul><p className="text-sm text-muted-foreground">เครื่องนี้ไม่ได้จดว่าให้เงินลูกค้าแล้วหรือยัง ถ้าไม่แน่ใจให้ถามคนที่กดคืนก่อน</p></Part>}
            {!seen || (isThere === undefined && isLeft) ? <p role="status">กำลังดูว่าคืนได้หรือไม่…</p>
              : 'is' in seen ? <Notice kind="block" title="คืนบิลนี้ที่เครื่องนี้ไม่ได้" actions={toBills}>{seen.is === 'failed' ? whyFailed(seen) : whyNot[seen.because]}</Notice>
              : !isLeft ? <p>คืนครบแล้ว</p>
              : !mayRefund ? <p>คืนเงินต้องให้คนที่มีสิทธิ์คืนเงินทำ ล็อกจอแล้วให้คนนั้นใส่ PIN</p>
              : isThere && isWaiting ? <Notice kind="warn" title="บิลนี้ยังส่งไม่ถึงเซิร์ฟเวอร์">รอให้ส่งถึงก่อน แล้วคืนที่หน้าบิล</Notice>
              : isThere && <Notice kind="warn" title="ต่อเซิร์ฟเวอร์ได้ คืนที่หน้าบิล" actions={toBills}>หน้าบิลเห็นใบคืนจากทุกเครื่อง</Notice>}
          </>}
        </div>
        {mayGive && <DialogFooter><Button variant="outline" onClick={() => setDoing({ isVoid: true, data })}>ยกเลิกทั้งบิล</Button><Button onClick={() => setDoing({ isVoid: false, data })}>คืนสินค้า</Button></DialogFooter>}
        {doing && bill && store && <ReturnDialog billId={serverId ?? 0} billNo={bill.no} lines={goodsIn(bill)} payments={paidIn(bill)} data={toGive(doing.data, now())} maySell={maySellOf(doing.data, mayDispense)} isVoid={doing.isVoid} giver={{ staffId: by.staffId, shopId: till.shopId, now }} returns={returnsHere(store, { till, bill: bill.id, isOpen: store.isOpen })}
          onChanged={() => void look(bill.id)} onClose={() => { setDoing(undefined); void look(bill.id) }} focusAfter={() => box.current}>{children}</ReturnDialog>}
      </DialogContent>
    </Dialog>
  )
}
