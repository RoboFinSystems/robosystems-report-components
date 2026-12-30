import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FactInspector } from '../src/components/FactInspector'
import type {
  DimensionQualifier,
  ElementInfo,
  Fact,
  NormalizedReport,
  PeriodInfo,
  PivotRow,
  PivotTable,
} from '../src/model'
import { buildPivot, defaultPivotConfig, pivotAsList } from '../src/pivot'
import { footCheck } from '../src/project'

// What a section reports must reach its table: the exact statement of a figure
// given twice, every balance date, the scale most figures state, and a footing
// verdict that holds the total against its own parts.
//
// Larkspur Tools is a fictional filer.

const ABS = 'ABS'

function el(id: string, over: Partial<ElementInfo> = {}): ElementInfo {
  return {
    id,
    qname: id,
    label: id,
    balance: null,
    periodType: null,
    abstract: false,
    monetary: true,
    numericKind: 'monetary',
    ...over,
  }
}

const duration = (start: string, end: string): PeriodInfo => ({
  id: `${start}/${end}`,
  type: 'duration',
  instant: null,
  startDate: start,
  endDate: end,
  end,
})
const instant = (date: string): PeriodInfo => ({
  id: date,
  type: 'instant',
  instant: date,
  startDate: null,
  endDate: null,
  end: date,
})

const YEAR = duration('2024-01-01', '2024-12-31')
const CLOSE = instant('2024-12-31')
const PRIOR = instant('2023-12-31')

const dim = (axis: string, member: string): DimensionQualifier => ({
  axis,
  member,
  axisLabel: axis,
  memberLabel: member,
  explicit: true,
})

let seq = 0
function fact(element: string, period: PeriodInfo, value: number, over: Partial<Fact> = {}): Fact {
  return {
    id: `f${seq++}`,
    element,
    period: period.id,
    unit: 'u',
    entity: 'e',
    factSet: 'fs',
    value,
    decimals: '0',
    ...over,
  }
}

interface Arc {
  parent: string
  child: string
  weight?: number
  structure?: string | null
}

function report(facts: Fact[], calc: Arc[] = []): NormalizedReport {
  const concepts = [...new Set(facts.map((f) => f.element))]
  const axes = new Map<string, Set<string>>()
  for (const d of facts.flatMap((f) => f.dimensions ?? [])) {
    axes.set(d.axis, (axes.get(d.axis) ?? new Set()).add(d.member as string))
  }
  const heading = (id: string) =>
    el(id, { abstract: true, monetary: false, numericKind: undefined })
  const shown = (parent: string, child: string, order: number) => ({
    parent,
    child,
    order,
    role: null,
    structure: 's',
  })
  const elements = [
    heading(ABS),
    ...concepts.map((id) => el(id)),
    ...[...axes].flatMap(([axis, members]) => [heading(axis), ...[...members].map(heading)]),
  ]
  return {
    reportId: 'r',
    reportIri: null,
    entity: { id: 'e', name: 'Larkspur Tools Inc', legalName: null, country: null },
    informationBlocks: [
      { id: 's', blockType: '', factSet: 'fs', label: 'Section', structureId: 's' },
    ],
    structures: [
      { id: 's', blockType: '', roleUri: null, structureName: 'Section', order: 0 },
      { id: 'other', blockType: '', roleUri: null, structureName: 'Other', order: 1 },
    ],
    facts,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    periods: Object.fromEntries(
      [YEAR, CLOSE, PRIOR, duration('2024-10-01', '2024-12-31')].map((p) => [p.id, p])
    ),
    units: { u: { id: 'u', measure: 'iso4217:USD', label: 'USD', symbol: '$' } },
    calcAssociations: calc.map((a, order) => ({
      parent: a.parent,
      child: a.child,
      weight: a.weight ?? 1,
      order,
      role: null,
      structure: a.structure === undefined ? 's' : a.structure,
    })),
    presAssociations: [
      ...concepts.map((id, i) => shown(ABS, id, i)),
      ...[...axes].flatMap(([axis, members], i) => [
        shown(ABS, axis, 100 + i),
        ...[...members].map((m, k) => shown(axis, m, k)),
      ]),
      // `Total` is presented on a second section too.
      { parent: 'OtherAbs', child: 'Total', order: 0, role: null, structure: 'other' },
    ],
  }
}

const tableOf = (model: NormalizedReport): PivotTable =>
  buildPivot(model, model.informationBlocks[0])

function rowOf(table: PivotTable, id: string, member?: string): PivotRow {
  const row = table.rows.find(
    (r) => r.element.id === id && !r.header && r.members[0]?.memberLabel === member
  )
  if (!row) throw new Error(`no row ${id} ${member ?? ''}`)
  return row
}

describe('a figure stated twice', () => {
  const exact = () => fact('Revenues', YEAR, 4_913_421_000, { decimals: '-3' })
  const rounded = () => fact('Revenues', YEAR, 4_913_400_000, { decimals: '-5' })

  it.each([
    ['exact first', () => [exact(), rounded()]],
    ['exact last', () => [rounded(), exact()]],
    ['INF first', () => [fact('Revenues', YEAR, 4_913_421_000, { decimals: 'INF' }), rounded()]],
    [
      'blank decimals last',
      () => [exact(), fact('Revenues', YEAR, 4_913_400_000, { decimals: '' })],
    ],
  ])('shows the more precise statement (%s)', (_, facts) => {
    const table = tableOf(report(facts()))
    expect(rowOf(table, 'Revenues').cells[0].value).toBe(4_913_421_000)
  })

  it('shows it in a list too', () => {
    const plant = { dimensions: [dim('Plant', 'North')] }
    const model = report([
      fact('Revenues', YEAR, 4_913_421_000, { decimals: '-3', ...plant }),
      fact('Revenues', YEAR, 4_913_400_000, { decimals: '-5', ...plant }),
      fact('Revenues', YEAR, 7, { dimensions: [dim('Plant', 'South')] }),
    ])
    const ib = model.informationBlocks[0]
    const table = buildPivot(model, ib, pivotAsList(defaultPivotConfig(model, ib), 'Plant'))
    const values = table.rows.flatMap((r) => r.cells.map((c) => c.value))
    expect(values).toContain(4_913_421_000)
    expect(values).not.toContain(4_913_400_000)
  })
})

describe('balance dates', () => {
  const LINES = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']
  const balances = () => LINES.flatMap((id) => [fact(id, CLOSE, 2), fact(id, PRIOR, 1)])

  it('outlive a sparse duration that ends on the same day', () => {
    const table = tableOf(report([...balances(), fact('Flow', YEAR, 5)]))
    expect(table.columns.map((c) => c.period?.end)).toEqual(['2023-12-31', '2024-12-31'])
    expect(rowOf(table, 'B1').cells.map((c) => c.value)).toEqual([1, 2])
  })

  it('take no second column beside a kept duration that closes on them', () => {
    const flows = LINES.map((id) => fact(`Flow${id}`, YEAR, 5))
    const stub = fact('FlowB1', duration('2024-10-01', '2024-12-31'), 1)
    const table = tableOf(report([...balances(), ...flows, stub]))
    expect(table.columns.filter((c) => c.period?.end === '2024-12-31')).toHaveLength(1)
    expect(rowOf(table, 'B1').cells.map((c) => c.value)).toContain(2)
  })
})

describe('the section scale', () => {
  const whole = ['A', 'B', 'C', 'D', 'E'].map((id) => fact(id, YEAR, 350_123))
  const inMillions = (id: string) => fact(id, YEAR, 12e6, { decimals: '-6' })

  it('is not set by one rounded figure among whole ones', () => {
    expect(tableOf(report([...whole, inMillions('Big')])).scale.factor).toBe(1)
  })

  it('follows the rounding most figures state, a stated zero aside', () => {
    const zeros = ['Y', 'Z'].map((id) => fact(id, YEAR, 0))
    expect(tableOf(report([...zeros, inMillions('Big')])).scale.factor).toBe(1e6)
  })
})

describe('footing', () => {
  const footed = (facts: Fact[], calc: Arc[], member?: string) => {
    const model = report(facts, calc)
    const table = tableOf(model)
    const row = rowOf(table, 'Total', member)
    const { container } = render(
      <FactInspector report={model} table={table} row={row} columnIndex={0} />
    )
    const text = container.textContent ?? ''
    return { check: footCheck(model, table, 'Total', 0, row), text }
  }
  const parts: Arc[] = [
    { parent: 'Total', child: 'X' },
    { parent: 'Total', child: 'Y' },
  ]

  it('never adds the parts of another section, or of a second network, to its own', () => {
    const facts = [
      fact('X', YEAR, 6),
      fact('Y', YEAR, 4),
      fact('V', YEAR, 7),
      fact('W', YEAR, 3),
      fact('Total', YEAR, 10),
    ]
    const others: Arc[] = [
      { parent: 'Total', child: 'V', structure: 'other' },
      { parent: 'Total', child: 'W', structure: null },
    ]
    const { check } = footed(facts, [...others, ...parts])
    expect(check?.terms.map((t) => t.element.id)).toEqual(['X', 'Y'])
    expect(check?.ok).toBe(true)
  })

  it('reaches no verdict when no part is in the table', () => {
    const { check, text } = footed([fact('Total', YEAR, 10)], parts)
    expect(check).toBeNull()
    expect(text).not.toContain('Calculation')
  })

  it('says a part is missing rather than that the total is wrong', () => {
    const { check, text } = footed([fact('X', YEAR, 6), fact('Total', YEAR, 10)], parts)
    expect(check).toMatchObject({ ok: false, complete: false })
    expect(text).toContain('not every part is reported beside this total')
    expect(text).not.toContain('does not foot')
  })

  it('allows what the rounding of each figure allows, and no more', () => {
    const millions = { decimals: '-6' }
    const at = (total: number) =>
      footed(
        [
          fact('X', YEAR, 6e6, millions),
          fact('Y', YEAR, 4e6, millions),
          fact('Total', YEAR, total, millions),
        ],
        parts
      )
    expect(at(11e6).check?.ok).toBe(true)
    expect(at(12e6).check).toMatchObject({ ok: false, complete: true })
    expect(at(12e6).text).toContain('does not foot')
  })

  it('prints the sign of a negative part', () => {
    const facts = [fact('X', YEAR, 15), fact('Y', YEAR, -5), fact('Total', YEAR, 10)]
    expect(footed(facts, parts).text).toContain('$15.00 + $(5.00) = $10.00')
  })

  it("foots a member's total by the same member's parts", () => {
    const north = { dimensions: [dim('Plant', 'North')] }
    const south = { dimensions: [dim('Plant', 'South')] }
    const facts = [
      fact('X', YEAR, 6),
      fact('Y', YEAR, 4),
      fact('Total', YEAR, 10),
      fact('X', YEAR, 2, north),
      fact('Y', YEAR, 1, north),
      fact('Total', YEAR, 3, north),
      fact('Total', YEAR, 7, south),
    ]
    expect(footed(facts, parts, 'North').check).toMatchObject({ expected: 3, actual: 3, ok: true })
    expect(footed(facts, parts, 'South').check).toBeNull()
  })
})
