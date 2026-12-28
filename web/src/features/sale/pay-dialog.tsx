import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { JustSold } from '@/local/open-bill'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { likelyAmounts, moneyOf, readTendered, type NoBill } from './pay-words'
import type { ToPay } from './use-sale'
import { afterStray } from './use-scans'

/** In milliseconds. Two presses that somebody meant as one are closer. Whoever presses Enter twice on purpose is slower, or nearly. */
const rest = 300
/** False for a moment after it came, when a press may still be meant for what was there before. By the clock and not by a timer: those are late on a
 *  busy machine, and then a press that was meant would do nothing. */
function useRested() {
  const since = useRef(Infinity)
  useEffect(() => { since.current = performance.now() }, [])
  return () => performance.now() - since.current >= rest
}

const NotInBill = () => <Notice kind="warn" title="ยังไม่ได้ใส่สินค้าที่ยิง">ของที่ยิงขณะรับเงินไม่อยู่ในบิล กลับไปที่หน้าขายแล้วยิงใหม่</Notice>

interface PayDialogProps {
  bill: ToPay
  /** Why the last press did not sell it. */
  noBill: NoBill | undefined
  busy: 'busy' | 'long' | undefined
  /** Something was scanned while this is open. */
  isRefused: boolean
  pay: (tendered: number) => Promise<void>
  back: () => void
}
/** Cash for one bill. The amount stands in the field already, so Enter takes just that. */
export function PayDialog({ bill, noBill, busy, isRefused, pay, back }: PayDialogProps) {
  const total = bill.checked.checked.priced?.totalSatang ?? 0
  const [typed, setTyped] = useState(() => bahtOf(total))
  const isRested = useRested()
  const form = useRef<HTMLFormElement>(null)
  const read = readTendered(typed, total)
  const mayPay = !noBill || noBill.canRetry
  function give(amount: number) {
    setTyped(bahtOf(amount))
    form.current?.querySelector('input')?.focus()
  }
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press') back() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">รับเงินสด</DialogTitle>
          <IconButton label="ปิด" busy={!!busy} onClick={back}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); if (isRested() && mayPay && 'tendered' in read) void pay(read.tendered) }}>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
            {isRefused && <NotInBill />}
            {noBill && <Notice kind={noBill.kind} title={noBill.title}>{noBill.text}</Notice>}
            {busy === 'long' && <Notice kind="unknown" title="ยังไม่รู้ผล กำลังรอที่เก็บข้อมูลในเครื่อง">อย่าเพิ่งรับหรือคืนเงิน ถ้ายังไม่เสร็จ ให้ปิดแท็บอื่นของโปรแกรมนี้</Notice>}
            <DialogDescription className="flex items-end justify-between gap-3"><span>ต้องชำระ</span><span className="font-display text-amount font-semibold text-link tabular-nums">{bahtOf(total)}</span></DialogDescription>
            <TextField label="เงินที่รับ (บาท)" inputMode="decimal" autoComplete="off" readOnly={!!busy} value={typed} onChange={setTyped} onFocus={(event) => event.target.select()} />
            <div role="group" aria-label="จำนวนที่ใช้บ่อย" className="grid grid-cols-3 gap-2">
              {[total, ...likelyAmounts(total)].map((amount) => <Button key={amount} variant="outline" busy={!!busy} onClick={() => give(amount)}>{amount === total ? 'พอดี' : (amount / 100).toLocaleString('en-US')}</Button>)}
            </div>
            <p role="status" className="flex min-h-13 items-end justify-between gap-3">
              {'wrong' in read ? <span className="text-lg font-semibold">{read.wrong}</span> : <><span>เงินทอน</span><span className="font-display text-amount font-semibold tabular-nums">{bahtOf(read.tendered - total)}</span></>}
            </p>
          </div>
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังบันทึก…'}</p>
            <Button variant="outline" busy={!!busy} onClick={back}>กลับไปที่บิล</Button>
            {mayPay && <Button type="submit" variant="action" busy={!!busy}>{noBill ? 'ลองอีกครั้ง' : 'รับเงิน'}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const titles: Record<JustSold['how'], string> = { sold: 'ขายแล้ว', again: 'บิลนี้ขายไปแล้วก่อนหน้านี้', otherwise: 'ของในตะกร้ายังไม่ได้ขาย', left: 'บิลก่อนปิดหน้าขายแล้ว' }

const knownBaht = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))

/** What was kept, all of it as the bill has it. Enter goes on, wherever the focus is in it. */
export function SoldDialog({ sold: { bill, how, isMore, isLess }, isRefused, onSeen, focusAfter }: { sold: JustSold; isRefused: boolean; onSeen: () => void; focusAfter: () => HTMLElement | null }) {
  const isRested = useRested()
  const described = useId()
  const { no, content: { total, lines } } = bill
  const { tendered, change } = moneyOf(bill)
  /** When a letter or a digit last came. The page to sell on, which keeps slow scanners away, may not be shown yet. */
  const stray = useRef(-Infinity)
  function onKeyDown(event: KeyboardEvent) {
    if (event.key.length === 1 && event.key !== ' ') stray.current = event.timeStamp
    if (event.key !== 'Enter' || event.defaultPrevented) return
    event.preventDefault()
    if (event.timeStamp - stray.current >= afterStray) go()
  }
  const go = () => { if (isRested()) onSeen() }
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press') go() }}>
      <DialogContent aria-describedby={described} finalFocus={focusAfter} onKeyDown={onKeyDown}>
        <DialogHeader><DialogTitle className="text-lg font-semibold">{titles[how]}</DialogTitle></DialogHeader>
        <div id={described} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {isRefused && <NotInBill />}
          {how === 'again' && <Notice kind="warn" title="ไม่ได้ขายซ้ำ">เงินที่รับและเงินทอนข้างล่างเป็นของครั้งแรก ดูว่าลูกค้าจ่ายแล้วหรือยัง</Notice>}
          {how === 'left' && <Notice kind="warn" title="หน้าขายปิดไปก่อนบอกผล">ไม่ต้องขายของข้างล่างซ้ำ ดูว่ารับเงินและทอนเงินแล้วหรือยัง</Notice>}
          {how === 'otherwise' && <Notice kind="block" title="อย่าเพิ่งรับเงินของในตะกร้า">ข้างล่างเป็นบิลเดิมที่ขายไปแล้ว กลับไปเอาของที่อยู่ในบิลเดิมออกจากตะกร้า แล้วรับเงินส่วนที่เหลือเป็นบิลใหม่</Notice>}
          {isMore && <Notice kind="warn" title="ของที่ใส่เพิ่มหลังกดรับเงินไม่อยู่ในบิลนี้">เทียบกับรายการข้างล่าง แล้วใส่ของที่ขาดในบิลถัดไป</Notice>}
          {isLess && <Notice kind="warn" title="ของที่ลดหรือเอาออกหลังกดรับเงินขายไปในบิลนี้แล้ว">เทียบกับรายการข้างล่าง ยอดและเงินทอนเป็นของทั้งบิลนี้</Notice>}
          <dl className="grid grid-cols-[auto_1fr] items-end gap-x-3 gap-y-1 tabular-nums *:even:text-right">
            <dt>เลขบิล</dt><dd className="font-semibold">{no}</dd>
            <dt>ยอด</dt><dd>{bahtOf(total)}</dd>
            <dt>รับเงินสด</dt><dd>{knownBaht(tendered)}</dd>
            <dt className="font-semibold">เงินทอน</dt><dd className="font-display text-amount font-semibold text-link">{knownBaht(change)}</dd>
          </dl>
          {(how === 'otherwise' || how === 'left' || isMore || isLess) && <ul aria-label="ของในบิลนี้" className="list-disc pl-5 wrap-anywhere">{lines.map((l, i) => <li key={i}>{l.name} {l.qty.toLocaleString('en-US')} {l.unitName}</li>)}</ul>}
        </div>
        <DialogFooter><Button variant="action" onClick={go}>{how === 'otherwise' ? 'กลับไปที่ตะกร้า' : 'เริ่มบิลใหม่'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
