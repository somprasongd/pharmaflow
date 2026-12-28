import { useState } from 'react'
import { setBillDiscount, type BillDiscount } from '@/local/cart'
import { openOf } from '@/local/approve'
import { asksForBill, type BillRoom } from '@/local/give'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'
import { AskNotice, NotYours } from './price-dialog'
import { askWords, ceilingWords, howWords, noShareWords, overWords, readAmount, refusals, type Amount } from './sale-words'
import type { Sale } from './use-sale'

interface BillDiscountProps { sale: Sale; shortcut?: string; staffName: (id: number) => string; search: () => HTMLElement | null }

/** The discount at the end of the bill: what it is, what is wrong with it, and the only place to change it or take it out. */
export function BillDiscountRow({ sale, shortcut, staffName, search }: BillDiscountProps) {
  const [isOpen, setOpen] = useState(false)
  const { cart: { discount }, result: { checked: { priced }, isSeller }, result, run } = sale
  const off = priced && priced.totalSatang !== null ? offOf(priced.lines) : null
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {discount && <span className="mr-auto tabular-nums">ท้ายบิล {howWords(discount.how)}{'share' in discount.how && off !== null && ` · ${bahtOf(off)}`}</span>}
        <Button size="sm" variant="outline" data-does="billDiscount" shortcut={shortcut} aria-label={discount ? 'แก้ส่วนลดท้ายบิล' : undefined} onClick={() => setOpen(true)}>{discount ? 'แก้' : 'ส่วนลดท้ายบิล'}</Button>
        {discount && <Button size="sm" variant="outline" aria-label="เอาส่วนลดท้ายบิลออก" onClick={() => { search()?.focus(); run('ส่วนลดท้ายบิล', (cart, now) => setBillDiscount(cart, now, null), () => ({ text: 'เอาส่วนลดท้ายบิลออกแล้ว', line: null })) }}>เอาออก</Button>}
      </div>
      {priced?.totalSatang === null && priced.why === 'discount_too_large' && <StatusBadge kind="block">{priced.mostSatang ? `ส่วนลดท้ายบิลมากเกินไป ลดได้มากสุด ${bahtOf(priced.mostSatang)}` : 'บิลนี้ไม่มีรายการที่ลดท้ายบิลได้ เอาส่วนลดออกก่อน'}</StatusBadge>}
      {discount && isSeller && asksForBill(openOf(result)) && <StatusBadge kind="warn">{`ส่วนลด: ${askWords(asksForBill(result.stops))}`}</StatusBadge>}
      {isOpen && <BillDiscountDialog {...{ sale, staffName, search }} onClose={() => setOpen(false)} />}
    </div>
  )
}
const offOf = (lines: readonly { shareSatang: number | null }[]) => lines.reduce((n, l) => n + (l.shareSatang ?? 0), 0)

function BillDiscountDialog({ sale, staffName, search, onClose }: BillDiscountProps & { onClose: () => void }) {
  const { ceiling, cart: { discount }, run, tryOnBill, troubles, nextId } = sale
  const [typed, setTyped] = useState(discount ? ('share' in discount.how ? `${discount.how.share / 100}` : bahtOf(discount.how.satang)) : '')
  const [by, setBy] = useState<Amount>(discount && 'share' in discount.how ? 'share' : 'off')
  const [isPressed, setPressed] = useState(false)
  /** What is told from now on, such as a scan, would be behind this. */
  const [since] = useState(nextId)
  const told = troubles.find(({ id }) => id >= since)

  const room = sale.roomOfBill()
  const read = readAmount(typed, by, true)
  const next: BillDiscount | null = 'wrong' in read ? null : by === 'share' ? { share: read.n } : { satang: read.n }
  const tried = next && tryOnBill(next)
  const after = tried?.refused === null ? tried.after.checked.priced : null
  const off = after ? offOf(after.lines) : 0

  /** Why it is not taken. null: it is. */
  function whyWrong(): string | null {
    if ('wrong' in read) return read.wrong ?? (isPressed ? 'ใส่ส่วนลด' : null)
    if (tried?.refused) return refusals[tried.refused]
    if (after?.totalSatang === null && after.why === 'discount_too_large') return `มากเกินไป ลดได้มากสุด ${bahtOf(after.mostSatang)}`
    if (!after || after.totalSatang === null) return refusals.discount_wrong
    return off ? null : 'น้อยเกินไป ยอดไม่ลดลงแม้สตางค์เดียว'
  }
  const wrong = whyWrong()

  function use() {
    if (!next || wrong) return setPressed(true)
    run('ส่วนลดท้ายบิล', (cart, now) => setBillDiscount(cart, now, next), () => ({ text: `ส่วนลดท้ายบิล: ${howWords(next)}`, line: null }))
    onClose()
  }

  const its = { title: 'ส่วนลดท้ายบิล', focusAfter: search, onCancel: onClose }
  if (!sale.result.isSeller) return <NotYours {...its} />
  const canGive = !!room?.mostSatang
  return (
    <ConfirmDialog {...its} confirm={canGive ? 'ใช้ส่วนลด' : undefined} cancel={canGive ? 'ไม่ลด' : 'กลับไปขายต่อ'} startAtTop={!canGive} onConfirm={use}>
      {told && <Notice key={told.id} kind={told.kind} title={told.title}>{told.text}</Notice>}
      {!room && <Notice kind="block" title="ยังลดท้ายบิลไม่ได้ เพราะมีรายการที่คิดยอดไม่ได้" quiet>แก้หรือเอารายการนั้นออกก่อน</Notice>}
      {room && canGive && <>
        <p className="tabular-nums">ลดจากยอด {bahtOf(room.fromSatang)} · ลดได้มากสุด {bahtOf(room.mostSatang)}</p>
        <TextField label="ส่วนลด" hint={`${ceilingWords(ceiling, sale.around.blocksOverCeiling === true)}${by === 'off' ? ' · ลดจำนวนหรือเอาของออกแล้ว ส่วนลดเป็นบาทจะถูกล้าง' : ''}`} error={wrong ?? undefined} inputMode="decimal" autoComplete="off" value={typed} onChange={setTyped} onFocus={(event) => event.target.select()} />
        <RadioField label="ส่วนลดเป็น" options={[['off', 'บาท'], ['share', '%']]} value={by} onChange={(to) => setBy(to as Amount)} />
      </>}
      {room && room.without.length > 0 && <Without room={room} sale={sale} />}
      <div role="status" className="flex flex-col gap-3 empty:hidden">
        {room && after && after.totalSatang !== null && !wrong && <>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums *:odd:text-muted-foreground *:even:text-right">
            <dt>ยอดก่อนลดท้ายบิล</dt><dd>{bahtOf(after.totalSatang + off)}</dd>
            <dt>ลดไป</dt><dd>{bahtOf(off)}</dd>
            <dt>ต้องชำระ</dt><dd className="font-semibold">{bahtOf(after.totalSatang)}</dd>
          </dl>
          {tried?.refused === null && tried.approvers && <AskNotice isStopped={tried.isStopped} why={overWords(ceiling)} approvers={tried.approvers} staffName={staffName} />}
        </>}
      </div>
    </ConfirmDialog>
  )
}

/** The lines that get none of it, by why. A long bill has too many to name. */
function Without({ room: { without, mostSatang }, sale }: { room: BillRoom; sale: Sale }) {
  const whys = [...new Set(without.map(({ because }) => because))]
  const nameOf = (line: number) => sale.nameOf(sale.cart.lines[line]!.productId)
  return (
    <Notice kind={mostSatang ? 'warn' : 'block'} title={mostSatang ? `ไม่ลดให้ ${without.length} รายการ เป็นเงิน ${bahtOf(without.reduce((n, { satang }) => n + satang, 0))}` : 'บิลนี้ไม่มีรายการที่ลดท้ายบิลได้'} quiet>
      <ul className="flex flex-col gap-1.5">
        {whys.map((why) => {
          const its = [...new Set(without.filter(({ because }) => because === why).map(({ line }) => nameOf(line)))]
          return <li key={why} className="wrap-anywhere">{its.slice(0, 3).join(', ')}{its.length > 3 && ` และอีก ${its.length - 3} รายการ`}: {noShareWords(why, sale.around.drugBillDiscount)}</li>
        })}
      </ul>
    </Notice>
  )
}
