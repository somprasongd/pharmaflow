import { Radio } from '@base-ui/react/radio'
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group'
import { Check } from 'lucide-react'
import { useContext, type KeyboardEvent, type ReactNode } from 'react'
import { Saving } from './saving'

/** A few choices side by side, in one frame. */
export function RadioGroup({ className = '', ...rest }: Omit<RadioGroupPrimitive.Props<string | null>, 'className'> & { className?: string }) {
  return <RadioGroupPrimitive data-slot="radio-group" {...rest} className={`inline-flex max-w-full self-start rounded-md border border-input bg-card aria-invalid:border-2 aria-invalid:border-destructive ${className}`} />
}

/** Enter confirms the form, as in every other field. Base UI lets Enter do nothing here. */
function confirmForm(event: KeyboardEvent<HTMLElement>) {
  if (event.key === 'Enter' && !event.defaultPrevented) event.currentTarget.closest('form')?.querySelector<HTMLButtonElement>('button[type=submit]')?.click()
}

export function RadioGroupItem({ className = '', ...rest }: Omit<Radio.Root.Props<string>, 'className'> & { className?: string }) {
  return (
    <Radio.Root
      data-slot="radio-group-item"
      onKeyDown={confirmForm}
      {...rest}
      className={`relative inline-flex min-h-control-sm cursor-pointer items-center border-input px-3.5 font-display text-md font-semibold not-first-of-type:border-l first-of-type:rounded-l-md last-of-type:rounded-r-md focus-visible:z-10 not-data-checked:not-data-disabled:hover:bg-secondary not-data-checked:not-data-disabled:hover:text-secondary-foreground data-checked:bg-primary data-checked:text-primary-foreground data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:text-muted-foreground ${className}`}
    />
  )
}

/** Choices that need a picture or a line about each of them. */
export function RadioCards({ value, onChange, children, isList, ...rest }: { /** Empty: nothing is chosen. */ value: string; onChange: (value: string) => void; children: ReactNode; /** One under the other, as in a dialog. */ isList?: boolean; 'aria-label': string }) {
  return <RadioGroupPrimitive {...rest} value={value} readOnly={useContext(Saving)} onValueChange={onChange} className={`grid gap-2 ${isList ? '' : 'sm:grid-cols-2 lg:grid-cols-3'}`}>{children}</RadioGroupPrimitive>
}

export function RadioCard({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Radio.Root value={value} onKeyDown={confirmForm} className="flex min-h-control-lg cursor-pointer items-center gap-3 rounded-md border border-input p-2.5 text-left not-data-checked:hover:bg-muted data-checked:border-link data-checked:bg-accent data-checked:text-accent-foreground data-checked:inset-ring data-checked:inset-ring-link">
      {children}
      <Radio.Indicator><Check className="size-5" /></Radio.Indicator>
    </Radio.Root>
  )
}
