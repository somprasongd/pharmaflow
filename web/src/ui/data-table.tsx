import { createColumnHelper, tableFeatures, useTable, type ColumnDef, type RowData } from '@tanstack/react-table'
import { PlainButton } from './button'
import { Empty } from './empty'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from './table'
import { UNKNOWN } from './unknown'

type ColumnMeta = {
  /** Aligned to the right, with digits of equal width. */
  number?: boolean
}
// Sorting, filters and pages are features to add here when a screen needs them.
const features = tableFeatures({ columnMeta: {} as ColumnMeta })
type Features = typeof features

/** Make the columns once, outside of the component: new columns on every render build the whole table again. */
export const columnsOf = <Row extends RowData>() => createColumnHelper<Features, Row>()

type DataTableProps<Row extends RowData> = {
  label: string
  /** The first column names the row. null or an empty text means nobody knows, and is written out. */
  columns: ColumnDef<Features, Row, any>[]
  rows: Row[]
  rowKey: (row: Row) => string
  /** Only with onSelect: the button in the first cell says that its row is chosen. */
  selected?: string
  onSelect?: (key: string) => void
}

const numbers = 'text-right font-display whitespace-nowrap tabular-nums'

export function DataTable<Row extends RowData>({ label, columns, rows, rowKey, selected, onSelect }: DataTableProps<Row>) {
  const table = useTable({ features, columns, data: rows, getRowId: rowKey })
  if (rows.length === 0) return <div role="region" aria-label={label} className="rounded-lg border border-border bg-card"><Empty>ไม่มีรายการ</Empty></div>
  const headers = table.getLeafHeaders()
  return (
    <Table label={label}>
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header) => <TableHead key={header.id} className={header.column.columnDef.meta?.number ? 'text-right' : ''}><table.FlexRender header={header} /></TableHead>)}
          </tr>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow key={row.id} data-selected={row.id === selected || undefined} className={onSelect && 'not-data-selected:hover:bg-accent'}>
            {row.getAllCells().map((cell, index) => {
              const { accessorFn, columnDef } = cell.column
              const value: unknown = accessorFn && cell.getValue()
              const unknown = accessorFn && (value === null || value === undefined || value === '')
              const shown = unknown ? <span className="text-muted-foreground">{UNKNOWN}</span> : <table.FlexRender cell={cell} />
              const header = headers[index]
              if (index > 0) return <TableCell key={cell.id} header={header && <table.FlexRender header={header} />} className={columnDef.meta?.number ? numbers : ''}>{shown}</TableCell>
              return (
                <TableRowHead key={cell.id}>
                  {onSelect ? <PlainButton aria-current={row.id === selected || undefined} onClick={() => onSelect(row.id)} className="rounded-sm text-left font-sans text-link underline underline-offset-3 after:absolute after:inset-0">{shown}</PlainButton> : shown}
                </TableRowHead>
              )
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
