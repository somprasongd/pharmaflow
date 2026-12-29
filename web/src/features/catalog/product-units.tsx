import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { BarcodePlace, FieldProblem, ProductBarcode, ProductUnit } from '@/api/api.gen.schemas'
import { changeProductUnit, addProductUnit, removeProductBarcode, retireProductUnit } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { codeOf } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'
import { limitWarning, mayBeLimited } from './product-draft'
import { errorOf, Form } from './product-forms'
import type { ProductSeen } from './queries'
import { countOf, inTime, unitWords } from './words'

/** What somebody wants to do with the units. Without a unit: add one. */
export type UnitAsk = { form: 'unit'; unit?: ProductUnit } | { form: 'retire' | 'scan'; unit: ProductUnit } | { form: 'remove'; unit: ProductUnit; barcode: ProductBarcode }

export function Units({ units, baseUnit, isFromTill, isBusy, onAsk }: { units: ProductUnit[]; baseUnit: string; isFromTill: boolean; isBusy: boolean; onAsk: (what: UnitAsk) => void }) {
  return (
    <>
      <ul aria-label="หน่วยและบาร์โค้ด" className="flex flex-col gap-3">
        {units.map((unit) => {
          const button = (words: string, form: 'unit' | 'retire' | 'scan') => <Button variant="outline" size="sm" busy={isBusy} aria-label={`${words}: ${unit.name}`} onClick={() => onAsk({ form, unit })}>{words}</Button>
          return (
            <li key={unit.id} className="flex flex-col gap-2 rounded-md border border-border px-3 py-2.5">
              <p className="font-semibold wrap-anywhere">{unitWords(unit, baseUnit)}</p>
              <Barcodes of={unit} isFromTill={isFromTill} isBusy={isBusy} onRemove={(barcode) => onAsk({ form: 'remove', unit, barcode })} />
              <div className="flex flex-wrap gap-2">
                {button('ยิงบาร์โค้ด', 'scan')}
                {/* The base unit is in the form of the product. */}
                {!unit.isBase && <>{button('แก้หน่วย', 'unit')}{button('เลิกใช้', 'retire')}</>}
              </div>
            </li>
          )
        })}
      </ul>
      <div><Button variant="outline" size="sm" busy={isBusy} onClick={() => onAsk({ form: 'unit' })}>เพิ่มหน่วย</Button></div>
    </>
  )
}

/** isFromTill: the shop that added the product may sell with its barcode already, so nothing is said about that. */
function Barcodes({ of: { barcodes }, isFromTill, isBusy, onRemove }: { of: ProductUnit; isFromTill?: boolean; isBusy?: boolean; onRemove?: (barcode: ProductBarcode) => void }) {
  if (barcodes.length === 0) return <p className="text-sm text-muted-foreground">ยังไม่มีบาร์โค้ด</p>
  return (
    <ul className="flex flex-col gap-1.5">
      {barcodes.map((each) => (
        <li key={each.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-display tabular-nums">{each.barcode}</span>
          {each.confirmedAt
            ? <span className="text-sm text-muted-foreground">ยิงยืนยันแล้ว โดย {each.confirmedBy ?? UNKNOWN} เมื่อ {formatDateTime(each.confirmedAt)}</span>
            : <span className="rounded-sm border border-dashed border-unknown-border bg-unknown-surface px-2 py-0.5 font-display text-sm font-semibold text-unknown-foreground">ยังไม่ยิงยืนยัน{!isFromTill && ' ขายด้วยเลขนี้ไม่ได้'}</span>}
          {onRemove && <Button variant="ghost" size="sm" busy={isBusy} aria-label={`ถอด ${each.barcode}`} onClick={() => onRemove(each)}>ถอด</Button>}
        </li>
      ))}
    </ul>
  )
}

/** What came of a scan. Nothing: this dialog is closed, and the one behind it says why. */
export type Scanned = { done: string } | { wrong: string } | { at: BarcodePlace }
type UnitFormsProps = {
  asking: UnitAsk & { seen: ProductSeen }
  /** Then a change of the units only takes back what another pharmacist confirmed. */
  mayConfirm: boolean
  onSend: (request: Promise<{ status: number; data: unknown }>, done: string, typed?: string) => Promise<FieldProblem[] | undefined>
  onScan: (unit: ProductUnit, code: string) => Promise<Scanned | undefined>
  /** Opens the product that has the number, when that is still wanted by then. Gives what is wrong when it cannot be done. */
  onOpenOther: (code: string, isWanted: () => boolean) => Promise<string | undefined>
  onCancel: () => void
}

/** The form that is open, for the product as it was when it opened. */
export function UnitForms({ asking, mayConfirm, onSend, onScan, onOpenOther, onCancel }: UnitFormsProps) {
  const { seen, form, unit } = asking
  const words = unit && unitWords(unit, seen.details.baseUnit)
  const version = { version: seen.version }
  if (form === 'unit') return <UnitForm seen={seen} unit={unit} mayConfirm={mayConfirm} onSend={onSend} onCancel={onCancel} />
  if (form === 'scan') return <ScanDialog seen={seen} unit={asking.unit} onScan={(code) => onScan(asking.unit, code)} onOpenOther={onOpenOther} onClose={onCancel} />
  if (form === 'remove') {
    return (
      <ConfirmDialog title={`ถอดบาร์โค้ด ${asking.barcode.barcode}`} description={`ออกจาก ${words} ถอดแล้วยิงเลขนี้จะไม่พบสินค้านี้ และเอาไปผูกกับหน่วยอื่นได้`} confirm="ถอดบาร์โค้ด" cancel="ไม่ถอด"
        onConfirm={async () => { await onSend(removeProductBarcode(seen.id, asking.barcode.id, version, { signal: inTime() }), `ถอด ${asking.barcode.barcode} แล้ว`) }} onCancel={onCancel} />
    )
  }
  const { barcodes, id, name } = asking.unit
  return (
    <ConfirmDialog title={`เลิกใช้หน่วย: ${words}`} description="หน่วยนี้จะไม่อยู่ในรายการอีก ประวัติเดิมยังอยู่ ถ้าต้องใช้อีกให้เพิ่มหน่วยใหม่" confirm="เลิกใช้หน่วยนี้" cancel="ยังไม่เลิกใช้"
      onConfirm={async () => { await onSend(retireProductUnit(seen.id, id, version, { signal: inTime() }), `เลิกใช้หน่วย ${name} แล้ว`) }} onCancel={onCancel}>
      {barcodes.length > 0 && <Notice kind="warn" title={`บาร์โค้ด ${barcodes.length} เลขจะถูกถอดด้วย`} quiet>{barcodes.map(({ barcode }) => barcode).join(', ')}</Notice>}
    </ConfirmDialog>
  )
}

function UnitForm({ seen, unit, mayConfirm, onSend, onCancel }: Pick<UnitFormsProps, 'mayConfirm' | 'onSend' | 'onCancel'> & { seen: ProductSeen; unit?: ProductUnit }) {
  const [name, setName] = useState(unit?.name ?? '')
  const [typed, setTyped] = useState(`${unit?.factor ?? ''}`)
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  const { id, version, checkedAt, checkedBy, needsPharmacist, details: { baseUnit, kind, tradeName } } = seen
  const factor = countOf(typed)
  const isAnother = !!unit && !!factor && factor !== unit.factor
  // The name too: with two names swapped, each says what the other held.
  const isSaidAnew = !unit || isAnother || name.trim() !== unit.name
  const isUnchecked = isSaidAnew && kind === 'drug' && !!checkedAt
  /** One that waits already goes on waiting. */
  const isCounted = isSaidAnew && mayBeLimited(seen.details) && !needsPharmacist

  async function send() {
    if (factor === null || factor === undefined) return setWrong([{ field: 'factor', message: 'ใส่จำนวนเต็มตั้งแต่ 2 ไม่ต้องใส่จุลภาค' }])
    setWrong([])
    const body = { version, name: name.trim(), factor }
    const options = { signal: inTime() }
    setWrong((await onSend(unit ? changeProductUnit(id, unit.id, body, options) : addProductUnit(id, body, options), 'บันทึกหน่วยแล้ว', `ชื่อหน่วย: ${body.name || 'เว้นว่าง'} · ตัวคูณ: ${factor}`)) ?? [])
  }
  return (
    <ConfirmDialog title={unit ? `แก้หน่วย: ${unitWords(unit, baseUnit)}` : `เพิ่มหน่วย: ${tradeName}`} confirm="บันทึกหน่วย" cancel="ไม่บันทึก" onConfirm={send} onCancel={onCancel}>
      <Form wrong={wrong} shown={['name', 'factor']}>
        <TextField label="ชื่อหน่วย" autoComplete="off" maxLength={50} hint={unit ? 'แก้แค่ชื่อ บาร์โค้ดเดิมยังใช้ได้เหมือนเดิม' : 'เช่น แผง หรือ กล่อง'} value={name} onChange={setName} error={errorOf(wrong, 'name')} />
        <TextField label={`เท่ากับกี่${baseUnit}`} autoComplete="off" inputMode="numeric" value={typed} onChange={setTyped} error={errorOf(wrong, 'factor')} />
        {name.trim() && !!factor && <p className="font-semibold wrap-anywhere">{unitWords({ name: name.trim(), factor, isBase: false }, baseUnit)}</p>}
        {isAnother && (
          <Notice kind="warn" title="แก้ตัวคูณแล้วได้หน่วยใหม่แทนหน่วยเดิม">
            <p>{unitWords(unit, baseUnit)} จะเลิกใช้ ประวัติเดิมยังอ้างจำนวนเดิม</p>
            {unit.barcodes.length > 0 && <p>บาร์โค้ด {unit.barcodes.length} เลขย้ายตามมา แต่ใช้ขายไม่ได้จนกว่าจะยิงกล่องยืนยันใหม่ทีละเลข</p>}
          </Notice>
        )}
        {isCounted && (mayConfirm ? <Notice kind="warn" title="บันทึกแล้วถือว่าคุณยืนยันชื่อและจำนวนของหน่วยนี้" quiet>ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้ เครื่องขายจะนับตามหน่วยนี้</Notice> : <Notice kind="warn" title={limitWarning.title}>{limitWarning.text}</Notice>)}
        {isUnchecked && <Notice kind="warn" title={`${mayConfirm ? 'ถ้าคนที่ยืนยันยานี้ไว้ไม่ใช่คุณ ' : ''}บันทึกแล้วยานี้จะกลับไปขึ้นว่า “ยังไม่ตรวจ”`}>{checkedBy ?? UNKNOWN} ยืนยันไว้ตามชื่อหน่วยและตัวคูณเดิม {mayConfirm ? 'คนอื่นแก้แล้วต้องดูและยืนยันใหม่' : 'ต้องให้เภสัชกรดูและยืนยันใหม่'}{(!isCounted || mayConfirm) && ' การแก้นี้ไม่ทำให้หยุดขาย'}</Notice>}
      </Form>
    </ConfirmDialog>
  )
}

type ScanDialogProps = { seen: ProductSeen; unit: ProductUnit; onScan: (code: string) => Promise<Scanned | undefined>; onOpenOther: UnitFormsProps['onOpenOther']; onClose: () => void }

/** Stays open for the next scan. The field keeps the focus, so the Enter of a scanner comes to it and to no button. */
function ScanDialog({ seen, unit, onScan, onOpenOther, onClose }: ScanDialogProps) {
  const words = unitWords(unit, seen.details.baseUnit)
  const [result, setResult] = useState<{ code: string; is: Scanned }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  /** What is on its way. The state only changes with the next render, which is too late for a second Enter. */
  const sending = useRef<string>(undefined)
  const body = useRef<HTMLDivElement>(null)
  /** The number whose product somebody waits for. A new scan or a closed dialog ends that. */
  const opening = useRef<string>(undefined)
  useEffect(() => () => { opening.current = undefined }, [])

  function toField() {
    const input = body.current?.querySelector('input')
    input?.focus()
    input?.select() // the next scan takes its place
    return input
  }

  async function bind() {
    const input = toField()
    if (!input) return
    // Nothing but a barcode is wanted here, so it need not have come fast.
    const code = codeOf(input.value, true)
    if (code !== input.value.trim()) {
      input.value = code
      input.select()
    }
    opening.current = undefined
    if (sending.current !== undefined) {
      if (code && code !== sending.current) setError(`${code}: ยังไม่ได้ผูก เพราะกำลังบันทึกเลขก่อน ยิงอีกครั้ง`)
      return
    }
    setResult(undefined)
    if (!code) return setError('ยิงหรือพิมพ์เลขก่อน')
    setError(undefined)
    sending.current = code
    setBusy(true)
    const is = await onScan(code)
    sending.current = undefined
    setBusy(false)
    if (!is) return
    if ('wrong' in is) return setError((later) => (later ? `${code}: ${is.wrong} · ${later}` : is.wrong))
    setResult({ code, is })
    if (input.value.trim() === code) input.value = ''
  }
  async function openOther(code: string) {
    opening.current = code
    const problem = await onOpenOther(code, () => opening.current === code)
    if (!problem) return
    setError(problem)
    toField()
  }
  const at = result && 'at' in result.is ? result.is.at : undefined
  const close = () => { if (sending.current === undefined) onClose() }
  return (
    <Dialog open onOpenChange={close}>
      {/* A scan is not lost when the focus is on a button or on nothing: its first key goes to the field, and the rest with it. */}
      <DialogContent onKeyDown={({ key, target, ctrlKey, metaKey, altKey }) => { if (key.length === 1 && key !== ' ' && !ctrlKey && !metaKey && !altKey && !(target instanceof HTMLInputElement)) toField() }}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">กำลังยิงเข้าหน่วย: {words}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={body} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          <p className="wrap-anywhere">{seen.details.tradeName} · ดูให้แน่ว่าเลขอยู่บน{unit.name}จริง ยิงแล้วเก็บชื่อคุณว่าเป็นคนยืนยัน</p>
          {/* Not controlled: a scanner may type the next number while the page still shows the last one. */}
          <TextField label="บาร์โค้ด" autoComplete="off" inputMode="numeric" maxLength={100} defaultValue="" hint="ยิงด้วยเครื่องยิง หรือพิมพ์แล้วกด Enter" error={error} onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            if (!event.repeat) void bind()
          }} />
          <p role="status" className="font-semibold wrap-anywhere empty:absolute">{busy ? 'กำลังบันทึก…' : result && 'done' in result.is && result.is.done}</p>
          {at && result && (
            <Notice kind="block" title={`ยังไม่ได้ผูก ${result.code} เพราะเลขนี้ใช้อยู่แล้ว`} actions={at.productId !== seen.id && <Button variant="outline" onClick={() => void openOther(result.code)}>เปิดดู {at.tradeName}</Button>}>
              <p className="wrap-anywhere">อยู่ที่ {at.productId === seen.id ? `หน่วย ${at.unit} ของสินค้านี้` : `${at.tradeName} หน่วย ${at.unit}`}</p>
              <p>ถ้าผูกผิด ให้ถอดออกจากหน่วยนั้นก่อน</p>
            </Notice>
          )}
          <section aria-label={`บาร์โค้ดของ ${unit.name}`}><Barcodes of={unit} isFromTill={Boolean(seen.fromTill)} /></section>
        </div>
        <DialogFooter>
          <Button variant="outline" busy={busy} onClick={close}>เสร็จแล้ว</Button>
          <Button busy={busy} onClick={() => void bind()}>ผูกบาร์โค้ด</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
