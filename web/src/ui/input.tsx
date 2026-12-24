import { Input as InputPrimitive } from '@base-ui/react/input'
import type { ComponentProps } from 'react'

/** What a text field and a select look like. */
export const box = 'h-control w-full min-w-0 rounded-md border border-input bg-card px-3 text-base text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground aria-invalid:border-2 aria-invalid:border-destructive'

export function Input({ className = '', ...rest }: ComponentProps<'input'>) {
  return <InputPrimitive data-slot="input" {...rest} className={`${box} ${className}`} />
}
