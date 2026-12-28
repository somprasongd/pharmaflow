import { useContext, useEffect, useId, useRef, type ComponentProps, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Checkbox } from './checkbox'
import { Field, FieldDescription, FieldError, FieldLabel } from './field'
import { Input } from './input'
import { NativeSelect } from './native-select'
import { RadioGroup, RadioGroupItem } from './radio-group'
import { Saving } from './saving'
import { UNKNOWN } from './unknown'

// In every field null means that nobody knows the value. It is written out, and never looks like a
// zero, an empty field, the first choice or a box that somebody left open.

type Texts = {
  label: string
  hint?: string
  /** What is wrong and how to fix it. */
  error?: string
  /** Where to say that, when not under the field, which would push what is below it. */
  errorAt?: Element | null
}
type Own = { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }
/** The value and the text of each choice. */
type Options = [value: string, text: string][]

const known = (options: Options, value: string | null) => options.some(([option]) => option === value)

function useOwn({ hint, error, errorAt }: Texts) {
  const id = useId()
  const [hintId, errorId] = [`${id}hint`, `${id}error`]
  const own: Own = {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined,
  }
  const wrong = error && <FieldError id={errorId}>{error}</FieldError>
  const notes = (
    <>
      {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
      {errorAt ? createPortal(wrong, errorAt) : wrong}
    </>
  )
  return { own, notes }
}

function Labelled({ children, ...texts }: Texts & { children: (own: Own) => ReactElement }) {
  const { own, notes } = useOwn(texts)
  return (
    <Field>
      <FieldLabel htmlFor={own.id}>{texts.label}</FieldLabel>
      {children(own)}
      {notes}
    </Field>
  )
}

type Control<Tag extends 'input' | 'select'> = Texts & Omit<ComponentProps<Tag>, keyof Own | 'value' | 'defaultValue' | 'onChange' | 'children' | 'ref'>

type TextFieldProps = Control<'input'> & {
  /** null cannot be edited here. To let somebody fill it in, pass an empty text. */
  value?: string | null
  defaultValue?: string
  onChange?: (value: string) => void
}

export function TextField({ label, hint, error, errorAt, value, defaultValue, onChange, readOnly, ...rest }: TextFieldProps) {
  const saving = useContext(Saving)
  const content = value === null ? { type: 'text', value: UNKNOWN, readOnly: true, disabled: true } : { value, defaultValue, readOnly: readOnly || saving }
  return (
    <Labelled label={label} hint={hint} error={error} errorAt={errorAt}>
      {(own) => <Input {...rest} {...content} {...own} onChange={(event) => onChange?.(event.target.value)} />}
    </Labelled>
  )
}

/** Only a part of a day stands in the field. The browser gives an empty text for that, which is what nobody knows. */
export const halfDay = '-'

type DateFieldProps = Texts & { autoComplete?: string; value: string; onChange: (value: string) => void }

/** A day such as 2027-08-31, empty, or halfDay. */
export function DateField({ value, onChange, autoComplete, ...texts }: DateFieldProps) {
  const saving = useContext(Saving)
  const input = useRef<HTMLInputElement>(null)
  const shown = value === halfDay ? '' : value
  // Emptied from outside, such as with what somebody else saved: a part of a day would stay.
  useEffect(() => { if (value === '' && input.current?.validity.badInput) input.current.value = '' }, [value])
  const read = ({ value: typed, validity }: HTMLInputElement) => (validity.badInput ? halfDay : typed)
  return (
    <Labelled {...texts}>
      {/* With max the browser takes no fifth digit for the year. */}
      {(own) => <Input {...own} ref={input} type="date" max="9999-12-31" autoComplete={autoComplete} value={shown} readOnly={saving} onChange={(event) => onChange(read(event.target))}
        onBlur={(event) => { const typed = read(event.target); if (typed !== value) onChange(typed) }} />}
    </Labelled>
  )
}

type ChoiceProps = { options: Options; value: string | null; onChange: (value: string) => void }

export function SelectField({ label, hint, error, options, value, onChange, ...rest }: Control<'select'> & ChoiceProps) {
  const isKnown = known(options, value)
  const saving = useContext(Saving)
  return (
    <Labelled label={label} hint={hint} error={error}>
      {(own) => (
        <NativeSelect {...rest} {...own} value={isKnown && value !== null ? value : ''} onChange={(event) => { if (!saving) onChange(event.target.value) }}>
          {/* Without a choice of its own for unknown, the browser shows the first choice as if somebody took it. */}
          {!isKnown && <option value="" disabled hidden>{UNKNOWN}</option>}
          {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
        </NativeSelect>
      )}
    </Labelled>
  )
}

type CheckboxFieldProps = Texts & { name?: string; checked: boolean | null; onChange: (checked: boolean) => void; /** Say why in hint, or near it. */ disabled?: boolean }

export function CheckboxField({ label, hint, error, name, checked, onChange, disabled }: CheckboxFieldProps) {
  const { own, notes } = useOwn({ label, hint, error })
  return (
    <Field>
      <label className="flex min-h-control-sm cursor-pointer items-center gap-2.5 self-start">
        <Checkbox {...own} name={name} disabled={disabled} readOnly={useContext(Saving)} checked={checked === true} indeterminate={checked === null} onCheckedChange={onChange} />
        <span>{label}{checked === null && <span className="text-muted-foreground"> · {UNKNOWN}</span>}</span>
      </label>
      {notes}
    </Field>
  )
}

/** A few choices side by side. For a longer list use SelectField. */
export function RadioField({ label, hint, error, name, options, value, onChange }: Texts & ChoiceProps & { name?: string }) {
  const isKnown = known(options, value)
  // Written under the choices and read out with them: a group without a choice does not say why.
  const { own, notes } = useOwn({ label, hint: isKnown ? hint : [UNKNOWN, hint].filter(Boolean).join(' · '), error })
  const labelId = `${own.id}label`
  return (
    <Field>
      <FieldLabel id={labelId}>{label}</FieldLabel>
      <RadioGroup {...own} name={name} readOnly={useContext(Saving)} aria-labelledby={labelId} value={value} onValueChange={(choice) => { if (choice !== null) onChange(choice) }}>
        {options.map(([option, text]) => <RadioGroupItem key={option} value={option}>{text}</RadioGroupItem>)}
      </RadioGroup>
      {notes}
    </Field>
  )
}
