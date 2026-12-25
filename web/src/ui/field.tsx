import type { ComponentProps } from 'react'

/** The name above, then the control, a hint, and what is wrong. */
export function Field({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div data-slot="field" {...rest} className={`flex min-w-0 flex-col gap-1 ${className}`} />
}

export function FieldLabel({ className = '', ...rest }: ComponentProps<'label'>) {
  return <label data-slot="field-label" {...rest} className={`self-start font-display text-sm font-semibold ${className}`} />
}

export function FieldDescription({ className = '', ...rest }: ComponentProps<'p'>) {
  return <p data-slot="field-description" {...rest} className={`text-xs text-muted-foreground ${className}`} />
}

/** What is wrong and how to fix it. */
export function FieldError({ className = '', ...rest }: ComponentProps<'p'>) {
  return <p data-slot="field-error" {...rest} className={`text-xs text-block ${className}`} />
}
