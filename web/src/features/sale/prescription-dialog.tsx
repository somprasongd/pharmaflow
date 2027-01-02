import { mayBeDrug } from '@pharmaflow/rules'
import { X } from 'lucide-react'
import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { gatesOfDrugs } from '@/local/approve'
import { areOfAnother, setPrescription, type Cart } from '@/local/cart'
import { needsPrescription, saysSame, sealed, type PrescriptionSaid } from '@/local/prescription'
import { useAnswerFocus, useGone } from '@/ui/after-press'
import { isLikeBarcode } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { CheckboxField, RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { knownOf, paperNames, professions as kept, saysNone } from '@/ui/prescription-words'
import { afterStray, english, hasCode, isLikeCode, keysWith, noKeys, useStray } from '@/ui/scan'
import { ageOf, mostWithMonths } from './history-dialog'
import { codeWords } from './history-words'
import type { Sale } from './use-sale'

// What a prescription on paper says, for this bill alone (test/scenarios/POS-07.md, from S120 on). Nothing of who is in it is on the page, in a trouble or in a log.

type Typed = Record<'prescriberName' | 'prescriptionNo' | 'patientName' | 'years' | 'months' | 'patientAddress' | 'prescriberPlace', string>
export const what = 'ใบสั่งยา'
const other = 'other'
const professions: [string, string][] = [...kept, [other, 'อื่น']]
const text = (its: string | number | null | undefined) => `${its ?? ''}`

/** The first time with who takes the drug, as far as the bill knows. An age that was asked of somebody else is not theirs. */
function startOf(cart: Cart): Typed {
  const { prescription: its, answers: { age }, receiver } = cart
  const known = !its && age.is === 'yes' && !areOfAnother(cart) ? age : null
  return {
    prescriberName: text(its?.prescriberName), prescriptionNo: text(its?.prescriptionNo), patientName: text(its ? its.patientName : receiver),
    years: text(its ? its.patientYears : known?.years), months: text(its ? its.patientMonths : known?.months), patientAddress: text(its?.patientAddress), prescriberPlace: text(its?.prescriberPlace),
  }
}

/** children: what was scanned over this. */
export function PrescriptionDialog({ sale, children, focusAfter, onClose }: { sale: Sale; children?: ReactNode; focusAfter: () => HTMLElement | null; onClose: () => void }) {
  const { cart, cart: { lines, prescription: was }, around, result: { isSeller }, catalogue, run, nameOf, approvals } = sale
  const productOf = (id: number) => (around.products.get(id) ?? cart.seen.find(({ productId }) => productId === id))?.product
  const [typed, setTyped] = useState(() => startOf(cart))
  const [profession, setProfession] = useState(was?.prescriberProfession ?? null)
  // Only the first time, and somebody sees them before they count. One that came later is for nobody to take for granted.
  const [keys, setKeys] = useState<readonly number[]>(() => was?.keys ?? lines.filter(({ productId }) => { const its = productOf(productId); return its && needsPrescription(its) }).map(({ key }) => key))
  const [isTried, setTried] = useState(false)
  const [failed, setFailed] = useState(false)
  const [isTouched, setTouched] = useState(false)
  /** Fields in which a code of a scanner still is. The page takes most of them out again itself (use-scans.ts). */
  const [scanned, setScanned] = useState<readonly string[]>([])
  const [form, notice] = [useRef<HTMLFormElement>(null), useRef<HTMLDivElement>(null)]
  const last = useRef(noKeys)
  const slow = useRef(noKeys)
  /** The field that got the last key: what is pasted in another one with the mouse did not come from a scanner. */
  const keyed = useRef<EventTarget>(null)
  /** Fields in which a long number just came, until somebody changes them or says that they are right. */
  const [doubted, setDoubted] = useState<readonly string[]>([])
  /** The field in which the last keys began to come, and how it was then. */
  const before = useRef<{ at: EventTarget; value: string; scanned: readonly string[]; doubted: readonly string[] }>(undefined)
  const running = useRef(false)
  const { onKeyDownCapture, pressed, answered } = useAnswerFocus(form, notice)
  const [isStray, isGone] = [useStray(), useGone()]

  const shown = lines.filter(({ key, productId }) => { const its = productOf(productId); return keys.includes(key) || !its || mayBeDrug(its) })
  const covered = keys.filter((key) => lines.some((l) => l.key === key))
  const age = ageOf(knownOf(typed.years), knownOf(typed.months))
  /** A number of a prescription may be as long as a barcode, so there it has to come as from a scanner, or end in one of the shop. */
  const endsInCode = (its: string) => [its, english(its)].some((each) => [8, 12, 13, 14].some((n) => isLikeBarcode(each.slice(-n)) && catalogue.scan(each.slice(-n)).is !== 'unknown'))
  const isCode = (of: keyof Typed) => scanned.includes(of) || (!!typed[of].trim() && ((of === 'prescriberName' || of === 'patientName') ? hasCode(typed[of]) : endsInCode(typed[of].trim())))
  const wrong: Partial<Record<keyof Typed, string>> = Object.fromEntries((Object.keys(typed) as (keyof Typed)[]).flatMap((of) => (isCode(of) ? [[of, codeWords]] : [])))
  if (age === undefined) wrong.years ??= 'ปี 0 ถึง 150 เดือน 0 ถึง 11'
  if (saysNone(typed.prescriptionNo)) wrong.prescriptionNo ??= 'ใบสั่งไม่มีเลขให้เว้นช่องนี้ว่าง'
  if (isTried && !knownOf(typed.prescriberName)) wrong.prescriberName ??= 'ใส่ชื่อผู้สั่ง ไม่มีชื่อถือว่าไม่มีใบสั่ง'
  const noProfession = isTried && !profession ? 'เลือกวิชาชีพตามใบสั่ง' : undefined
  const isOther = profession === other
  /** What is here now cannot be kept, and the one before still goes with the bill. Whoever sells has to say which it is to be. */
  const hasToChoose = isSeller && lines.some(({ key }) => was?.keys.includes(key)) && (isOther || !covered.length || !knownOf(typed.prescriberName))
  const leave = () => (hasToChoose ? notice.current?.focus() : onClose())

  function type(of: keyof Typed, to: string) {
    setTouched(true)
    setTyped((now) => ({ ...now, [of]: to }))
    // The page took a scan out again (use-scans.ts), so the field is as it was before that.
    const back = last.current.text.length > 1 && before.current?.at === document.activeElement && before.current.value === to ? before.current : undefined
    const isDoubted = back ? back.doubted.includes(of) : keyed.current === document.activeElement && isLikeCode(slow.current.text) && to !== ''
    setDoubted((now) => [...now.filter((each) => each !== of), ...(isDoubted ? [of] : [])])
    setScanned((now) => [...now.filter((each) => each !== of), ...((back ? back.scanned.includes(of) : hasCode(to) && (now.includes(of) || last.current.text.trim().length >= 6)) ? [of] : [])])
  }
  const field = (of: keyof Typed, label: string, maxLength: number, more: { hint?: string; inputMode?: 'numeric' } = {}) => (
    <div className="flex flex-col gap-2">
      <TextField {...more} {...(!wrong[of] && doubted.includes(of) && { 'data-warns': '' })} label={label} error={wrong[of] ?? (doubted.includes(of) ? 'มีเลขยาวหรือรหัสเพิ่งเข้าช่องนี้ ดูว่าตรงกับใบสั่งก่อนบันทึก' : undefined)} autoComplete="off" spellCheck={false} maxLength={maxLength} value={typed[of]} onChange={(to) => type(of, to)} />
      {!wrong[of] && doubted.includes(of) && <Button size="sm" variant="outline" className="self-start" aria-label={`${label}ตรงกับใบสั่งแล้ว`} onClick={({ currentTarget }) => { currentTarget.parentElement?.querySelector('input')?.focus(); setDoubted((now) => now.filter((each) => each !== of)) }}>ตรงกับใบสั่งแล้ว</Button>}
    </div>
  )

  async function save() {
    setTried(true)
    setFailed(false)
    if (Object.keys(wrong).length || !knownOf(typed.prescriberName) || !profession || isOther || !covered.length) return
    const orNull = (of: keyof Typed) => knownOf(typed[of]) || null
    const said: PrescriptionSaid = {
      patientName: orNull('patientName'), patientYears: age?.years ?? null, patientMonths: age?.months ?? null, patientAddress: orNull('patientAddress'),
      prescriberName: orNull('prescriberName'), prescriberProfession: profession, prescriberPlace: orNull('prescriberPlace'), prescriptionNo: orNull('prescriptionNo'),
    }
    // With the same seal what a pharmacist confirmed still holds.
    const its = was && saysSame(was, said) ? was : await sealed(cart.id, said).catch(() => null)
    if (isGone.current) return
    if (!its) return setFailed(true)
    run(what, (now, at) => setPrescription(now, at, its, covered.filter((key) => now.lines.some((l) => l.key === key))), () => ({ text: `ใส่ใบสั่งยาแล้ว ครอบ ${covered.length} รายการ`, line: null }))
    onClose()
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (running.current) return
    running.current = true
    pressed()
    await save()
    running.current = false
    answered()
  }
  function onKeys(event: KeyboardEvent) {
    onKeyDownCapture(event)
    keyed.current = event.target
    last.current = keysWith(last.current, event.nativeEvent)
    // Shift adds nothing, and the field may have the first letter by then.
    if (event.key.length === 1 && last.current.text.length === 1 && event.target instanceof HTMLInputElement) before.current = { at: event.target, value: event.target.value, scanned, doubted }
    // Not an Enter, for a scanner may send two.
    if (event.key !== 'Enter') slow.current = keysWith(slow.current, event.nativeEvent, afterStray)
    // Of a slow scanner: its Enter would save, or press what has the focus.
    if (isStray(event) && event.key === 'Enter' && (isLikeCode(slow.current.text) || !(event.target instanceof HTMLInputElement && event.target.type === 'text'))) event.preventDefault()
  }
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press' || !isTouched) leave() }}>
      <DialogContent className="sm:max-w-[46rem]!" startAt="input[autocomplete=off]" finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ใบสั่งยาของบิลนี้</DialogTitle>
          <IconButton label="ปิดโดยไม่บันทึก" onClick={leave}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onKeyDownCapture={onKeys} onSubmit={(event) => void submit(event)}>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
            {children}
            {!isSeller ? <Notice kind="block" title="บิลนี้เป็นของคนอื่น จึงใส่ใบสั่งยาไม่ได้" quiet>รับช่วงบิลก่อน</Notice> : <>
              <DialogDescription className="text-sm text-muted-foreground">กรอกตามใบสั่งตัวจริง · อยู่ในเครื่องจนเซิร์ฟเวอร์รับบิล ปิดโปรแกรมก่อนขายต้องกรอกใหม่</DialogDescription>
              {approvals.some(({ gates }) => gates.some((gate) => gatesOfDrugs.includes(gate))) && <Notice kind="warn" title="เภสัชกรยืนยันบิลนี้แล้ว">แก้ใบสั่งหรือเพิ่มยาที่ครอบ ต้องยืนยันใหม่</Notice>}
              <div className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
                {field('prescriberName', paperNames.prescriberName, 200)}
                <RadioField label={paperNames.prescriberProfession} options={professions} value={profession ?? ''} error={noProfession} onChange={(to) => { setTouched(true); setProfession(to) }} />
                {isOther && <div className="sm:col-span-2"><Notice kind="block" title="โปรแกรมยังไม่เก็บใบสั่งของวิชาชีพอื่น">{hasToChoose ? 'บันทึกที่เลือกนี้ไม่ได้ ใบสั่งเดิมยังอยู่กับบิล' : 'ใบสั่งนี้จะไม่ไปกับบิล และใช้ขายยาควบคุมพิเศษไม่ได้'}</Notice></div>}
                {field('prescriptionNo', paperNames.prescriptionNo, 100, { hint: 'ไม่มีเลขเว้นว่างได้' })}
              </div>
              <fieldset className="flex flex-col gap-1">
                <legend className="font-semibold">ยาที่อยู่ในใบสั่งนี้</legend>
                {shown.map(({ key, productId, unitId, quantity }) => <CheckboxField key={key} label={`${nameOf(productId)} ${quantity.toLocaleString('en-US')} ${sale.unitNameOf(productId, unitId)}`} checked={keys.includes(key)} onChange={(is) => { setTouched(true); setKeys((now) => (is ? [...now, key] : now.filter((each) => each !== key))) }} />)}
                {!covered.length && <Notice kind={isTried ? 'block' : 'warn'} title={shown.length ? 'เลือกยาอย่างน้อย 1 รายการ' : 'ยังไม่มียาในบิล'}>{hasToChoose ? 'ใบสั่งเดิมยังครอบยาที่บันทึกไว้' : 'ไม่อย่างนั้นใบสั่งไม่ไปกับบิล'}</Notice>}
              </fieldset>
              <h3 className="font-semibold">ช่องของบัญชี ขย.12 <span className="text-sm font-normal text-muted-foreground">ไม่รู้เว้นว่างได้</span></h3>
              <div className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
                {field('patientName', paperNames.patientName, 200, !was && cart.receiver ? { hint: 'มาจากผู้รับยาของบิล ดูว่าตรงกับใบสั่ง' } : {})}
                <div className="grid grid-cols-2 gap-3">
                  {field('years', paperNames.patientYears, 14, { inputMode: 'numeric' })}
                  {knownOf(typed.years) !== '' && (age === undefined || (age?.years ?? 0) <= mostWithMonths) && field('months', paperNames.patientMonths, 14, { inputMode: 'numeric' })}
                </div>
                {field('patientAddress', paperNames.patientAddress, 500)}
                {field('prescriberPlace', paperNames.prescriberPlace, 500)}
              </div>
              <div ref={notice} tabIndex={-1} className="rounded-md empty:hidden">{hasToChoose && <Notice kind="warn" title="ใบสั่งเดิมยังอยู่กับบิล และยังใช้ขายได้">เลือกว่าจะเอาใบสั่งออก หรือเก็บใบเดิมไว้</Notice>}{failed && <Notice kind="block" title="ยังไม่ได้บันทึกใบสั่ง">เบราว์เซอร์นี้เข้ารหัสไม่ได้ เปิดโปรแกรมด้วย https หรือแจ้งผู้ดูแลร้าน</Notice>}</div>
            </>}
          </div>
          <DialogFooter>
            {isSeller && was && <Button variant="outline" className="sm:mr-auto" onClick={() => { run(what, (now, at) => setPrescription(now, at, null), () => ({ text: 'เอาใบสั่งยาออกแล้ว', line: null })); onClose() }}>เอาใบสั่งออก</Button>}
            <Button variant="outline" onClick={onClose}>{hasToChoose ? 'เก็บใบเดิมไว้' : 'ไม่บันทึก'}</Button>
            {isSeller && <Button type="submit" disabledReason={isOther ? 'โปรแกรมยังไม่เก็บใบสั่งของวิชาชีพอื่น' : undefined}>บันทึกใบสั่ง</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Which drugs it is for, and how much of each there is now: nobody else tells whoever sells that there is more than when they looked at the paper. */
export const coveredIn = ({ lines, prescription }: Pick<Cart, 'lines' | 'prescription'>, sale: Pick<Sale, 'nameOf' | 'unitNameOf'>) => lines.filter(({ key }) => prescription?.keys.includes(key)).map(({ productId, unitId, quantity }) => `${sale.nameOf(productId)} ${quantity.toLocaleString('en-US')} ${sale.unitNameOf(productId, unitId)}`)
export function PrescriptionRow({ sale, isPaying, onOpen }: { sale: Sale; isPaying: boolean; onOpen: () => void }) {
  const covered = coveredIn(sale.cart, sale)
  return (
    <div role="group" aria-label="ใบสั่งยาของบิล" className="flex min-h-control-sm min-w-0 grow flex-wrap items-center justify-end gap-2 text-sm">
      <span className="min-w-0 flex-[1_1_9rem] wrap-anywhere">{covered.length ? `ใบสั่งยาครอบ ${covered.join(' · ')}` : 'ใบสั่งยาไม่ครอบรายการใด จึงไม่ไปกับบิล'}</span>
      <Button size="sm" variant="outline" busy={isPaying} onClick={onOpen}>แก้ใบสั่ง</Button>
    </div>
  )
}
