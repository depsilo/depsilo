import { columnTotal } from '@/lib/overviewChart'

import { columnPath, LANE_HEIGHT, type ActivityLayout, type ColumnLayout } from './activityGeometry'

interface ActivityPlotProps {
  layout: ActivityLayout
  width: number
  height: number
  active: number | null
  tickLabel: (index: number) => string
  /** Hover text of a failure diamond (`失败 249 次`). */
  failureTitle: (column: ColumnLayout) => string
}

interface ColumnProps {
  column: ColumnLayout
  plotHeight: number
  pitch: number
  laneY: number
  active: boolean
  failureTitle: (column: ColumnLayout) => string
}

/**
 * One column: a transparent slot (the hover target, `data-requests` for the
 * column's request count), the stacked marks and its failure diamond.
 */
function Column({ column, plotHeight, pitch, laneY, active, failureTitle }: ColumnProps) {
  const { x, width, stack } = column
  const hitTop = plotHeight - stack.hit
  const fetchedTop = hitTop - stack.gap - stack.fetched
  const cx = x + width / 2
  return (
    <g
      className="act-col"
      data-requests={columnTotal(column.bucket)}
      data-active={active || undefined}
      data-unfinished={column.unfinished || undefined}
      data-gap={stack.gap || undefined}
    >
      <rect className="act-slot" x={column.slotX} y={0} width={pitch} height={plotHeight} />
      {stack.height > 0 && stack.hit > 0 && (stack.fetched > 0
        ? <rect className="act-hit" x={x} y={hitTop} width={width} height={stack.hit} />
        : <path className="act-hit" d={columnPath(x, hitTop, width, stack.hit)} />)}
      {stack.height > 0 && stack.fetched > 0 && <path className="act-fetched" d={columnPath(x, fetchedTop, width, stack.fetched)} />}
      {column.failure && (
        <rect className="act-fail" x={cx - 3} y={laneY - 3} width={6} height={6} transform={`rotate(45 ${cx} ${laneY})`}>
          <title>{failureTitle(column)}</title>
        </rect>
      )}
    </g>
  )
}

/**
 * The SVG marks of the Activity chart: integer grid and y labels, stacked
 * columns, the failure lane and the x labels. Colours come from CSS classes
 * (`--viz-*`, `--danger`); geometry from activityLayout. Hidden from
 * assistive technology: the readout and the table view carry the values.
 */
export default function ActivityPlot({ layout, width, height, active, tickLabel, failureTitle }: ActivityPlotProps) {
  const { plotHeight, x0, pitch, columns } = layout
  const laneY = plotHeight + 2 + (LANE_HEIGHT - 2) / 2
  const activeColumn = active === null ? undefined : columns[active]
  return (
    <svg className="act-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      {activeColumn && <rect className="act-hover" x={activeColumn.slotX} y={0} width={pitch} height={plotHeight} />}
      {layout.axis.ticks.map((tick, index) => (
        <g key={tick.value}>
          <line
            className={tick.value === 0 ? 'act-base' : 'act-grid'}
            x1={x0}
            x2={width}
            y1={layout.gridY[index]}
            y2={layout.gridY[index]}
          />
          <text className="act-label" x={x0 - 8} y={layout.gridY[index] + 4} textAnchor="end">{tick.label}</text>
        </g>
      ))}
      {columns.map(column => (
        <Column
          key={column.bucket.start}
          column={column}
          plotHeight={plotHeight}
          pitch={pitch}
          laneY={laneY}
          active={column.index === active}
          failureTitle={failureTitle}
        />
      ))}
      {layout.ranks.map(rank => (
        <text key={`r${rank.rank}`} className="act-rank" x={rank.x} y={rank.y} textAnchor="middle">{rank.rank}</text>
      ))}
      {layout.xTicks.map(tick => (
        <text key={`x${tick.index}`} className="act-label" x={tick.x} y={height - 4} textAnchor="middle">{tickLabel(tick.index)}</text>
      ))}
    </svg>
  )
}
