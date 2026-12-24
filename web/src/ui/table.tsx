import type { ReactElement } from 'react'
import { Empty } from './empty'
import { UNKNOWN } from './unknown'

export type Column<Row> = {
  header: string
  /** null or an empty text means nobody knows, and is written out. */
  cell: (row: Row) => string | number | ReactElement | null
  /** Aligned to the right, with digits of equal width. */
  number?: boolean
}

type TableProps<Row> = {
  label: string
  /** The first column names the row. */
  columns: Column<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  selected?: string
  onSelect?: (key: string) => void
}

/** On a narrow screen each row becomes a few lines, with the name of the column before the value. */
export function Table<Row>({ label, columns, rows, rowKey, selected, onSelect }: TableProps<Row>) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-card">
      {rows.length === 0 ? <Empty>ไม่มีรายการ</Empty> : (
        <table className="w-full text-left text-md max-md:block">
          <thead className="max-md:hidden">
            <tr className="border-b border-border font-display text-xs whitespace-nowrap text-muted-foreground">
              {columns.map(({ header, number }) => <th key={header} scope="col" className={`px-3 py-2.5 font-semibold first:pl-4 last:pr-4 ${number ? 'text-right' : ''}`}>{header}</th>)}
            </tr>
          </thead>
          <tbody className="max-md:block">
            {rows.map((row) => {
              const key = rowKey(row)
              return (
                <tr key={key} aria-current={key === selected || undefined} className={`relative border-b border-border last:border-b-0 aria-current:bg-secondary max-md:flex max-md:flex-col max-md:gap-0.5 max-md:px-4 max-md:py-3 ${onSelect ? 'not-aria-current:hover:bg-accent' : ''}`}>
                  {columns.map(({ header, cell, number }, index) => {
                    const value = cell(row)
                    const shown = value === null || value === '' ? <span className="text-muted-foreground">{UNKNOWN}</span> : value
                    if (index === 0) return (
                      <th key={header} scope="row" className="font-semibold max-md:text-base md:px-3 md:py-2.5 md:pl-4">
                        {onSelect ? <button type="button" onClick={() => onSelect(key)} className="rounded-sm text-left font-sans text-link underline underline-offset-3 after:absolute after:inset-0">{shown}</button> : shown}
                      </th>
                    )
                    return (
                      <td key={header} className={`max-md:flex max-md:justify-between max-md:gap-3 max-md:text-sm md:px-3 md:py-2.5 md:last:pr-4 [&_:is(a,button,input,label,select)]:relative ${number ? 'text-right font-display whitespace-nowrap tabular-nums' : ''}`}>
                        <span className="font-display text-muted-foreground md:hidden">{header}</span>
                        <span className="max-md:text-right">{shown}</span>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}
