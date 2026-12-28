import { useState } from 'react'
import type { CartLine, LineDiscount } from '@/local/cart'
import { givePrice } from '@/local/give'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { amountOf, askWords, ceilingWords, howWords, noDiscountWords, overWords, priceWords, readAmount, refusals, type Amount } from './sale-words'
import type { Sale } from './use-sale'

interface PriceDialogProps {
  sale: Sale
  line: CartLine
  unitName: string
  staffName: (id: number) => string
  focusAfter: () => HTMLElement | null
  onClose: () => void
}

/** Another price for one line, or something off it. All that it says comes of the rules, as the bill itself does. */
export function PriceDialog({ sale, line: { key, productId, quantity, given }, unitName, staffName, focusAfter, onClose }: PriceDialogProps) {
  const { around, cart, ceiling, result, run, tryOn, troubles, nextId } = sale
  const how = given?.how
  const [typed, setTyped] = useState({ price: how && 'price' in how ? bahtOf(how.price) : '', off: how && 'off' in how ? bahtOf(how.off) : how && 'share' in how ? `${how.share / 100}` : '' })
  const { price, off } = typed
  /** Both fields, as they were when somebody came to the one where they are. */
  const [atFocus, setAtFocus] = useState(typed)
  /** Only one of the two counts, so typing in one empties the other. A scan puts its own field back (use-scans.ts), and then the other one is back too. */
  const type = (its: Partial<typeof typed>) => setTyped(Object.entries(its).every(([field, text]) => atFocus[field as keyof typeof typed] === text) ? atFocus : { price: '', off: '', ...its })
  const [by, setBy] = useState<Amount>(how && 'share' in how ? 'share' : 'off')
  const [isPressed, setPressed] = useState(false)
  /** What is told from now on, such as a scan, would be behind this. */
  const [since] = useState(nextId)

  const i = cart.lines.findIndex((l) => l.key === key)
  const name = sale.nameOf(productId)
  const normal = result.checked.priced?.lines[i]?.normal
  const because = sale.whyNotLower(key)
  const isOff = !because && !!off.trim()
  const read = isOff ? readAmount(off, by) : readAmount(price, 'price')
  const next: LineDiscount | null = 'wrong' in read ? null : !isOff ? { price: read.n } : by === 'share' ? { share: read.n } : { off: read.n }
  const tried = next && tryOn(key, next)
  const after = tried?.refused === null ? tried.after : null
  const line = after?.checked.priced?.lines[i]

  /** Why it is not taken. null: it is. */
  function whyWrong(): string | null {
    if ('wrong' in read) return read.wrong ?? (isPressed ? 'ใส่ราคาใหม่ หรือส่วนลด อย่างใดอย่างหนึ่ง' : null)
    if (tried?.refused) {
      if (tried.refused !== 'discount_wrong') return refusals[tried.refused]
      if (typeof normal?.totalSatang !== 'number') return `${UNKNOWN}ราคาปกติ จึงคิดส่วนลดไม่ได้ ใส่ราคาต่อหน่วยแทน`
      return by === 'off' && read.n >= normal.totalSatang ? `ต้องน้อยกว่ายอดของบรรทัด ${bahtOf(normal.totalSatang)}` : `น้อยเกินไป ราคาต่อ${unitName}ไม่ลดลงแม้สตางค์เดียว`
    }
    if (!line) return refusals.discount_wrong
    if (line.totalSatang === null) return line.why === 'no_discount' ? (line.normal.totalSatang === null ? `${UNKNOWN}ราคาปกติ จึงแก้ราคาไม่ได้` : 'ต่ำกว่าราคาปกติไม่ได้') : refusals.discount_wrong
    return line.totalSatang === line.normal.totalSatang ? 'เท่ากับราคาปกติ ไม่ต้องแก้' : null
  }
  const wrong = whyWrong()
  const isReady = !!line && !wrong

  function use() {
    if (!isReady || !next) return setPressed(true)
    run(name, (now, its) => givePrice(now, its, key, next), () => ({ text: `${name}: ${howWords(next, unitName)}`, line: key }))
    onClose()
  }

  const told = troubles.find(({ id }) => id >= since)
  const [closed, whoOpens] = because ? noDiscountWords(because, around.products.get(productId)?.product ?? {}, around.drugItemDiscount) : []
  const its = { title: 'แก้ราคาหรือส่วนลด', description: `${name} ${quantity.toLocaleString('en-US')} ${unitName}`, focusAfter, onCancel: onClose }
  if (!result.isSeller) return <NotYours {...its} />
  return (
    <ConfirmDialog {...its} confirm="ใช้ราคานี้" cancel="ไม่แก้" onConfirm={use}>
      {told && <Notice key={told.id} kind={told.kind} title={told.title}>{told.text}</Notice>}
      <TextField
        label={`ราคาใหม่ต่อ${unitName} (บาท)`} hint={normal && `ราคาปกติ ${priceWords(normal, unitName)}`} error={(!isOff && wrong) || undefined}
        inputMode="decimal" autoComplete="off" value={price} onChange={(text) => type({ price: text })} onFocus={(event) => { setAtFocus(typed); event.target.select() }}
      />
      {closed ? <Notice kind="block" title={closed} quiet>{whoOpens}</Notice> : <>
        <TextField
          label="หรือลดทั้งบรรทัด" hint={ceilingWords(ceiling, around.blocksOverCeiling === true)} error={(isOff && wrong) || undefined}
          inputMode="decimal" autoComplete="off" value={off} onChange={(text) => type({ off: text })} onFocus={(event) => { setAtFocus(typed); event.target.select() }}
        />
        <RadioField label="ส่วนลดเป็น" options={[['off', 'บาท'], ['share', '%']]} value={by} onChange={(to) => setBy(to as Amount)} />
      </>}
      <div role="status" className="flex flex-col gap-3 empty:hidden">
        {isReady && after && line.totalSatang !== null && <>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums *:odd:text-muted-foreground *:even:text-right">
            <dt>ราคาปกติของบรรทัด</dt><dd>{amountOf(line.normal.totalSatang)}</dd>
            <dt>ราคาใหม่ต่อ{unitName}</dt><dd>{amountOf(after.bill.lines[i]!.overrideSatang)}</dd>
            <dt>ราคาใหม่ของบรรทัด</dt><dd className="font-semibold">{bahtOf(line.totalSatang)}</dd>
            <ChangeOf line={line} />
            <dt>ยอดของบิล</dt><dd className="font-semibold">{amountOf(after.checked.priced?.totalSatang)}</dd>
          </dl>
          {tried?.refused === null && tried.approvers && <AskNotice isStopped={tried.isStopped} why={line.normal.totalSatang === null ? `${UNKNOWN}ราคาปกติ` : overWords(ceiling)} approvers={tried.approvers} staffName={staffName} />}
        </>}
      </div>
    </ConfirmDialog>
  )
}

/** Before anybody takes what whoever sells may not give alone. */
export function AskNotice({ isStopped, why, approvers, staffName }: { isStopped: boolean; why: string; approvers: number[]; staffName: (id: number) => string }) {
  return <Notice kind="warn" title={`${why} ${isStopped ? 'ต้องมีคนยืนยันก่อนรับเงิน' : askWords(false)}`} quiet>{approvers.length ? `${isStopped ? '' : 'หรือให้ยืนยันก่อนรับเงิน '}ยืนยันได้: ${approvers.map(staffName).join(' · ')}` : isStopped && 'ต้องเป็นเจ้าของหรือเภสัชกร แต่เครื่องนี้ไม่มีชื่อคนที่ยืนยันได้'}</Notice>
}
/** Instead of the fields, for whoever does not sell this bill. */
export function NotYours(its: { title: string; description?: string; focusAfter: () => HTMLElement | null; onCancel: () => void }) {
  return <ConfirmDialog {...its} cancel="กลับไปขายต่อ" startAtTop onConfirm={its.onCancel}><Notice kind="block" title="บิลนี้เป็นของคนอื่น จึงแก้ราคาหรือให้ส่วนลดไม่ได้" quiet>รับช่วงบิลก่อน</Notice></ConfirmDialog>
}

/** Less or more than normal, when that is known. */
function ChangeOf({ line }: { line: { totalSatang: number; normal: { totalSatang: number | null } } }) {
  const more = line.totalSatang - (line.normal.totalSatang ?? line.totalSatang)
  return more === 0 ? null : <><dt>{more < 0 ? 'ลดไป' : 'แพงขึ้น'}</dt><dd>{bahtOf(Math.abs(more))}</dd></>
}
