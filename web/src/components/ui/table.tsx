import { createContext, useContext } from 'react'
import { cn } from '@/lib/utils'

// Admin tables (spec §6). `default` is the list-page table: 13/20, a 32px
// head band on `--muted` with 12/18 labels, 32px rows (40 on touch), cells
// 0 8. `compact` is the Overview table: 12/18, a 28px ruled head with no
// fill, 24px rows (28 on touch), cells 0 6 and 12 at the edges. Row rules are
// inset shadows on the cells, so they never shift layout; tables have no
// vertical rules. The size tokens exist only under the Admin scope; the
// fallbacks are the touch sizes, which only a non-Admin caller would see.
type TableDensity = 'compact' | 'default'

const DensityContext = createContext<TableDensity>('default')
// Head rows keep their band and never take the row hover.
const SectionContext = createContext<'head' | 'body' | 'foot'>('body')

// A table has one named, keyboard-focusable scroll region. Kept separate from
// Table so empty/error states never create an empty scroll target. The region
// is an inline-size container named `table`, so `data-optional` cells can
// drop out when it is under 400px wide.
function TableContainer({ label, minWidth = 720, children, className, ...props }: React.ComponentProps<'div'> & { label: string; minWidth?: number }) {
  return (
    <div data-table-viewport role="region" aria-label={label} tabIndex={0} className={cn('stripe-focus-ring @container/table w-full overflow-x-auto', className)} {...props}>
      <div style={{ minWidth }}>{children}</div>
    </div>
  )
}

// shadcn/ui Table. The scroll container is deliberately not part of `Table`:
// data tables in this app are wrapped in `TableContainer`, which owns the
// labelled, focusable region the accessibility contract depends on. Tabular
// figures go on figure cells only (`numeric`, the time columns): Inter's
// tabular set also widens the hyphens and digits in names and versions.
function Table({ className, density = 'default', ...props }: React.ComponentProps<'table'> & { density?: TableDensity }) {
  return (
    <DensityContext.Provider value={density}>
      <table
        data-slot="table"
        data-density={density}
        className={cn(
          'w-full caption-bottom',
          density === 'compact' ? 'text-[12px] leading-[18px]' : 'text-[13px] leading-5',
          className,
        )}
        {...props}
      />
    </DensityContext.Provider>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <SectionContext.Provider value="head">
      <thead data-slot="table-header" className={className} {...props} />
    </SectionContext.Provider>
  )
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <SectionContext.Provider value="body">
      <tbody
        data-slot="table-body"
        className={cn('[&>tr:last-child>*]:shadow-none', className)}
        {...props}
      />
    </SectionContext.Provider>
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <SectionContext.Provider value="foot">
      <tfoot
        data-slot="table-footer"
        className={cn('font-medium shadow-[inset_0_1px_0_var(--divider)]', className)}
        {...props}
      />
    </SectionContext.Provider>
  )
}

// `data-aggregate` marks a summary row (`其余 4 个上游`): muted, regular
// weight, and never a bar.
function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  const section = useContext(SectionContext)
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'transition-colors duration-[var(--ui-transition-duration)] motion-reduce:transition-none data-[state=selected]:bg-accent',
        section === 'body' && 'hover:bg-accent',
        'data-[aggregate]:[&>*]:font-normal data-[aggregate]:[&>*]:text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

// Edge padding: 12px at the panel edges in compact tables (cells are 0 6
// inside); default tables keep 0 8 throughout.
const compactEdges = 'first:pl-3 last:pr-3'
// Optional columns drop when the table's region is under 400px wide.
const optionalCell = 'data-[optional]:@max-[400px]/table:hidden'

function TableHead({ className, numeric = false, ...props }: React.ComponentProps<'th'> & { numeric?: boolean }) {
  const density = useContext(DensityContext)
  return (
    <th
      data-slot="table-head"
      className={cn(
        // One header style for every Admin table: sentence case, the interface
        // face, 12/18 500 in the muted text role, over a 1px divider rule.
        'text-left align-middle text-[12px] leading-[18px] font-[500] whitespace-nowrap text-[var(--muted-foreground)] shadow-[inset_0_-1px_0_var(--divider)]',
        density === 'compact'
          ? cn('h-[var(--ui-head,28px)] px-1.5', compactEdges)
          : 'h-[var(--ui-head-default,32px)] bg-muted px-2',
        numeric && 'text-right',
        optionalCell,
        className,
      )}
      {...props}
    />
  )
}

// `rowHeader` marks the cell that identifies its row (a name, or the time of
// a log event) as <th scope="row">, so screen readers announce it while
// moving across the row. In a compact table it is the lead cell (`--ink`
// 500); elsewhere it looks like any other cell. `numeric` right-aligns a
// tabular number.
function TableCell({ className, rowHeader = false, numeric = false, ...props }: React.ComponentProps<'td'> & { rowHeader?: boolean; numeric?: boolean }) {
  const density = useContext(DensityContext)
  const Cell = rowHeader ? 'th' : 'td'
  return (
    <Cell
      data-slot="table-cell"
      scope={rowHeader ? 'row' : undefined}
      className={cn(
        'align-middle whitespace-nowrap shadow-[inset_0_-1px_0_var(--divider)]',
        density === 'compact'
          ? cn('h-[var(--ui-row,28px)] px-1.5 text-foreground-2', compactEdges, rowHeader && 'text-left font-medium text-foreground')
          : cn('h-[var(--ui-row-default,40px)] px-2 py-1', rowHeader && 'text-left font-normal'),
        numeric && 'text-right tabular-nums',
        optionalCell,
        className,
      )}
      {...props}
    />
  )
}

function TableCaption({ className, ...props }: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-3 text-[12px] leading-[18px] text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  TableContainer,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
}
