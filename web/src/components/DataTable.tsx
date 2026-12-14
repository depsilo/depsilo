import { type Key, type ReactNode } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableContainer } from '@/components/ui/table'
import { cn } from '@/lib/utils'

interface Column<T> {
  key: string
  label: string
  render?: (value: unknown, row: T, index: number) => ReactNode
  /** Right-aligned tabular figures, head included. */
  numeric?: boolean
  /** Dropped when the table's region is under 400px wide. */
  optional?: boolean
}

interface DataTableProps<T> {
  columns: Column<T>[]
  data: T[]
  rowKey: (row: T, index: number) => Key
  ariaLabel: string
  minWidth?: number
  // Key of the column that identifies a row; defaults to the first column.
  rowHeader?: string
  /** `default` rows (32, 40 touch) for list pages; `compact` (24) for readouts inside a panel. */
  density?: 'default' | 'compact'
  /**
   * Bound the region's height so the table scrolls inside its panel with the
   * head sticky (the Admin's `admin-scroll-region`, off on phones). Use it for
   * the one long list of a ListPanel; leave it off for short tables.
   */
  bounded?: boolean
  /** Layout classes for the scroll region. */
  className?: string
}

// A default-density Admin table (spec §6 "Default table") inside its named,
// focusable scroll region.
export default function DataTable<T extends Record<string, unknown>>({
  columns,
  data,
  rowKey,
  ariaLabel,
  minWidth,
  rowHeader = columns[0]?.key,
  density = 'default',
  bounded = false,
  className,
}: DataTableProps<T>) {
  return (
    <TableContainer label={ariaLabel} minWidth={minWidth} className={cn(bounded && 'admin-scroll-region', className)}>
      <Table density={density}>
        <TableHeader>
          <TableRow>
            {columns.map((col) => (
              <TableHead key={col.key} numeric={col.numeric} data-optional={col.optional || undefined}>{col.label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row, rowIndex) => (
            <TableRow key={rowKey(row, rowIndex)}>
              {columns.map((col) => (
                <TableCell key={col.key} rowHeader={col.key === rowHeader} numeric={col.numeric} data-optional={col.optional || undefined}>
                  {col.render
                    ? col.render(row[col.key], row, rowIndex)
                    : (row[col.key] as ReactNode)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
