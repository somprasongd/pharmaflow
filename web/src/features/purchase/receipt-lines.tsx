import { Plus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ProductToReceive } from '@/api/api.gen.schemas'
import { Button, IconButton } from '@/ui/button'
import { formatDate, wrongYear } from '@/ui/dates'
import { DateField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import type { OpenDraft, View } from './open-draft'
import { Checks } from './receipt-checks'
import { codeHint, typedIn, unitKey as valueOf, unitText, type LineDraft } from './receipt-draft'

type LineProps = {
  line: LineDraft
  index: number
  name: string
  product?: ProductToReceive
  view: View
  work: OpenDraft
  isFirst: boolean
  /** Its cost is not known until the tax of the bill is. */
  wantsTax: boolean
  errorOf: (field: string) => string | undefined
  put: (line: LineDraft) => void
  onLot: () => void
  onRemove: () => void
  onAccept: (key: string) => void
  /** The new prices of its product. */
  prices: ReactNode
  /** To send a picture of its product. */
  photo?: ReactNode
}

const dayHint = (day: string) => wrongYear(day) ?? (day ? formatDate(day) : 'เว้นว่างถ้าไม่ทราบ')

/** One lot. isFirst: it was just added, so the next thing to type is how many. */
export function Line({ line, index, name, product, view, work, isFirst, wantsTax, errorOf, put, onLot, onRemove, onAccept, prices, photo }: LineProps) {
  const own = (field: 'qty' | 'freeQty' | 'unitPrice' | 'lineTotal' | 'lineDiscount' | 'lotNo' | 'madeOn' | 'expiresOn') => ({
    value: line[field], onChange: (typed: string) => put(typedIn(line, { [field]: typed })), error: errorOf(`lines.${index}.${field}`), autoComplete: 'off',
  })
  const worked = (field: LineDraft['worked'], from: string) => (line.worked === field ? `คิดให้จาก${from}` : undefined)
  const change = view.unitChanges.get(line.key)
  // Of what was typed before only as long as it still stands there.
  const now = change && line.unit && valueOf(change.was) === valueOf(line.unit) ? change : undefined
  const units = product?.units ?? []
  const choices = line.unit && !units.some((each) => valueOf(each) === valueOf(line.unit!)) ? [line.unit, ...units] : units
  const title = `${index + 1}. ${name}`
  return (
    <section aria-label={title} data-line={line.key} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold wrap-anywhere">{title}</h3>
        <IconButton label={`เอาบรรทัด ${title} ออก`} onClick={onRemove}><X className="size-5" /></IconButton>
      </div>
      {now && (
        <Notice kind="block" title={`ตอนคีย์หน่วยเป็น ${unitText(now.was)}`} actions={now.now && <Button variant="outline" onClick={() => now.now && put({ ...line, unit: now.now })}>ตรวจจำนวนแล้ว ใช้ {unitText(now.now)}</Button>}>
          {now.now ? `ตอนนี้ทะเบียนสินค้าเปลี่ยนเป็น ${unitText(now.now)} ตรวจจำนวนกับของจริงก่อน ยังรับเข้าไม่ได้จนกว่าจะเลือกหน่วยใหม่` : 'ตอนนี้เลิกใช้หน่วยนี้แล้ว เลือกหน่วยใหม่และตรวจจำนวน จึงจะรับเข้าได้'}
        </Notice>
      )}
      <div className="grid grid-cols-2 items-start gap-3 md:grid-cols-4 xl:grid-cols-5">
        <SelectField label="หน่วย" options={choices.map((each) => [valueOf(each), unitText(each)])} value={line.unit && valueOf(line.unit)} onChange={(next) => put({ ...line, unit: choices.find((each) => valueOf(each) === next) ?? line.unit })} error={now ? undefined : errorOf(`lines.${index}.unitId`)} hint={line.unit ? undefined : product ? 'เลือกหน่วยตามกล่อง' : 'กำลังโหลดหน่วย'} />
        <TextField label="จำนวนซื้อ" inputMode="numeric" autoFocus={isFirst} {...own('qty')} />
        <TextField label="แถม" inputMode="numeric" {...own('freeQty')} />
        <TextField label="ราคาต่อหน่วย" inputMode="decimal" hint={worked('unitPrice', 'ยอด ÷ จำนวน ปัดเศษ')} {...own('unitPrice')} />
        <TextField label="ยอดรวมบรรทัด" inputMode="decimal" hint={[worked('lineTotal', 'จำนวน × ราคา'), wantsTax && 'ทุนยังไม่ทราบ เลือก “ภาษีในบิลนี้” ที่หัวใบก่อน'].filter(Boolean).join(' · ') || undefined} {...own('lineTotal')} />
        <TextField label="ส่วนลดบรรทัด" inputMode="decimal" {...own('lineDiscount')} />
        <TextField label="Lot" maxLength={50} hint={codeHint(line.lotNo)} {...own('lotNo')} />
        <DateField label="วันผลิต" hint={dayHint(line.madeOn)} {...own('madeOn')} />
        <DateField label="วันหมดอายุ" hint={dayHint(line.expiresOn)} {...own('expiresOn')} />
      </div>
      {prices}
      <Checks checked={view.checks.get(line.key)} baseUnit={line.unit?.baseUnit ?? UNKNOWN} what={`บรรทัด ${index + 1} `} isWaiting={!work.isSaved} isOld={work.isDirty} onAccept={view.message?.stops === 'over' ? undefined : () => onAccept(line.key)} />
      {photo}
      <div><Button variant="outline" size="sm" onClick={onLot}><Plus className="size-4" />อีก Lot ของตัวนี้</Button></div>
    </section>
  )
}
