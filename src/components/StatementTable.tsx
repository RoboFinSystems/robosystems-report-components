/**
 * Renders one `PivotTable` — a pivoted section of a report.
 *
 * The default view is the familiar statement layout (concept hierarchy on rows,
 * periods on columns), but because the engine is a general pivot, this component
 * also handles dimensions on columns (member sub-headers nested under each
 * period, à la Pesseract), single-member dimensions as slicer bars, abstract
 * `[Roll Up]` header rows, and unit- + scale-aware value formatting.
 *
 * Framework-agnostic plain React — no `next/*`, no CSS framework. Styled with
 * inline styles reading CSS custom properties (`--rs-*`) so a host app can theme
 * it, with sensible RoboSystems defaults baked in as fallbacks.
 */
import type { CSSProperties } from 'react'
import { humanize, isExternalFactUrl } from '../constants'
import {
  currencySymbolFor,
  formatDate,
  formatDateValue,
  formatValue,
  humanizeDuration,
  numericKindOf,
} from '../format'
import type { PivotRow, PivotTable, UnitInfo } from '../model'
import { ExternalTextBlock, InlineTextBlock } from './ExternalTextBlock'

export interface StatementTableProps {
  table: PivotTable
  /** The report's units, to resolve each cell's currency symbol. */
  units?: Record<string, UnitInfo>
  /** Called when a value cell is clicked — drives fact inspection. */
  onCellClick?: (row: PivotRow, columnIndex: number) => void
  /** The currently-selected cell, highlighted. */
  selected?: { rowKey: string; columnIndex: number } | null
  /** Current dimension placement — set with `onDimensionPlacementChange` to show the toggle. */
  dimensionPlacement?: 'rows' | 'columns'
  /** Setter for the dimension placement; when provided (and the section is dimensional), a rows/columns toggle renders below the slicers. */
  onDimensionPlacementChange?: (placement: 'rows' | 'columns') => void
  /**
   * Called to turn the list arrangement on or off. When provided and the section
   * can be a list (`table.list`), the toggle offers "As list" beside rows/columns.
   */
  onListChange?: (list: boolean) => void
  /** Called with a period-end date when a list's date picker changes. */
  onListPeriodChange?: (period: string) => void
}

const styles: Record<string, CSSProperties> = {
  wrap: {
    fontFamily: 'var(--rs-font-sans, ui-sans-serif, system-ui, sans-serif)',
    color: 'var(--rs-text, #111827)',
    marginBottom: '2.5rem',
  },
  heading: { textAlign: 'center', marginBottom: '0.75rem' },
  title: {
    fontFamily: 'var(--rs-font-heading, var(--rs-font-sans, sans-serif))',
    fontSize: '1.15rem',
    fontWeight: 700,
    letterSpacing: '0.02em',
    margin: 0,
  },
  subtitle: { fontSize: '0.85rem', color: 'var(--rs-muted, #6b7280)', marginTop: '0.25rem' },
  scaleCaption: {
    fontSize: '0.8rem',
    fontStyle: 'italic',
    color: 'var(--rs-muted, #6b7280)',
    marginTop: '0.25rem',
  },
  slicers: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
    margin: '0 0 0.75rem',
  },
  slicer: {
    display: 'inline-flex',
    gap: '0.4rem',
    alignItems: 'baseline',
    border: '1px solid var(--rs-border, #e5e7eb)',
    borderRadius: '6px',
    padding: '0.2rem 0.55rem',
    fontSize: '0.78rem',
    background: 'var(--rs-slicer-bg, #f9fafb)',
  },
  slicerLabel: {
    color: 'var(--rs-muted, #6b7280)',
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
    fontSize: '0.68rem',
  },
  slicerValue: { fontWeight: 600 },
  controls: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    margin: '0 0 0.9rem',
    fontSize: '0.8rem',
  },
  controlLabel: { color: 'var(--rs-muted, #6b7280)' },
  segmented: {
    display: 'inline-flex',
    border: '1px solid var(--rs-border, #e5e7eb)',
    borderRadius: '7px',
    overflow: 'hidden',
  },
  segment: {
    border: 'none',
    padding: '0.25rem 0.7rem',
    fontSize: '0.78rem',
    cursor: 'pointer',
    background: 'transparent',
    color: 'var(--rs-text, #111827)',
  },
  segmentActive: {
    background: 'var(--rs-primary-600, #2563eb)',
    color: '#ffffff',
    fontWeight: 600,
  },
  scroll: { overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' },
  th: {
    borderBottom: '2px solid var(--rs-border-strong, #9ca3af)',
    padding: '0.4rem 0.75rem',
    fontWeight: 600,
    color: 'var(--rs-muted, #6b7280)',
    fontSize: '0.8rem',
  },
  thGroup: {
    borderBottom: '1px solid var(--rs-border, #e5e7eb)',
    padding: '0.3rem 0.75rem',
    fontWeight: 600,
    color: 'var(--rs-muted, #6b7280)',
    fontSize: '0.8rem',
    textAlign: 'center',
  },
  // A floor on the concept column so a wide table (many member/period columns)
  // scrolls horizontally rather than squeezing labels down to vertical text.
  thConcept: { textAlign: 'left', verticalAlign: 'bottom', minWidth: '18rem' },
  thNum: { textAlign: 'right', whiteSpace: 'nowrap' },
  // A list's columns are headed by concept labels, which run to several words:
  // let them wrap under a ceiling rather than widen every column to one line.
  thMeasure: {
    textAlign: 'right',
    whiteSpace: 'normal',
    verticalAlign: 'bottom',
    maxWidth: '9rem',
  },
  alternate: {
    display: 'block',
    fontSize: '0.72rem',
    color: 'var(--rs-muted, #6b7280)',
  },
  select: {
    border: '1px solid var(--rs-border, #e5e7eb)',
    borderRadius: '7px',
    padding: '0.2rem 0.5rem',
    fontSize: '0.78rem',
    background: 'transparent',
    color: 'var(--rs-text, #111827)',
  },
  labelCell: { padding: '0.3rem 0.75rem', whiteSpace: 'normal', minWidth: '18rem' },
  headerRowLabel: {
    padding: '0.4rem 0.75rem',
    fontWeight: 700,
    fontSize: '0.8rem',
    textTransform: 'uppercase',
    letterSpacing: '0.02em',
    color: 'var(--rs-muted, #6b7280)',
  },
  // A heading taken from the items' own names (an issuer over its holdings):
  // a name to read, so it is set as one and not as a caption.
  namedRowLabel: { padding: '0.45rem 0.75rem 0.2rem', fontWeight: 600 },
  numCell: {
    padding: '0.3rem 0.75rem',
    textAlign: 'right',
    whiteSpace: 'nowrap',
    fontFamily: 'var(--rs-font-mono, ui-monospace, SFMono-Regular, monospace)',
    fontVariantNumeric: 'tabular-nums',
  },
  textBlockCell: { padding: '0.75rem', borderTop: '1px solid var(--rs-border, #e5e7eb)' },
  textBlockLabel: {
    fontSize: '0.7rem',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    fontWeight: 600,
    color: 'var(--rs-muted, #6b7280)',
    marginBottom: '0.5rem',
  },
}

/** The currency symbol for a cell's fact unit — never a hard-coded `$` for non-USD. */
function cellSymbol(unit: UnitInfo | undefined): string {
  return unit?.symbol ?? currencySymbolFor(unit?.measure) ?? '$'
}

/**
 * An extensible-enumeration value is the IRI of the member it names
 * (`…/20260930#SterlingOvernightIndexAverageRateSONIAMember`); read it as the
 * member's name. Anything else is returned unchanged.
 */
function enumerationLabel(text: string): string {
  const m = /^https?:\/\/\S+#([A-Za-z][\w.-]*)$/.exec(text)
  return m ? humanize(m[1]).replace(/ Member$/, '') : text
}

export function StatementTable({
  table,
  units,
  onCellClick,
  selected = null,
  dimensionPlacement,
  onDimensionPlacementChange,
  onListChange,
  onListPeriodChange,
}: StatementTableProps) {
  const { columns, rows, columnHeaders, scale } = table
  const totalCols = columns.length
  const dimensional =
    table.config.rows.some((k) => k.startsWith('dim:')) ||
    table.config.columns.some((k) => k.startsWith('dim:'))
  const showToggle = onDimensionPlacementChange != null && dimensional
  const list = table.list
  const isList = list?.active === true
  const offerList = showToggle && list != null && onListChange != null
  const arrangements: Array<'list' | 'rows' | 'columns'> = offerList
    ? ['list', 'rows', 'columns']
    : ['rows', 'columns']
  const arrangement = isList ? 'list' : dimensionPlacement
  const arrange = (next: 'list' | 'rows' | 'columns'): void => {
    if (next === 'list') return onListChange?.(true)
    if (isList) onListChange?.(false)
    onDimensionPlacementChange?.(next)
  }
  // A list's rows are the members of one axis; name it over the label column.
  const listAxisLabel = isList
    ? (rows.find((r) => r.members.length)?.members[0].axisLabel ?? '')
    : ''

  return (
    <section style={styles.wrap}>
      <header style={styles.heading}>
        <h3 style={styles.title}>{table.title}</h3>
        {table.structureName ? <div style={styles.subtitle}>{table.structureName}</div> : null}
        {scale.caption ? <div style={styles.scaleCaption}>{scale.caption}</div> : null}
      </header>

      {table.slicers.length ? (
        <div style={styles.slicers}>
          {table.slicers.map((s) => (
            <div key={s.aspect} style={styles.slicer}>
              <span style={styles.slicerLabel}>{s.label}</span>
              <span style={styles.slicerValue}>{s.valueLabel}</span>
            </div>
          ))}
        </div>
      ) : null}

      {showToggle ? (
        <div style={styles.controls}>
          <span style={styles.controlLabel}>Dimensions</span>
          <div style={styles.segmented} role="group" aria-label="Dimension placement">
            {arrangements.map((placement) => (
              <button
                key={placement}
                type="button"
                onClick={() => arrange(placement)}
                aria-pressed={arrangement === placement}
                style={{
                  ...styles.segment,
                  ...(arrangement === placement ? styles.segmentActive : {}),
                }}
              >
                {placement === 'list' ? 'As list' : placement === 'rows' ? 'As rows' : 'As columns'}
              </button>
            ))}
          </div>
          {isList && list.period && list.periods.length > 1 && onListPeriodChange ? (
            <select
              aria-label="As of"
              style={styles.select}
              value={list.period.end}
              onChange={(e) => onListPeriodChange(e.target.value)}
            >
              {list.periods.map((p) => (
                <option key={p.end} value={p.end}>
                  {formatDate(p.end)}
                </option>
              ))}
            </select>
          ) : isList && list.period ? (
            <span style={styles.controlLabel}>{formatDate(list.period.end)}</span>
          ) : null}
        </div>
      ) : isList && list.period ? (
        <div style={styles.controls}>
          <span style={styles.controlLabel}>{formatDate(list.period.end)}</span>
        </div>
      ) : null}

      <div style={styles.scroll}>
        <table style={styles.table}>
          <thead>
            {columnHeaders.map((level, levelIndex) => {
              const isLast = levelIndex === columnHeaders.length - 1
              let leaf = 0
              return (
                <tr key={levelIndex}>
                  {levelIndex === 0 ? (
                    <th
                      rowSpan={columnHeaders.length}
                      style={{ ...styles.th, ...styles.thConcept }}
                      aria-label={isList ? undefined : 'Concept'}
                    >
                      {listAxisLabel}
                    </th>
                  ) : null}
                  {level.map((h, i) => {
                    const key = `${levelIndex}-${i}-${leaf}`
                    leaf += h.span
                    return (
                      <th
                        key={key}
                        colSpan={h.span}
                        style={
                          isLast
                            ? { ...styles.th, ...(isList ? styles.thMeasure : styles.thNum) }
                            : styles.thGroup
                        }
                      >
                        {h.label}
                      </th>
                    )
                  })}
                </tr>
              )
            })}
          </thead>
          <tbody>
            {rows.map((row) => {
              // An abstract concept — a section header with no values.
              if (row.header) {
                return (
                  <tr key={row.key}>
                    <td
                      colSpan={totalCols + 1}
                      style={{
                        ...(row.named ? styles.namedRowLabel : styles.headerRowLabel),
                        paddingLeft: `${row.depth * 20 + 12}px`,
                      }}
                      title={row.element.qname}
                    >
                      {row.label ?? row.element.label}
                    </td>
                  </tr>
                )
              }

              // An externalized text-block / policy disclosure: render its fetched
              // HTML full-width instead of a URL squeezed into a value cell.
              const textBlock = row.cells.find(
                (c) => c.value === null && isExternalFactUrl(c.textValue)
              )
              if (textBlock?.textValue) {
                return (
                  <tr key={row.key}>
                    <td colSpan={totalCols + 1} style={styles.textBlockCell}>
                      <div style={styles.textBlockLabel} title={row.element.qname}>
                        {rowLabel(row)}
                      </div>
                      <ExternalTextBlock url={textBlock.textValue} />
                    </td>
                  </tr>
                )
              }

              // An *inline* text-block disclosure: the holon carries the HTML in
              // the fact (rs:stringValue), not a CDN URL. The element's value
              // domain (rs:itemType = textBlock) marks it; render full-width in
              // the same sandboxed frame.
              if (row.element.itemType === 'textBlock') {
                const inline = row.cells.find(
                  (c) =>
                    c.value === null &&
                    c.textValue != null &&
                    c.textValue !== '' &&
                    !isExternalFactUrl(c.textValue)
                )
                if (inline?.textValue) {
                  return (
                    <tr key={row.key}>
                      <td colSpan={totalCols + 1} style={styles.textBlockCell}>
                        <div style={styles.textBlockLabel} title={row.element.qname}>
                          {rowLabel(row)}
                        </div>
                        <InlineTextBlock
                          html={inline.textValue}
                          contentType={inline.fact?.contentType}
                        />
                      </td>
                    </tr>
                  )
                }
              }

              const rowKind = numericKindOf(row.element)
              const isGrandTotal = row.isSubtotal && row.depth === 0
              const allZeroOrNull = row.cells.every((c) => c.value === null || c.value === 0)
              const rowStyle: CSSProperties = {
                backgroundColor: row.isSubtotal ? 'var(--rs-subtotal-bg, #f9fafb)' : undefined,
              }
              const labelStyle: CSSProperties = {
                ...styles.labelCell,
                paddingLeft: `${row.depth * 20 + 12}px`,
                fontWeight: row.isSubtotal ? 600 : 400,
                color: !row.isSubtotal && allZeroOrNull ? 'var(--rs-muted, #9ca3af)' : undefined,
                borderBottom: isGrandTotal ? '3px double var(--rs-text, #111827)' : undefined,
              }
              return (
                <tr key={row.key} style={rowStyle}>
                  <td style={labelStyle} title={row.element.qname}>
                    {rowLabel(row)}
                  </td>
                  {row.cells.map((cell, i) => {
                    const isSelected =
                      selected !== null && selected.rowKey === row.key && selected.columnIndex === i
                    const clickable = onCellClick && cell.fact !== null
                    const isText =
                      cell.value === null && cell.textValue != null && cell.textValue !== ''
                    // An ISO-8601 duration term (P10Y) reads as a value, not prose:
                    // humanize it and keep it right-aligned with the numbers.
                    // So does a date (a maturity, an acquisition date).
                    const duration = isText ? humanizeDuration(cell.textValue) : null
                    const dateValue = isText ? formatDateValue(cell.textValue) : null
                    const isProse = isText && !duration && !dateValue
                    const unit = cell.fact?.unit && units ? units[cell.fact.unit] : undefined
                    // A list's cell is measured by its column's concept.
                    const element = columns[i].element
                    const kind = element ? numericKindOf(element) : rowKind
                    const numStyle: CSSProperties = {
                      ...styles.numCell,
                      fontWeight: row.isSubtotal ? 600 : 400,
                      borderBottom: isGrandTotal ? '3px double var(--rs-text, #111827)' : undefined,
                      cursor: clickable ? 'pointer' : 'default',
                      backgroundColor: isSelected ? 'var(--rs-selected-bg, #dbeafe)' : undefined,
                      color:
                        !isText && !row.isSubtotal && (cell.value === null || cell.value === 0)
                          ? 'var(--rs-muted, #9ca3af)'
                          : undefined,
                      ...(isProse
                        ? {
                            textAlign: 'left',
                            whiteSpace: 'normal',
                            fontFamily: 'var(--rs-font-sans, ui-sans-serif, system-ui, sans-serif)',
                          }
                        : {}),
                    }
                    // No fact for this coordinate → blank; a fact that is null or
                    // a genuine $0 (Commitments & Contingencies, zero balance) →
                    // an em-dash; anything else → the formatted value. A negated
                    // preferred label flips the *displayed* sign only — the
                    // as-filed table shows `Less short-term portion (999)` for a
                    // fact tagged +999; the fact itself stays untouched.
                    const shown = row.negated && cell.value !== null ? -cell.value : cell.value
                    const display = isText
                      ? (duration ?? dateValue ?? enumerationLabel(cell.textValue ?? ''))
                      : cell.fact === null
                        ? ''
                        : shown === 0
                          ? '—'
                          : formatValue(shown, {
                              numericKind: kind,
                              symbol: cellSymbol(unit),
                              scaleFactor: scale.factor,
                              fractionDigits: scale.fractionDigits,
                            })
                    return (
                      <td
                        key={columns[i].key}
                        style={numStyle}
                        onClick={clickable ? () => onCellClick?.(row, i) : undefined}
                      >
                        {display}
                        {/* The same figure in its other units, as the filing
                            prints it: 12,892 (GBP 9,704). */}
                        {(cell.alternates ?? []).map((alt) =>
                          alt.value === null ? null : (
                            <span key={alt.id} style={styles.alternate}>
                              {formatValue(row.negated ? -alt.value : alt.value, {
                                numericKind: kind,
                                symbol: cellSymbol(alt.unit && units ? units[alt.unit] : undefined),
                                scaleFactor: scale.factor,
                                fractionDigits: scale.fractionDigits,
                              })}
                            </span>
                          )
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/**
 * A row's label. A dimensional breakdown row (members on rows) shows just its
 * member(s) — it sits indented under its concept's total row, which supplies the
 * concept name — so the reader gets `Stockholders' Equity` / `· Common Stock`
 * rather than the concept repeated on every line.
 */
function rowLabel(row: PivotRow): string {
  if (!row.members.length) return row.label ?? row.element.label
  return row.members.map((m) => m.memberLabel).join(' · ')
}
