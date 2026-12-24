import { useId, type ComponentProps, type ReactElement } from 'react'
import { UNKNOWN } from './unknown'

const box = 'h-control w-full rounded-md border border-input bg-card px-3 text-base text-foreground placeholder:text-muted-foreground disabled:bg-muted disabled:text-muted-foreground aria-invalid:border-2 aria-invalid:border-destructive'
const name = 'font-display text-sm font-semibold'

type Texts = {
  label: string
  hint?: string
  /** What is wrong and how to fix it. */
  error?: string
}
type Own = { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }

function Labelled({ label, hint, error, children }: Texts & { children: (own: Own) => ReactElement }) {
  const id = useId()
  const [hintId, errorId] = [`${id}hint`, `${id}error`]
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={name}>{label}</label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined,
      })}
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={errorId} className="text-xs text-block">{error}</p>}
    </div>
  )
}

type Control<Tag extends 'input' | 'select'> = Texts & Omit<ComponentProps<Tag>, keyof Own>

/** `unknown`: nobody knows this value, so it is written out and cannot be edited here. */
export function TextField({ label, hint, error, unknown, className = '', ...rest }: Control<'input'> & { unknown?: boolean }) {
  return (
    <Labelled label={label} hint={hint} error={error}>
      {(own) => <input {...rest} {...(unknown && { type: 'text', value: UNKNOWN, defaultValue: undefined, disabled: true })} {...own} className={`${box} ${className}`} />}
    </Labelled>
  )
}

export function SelectField({ label, hint, error, className = '', ...rest }: Control<'select'>) {
  return <Labelled label={label} hint={hint} error={error}>{(own) => <select {...rest} {...own} className={`${box} ${className}`} />}</Labelled>
}

export function CheckboxField({ label, ...rest }: Omit<ComponentProps<'input'>, 'type'> & { label: string }) {
  return (
    <label className="flex min-h-control-sm cursor-pointer items-center gap-2.5 has-disabled:cursor-not-allowed has-disabled:text-muted-foreground">
      <input {...rest} type="checkbox" className="size-5 shrink-0 accent-primary" />
      {label}
    </label>
  )
}

type RadioFieldProps = {
  label: string
  name: string
  /** The value and the text of each choice. */
  options: [value: string, text: string][]
  value: string
  onChange: (value: string) => void
}

/** A few choices side by side. For a longer list use SelectField. */
export function RadioField({ label, name: group, options, value, onChange }: RadioFieldProps) {
  return (
    <fieldset className="min-w-0">
      <legend className={`mb-1 ${name}`}>{label}</legend>
      <div className="inline-flex max-w-full divide-x divide-input rounded-md border border-input bg-card">
        {options.map(([option, text]) => (
          <label key={option} className="relative flex min-h-control-sm cursor-pointer items-center px-3.5 font-display text-md font-semibold first:rounded-l-md last:rounded-r-md hover:bg-secondary hover:text-secondary-foreground has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:z-10 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
            <input type="radio" name={group} value={option} checked={option === value} onChange={() => onChange(option)} className="sr-only" />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
