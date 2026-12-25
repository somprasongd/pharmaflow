import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import { Check, Minus } from 'lucide-react'

export function Checkbox({ className = '', ...rest }: Omit<CheckboxPrimitive.Root.Props, 'className'> & { className?: string }) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      {...rest}
      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-input bg-card transition-colors data-checked:bg-primary data-checked:text-primary-foreground data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:text-muted-foreground aria-invalid:border-2 aria-invalid:border-destructive ${className}`}
    >
      <CheckboxPrimitive.Indicator>{rest.indeterminate ? <Minus className="size-4" /> : <Check className="size-4" />}</CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}
