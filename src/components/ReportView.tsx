/**
 * Top-level renderer: a `NormalizedReport` → the entity header, every statement,
 * and an inline fact inspector wired to cell selection. This is the one
 * component a consuming app typically renders.
 */
import type { CSSProperties, ReactNode } from 'react'
import { useMemo, useState } from 'react'
import type { Fact, NormalizedReport, PivotRow } from '../model'
import { buildPivots, pivotDimensionsOn } from '../pivot'
import { FactInspector } from './FactInspector'
import { StatementTable } from './StatementTable'

export interface ReportViewProps {
  report: NormalizedReport
  /** Disable the click-to-inspect fact panel (render-only). */
  inspect?: boolean
  /** Initial placement for dimension breakdowns (default `rows`). */
  dimensionAxis?: 'rows' | 'columns'
  /**
   * Evidence the host draws for an inspected fact (see `FactInspector`). With
   * it the panel is wider: a page needs the room.
   */
  renderEvidence?: (fact: Fact) => ReactNode
}

interface Selection {
  statementIndex: number
  rowKey: string
  columnIndex: number
}

const styles: Record<string, CSSProperties> = {
  layout: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: '1.5rem',
    alignItems: 'start',
  },
  layoutWithPanel: {
    gridTemplateColumns: 'minmax(0, 1fr) 340px',
  },
  // A file that carries its lineage opens a figure onto a line table, which
  // needs the room a 340px panel does not have.
  layoutWithLineagePanel: {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(340px, 520px)',
  },
  // A host that draws evidence draws a page beside the statement it came from:
  // wider than the plain panel, and never so wide the value's column is lost.
  layoutWithEvidencePanel: {
    gridTemplateColumns: 'minmax(0, 1.25fr) minmax(340px, 1fr)',
  },
  entity: {
    fontFamily: 'var(--rs-font-heading, var(--rs-font-sans, sans-serif))',
    textAlign: 'center',
    marginBottom: '1.5rem',
  },
  entityName: {
    fontSize: '1.5rem',
    fontWeight: 700,
    margin: 0,
    color: 'var(--rs-text, #111827)',
  },
  panel: { position: 'sticky', top: '1rem' },
}

export function ReportView({
  report,
  inspect = true,
  dimensionAxis = 'rows',
  renderEvidence,
}: ReportViewProps) {
  const [dimAxis, setDimAxis] = useState<'rows' | 'columns'>(dimensionAxis)
  const [selection, setSelection] = useState<Selection | null>(null)

  // A section that reads as a list (a schedule: one member per holding) opens
  // as one. `unlisted` holds the sections the reader has turned back into a
  // statement arrangement; `listPeriods` the date each list is showing.
  const [unlisted, setUnlisted] = useState<ReadonlySet<string>>(() => new Set())
  const [listPeriods, setListPeriods] = useState<Readonly<Record<string, string>>>({})

  const statements = useMemo(
    () =>
      buildPivots(report, (ib, cfg) => {
        const isList = cfg.columns.includes('concept')
        if (isList && !unlisted.has(ib.id)) return { ...cfg, period: listPeriods[ib.id] ?? null }
        return pivotDimensionsOn(cfg, dimAxis)
      }),
    [report, dimAxis, unlisted, listPeriods]
  )

  const selected = selection !== null ? statements[selection.statementIndex] : null
  const selectedRow = selected?.rows.find((r) => r.key === selection?.rowKey) ?? null

  const setPlacement = (placement: 'rows' | 'columns'): void => {
    setSelection(null) // row/column keys differ between placements
    setDimAxis(placement)
  }
  const setList = (id: string, list: boolean): void => {
    setSelection(null)
    setUnlisted((held) => {
      const next = new Set(held)
      if (list) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const setListPeriod = (id: string, period: string): void => {
    setSelection(null)
    setListPeriods((held) => ({ ...held, [id]: period }))
  }

  return (
    <div>
      {report.entity ? (
        <header style={styles.entity}>
          <h2 style={styles.entityName}>{report.entity.name}</h2>
        </header>
      ) : null}

      <div
        style={{
          ...styles.layout,
          ...(inspect && selectedRow
            ? report.lineage
              ? styles.layoutWithLineagePanel
              : renderEvidence
                ? styles.layoutWithEvidencePanel
                : styles.layoutWithPanel
            : {}),
        }}
      >
        <div>
          {statements.map((statement, statementIndex) => (
            <StatementTable
              key={statement.ib.id}
              table={statement}
              units={report.units}
              dimensionPlacement={dimAxis}
              onDimensionPlacementChange={setPlacement}
              onListChange={(list) => setList(statement.ib.id, list)}
              onListPeriodChange={(period) => setListPeriod(statement.ib.id, period)}
              selected={
                selection && selection.statementIndex === statementIndex
                  ? { rowKey: selection.rowKey, columnIndex: selection.columnIndex }
                  : null
              }
              onCellClick={
                inspect
                  ? (row: PivotRow, columnIndex: number) =>
                      setSelection({ statementIndex, rowKey: row.key, columnIndex })
                  : undefined
              }
            />
          ))}
        </div>

        {inspect && selected && selectedRow && selection ? (
          <div style={styles.panel}>
            <FactInspector
              report={report}
              table={selected}
              row={selectedRow}
              columnIndex={selection.columnIndex}
              onClose={() => setSelection(null)}
              renderEvidence={renderEvidence}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
