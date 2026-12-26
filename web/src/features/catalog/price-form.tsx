import { useState } from 'react'
import type { FieldProblem, ProductPrice, ProductPriceSet, UnitPrices } from '@/api/api.gen.schemas'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime, wrongYear } from '@/ui/dates'
import { RadioField, TextField } from '@/ui/form-fields'
import { bahtOf, satangOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { amountOf, nameOf, same, whoSet, type Which } from './price-words'
import { errorOf, Form } from './product-forms'
import { countOf, unitWords } from './words'

/** A unit with its prices, and what the base unit was called then. */
export type SeenUnit = { unit: UnitPrices; baseUnit: string }

/** What is set for later begins also when the price of now is changed or ends. Of two for one time only the new one does. */
export function StillToCome({ of: { unit }, which, startsAt }: { of: SeenUnit; which: Which; startsAt?: string }) {
  const all = unit.later.filter(same(which))
  const isReplaced = (each: ProductPrice) => !!startsAt && Date.parse(each.startsAt) === Date.parse(startsAt)
  const list = (title: string, later: ProductPrice[]) => later.length > 0 && <Notice kind="warn" quiet title={title}>{later.map((each) => <p key={each.id}>{amountOf(each, unit.name)} ตั้งแต่ {formatDateTime(each.startsAt)}</p>)}</Notice>
  return <>{list('ราคาที่ตั้งไว้เวลานี้จะถูกแทน', all.filter(isReplaced))}{list('ราคาที่ตั้งล่วงหน้าไว้ยังเริ่มตามเวลา', all.filter((each) => !isReplaced(each)))}</>
}

/** What was set for later when the person looked, and began since. Nobody else did anything then. */
const begunSince = (before: SeenUnit, { unit }: SeenUnit) =>
  before.unit.version === unit.version ? before.unit.later.filter(({ startsAt }) => Date.parse(startsAt) <= Date.parse(unit.readAt)) : []

export const refusedBecause = (before: SeenUnit, seen?: SeenUnit) =>
  `${seen && begunSince(before, seen).length > 0 ? 'ราคาที่ตั้งล่วงหน้าเริ่มใช้แล้ว' : 'มีคนแก้ไปก่อน'} ครั้งนี้จึงยังไม่ได้บันทึก`

/** Why the server refused what was sent from before. A new name may mean another unit. */
export function WhatChanged({ before, seen }: { before: SeenUnit; seen: SeenUnit }) {
  const [was, is] = [unitWords(before.unit, before.baseUnit), unitWords(seen.unit, seen.baseUnit)]
  return (
    <>
      {was !== is && <p className="wrap-anywhere">หน่วยนี้เปลี่ยนชื่อจาก “{was}” เป็น “{is}” ดูให้แน่ว่ายังเป็นหน่วยที่ต้องการ</p>}
      {begunSince(before, seen).map((each) => <p key={each.id} className="wrap-anywhere">{nameOf(each, seen.unit.name)}: {amountOf(each, seen.unit.name)} เริ่มใช้แล้วเมื่อ {formatDateTime(each.startsAt)}</p>)}
    </>
  )
}

type PriceFormProps = {
  /** The newest that is known. */
  seen: SeenUnit
  /** Without a minQty: a price by quantity that is typed here. */
  which: Pick<Which, 'priceType'> & { minQty?: number }
  /** What it was before somebody else changed it. Then the server refused, and what was typed waits for another press. */
  before?: SeenUnit
  /** What is wrong in the fields, while the form stays open. */
  onSend: (body: ProductPriceSet, typed: string) => Promise<FieldProblem[] | undefined>
  onCancel: () => void
}

export function PriceForm({ seen, which, before, onSend, onCancel }: PriceFormProps) {
  const { unit, baseUnit } = seen
  const [first] = useState(() => (which.minQty ? unit.now.find(same({ priceType: which.priceType, minQty: which.minQty })) : undefined))
  const [quantity, setQuantity] = useState('')
  const [baht, setBaht] = useState(first?.priceSatang ? bahtOf(first.priceSatang) : '')
  const [per, setPer] = useState(first?.isTotal ? 'total' : 'one')
  const [begin, setBegin] = useState('now')
  const [day, setDay] = useState('')
  const [time, setTime] = useState('')
  const [wrong, setWrong] = useState<FieldProblem[]>([])

  const byQuantity = which.minQty !== 1
  const minQty = which.minQty ?? countOf(quantity) ?? 0
  const hasQuantity = which.minQty !== undefined || minQty >= 2 // 1 would be the retail price
  const satang = satangOf(baht)
  const isTotal = byQuantity && per === 'total'
  // Thailand has had the same time all year since long before this program.
  const startsAt = begin === 'later' && day && time ? `${day}T${time}:00+07:00` : undefined
  const begins = startsAt && formatDateTime(startsAt)
  const wanted = hasQuantity ? { priceType: which.priceType, minQty } : undefined
  const now = wanted && unit.now.find(same(wanted))
  const name = wanted ? nameOf(wanted, unit.name) : 'ราคาตามจำนวน'

  async function send() {
    const problems: FieldProblem[] = []
    if (!hasQuantity) problems.push({ field: 'minQty', message: 'ใส่จำนวนเต็มตั้งแต่ 2 ไม่ต้องใส่จุลภาค' })
    if (satang === null || satang === undefined) problems.push({ field: 'priceSatang', message: 'ใส่ราคาเป็นบาท ทศนิยมไม่เกินสองตำแหน่ง เช่น 1250.50' })
    if (begin === 'later' && (!begins || begins === UNKNOWN)) problems.push({ field: 'startsAt', message: 'เลือกทั้งวันและเวลา' })
    setWrong(problems)
    if (problems.length > 0 || satang === null || satang === undefined) return
    const body = { version: unit.version, readAt: unit.readAt, unit: unit.name, baseUnit, priceType: which.priceType, minQty, priceSatang: satang, isTotal, ...(startsAt && { startsAt }) }
    setWrong((await onSend(body, `${name}: ${amountOf(body, unit.name)}${begins ? ` เริ่ม ${begins}` : ''}`)) ?? [])
  }

  return (
    <ConfirmDialog title={`${first ? 'เปลี่ยน' : 'ตั้ง'}${which.minQty ? name : 'ราคาตามจำนวน'}: ${unitWords(unit, baseUnit)}`} description="มีผลเฉพาะสาขานี้" confirm={before ? 'บันทึกราคาที่พิมพ์แทน' : 'บันทึกราคา'} cancel="ไม่บันทึก" onConfirm={send} onCancel={onCancel}>
      <Form wrong={wrong} shown={['priceSatang', 'startsAt', ...(which.minQty ? [] : ['minQty'])]}>
        {before && (
          <Notice kind="block" title={refusedBecause(before, seen)}>
            <WhatChanged before={before} seen={seen} />
            <p>ที่คุณพิมพ์ยังอยู่ ดูราคาตอนนี้ด้านล่างก่อน ถ้ายังต้องการ ให้กดบันทึกอีกครั้ง</p>
          </Notice>
        )}
        {!which.minQty && <TextField label={`ซื้อตั้งแต่กี่${unit.name}`} autoComplete="off" inputMode="numeric" value={quantity} onChange={setQuantity} error={errorOf(wrong, 'minQty')} />}
        {wanted && <p className="wrap-anywhere">ตอนนี้ {name}: {now ? `${amountOf(now, unit.name)} ${whoSet(now)}` : 'ยังไม่ได้ตั้ง'}</p>}
        {byQuantity && <RadioField label="ราคาที่ใส่เป็นราคาของ" options={[['one', `หนึ่ง${unit.name}`], ['total', hasQuantity ? `${minQty.toLocaleString('en-US')} ${unit.name}รวมกัน` : 'ทั้งจำนวนรวมกัน']]} value={per} onChange={setPer} />}
        <TextField label="ราคา (บาท)" autoComplete="off" inputMode="decimal" value={baht} onChange={setBaht} error={errorOf(wrong, 'priceSatang')} />
        {wanted && !!satang && <p className="font-semibold tabular-nums wrap-anywhere">{amountOf({ minQty, priceSatang: satang, isTotal }, unit.name)}{isTotal && ' ซื้อมากกว่านี้คิดเฉลี่ยในอัตราเดียวกัน'}</p>}
        <RadioField label="เริ่มใช้" options={[['now', 'ทันที'], ['later', 'ตั้งล่วงหน้า']]} value={begin} onChange={setBegin} />
        {begin === 'later' && (
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <TextField label="วันที่เริ่มใช้" type="date" value={day} onChange={setDay} hint={wrongYear(day) ?? (begins && begins !== UNKNOWN ? `เริ่ม ${begins} เวลาไทย` : 'เวลาไทย')} error={errorOf(wrong, 'startsAt')} />
            <TextField label="เวลาที่เริ่มใช้" type="time" value={time} onChange={setTime} />
          </div>
        )}
        {wanted && <StillToCome of={seen} which={wanted} startsAt={startsAt} />}
      </Form>
    </ConfirmDialog>
  )
}
