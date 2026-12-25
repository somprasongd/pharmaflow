import type { ComponentProps, ReactNode } from 'react'

// On a narrow screen each row becomes a few lines: the name of the row, then every value after the
// name of its column.

/** Scrolls in its own frame, also from the keyboard. */
export function Table({ label, className = '', ...rest }: ComponentProps<'table'> & { label: string }) {
  return (
    <div data-slot="table-container" role="region" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-card">
      <table data-slot="table" {...rest} className={`w-full text-left text-md max-md:block ${className}`} />
    </div>
  )
}

export function TableHeader({ className = '', ...rest }: ComponentProps<'thead'>) {
  return <thead data-slot="table-header" {...rest} className={`font-display text-xs whitespace-nowrap text-muted-foreground max-md:hidden ${className}`} />
}

export function TableBody({ className = '', ...rest }: ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" {...rest} className={`max-md:block ${className}`} />
}

const padding = 'px-3 py-2.5 first:pl-4 last:pr-4'

export function TableHead({ className = '', ...rest }: ComponentProps<'th'>) {
  return <th data-slot="table-head" scope="col" {...rest} className={`border-b border-border font-semibold ${padding} ${className}`} />
}

export function TableRow({ className = '', ...rest }: ComponentProps<'tr'>) {
  return <tr data-slot="table-row" {...rest} className={`relative border-b border-border last:border-b-0 data-selected:bg-secondary max-md:flex max-md:flex-col max-md:gap-0.5 max-md:px-4 max-md:py-3 ${className}`} />
}

/** The first cell, which names the row. */
export function TableRowHead({ className = '', ...rest }: ComponentProps<'th'>) {
  return <th data-slot="table-row-head" scope="row" {...rest} className={`font-semibold max-md:text-base md:px-3 md:py-2.5 md:pl-4 ${className}`} />
}

export function TableCell({ header, className = '', children, ...rest }: ComponentProps<'td'> & { header: ReactNode }) {
  return (
    <td data-slot="table-cell" {...rest} className={`max-md:flex max-md:justify-between max-md:gap-3 max-md:text-sm md:px-3 md:py-2.5 md:last:pr-4 [&_:is(a,button,input,label,select)]:relative ${className}`}>
      <span className="font-display text-muted-foreground md:hidden">{header}</span>
      <span className="max-md:text-right">{children}</span>
    </td>
  )
}
