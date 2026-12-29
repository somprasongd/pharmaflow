import { useId, useState } from 'react'
import type { ProductChoices, ProductDetails, ProductIngredient } from '@/api/api.gen.schemas'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field'
import { CheckboxField, RadioField, SelectField, TextField } from '@/ui/form-fields'
import { UNKNOWN } from '@/ui/unknown'
import { isBottled, known } from './product-draft'
import { optionsOf } from './queries'
import { countOf, kinds } from './words'

/** What is wrong, by the name of the field in ProductDetails. */
export type Errors = Record<string, string>
const inFold = ['genericName', 'strengthText', 'dosageForm', 'bottleMl', 'route', 'isKit', 'manufacturer', 'registrationNo'] as const
const shown = new RegExp(`^(tradeName|nameTh|kind|legalClass|baseUnit|ingredientsKnown|ingredients|ingredients\\.\\d+\\.(code|name|strength|strengthUnit|perAmount|perUnit)|${inFold.join('|')})$`)
/** A newer server may find something wrong that has no field here. */
export const hasField = (name: string) => shown.test(name)
/** The first of them gets the focus. */
export const wrongFields = 'input[aria-invalid=true], select[aria-invalid=true], [role=checkbox][aria-invalid=true], [aria-invalid=true] [role=radio][tabindex="0"], [data-wrong]'

/** Wrong with something that is more than one field. */
const Wrong = ({ children }: { children?: string }) => children && <div tabIndex={-1} data-wrong className="rounded-sm"><FieldError>{children}</FieldError></div>

type ProductFieldsProps = { d: ProductDetails; choices?: ProductChoices; errors: Errors; put: (part: Partial<ProductDetails>) => void; onRemove: (at: number) => void; onPick: () => void }

export function ProductFields({ d, choices, errors, put, onRemove, onPick }: ProductFieldsProps) {
  // Whoever comes for the bottle of a liquid has to see that field.
  const [unfolded, setUnfolded] = useState(() => isBottled(d))
  /** Then the field stays while somebody empties it. */
  const [hadBottle, setHadBottle] = useState(false)
  if (d.bottleMl != null && !hadBottle) setHadBottle(true)
  const isDrug = d.kind === 'drug'
  const text = (name: 'tradeName' | 'nameTh' | 'baseUnit' | 'genericName' | 'strengthText' | 'manufacturer' | 'registrationNo', label: string, hint?: string) =>
    <TextField label={label} hint={hint} autoComplete="off" value={d[name] ?? ''} onChange={(typed) => put({ [name]: typed })} error={errors[name]} />
  const hasRows = d.ingredients.length > 0 || d.ingredientsKnown === 'partial' || d.ingredientsKnown === 'complete'
  // A drug without any would skip the checks for allergy and interactions.
  const states = (['complete', 'partial', 'unknown', 'none'] as const).filter((each) => !isDrug || each !== 'none')
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {text('tradeName', 'ชื่ออังกฤษ', 'ชื่อหลัก ต้องใส่')}
        {text('nameTh', 'ชื่อไทย', 'ใช้ค้นหา')}
        <SelectField label="ชนิด" hint="ไม่ทราบ = ขายไม่ได้" options={[['', UNKNOWN], ...kinds]} value={d.kind ?? ''} onChange={(kind) => put({ kind: kind || null, ...(kind === 'drug' && d.ingredientsKnown === 'none' && { ingredientsKnown: 'unknown' }) })} error={errors.kind} />
        {(isDrug || errors.legalClass) && <SelectField label="ประเภทตามกฎหมาย" hint="ดูจากฉลากหรือทะเบียนยา ไม่แน่ใจให้เลือกไม่ทราบ" options={optionsOf(choices?.legalClasses, d.legalClass)} value={d.legalClass ?? ''} onChange={(legalClass) => put({ legalClass: legalClass || null })} error={errors.legalClass} />}
        {text('baseUnit', 'หน่วยฐาน', 'หน่วยเล็กสุดที่ขาย เช่น เม็ด ต้องใส่')}
      </div>
      <section className="flex flex-col gap-3 border-t border-border pt-4">
        <RadioField label="รู้ตัวยาแค่ไหน" hint={d.ingredientsKnown === 'complete' ? 'ทุกตัวยาในสินค้านี้อยู่ในรายการด้านล่างแล้ว' : d.ingredientsKnown === 'none' ? undefined : 'ตรวจยาตีกันจากข้อมูลนี้ไม่ได้จนกว่าจะใส่ครบ'} options={states.map((each) => [each, known[each]])} value={d.ingredientsKnown} onChange={(next) => put({ ingredientsKnown: next as ProductDetails['ingredientsKnown'] })} error={errors.ingredientsKnown} />
        {d.ingredients.map((each, at) => (
          <Ingredient key={each.code ?? `${each.name} ${at}`} of={each} baseUnit={d.baseUnit} choices={choices} errorOf={(name) => errors[`ingredients.${at}.${name}`]} onRemove={() => onRemove(at)} put={(part) => put({ ingredients: d.ingredients.map((old, n) => (n === at ? { ...old, ...part } : old)) })} />
        ))}
        <Wrong>{errors.ingredients}</Wrong>
        {hasRows && <div><Button variant="outline" onClick={onPick}>เลือกตัวยาจากทะเบียน</Button></div>}
      </section>
      <details open={unfolded || inFold.some((name) => errors[name])} onToggle={(event) => setUnfolded(event.currentTarget.open)} className="border-t border-border pt-3">
        <summary className="cursor-pointer py-1.5 font-display font-semibold text-link underline underline-offset-3">ข้อมูลเพิ่ม: ชื่อสามัญ ความแรง รูปแบบยา ผู้ผลิต เลขทะเบียน</summary>
        <div className="grid items-start gap-4 pt-3 sm:grid-cols-2">
          {text('genericName', 'ชื่อสามัญ')}
          {text('strengthText', 'ข้อความความแรงบนกล่อง', 'พิมพ์ตามกล่อง')}
          <SelectField label="รูปแบบยา" options={optionsOf(choices?.dosageForms, d.dosageForm)} value={d.dosageForm ?? ''} onChange={(dosageForm) => put({ dosageForm: dosageForm || null })} error={errors.dosageForm} />
          {(isBottled(d) || hadBottle || errors.bottleMl) && <BottleField ml={d.bottleMl} onChange={(bottleMl) => put({ bottleMl })} error={errors.bottleMl} />}
          <SelectField label="ทางให้ยา" options={optionsOf(choices?.routes, d.route)} value={d.route ?? ''} onChange={(route) => put({ route: route || null })} error={errors.route} />
          {text('manufacturer', 'ผู้ผลิต')}
          {text('registrationNo', 'เลขทะเบียน')}
          <CheckboxField label="ยาชุด มียาหลายตัวแยกกันในแพ็กเดียว" checked={d.isKit} onChange={(isKit) => put({ isKit })} error={errors.isKit} />
        </div>
      </details>
    </>
  )
}

/** What is no whole number is 0, which is never saved, and not null, which would say that nobody knows it. */
const mlOf = (text: string) => { const count = countOf(text); return count === undefined ? 0 : count }

/** What is typed stays as it is, also when it is no whole number. */
function BottleField({ ml, onChange, error }: { ml: number | null; onChange: (ml: number | null) => void; error?: string }) {
  const [typed, setTyped] = useState('')
  return <TextField label="มิลลิลิตรต่อขวด" hint="ดูจากขวดหรือกล่อง ใช้นับจำนวนที่กฎหมายจำกัด เว้นว่าง = ไม่ทราบ" autoComplete="off" inputMode="numeric" value={mlOf(typed) === ml ? typed : `${ml ?? ''}`} onChange={(text) => { setTyped(text); onChange(mlOf(text)) }} error={error} />
}

type IngredientProps = { of: ProductIngredient; baseUnit: string; choices?: ProductChoices; errorOf: (name: string) => string | undefined; put: (part: Partial<ProductIngredient>) => void; onRemove: () => void }

function Ingredient({ of: each, baseUnit, choices, errorOf, put, onRemove }: IngredientProps) {
  const id = useId()
  const number = (name: 'strength' | 'perAmount', label: string, hint: string) => <TextField label={label} hint={hint} autoComplete="off" inputMode="decimal" value={each[name] ?? ''} onChange={(typed) => put({ [name]: typed })} error={errorOf(name)} />
  const unit = (name: 'strengthUnit' | 'perUnit', label: string) => <SelectField label={label} options={optionsOf(choices?.strengthUnits, each[name])} value={each[name] ?? ''} onChange={(code) => put({ [name]: code || null })} error={errorOf(name)} />
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3 rounded-md border border-border p-3">
      <div className="flex items-start gap-2">
        <p id={id} className="min-w-0 flex-1 font-semibold wrap-anywhere">{each.name}{!each.code && <span className="block text-sm font-normal text-muted-foreground">ไม่อยู่ในทะเบียนตัวยา</span>}</p>
        <Button variant="outline" size="sm" aria-label={`เอา ${each.name} ออก`} onClick={onRemove}>เอาออก</Button>
      </div>
      <Wrong>{errorOf('code') ?? errorOf('name')}</Wrong>
      <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-4">
        {number('strength', 'ความแรง', 'ของตัวยา ไม่ใช่ของเกลือ')}
        {unit('strengthUnit', 'หน่วยความแรง')}
        {number('perAmount', 'ต่อปริมาณ', each.strengthUnit?.includes('%') ? 'เว้นว่างได้' : `เว้นว่าง = ต่อ 1 ${baseUnit || 'หน่วยฐาน'}`)}
        {unit('perUnit', 'หน่วยปริมาณ')}
      </div>
    </div>
  )
}
