import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ReportView, StatementTable } from '../src'
import type { DimensionQualifier, ElementInfo, Fact, NormalizedReport } from '../src/model'
import { buildPivot, defaultPivotConfig, pivotAsList, pivotDimensionsOn } from '../src/pivot'

// A fund's Schedule of Investments, in miniature: a typed axis with a member
// per holding, three measures of each, two balance dates, the holdings grouped
// by industry, and one foreign holding whose fair value is reported in dollars
// and in its own currency. Nested under concepts it repeats every holding once
// per measure; as a list each holding is one line.

const ABS = 'us-gaap:ScheduleOfInvestmentsAbstract'
const RATE = 'us-gaap:InvestmentInterestRate'
const COST = 'us-gaap:InvestmentOwnedAtCost'
const FV = 'us-gaap:InvestmentOwnedAtFairValue'
const ACQUIRED = 'us-gaap:InvestmentAcquisitionDate'
const HOLDING = 'us-gaap:InvestmentIdentifierAxis'
const INDUSTRY = 'us-gaap:EquitySecuritiesByIndustryAxis'
const HOLDINGS = 40
const INDUSTRIES = ['Software', 'Healthcare']
const FOREIGN = 7

function el(id: string, opts: Partial<ElementInfo> = {}): ElementInfo {
  return {
    id,
    qname: id,
    label: opts.label ?? id.split(':').pop() ?? id,
    balance: null,
    periodType: opts.periodType ?? null,
    abstract: opts.abstract ?? false,
    monetary: opts.monetary ?? false,
    numericKind: opts.numericKind,
  }
}

function holding(i: number): DimensionQualifier {
  const n = String(i).padStart(2, '0')
  return {
    axis: HOLDING,
    member: null,
    typedValue: `Borrower ${n} First-lien loan`,
    axisLabel: 'Investment, Identifier',
    memberLabel: `Borrower ${n} First-lien loan`,
    explicit: false,
  }
}

function industry(name: string): DimensionQualifier {
  return {
    axis: INDUSTRY,
    member: `acme:${name}Member`,
    axisLabel: 'Industry Sector',
    memberLabel: name,
    explicit: true,
  }
}

function schedule(): NormalizedReport {
  const elements: Record<string, ElementInfo> = {
    [ABS]: el(ABS, { abstract: true }),
    [RATE]: el(RATE, { label: 'Interest Rate', numericKind: 'percent', periodType: 'instant' }),
    [COST]: el(COST, { label: 'Amortized Cost', monetary: true, numericKind: 'monetary' }),
    [FV]: el(FV, { label: 'Fair Value', monetary: true, numericKind: 'monetary' }),
    [ACQUIRED]: el(ACQUIRED, { label: 'Acquisition Date', periodType: 'duration' }),
    [HOLDING]: el(HOLDING, { abstract: true, label: 'Investment, Identifier [Axis]' }),
    [INDUSTRY]: el(INDUSTRY, { abstract: true, label: 'Industry Sector [Axis]' }),
  }
  const presAssociations: NormalizedReport['presAssociations'] = [
    { parent: ABS, child: HOLDING, order: 0, role: null, structure: 'soi' },
    { parent: ABS, child: INDUSTRY, order: 1, role: null, structure: 'soi' },
    { parent: ABS, child: ACQUIRED, order: 2, role: null, structure: 'soi' },
    { parent: ABS, child: RATE, order: 3, role: null, structure: 'soi' },
    { parent: ABS, child: COST, order: 4, role: null, structure: 'soi' },
    { parent: ABS, child: FV, order: 5, role: null, structure: 'soi' },
  ]
  INDUSTRIES.forEach((name, i) => {
    const member = industry(name).member as string
    elements[member] = el(member, { abstract: true, label: name })
    presAssociations.push({
      parent: INDUSTRY,
      child: member,
      order: i,
      role: null,
      structure: 'soi',
    })
  })

  const facts: Fact[] = []
  const fact = (
    id: string,
    element: string,
    period: string,
    unit: string | null,
    value: number | null,
    dimensions: DimensionQualifier[],
    textValue?: string
  ): void => {
    facts.push({
      id,
      element,
      period,
      unit,
      entity: 'e',
      factSet: 'fs',
      value,
      decimals: '-3',
      dimensions,
      textValue,
    })
  }
  for (const [period, span, scale] of [
    ['now', 'ytd', 1],
    ['then', 'prior', 2],
  ] as const) {
    for (let h = 0; h < HOLDINGS; h++) {
      const dims = [industry(INDUSTRIES[h % 2]), holding(h)]
      fact(`r-${period}-${h}`, RATE, period, 'u:pure', 0.1, dims)
      fact(`c-${period}-${h}`, COST, period, 'u:usd', 1_000_000 * scale, dims)
      fact(`v-${period}-${h}`, FV, period, 'u:usd', 990_000 * scale, dims)
      // A date tagged over the period it was held in, not at the balance date.
      fact(`a-${period}-${h}`, ACQUIRED, span, null, null, dims, '2024-12-11')
    }
    // The foreign holding's fair value again, in its own currency.
    const foreign = [industry(INDUSTRIES[FOREIGN % 2]), holding(FOREIGN)]
    fact(`v-${period}-gbp`, FV, period, 'u:gbp', 745_000 * scale, foreign)
    for (const name of INDUSTRIES) {
      fact(`ti-${period}-${name}`, FV, period, 'u:usd', 19_800_000 * scale, [industry(name)])
    }
    fact(`t-${period}`, FV, period, 'u:usd', 39_600_000 * scale, [])
  }

  return {
    reportId: 'r',
    reportIri: null,
    entity: { id: 'e', name: 'A Fund', legalName: null, country: null },
    informationBlocks: [
      { id: 'soi', blockType: 'schedule', factSet: 'fs', label: 'SOI', structureId: 'soi' },
    ],
    structures: [
      {
        id: 'soi',
        blockType: 'schedule',
        roleUri: null,
        structureName: 'Consolidated Schedule of Investments',
        definition: '0000007 - Statement - Consolidated Schedule of Investments',
        kind: 'Statement',
        order: 0,
      },
    ],
    facts,
    elements,
    periods: {
      now: instant('now', '2026-09-30'),
      then: instant('then', '2025-12-31'),
      ytd: span('ytd', '2026-01-01', '2026-09-30'),
      prior: span('prior', '2025-01-01', '2025-12-31'),
    },
    units: {
      'u:usd': { id: 'u:usd', measure: 'iso4217:USD', label: 'USD', symbol: '$' },
      'u:gbp': { id: 'u:gbp', measure: 'iso4217:GBP', label: 'GBP', symbol: '£' },
      'u:pure': { id: 'u:pure', measure: 'xbrli:pure', label: 'pure' },
    },
    calcAssociations: [],
    presAssociations,
  }
}

function instant(id: string, date: string) {
  return { id, type: 'instant' as const, instant: date, startDate: null, endDate: null, end: date }
}

function span(id: string, start: string, end: string) {
  return { id, type: 'duration' as const, instant: null, startDate: start, endDate: end, end }
}

const labelOf = (row: { members: DimensionQualifier[]; label?: string }): string =>
  row.members.map((m) => m.memberLabel).join(' · ') || (row.label ?? '')

describe('the list arrangement', () => {
  const report = schedule()
  const ib = report.informationBlocks[0]

  it('is the default for a section with a member per item and few measures', () => {
    const config = defaultPivotConfig(report, ib)
    expect(config.columns).toEqual(['concept'])
    expect(config.rows).toEqual([`dim:${INDUSTRY}`, `dim:${HOLDING}`])
    expect(config.slicers).toContain('period')
  })

  it('puts each holding on one line with a column per measure', () => {
    const table = buildPivot(report, ib)
    // Presentation order, the role suffix off the label.
    expect(table.columns.map((c) => c.label)).toEqual([
      'Acquisition Date',
      'Interest Rate',
      'Amortized Cost',
      'Fair Value',
    ])
    expect(table.columns.map((c) => c.element?.id)).toEqual([ACQUIRED, RATE, COST, FV])
    const items = table.rows.filter((r) => !r.header && !r.isSubtotal)
    expect(items).toHaveLength(HOLDINGS)
    const first = items[0]
    expect(labelOf(first)).toBe('Borrower 00 First-lien loan')
    // The span-dated acquisition date sits beside the balances at its end.
    expect(first.cells.map((c) => c.value ?? c.textValue)).toEqual([
      '2024-12-11',
      0.1,
      1_000_000,
      990_000,
    ])
  })

  it('groups the holdings by the other axis, each group with its reported total', () => {
    const table = buildPivot(report, ib)
    const outline = table.rows
      .filter((r) => r.header || r.isSubtotal)
      .map((r) => `${r.header ? '#' : '='} ${labelOf(r)}`)
    expect(outline).toEqual([
      '# Software',
      '= Total Software',
      '# Healthcare',
      '= Total Healthcare',
      '= Total',
    ])
    const software = table.rows.findIndex((r) => r.header && r.label === 'Software')
    const healthcare = table.rows.findIndex((r) => r.header && r.label === 'Healthcare')
    // Twenty holdings and the group's total between the two headings.
    expect(healthcare - software).toBe(HOLDINGS / 2 + 2)
    const grand = table.rows[table.rows.length - 1]
    expect(grand.depth).toBe(0)
    expect(grand.cells[3].value).toBe(39_600_000)
    // Row keys are unique: a repeated key makes React misplace rows on re-render.
    expect(new Set(table.rows.map((r) => r.key)).size).toBe(table.rows.length)
  })

  it('shows one date at a time, the newest unless another is asked for', () => {
    const table = buildPivot(report, ib)
    expect(table.list?.active).toBe(true)
    expect(table.list?.periods.map((p) => p.end)).toEqual(['2026-09-30', '2025-12-31'])
    expect(table.list?.period?.end).toBe('2026-09-30')

    const earlier = buildPivot(report, ib, {
      ...defaultPivotConfig(report, ib),
      period: '2025-12-31',
    })
    expect(earlier.list?.period?.end).toBe('2025-12-31')
    const first = earlier.rows.find((r) => !r.header && !r.isSubtotal)
    expect(first?.cells[2].value).toBe(2_000_000)
  })

  it('goes back to the statement arrangement, which still offers the list', () => {
    const list = defaultPivotConfig(report, ib)
    const rows = pivotDimensionsOn(list, 'rows')
    expect(rows.rows[0]).toBe('concept')
    expect(rows.columns).toEqual(['period'])
    expect(rows.slicers).not.toContain('period')

    const table = buildPivot(report, ib, rows)
    expect(table.list).toEqual({ axis: HOLDING, active: false, periods: [], period: null })
    expect(table.columns.every((c) => c.element === undefined)).toBe(true)
    // And forward again, to the same arrangement the default gave.
    expect(pivotAsList(rows, HOLDING)).toEqual(list)
  })

  it('leaves an ordinary breakdown as a statement', () => {
    // Forty line items over six segments: many measures, few members.
    const few = schedule()
    few.facts = few.facts.filter((f) =>
      (f.dimensions ?? []).every(
        (d) => d.axis !== HOLDING || Number(d.typedValue?.slice(9, 11)) < 6
      )
    )
    const config = defaultPivotConfig(few, few.informationBlocks[0])
    expect(config.rows[0]).toBe('concept')
    expect(buildPivot(few, few.informationBlocks[0]).list).toBeUndefined()
  })
})

describe('a list whose items are named issuer | instrument', () => {
  // Four holdings to an issuer, each issuer within one industry.
  const issuerOf = (h: number): string => `Issuer ${h % 2}${Math.floor(h / 8)}`
  const named = (): NormalizedReport => {
    const report = schedule()
    for (const f of report.facts) {
      for (const d of f.dimensions ?? []) {
        if (d.axis !== HOLDING) continue
        const h = Number(d.typedValue?.slice(9, 11))
        d.memberLabel = `${issuerOf(h)} | Loan ${String(h).padStart(2, '0')}`
      }
    }
    return report
  }

  it('heads each issuer once and names its rows by the rest', () => {
    const report = named()
    const table = buildPivot(report, report.informationBlocks[0])
    const heads = table.rows.filter((r) => r.named)
    expect(heads).toHaveLength(HOLDINGS / 4)
    expect(heads.every((r) => r.header && r.depth === 1)).toBe(true)
    const start = table.rows.findIndex((r) => r.named)
    expect(table.rows.slice(start - 1, start + 6).map((r) => labelOf(r))).toEqual([
      'Software',
      'Issuer 00',
      'Loan 00',
      'Loan 02',
      'Loan 04',
      'Loan 06',
      'Issuer 01',
    ])
    const items = table.rows.filter((r) => !r.header && !r.isSubtotal)
    expect(items).toHaveLength(HOLDINGS)
    expect(items.every((r) => r.depth === 2)).toBe(true)
    // The fact still carries the whole name.
    const fact = items[0].cells[3].fact
    expect(fact?.dimensions?.find((d) => d.axis === HOLDING)?.memberLabel).toBe(
      'Issuer 00 | Loan 00'
    )
    expect(new Set(table.rows.map((r) => r.key)).size).toBe(table.rows.length)
  })

  it('leaves names written any other way as they are', () => {
    const report = schedule()
    const table = buildPivot(report, report.informationBlocks[0])
    expect(table.rows.some((r) => r.named)).toBe(false)
  })

  it('sets the issuer as a name, not as a caption', () => {
    const report = named()
    render(
      <StatementTable
        table={buildPivot(report, report.informationBlocks[0])}
        units={report.units}
      />
    )
    expect(screen.getByText('Issuer 00').style.textTransform).toBe('')
    expect(screen.getByText('Software').style.textTransform).toBe('uppercase')
  })
})

describe('how a list states its amounts and dates', () => {
  const rounded = (decimals: string): NormalizedReport => {
    const report = schedule()
    for (const f of report.facts) f.decimals = decimals
    return report
  }

  it('shows amounts rounded to hundred-thousands in millions to one place', () => {
    const report = rounded('-5')
    const table = buildPivot(report, report.informationBlocks[0])
    expect(table.scale).toMatchObject({ factor: 1e6, label: 'millions', fractionDigits: 1 })
    render(<StatementTable table={table} units={report.units} />)
    expect(screen.getAllByText('$1.0').length).toBeGreaterThan(0)
    expect(screen.getByText('$39.6')).toBeTruthy()
  })

  it('shows whole dollars without cents', () => {
    const report = rounded('0')
    const table = buildPivot(report, report.informationBlocks[0])
    expect(table.scale).toMatchObject({ factor: 1, fractionDigits: 0 })
    render(<StatementTable table={table} units={report.units} />)
    expect(screen.getAllByText('$1,000,000').length).toBeGreaterThan(0)
  })

  it('leaves thousands as they were', () => {
    const report = schedule()
    const table = buildPivot(report, report.informationBlocks[0])
    expect(table.scale.factor).toBe(1e3)
    expect(table.scale.fractionDigits).toBeUndefined()
  })

  it('reads a date as a date, on one line', () => {
    const report = schedule()
    render(
      <StatementTable
        table={buildPivot(report, report.informationBlocks[0])}
        units={report.units}
      />
    )
    const cell = screen.getAllByText('Dec 11, 2024')[0]
    expect(cell.style.whiteSpace).toBe('nowrap')
    expect(cell.style.textAlign).toBe('right')
  })
})

describe('which sections open as a list', () => {
  const only = (keep: (f: Fact) => boolean): NormalizedReport => {
    const report = schedule()
    report.facts = report.facts.filter(keep)
    return report
  }
  const index = (f: Fact): number =>
    Number((f.dimensions ?? []).find((d) => d.axis === HOLDING)?.typedValue?.slice(9, 11) ?? -1)
  const arrangement = (report: NormalizedReport): string =>
    defaultPivotConfig(report, report.informationBlocks[0]).columns[0]

  it('takes a dozen items with a few measures each', () => {
    // A table of notes outstanding is this size: no reader wants each note
    // repeated under principal, then carrying value, then rate.
    expect(arrangement(only((f) => index(f) < 12))).toBe('concept')
  })

  it('leaves fewer than ten items as a statement', () => {
    expect(arrangement(only((f) => index(f) < 9))).toBe('period')
  })

  it('leaves a breakdown of one measure as a statement, however long', () => {
    // Members down the rows and periods across is already the list, and keeps
    // the prior date beside the current one.
    const one = only((f) => f.element === FV)
    expect(arrangement(one)).toBe('period')
    expect(buildPivot(one, one.informationBlocks[0]).list).toBeUndefined()
  })
})

describe('a list whose items carry their own dates', () => {
  // Dividends declared: each is reported once, in the period it was declared.
  const DIVIDEND = 'us-gaap:DividendsAxis'
  const DECLARED = 'us-gaap:DividendsPayableDateDeclaredDayMonthAndYear'
  const PER_SHARE = 'us-gaap:DividendsPayableAmountPerShare'

  function dividends(): NormalizedReport {
    const report = schedule()
    report.elements[DIVIDEND] = el(DIVIDEND, { abstract: true })
    report.elements[DECLARED] = el(DECLARED, { label: 'Date Declared' })
    report.elements[PER_SHARE] = el(PER_SHARE, { label: 'Per Share', numericKind: 'perShare' })
    report.presAssociations = [
      { parent: ABS, child: DIVIDEND, order: 0, role: null, structure: 'soi' },
      { parent: ABS, child: DECLARED, order: 1, role: null, structure: 'soi' },
      { parent: ABS, child: PER_SHARE, order: 2, role: null, structure: 'soi' },
    ]
    report.facts = []
    for (let i = 0; i < 12; i++) {
      const month = String(i + 1).padStart(2, '0')
      const id = `m${month}`
      report.periods[id] = instant(id, `2026-${month}-15`)
      const dims: DimensionQualifier[] = [
        {
          axis: DIVIDEND,
          member: `acme:Dividend${month}Member`,
          axisLabel: 'Dividends',
          memberLabel: `Dividend ${month}`,
          explicit: true,
        },
      ]
      const base = { period: id, entity: 'e', factSet: 'fs', decimals: null, dimensions: dims }
      report.facts.push(
        {
          ...base,
          id: `d${i}`,
          element: DECLARED,
          unit: null,
          value: null,
          textValue: `2026-${month}-15`,
        },
        { ...base, id: `p${i}`, element: PER_SHARE, unit: 'u:usd', value: 0.42 }
      )
    }
    return report
  }

  it('shows every item with its own period, and offers no date to pick', () => {
    const report = dividends()
    const table = buildPivot(report, report.informationBlocks[0])
    expect(table.list).toMatchObject({ active: true, periods: [], period: null })
    const items = table.rows.filter((r) => !r.header && !r.isSubtotal)
    expect(items).toHaveLength(12)
    expect(items[0].cells.map((c) => c.value ?? c.textValue)).toEqual(['2026-01-15', 0.42])
    expect(items[11].cells.map((c) => c.value ?? c.textValue)).toEqual(['2026-12-15', 0.42])
  })
})

describe('a figure reported in two units', () => {
  const report = schedule()
  const ib = report.informationBlocks[0]
  const isForeign = (r: { members: DimensionQualifier[] }): boolean =>
    r.members.some((m) => m.typedValue === holding(FOREIGN).typedValue)

  it('keeps both in a list cell, the most-used unit as its value', () => {
    const table = buildPivot(report, ib)
    const row = table.rows.find(isForeign)
    const cell = row?.cells[3]
    expect(cell?.value).toBe(990_000)
    expect(cell?.fact?.unit).toBe('u:usd')
    expect(cell?.alternates?.map((f) => [f.unit, f.value])).toEqual([['u:gbp', 745_000]])
    // A figure in one unit carries no alternates.
    expect(row?.cells[2].alternates).toBeUndefined()
  })

  it('keeps both in a statement cell too', () => {
    const table = buildPivot(report, ib, pivotDimensionsOn(defaultPivotConfig(report, ib), 'rows'))
    const row = table.rows.find((r) => r.element.id === FV && isForeign(r))
    const now = table.columns.findIndex((c) => c.period?.end === '2026-09-30')
    expect(row?.cells[now].value).toBe(990_000)
    expect(row?.cells[now].alternates?.map((f) => [f.unit, f.value])).toEqual([['u:gbp', 745_000]])
  })

  it('prints the second unit under the first', () => {
    const table = buildPivot(report, ib)
    render(<StatementTable table={table} units={report.units} />)
    // In thousands, as the table's caption says, each in its own currency.
    expect(screen.getByText('£745')).toBeTruthy()
  })
})

describe('the list in the report view', () => {
  it('opens a schedule as a list and switches arrangement and date', () => {
    const { container } = render(<ReportView report={schedule()} inspect={false} />)
    const bodyRows = (): number => container.querySelectorAll('tbody tr').length
    const pressed = (): string | null | undefined =>
      container.querySelector('button[aria-pressed="true"]')?.textContent

    expect(pressed()).toBe('As list')
    const asList = bodyRows()
    // 40 holdings, two group headings, two group totals, the grand total.
    expect(asList).toBe(HOLDINGS + 5)

    fireEvent.click(screen.getByText('As rows'))
    expect(pressed()).toBe('As rows')
    expect(bodyRows()).toBeGreaterThan(asList)

    fireEvent.click(screen.getByText('As list'))
    expect(bodyRows()).toBe(asList)

    const picker = screen.getByLabelText('As of') as HTMLSelectElement
    expect(picker.value).toBe('2026-09-30')
    fireEvent.change(picker, { target: { value: '2025-12-31' } })
    expect((screen.getByLabelText('As of') as HTMLSelectElement).value).toBe('2025-12-31')
    expect(screen.getAllByText('$2,000').length).toBe(HOLDINGS)
  })

  it('reports the choices to a host that renders the table itself', () => {
    const report = schedule()
    const table = buildPivot(report, report.informationBlocks[0])
    const onListChange = vi.fn()
    const onPlacement = vi.fn()
    render(
      <StatementTable
        table={table}
        units={report.units}
        dimensionPlacement="rows"
        onDimensionPlacementChange={onPlacement}
        onListChange={onListChange}
      />
    )
    fireEvent.click(screen.getByText('As columns'))
    expect(onListChange).toHaveBeenCalledWith(false)
    expect(onPlacement).toHaveBeenCalledWith('columns')
  })
})
