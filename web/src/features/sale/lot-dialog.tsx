import { useState } from 'react'
import { setLot, type CartLine } from '@/local/cart'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, isReady, wrongYear } from '@/ui/dates'
import { DateField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { UNKNOWN } from '@/ui/unknown'
import { NotYours, Outcome } from './price-dialog'
import type { Sale } from './use-sale'

interface LotDialogProps { sale: Sale; line: CartLine; unitName: string; base: string; focusAfter: () => HTMLElement | null; onClose: () => void }

/** The lot that is in hand, and the day on its box. Nobody has to open it: the rule chooses, and the gates stop what may not be sold. */
export function LotDialog({ sale, line: { key, productId, unitId, quantity, picked, newLotExpiresOn }, unitName, base, focusAfter, onClose }: LotDialogProps) {
  const { around, result, run } = sale
  const product = around.products.get(productId)
  // More than one is from no page that there is yet. It is not shown as one of them, and goes only when somebody chooses.
  const [chosen, setChosen] = useState(picked ? (picked.length === 1 ? `${picked[0]!.lotId}` : '') : 'auto')
  const [day, setDay] = useState(newLotExpiresOn ?? '')
  const [isPressed, setPressed] = useState(false)

  const name = sale.nameOf(productId)
  const needs = quantity * (product?.units.find(({ id }) => id === unitId)?.factor ?? NaN)
  const n = (qty: number) => `${qty.toLocaleString('en-US')} ${base}`
  // As the rule chooses: what expires first, and last what nobody knows the day of.
  const lots = around.lots.filter((l) => l.productId === productId).toSorted((a, b) => (a.expiresOn ?? '9999-99-99').localeCompare(b.expiresOn ?? '9999-99-99') || a.id - b.id)
  const leftOf = (l: (typeof lots)[number]) => Math.max(0, l.sellable - result.cart.lines.flatMap((other) => (other.key === key ? [] : other.picked ?? [])).reduce((sum, p) => sum + (p.lotId === l.id ? p.quantity : 0), 0))
  const isPast = (on: string | null) => on !== null && on < around.today
  const mayBeSold = (l: (typeof lots)[number]) => l.sellable > 0 && !isPast(l.expiresOn)
  const numberOf = (id: number) => `Lot ${around.lotNos?.get(id) ?? UNKNOWN}`
  const wrong = day && !isReady(day) ? (wrongYear(day) ?? 'ใส่วัน เดือน และปีให้ครบ หรือล้างช่องนี้') : undefined

  function use() {
    if (wrong) return setPressed(true)
    const lotId = chosen === 'auto' ? null : Number(chosen)
    const [isSameLot, isSameDay] = [chosen === '' || lotId === (picked?.[0]?.lotId ?? null), (day || null) === newLotExpiresOn]
    if (!isSameLot || !isSameDay) run(name, (cart, now) => setLot(cart, now, key, isSameLot ? undefined : lotId, day || null), () => ({ text: `${name}: ${[...(isSameLot ? [] : [lotId === null ? 'ให้โปรแกรมเลือก Lot' : `เลือก ${numberOf(lotId)}`]), ...(isSameDay ? [] : [day ? `วันบนกล่อง ${formatDate(day)}` : 'ล้างวันบนกล่อง'])].join(' · ')}`, line: key }))
    onClose()
  }

  const its = { title: 'Lot และวันบนกล่อง', description: `${name} ${quantity.toLocaleString('en-US')} ${unitName}`, focusAfter, onCancel: onClose }
  if (!result.isSeller) return <NotYours {...its} because="บิลนี้เป็นของคนอื่น จึงเลือก Lot ไม่ได้" />
  // One of which nothing is left is in no list: nothing of it is held, and it is not in anybody's hand.
  const barred = lots.filter((l) => !mayBeSold(l) && l.sellable + l.quarantined + l.toDestroy > 0)
  return (
    <ConfirmDialog {...its} confirm="ใช้ตามนี้" cancel="ไม่แก้" onConfirm={use}>
      <div className="flex flex-col gap-1">
        <RadioCards aria-label="Lot ที่หยิบ" isList value={chosen} onChange={setChosen}>
          <RadioCard value="auto"><span className="min-w-0 flex-1"><span className="font-semibold">ให้โปรแกรมเลือก</span> · หมดอายุก่อนขายก่อน</span></RadioCard>
          {lots.filter(mayBeSold).map((l) => (
            <RadioCard key={l.id} value={`${l.id}`}>
              <span className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
                <span className="font-semibold">{numberOf(l.id)}</span>
                <span className="text-md">หมดอายุ {formatDate(l.expiresOn)} · เหลือ {n(leftOf(l))}</span>
                {leftOf(l) < needs && <StatusBadge kind="warn">{`น้อยกว่าที่ขาย ${n(needs - leftOf(l))}`}</StatusBadge>}
                {l.quarantined + l.toDestroy > 0 && <StatusBadge kind="warn">{`Lot นี้มีที่ห้ามขาย ${n(l.quarantined + l.toDestroy)}`}</StatusBadge>}
              </span>
            </RadioCard>
          ))}
        </RadioCards>
        {lots.some(mayBeSold) && <p className="text-sm text-muted-foreground">หยิบจากหลาย Lot: ลดจำนวนบรรทัดนี้ก่อน เลือก Lot แล้วยิงที่เหลือเป็นอีกบรรทัด</p>}
      </div>
      {barred.length > 0 && <Notice kind="block" title="Lot ที่ห้ามขาย เทียบเลขกับกล่องในมือ" quiet>
        <ul className="list-disc pl-5 wrap-anywhere">{barred.map((l) => <li key={l.id}>{numberOf(l.id)} · หมดอายุ {formatDate(l.expiresOn)} · {[...(isPast(l.expiresOn) ? ['หมดอายุแล้ว'] : []), ...(l.quarantined ? ['กักไว้'] : []), ...(l.toDestroy ? ['รอทำลาย'] : [])].join(' · ')}</li>)}</ul>
      </Notice>}
      <DateField label="วันหมดอายุบนกล่อง (ไม่ใส่ก็ได้)" hint="ปีเป็น ค.ศ. · กล่องบอกแค่เดือน ให้ใส่วันสุดท้ายของเดือน" error={isPressed || wrongYear(day) ? wrong : undefined} autoComplete="off" value={day} onChange={setDay} />
      {!wrong && day && isPast(day) && <Notice kind="block" title="วันนี้ผ่านไปแล้ว อย่าขายกล่องนี้" quiet>ใช้วันนี้แล้วบิลจะรับเงินไม่ได้ จนเปลี่ยนกล่องและใส่วันใหม่</Notice>}
      <Outcome sale={sale} isShort errorAt={() => undefined}>{null}</Outcome>
    </ConfirmDialog>
  )
}
