import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FieldProblem, Product, ProductInShopSave, ProductSuspend } from '@/api/api.gen.schemas'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { CheckboxField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { countOf, whyNot } from './words'

/** What the server says is wrong in the fields. Undefined: this form is done, and what came of it stands in the dialog behind it. */
type Send<Body> = (body: Body, typed: string) => Promise<FieldProblem[] | undefined>
type FormProps<Body> = {
  /** The product as it was when the form opened. What is loaded behind it changes nothing here. */
  seen: Product
  onSend: Send<Body>
  onCancel: () => void
}

/** Something else stops the sale too, and stays when this shop does its part. */
function StillStopped({ seen, of }: { seen: Product; of: string[] }) {
  const others = whyNot({ canSell: seen.canSell, cannotSellBecause: seen.cannotSellBecause.filter((code) => !of.includes(code)) })
  if (seen.cannotSellBecause.every((code) => of.includes(code))) return null
  return <Notice kind="warn" title="ทำแล้วก็ยังขายไม่ได้">{others.map(({ text }) => text).join(' · ')}</Notice>
}

export function Form({ wrong, shown, children }: { wrong: FieldProblem[]; shown: string[]; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { if (wrong.length > 0) body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [wrong])
  const others = wrong.filter(({ field }) => !shown.includes(field))
  return (
    <div ref={body} className="flex flex-col gap-5">
      {others.length > 0 && <Notice kind="block" title="ยังไม่ได้บันทึก">{others.map(({ field, message }) => <p key={field}>{message}</p>)}</Notice>}
      {children}
    </div>
  )
}
export const errorOf = (wrong: FieldProblem[], name: string) => wrong.find(({ field }) => field === name)?.message

/** Begins to sell it in this shop, or changes where it is kept, when to order it and whether it is a quick button. */
export function InShopForm({ seen, onSend, onCancel }: FormProps<ProductInShopSave>) {
  const { shop, details: { tradeName, baseUnit } } = seen
  const [place, setPlace] = useState(shop?.storagePlace ?? '')
  const [point, setPoint] = useState(`${shop?.reorderPoint ?? ''}`)
  // Null: a server from before the quick buttons does not say.
  const wasQuick = shop ? ((shop as Partial<typeof shop>).isQuick ?? null) : false
  const [isQuick, setIsQuick] = useState(wasQuick)
  const [wrong, setWrong] = useState<FieldProblem[]>([])

  async function send() {
    const reorderPoint = countOf(point)
    if (reorderPoint === undefined) return setWrong([{ field: 'reorderPoint', message: 'ใส่จำนวนเต็มตั้งแต่ 0 ไม่เกิน 9 หลัก ไม่ต้องใส่จุลภาค หรือเว้นว่างถ้าไม่ได้ตั้ง' }])
    setWrong([])
    const failed = await onSend({ version: shop?.version ?? 0, baseUnit, storagePlace: place.trim() || null, reorderPoint, ...(isQuick !== null && isQuick !== wasQuick && { isQuick }) }, `ที่เก็บ: ${place.trim() || 'เว้นว่าง'} · จุดสั่งซื้อ: ${reorderPoint === null ? 'เว้นว่าง' : `${reorderPoint} ${baseUnit}`}${isQuick === wasQuick ? '' : ` · ปุ่มขายบ่อย: ${isQuick ? 'ใช่' : 'ไม่ใช่'}`}`)
    if (failed) setWrong(failed)
  }
  return (
    <ConfirmDialog
      title={shop ? `ข้อมูลของสาขานี้: ${tradeName}` : `เปิดขายในสาขานี้: ${tradeName}`}
      description={shop ? 'เปลี่ยนเฉพาะสาขานี้' : 'เปิดเฉพาะสาขานี้ ที่เก็บและจุดสั่งซื้อใส่ทีหลังได้'}
      confirm={shop ? 'บันทึก' : 'เปิดขายในสาขานี้'} cancel="ไม่บันทึก" onConfirm={send} onCancel={onCancel}
    >
      <Form wrong={wrong} shown={['storagePlace', 'reorderPoint', 'isQuick']}>
        {!shop && <StillStopped seen={seen} of={['not_in_shop']} />}
        <TextField label="ที่เก็บ" autoComplete="off" hint="ตู้และชั้น เช่น A-2 เว้นว่างถ้าไม่ได้ตั้ง" value={place} onChange={setPlace} error={errorOf(wrong, 'storagePlace')} />
        <TextField label={`จุดสั่งซื้อ (${baseUnit})`} autoComplete="off" inputMode="numeric" hint={`นับเป็นหน่วยฐาน คือ ${baseUnit} · เว้นว่างถ้าไม่ได้ตั้ง ซึ่งไม่เหมือน 0`} value={point} onChange={setPoint} error={errorOf(wrong, 'reorderPoint')} />
        <CheckboxField label="เป็นปุ่มขายบ่อย" hint="ไม่เกิน 24 ตัวต่อสาขา · รุ่นนี้ตั้งไว้ก่อนได้ หน้าขายยังไม่แสดงปุ่ม" checked={isQuick} onChange={setIsQuick} error={errorOf(wrong, 'isQuick')} />
      </Form>
    </ConfirmDialog>
  )
}

/** Stops selling it in this shop, or sells it again. */
export function SuspendForm({ seen, onSend, onCancel }: FormProps<ProductSuspend>) {
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  const suspend = seen.shop?.suspendedBecause === null
  const what = suspend ? 'ระงับขาย' : 'เลิกระงับขาย'

  async function send() {
    if (!reason.trim()) return setWrong([{ field: 'reason', message: 'ใส่เหตุผลก่อน' }])
    setWrong([])
    const failed = await onSend({ version: seen.shop?.version ?? 0, suspend, reason: reason.trim() }, `เหตุผล: ${reason.trim()}`)
    if (failed) setWrong(failed)
  }
  return (
    <ConfirmDialog title={`${what}: ${seen.details.tradeName}`} description={suspend ? 'สาขานี้ขายสินค้านี้ไม่ได้จนกว่าจะเลิกระงับ สาขาอื่นไม่เปลี่ยน' : `ระงับไว้เพราะ: ${seen.shop?.suspendedBecause}`} confirm={what} onConfirm={send} onCancel={onCancel}>
      <Form wrong={wrong} shown={['reason']}>
        {!suspend && <StillStopped seen={seen} of={['suspended']} />}
        <TextField label="เหตุผล" autoComplete="off" maxLength={200} value={reason} onChange={setReason} error={errorOf(wrong, 'reason')} />
      </Form>
    </ConfirmDialog>
  )
}
