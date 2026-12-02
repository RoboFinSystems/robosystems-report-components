import { describe, expect, it } from 'vitest'
import type { DimensionQualifier, ElementInfo, Fact, NormalizedReport } from '../src/model'
import { buildPivot, buildPivots, defaultPivotConfig, reportSections } from '../src/pivot'

// A BDC-shaped holdings table: one fair-value fact per investment, each carrying a
// member on six axes. The cartesian product of the axes' members runs to tens of
// millions of combos; the facts occupy 500. Rows and columns come only from the
// combos the facts occupy, so the table builds in milliseconds (a real BDC 10-K's
// Schedule of Investments and a joint-venture holdings note ran a 4 GB heap out
// before).

const FV = 'us-gaap:InvestmentOwnedAtFairValue'
const ABS = 'us-gaap:ScheduleOfInvestmentsAbstract'
const AXES: Array<[string, number]> = [
  ['us-gaap:InvestmentIdentifierAxis', 500],
  ['us-gaap:EquitySecuritiesByIndustryAxis', 20],
  ['us-gaap:InvestmentTypeAxis', 10],
  ['srt:ScheduleOfEquityMethodInvestmentEquityMethodInvesteeNameAxis', 10],
  ['us-gaap:CashAndCashEquivalentsAxis', 5],
  ['us-gaap:RelatedPartyTransactionsByRelatedPartyAxis', 3],
]
const HOLDINGS = 500
const PRIMES = [1, 7, 11, 13, 17, 19]

function el(id: string, opts: Partial<ElementInfo> = {}): ElementInfo {
  return {
    id,
    qname: id,
    label: id.split(':').pop() ?? id,
    balance: null,
    periodType: opts.periodType ?? null,
    abstract: opts.abstract ?? false,
    monetary: opts.monetary ?? false,
    numericKind: opts.numericKind,
  }
}

function qualifier(axis: string, i: number): DimensionQualifier {
  const n = String(i).padStart(3, '0')
  return {
    axis,
    member: `${axis}#m${n}`,
    axisLabel: axis,
    memberLabel: `${axis.split(':').pop()} ${n}`,
    explicit: true,
  }
}

function holdingsReport(): NormalizedReport {
  // The presentation declares each axis and its members, as a filer's does; a
  // table only carries the axes and members its presentation declares.
  const elements: Record<string, ElementInfo> = {
    [ABS]: el(ABS, { abstract: true }),
    [FV]: el(FV, { monetary: true, periodType: 'instant', numericKind: 'monetary' }),
  }
  const presAssociations: NormalizedReport['presAssociations'] = [
    { parent: ABS, child: FV, order: 0, role: null, structure: 'soi' },
  ]
  AXES.forEach(([axis, members], a) => {
    elements[axis] = el(axis, { abstract: true })
    presAssociations.push({ parent: ABS, child: axis, order: a + 1, role: null, structure: 'soi' })
    for (let i = 0; i < members; i++) {
      const member = qualifier(axis, i).member!
      elements[member] = el(member, { abstract: true })
      presAssociations.push({ parent: axis, child: member, order: i, role: null, structure: 'soi' })
    }
  })
  const facts: Fact[] = []
  for (let h = 0; h < HOLDINGS; h++) {
    facts.push({
      id: `f${h}`,
      element: FV,
      period: 'p',
      unit: 'u:usd',
      entity: 'e',
      factSet: 'fs',
      value: (h + 1) * 1000,
      decimals: '-3',
      // Multipliers coprime with each axis's size, so every member occurs.
      dimensions: AXES.map(([axis, members], a) => qualifier(axis, (h * PRIMES[a]) % members)),
    })
  }
  facts.push({
    id: 'total',
    element: FV,
    period: 'p',
    unit: 'u:usd',
    entity: 'e',
    factSet: 'fs',
    value: 125_250_000,
    decimals: '-3',
  })
  return {
    reportId: 'r',
    reportIri: null,
    entity: { id: 'e', name: 'A BDC', legalName: null, country: null },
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
      p: {
        id: 'p',
        type: 'instant',
        instant: '2026-09-30',
        startDate: null,
        endDate: null,
        end: '2026-09-30',
      },
    },
    units: { 'u:usd': { id: 'u:usd', measure: 'iso4217:USD', label: 'USD', symbol: '$' } },
    calcAssociations: [],
    presAssociations,
  }
}

describe('a holdings table on six axes', () => {
  const report = holdingsReport()
  const ib = report.informationBlocks[0]

  it('builds one row per holding plus the total, every value in place', () => {
    const p = buildPivot(report, ib, {
      ...defaultPivotConfig(report, ib),
      rows: ['concept', ...AXES.map(([axis]) => `dim:${axis}` as const)],
      columns: ['period'],
    })
    const valued = p.rows.filter((r) => r.cells.some((c) => c.value !== null))
    expect(valued).toHaveLength(HOLDINGS + 1)
    expect(valued.map((r) => r.cells[0].value).sort((a, b) => a! - b!)).toEqual(
      [...Array.from({ length: HOLDINGS }, (_, h) => (h + 1) * 1000), 125_250_000].sort(
        (a, b) => a - b
      )
    )
    // The members list in the cartesian product's order, the domain total last.
    expect(valued[valued.length - 1].cells[0].value).toBe(125_250_000)
    const first = valued.slice(0, HOLDINGS).map((r) => r.members[0].memberLabel)
    expect(first).toEqual([...first].sort())
  }, 5_000)

  it('lists its sections without projecting them, with the titles buildPivot gives', () => {
    expect(reportSections(report)).toEqual(
      buildPivots(report).map((p) => ({
        id: p.ib.id,
        title: p.title,
        definition: p.definition,
        kind: p.kind,
      }))
    )
  }, 5_000)
})
