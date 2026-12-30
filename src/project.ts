/**
 * Presentation/calculation helpers over a `NormalizedReport`, plus the live
 * footing check used by the fact inspector.
 *
 * The heavy lifting — turning a report into renderable tables — now lives in the
 * fact pivot engine (`pivot.ts`). This file holds the small, reusable graph
 * utilities that the engine and the components share: the presentation-order
 * walk, the calculation-subtotal set, single-section slicing, and `footCheck`.
 */
import { humanize, qname } from './constants'
import { numericKindOf } from './format'
import type { CalcAssociation, ElementInfo, NormalizedReport, PivotRow, PivotTable } from './model'
import { roundingOf } from './precision'

interface OrderEntry {
  order: number
  depth: number
}

function fallbackElement(id: string): ElementInfo {
  return {
    id,
    qname: qname(id),
    label: humanize(id),
    balance: null,
    periodType: null,
    abstract: false,
    monetary: false,
  }
}

/**
 * Post-order the presentation arcs of one structure → `{element: {order, depth}}`.
 * Roots (a `from` that is never a `to`) are visited by their subtree's leading
 * arc order. Retained as a reusable utility; the pivot engine builds its own
 * pre-order tree (it needs abstract headers), but external callers may still want
 * a flat order map.
 */
export function presentationOrder(
  model: NormalizedReport,
  structureId: string
): Map<string, OrderEntry> {
  const children = new Map<string, Array<[number, string]>>()
  const froms = new Set<string>()
  const tos = new Set<string>()

  for (const assoc of model.presAssociations) {
    if (assoc.structure !== structureId) continue
    const kids = children.get(assoc.parent) ?? []
    kids.push([assoc.order, assoc.child])
    children.set(assoc.parent, kids)
    froms.add(assoc.parent)
    tos.add(assoc.child)
  }
  for (const kids of children.values()) {
    kids.sort((a, b) => a[0] - b[0])
  }

  const out = new Map<string, OrderEntry>()
  const seen = new Set<string>()
  let counter = 0

  const walk = (node: string, depth: number): void => {
    if (seen.has(node)) return
    seen.add(node)
    for (const [, child] of children.get(node) ?? []) {
      walk(child, depth + 1)
    }
    out.set(node, { order: counter, depth })
    counter += 1
  }

  const rootKey = (root: string): number => {
    const kids = children.get(root)
    return kids && kids.length ? kids[0][0] : 0
  }

  const roots = [...froms].filter((f) => !tos.has(f)).sort((a, b) => rootKey(a) - rootKey(b))
  for (const root of roots) walk(root, 0)
  return out
}

/** Concepts that are calculation parents — the authoritative subtotal set. */
export function calcSubtotals(model: NormalizedReport): Set<string> {
  const out = new Set<string>()
  for (const assoc of model.calcAssociations) out.add(assoc.parent)
  return out
}

/**
 * Narrow a whole report to a single section (one Information Block) so it can be
 * rendered on its own. `buildPivots` only iterates `informationBlocks`, so
 * restricting to one yields exactly that section — facts, structures, and
 * networks stay intact because the pivot filters them by the block.
 */
export function sliceReportSection(
  model: NormalizedReport,
  informationBlockId: string
): NormalizedReport {
  const ib = model.informationBlocks.find((b) => b.id === informationBlockId)
  return { ...model, informationBlocks: ib ? [ib] : [] }
}

// ── Footing check ────────────────────────────────────────────────────────────

export interface FootTerm {
  element: ElementInfo
  weight: number
  value: number | null
}

export interface FootCheck {
  element: ElementInfo
  columnIndex: number
  terms: FootTerm[]
  /** Σ child·weight over the present terms. */
  expected: number | null
  /** The subtotal's own reported value in this column. */
  actual: number | null
  ok: boolean
  /** Whether every part has a figure here. A sum with one missing is no verdict on the total. */
  complete: boolean
}

/**
 * Foot a subtotal live: sum its calculation children (× weight) and compare to
 * its reported value, e.g. `13,550 + 900 = 14,450 ✓`. Returns `null` when the
 * section's own calculation has no such total, or none of the total's parts is in
 * the table: there is nothing to foot.
 *
 * Values are read at `row`'s own breakdown, so a member's total foots against the
 * same member's parts; without `row`, at the consolidated (undimensioned) rows.
 * Each figure is rounded on its own, so the sum may be off by what the rounding
 * of the total and of its parts allows.
 */
export function footCheck(
  model: NormalizedReport,
  table: PivotTable,
  elementId: string,
  columnIndex: number,
  row?: PivotRow
): FootCheck | null {
  const parts = new Map<string, Map<string, CalcAssociation>>()
  for (const a of model.calcAssociations) {
    if (a.parent !== elementId) continue
    const network = a.structure ?? `role:${a.role ?? ''}`
    let arcs = parts.get(network)
    if (!arcs) parts.set(network, (arcs = new Map()))
    // One arc per child: a producer that emits an arc twice would count it twice.
    if (!arcs.has(a.child)) arcs.set(a.child, a)
  }
  if (!parts.size) return null

  const breakdown = (r: PivotRow): string =>
    r.members
      .map((m) => `${m.axis}=${m.member ?? m.typedValue ?? ''}`)
      .sort()
      .join('|')
  const at = row ? breakdown(row) : ''
  const cellsOf = (id: string): PivotRow['cells'] =>
    table.rows
      .filter((r) => r.element.id === id && breakdown(r) === at)
      .map((r) => r.cells[columnIndex])
      .filter((c) => c !== undefined && c.value !== null)
  const total = (row ? row.cells[columnIndex] : cellsOf(elementId)[0]) ?? null
  // A roll-forward prints an opening and a closing balance in one column: a part
  // counts only where it is dated as the total is.
  const datesOf = (cell: PivotRow['cells'][number] | null): string | null => {
    const period = cell?.fact ? model.periods[cell.fact.period] : undefined
    return period ? `${period.startDate ?? ''}/${period.end}` : null
  }
  const dated = datesOf(total)
  const partOf = (id: string): PivotRow['cells'][number] | null =>
    cellsOf(id).find((c) => datesOf(c) === dated) ?? null

  // Each network states the total one way (by line, by product, by maturity), so
  // the parts of two are never added together. The section's own network speaks for
  // it; failing that, one the report attaches to no section, the fullest here.
  const { ib } = table
  const section =
    ib.structureId ?? model.structures.find((s) => s.blockType === ib.blockType)?.id ?? null
  const presented = new Set(model.presAssociations.map((a) => a.structure))
  const partsHere = (arcs: Map<string, CalcAssociation>): number =>
    [...arcs.keys()].filter((id) => partOf(id) !== null).length
  const kids =
    (section !== null ? parts.get(section) : undefined) ??
    [...parts]
      .filter(([network]) => !presented.has(network))
      .map(([, arcs]) => arcs)
      .sort((a, b) => partsHere(b) - partsHere(a))[0]
  if (!kids) return null

  const element = model.elements[elementId] ?? fallbackElement(elementId)
  // Half a cent for money that states no rounding; else only floating-point noise.
  let allowed = numericKindOf(element) === 'monetary' ? 0.005 : 1e-9
  allowed += roundingOf(total?.fact ?? null)
  const terms: FootTerm[] = [...kids.values()]
    .sort((a, b) => a.order - b.order)
    .map((a) => {
      const cell = partOf(a.child)
      allowed += Math.abs(a.weight) * roundingOf(cell?.fact ?? null)
      return {
        element: model.elements[a.child] ?? fallbackElement(a.child),
        weight: a.weight,
        value: cell?.value ?? null,
      }
    })

  const present = terms.filter((t) => t.value !== null)
  if (!present.length) return null
  const expected = present.reduce((sum, t) => sum + (t.value as number) * t.weight, 0)
  const actual = total?.value ?? null
  const ok = actual !== null && Math.abs(expected - actual) <= allowed

  return {
    element,
    columnIndex,
    terms,
    expected,
    actual,
    ok,
    complete: present.length === terms.length,
  }
}
