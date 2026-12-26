import type { ReactNode } from 'react'

/** A part of the details in a dialog. */
export const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="flex flex-col gap-3 border-t border-border pt-4"><h3 className="font-semibold">{title}</h3>{children}</section>
/** Names and values. Write out what nobody knows. */
export const List = ({ rows }: { rows: [string, string][] }) => (
  <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
    {rows.map(([name, value]) => <div key={name}><dt className="font-display text-sm font-semibold text-muted-foreground">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
  </dl>
)
