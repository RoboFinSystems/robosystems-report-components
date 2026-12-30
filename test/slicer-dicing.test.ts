import { describe, expect, it } from 'vitest'
import { pivotToCsv } from '../src/csv'
import type { Fact, NormalizedReport } from '../src/model'
import { buildPivot, buildPivots, defaultPivotConfig, pivotDimensionsOn } from '../src/pivot'

// The NVIDIA "Reportable Segments (Details)" shape: every segment fact carries
// TWO axes — the segment axis (a real breakdown) and Consolidation Items, here
// with a single member (`Operating Segments`). Where the section also reports a
// figure without that member (90 beside 95), holding the axis fixed would hide
// one of the two: the reported total keeps its cell and the member has a row
// under it. A slicer names its member over the whole table, so the axis is one
// only where every figure carries it, and those facts must still bind to cells.
const ABS = 'us-gaap:SegmentReportingAbstract'
const REV = 'us-gaap:Revenues'
const OI = 'us-gaap:OperatingIncomeLoss'
const CI_AXIS = 'srt:ConsolidationItemsAxis'
const SBS_AXIS = 'us-gaap:StatementBusinessSegmentsAxis'
const OS = 'us-gaap:OperatingSegmentsMember'
const ELIM = 'us-gaap:IntersegmentEliminationMember'
const CN = 'co:ComputeMember'
const GR = 'co:GraphicsMember'

const ciOS = {
  axis: CI_AXIS,
  member: OS,
  axisLabel: 'Consolidation Items',
  memberLabel: 'Operating Segments',
  explicit: true,
}
const seg = (member: string, memberLabel: string) => ({
  axis: SBS_AXIS,
  member,
  axisLabel: 'Segments',
  memberLabel,
  explicit: true,
})

const fact = (
  id: string,
  element: string,
  value: number,
  dimensions?: Fact['dimensions']
): Fact => ({
  id,
  element,
  period: 'p',
  unit: 'u',
  entity: 'e',
  factSet: 'fs',
  value,
  decimals: '-6',
  ...(dimensions ? { dimensions } : {}),
})

const concept = (id: string, label: string) => ({
  id,
  qname: id,
  label,
  balance: 'credit' as const,
  periodType: 'duration' as const,
  abstract: false,
  monetary: true,
  numericKind: 'monetary' as const,
})

const structural = (id: string, label: string) => ({
  id,
  qname: id,
  label,
  balance: null,
  periodType: null,
  abstract: true,
  monetary: false,
})

/** The report with every figure at `Operating Segments` alone: no total beside it. */
function dicedReport(): NormalizedReport {
  const model = report()
  model.facts = model.facts.filter((f) => f.dimensions)
  return model
}

function report(extraFacts: Fact[] = []): NormalizedReport {
  return {
    reportId: 'r',
    reportIri: null,
    entity: { id: 'e', name: 'Co', legalName: null, country: null },
    informationBlocks: [
      { id: 's', blockType: '', factSet: 'fs', label: 'Segments', structureId: 's' },
    ],
    structures: [{ id: 's', blockType: '', roleUri: null, structureName: 'Segments', order: 0 }],
    facts: [
      fact('rev-consolidated', REV, 100),
      fact('rev-os', REV, 100, [ciOS]),
      fact('rev-cn', REV, 60, [ciOS, seg(CN, 'Compute')]),
      fact('rev-gr', REV, 40, [ciOS, seg(GR, 'Graphics')]),
      fact('oi-consolidated', OI, 90),
      fact('oi-os', OI, 95, [ciOS]),
      fact('oi-cn', OI, 70, [ciOS, seg(CN, 'Compute')]),
      fact('oi-gr', OI, 25, [ciOS, seg(GR, 'Graphics')]),
      ...extraFacts,
    ],
    elements: {
      [ABS]: structural(ABS, 'Segment Reporting'),
      [REV]: concept(REV, 'Revenues'),
      [OI]: concept(OI, 'Operating Income'),
      [CI_AXIS]: structural(CI_AXIS, 'Consolidation Items'),
      [SBS_AXIS]: structural(SBS_AXIS, 'Segments'),
      [OS]: structural(OS, 'Operating Segments'),
      [CN]: structural(CN, 'Compute'),
      [GR]: structural(GR, 'Graphics'),
    },
    periods: {
      p: {
        id: 'p',
        type: 'duration',
        instant: null,
        startDate: '2025-01-01',
        endDate: '2025-12-31',
        end: '2025-12-31',
      },
    },
    units: { u: { id: 'u', measure: 'iso4217:USD', label: 'USD', symbol: '$' } },
    calcAssociations: [],
    presAssociations: [
      { parent: ABS, child: REV, order: 1, role: null, structure: 's' },
      { parent: ABS, child: OI, order: 2, role: null, structure: 's' },
      { parent: ABS, child: CI_AXIS, order: 3, role: null, structure: 's' },
      { parent: CI_AXIS, child: OS, order: 1, role: null, structure: 's' },
      { parent: ABS, child: SBS_AXIS, order: 4, role: null, structure: 's' },
      { parent: SBS_AXIS, child: CN, order: 1, role: null, structure: 's' },
      { parent: SBS_AXIS, child: GR, order: 2, role: null, structure: 's' },
    ],
  }
}

describe('a one-member axis beside a reported total', () => {
  it('goes to rows, inside the breakdown axis', () => {
    const model = report()
    const cfg = defaultPivotConfig(model, model.informationBlocks[0])
    expect(cfg.rows).toEqual(['concept', `dim:${SBS_AXIS}`, `dim:${CI_AXIS}`])
    expect(cfg.slicers).toEqual(['entity'])
  })

  it('shows the total in its own cell and the member on a row under it', () => {
    const table = buildPivots(report())[0]
    const lines = table.rows
      .filter((r) => r.element.id === OI)
      .map((r) => [r.members.map((m) => m.memberLabel).join(' / '), r.cells[0]?.value])
    expect(lines).toEqual([
      ['Compute / Operating Segments', 70],
      ['Graphics / Operating Segments', 25],
      ['', 90],
      ['Operating Segments', 95],
    ])
  })

  it('names the member on its row, not in a chip over the whole table', () => {
    const table = buildPivots(report())[0]
    expect(table.slicers.map((s) => s.aspect)).toEqual(['entity'])
  })

  it('shows both in the member matrix', () => {
    const model = report()
    const ib = model.informationBlocks[0]
    const cfg = pivotDimensionsOn(defaultPivotConfig(model, ib), 'columns')
    const table = buildPivot(model, ib, cfg)
    const headers = table.columns.map((c) => c.members.map((m) => m.memberLabel).join(' / '))
    expect(headers).toEqual([
      'Compute / Operating Segments',
      'Graphics / Operating Segments',
      '',
      'Operating Segments',
    ])
    const oi = table.rows.find((r) => r.element.id === OI)
    expect(oi?.cells.map((c) => c.value)).toEqual([70, 25, 90, 95])
  })

  it('writes both to CSV', () => {
    const lines = pivotToCsv(buildPivots(report())[0]).split('\n')
    expect(lines.slice(-2).map((l) => l.trim())).toEqual([
      `Operating Income,${OI},90`,
      `Operating Segments,${OI},95`,
    ])
  })
})

describe('a one-member axis that only some figures carry', () => {
  // No figure is reported both ways here, so nothing would be hidden; the member's
  // name would still stand over totals that are not the member's.
  const mixed = (): NormalizedReport => {
    const model = report()
    model.facts = [fact('rev', REV, 100), fact('oi-os', OI, 95, [ciOS])]
    return model
  }

  it('names no member over the reported total of another concept', () => {
    const table = buildPivots(mixed())[0]
    expect(table.slicers.map((s) => s.aspect)).toEqual(['entity'])
    const lines = table.rows
      .filter((r) => r.cells.some((c) => c.value !== null))
      .map((r) => [r.element.id, r.members.map((m) => m.memberLabel).join(), r.cells[0]?.value])
    expect(lines).toEqual([
      [REV, '', 100],
      [OI, 'Operating Segments', 95],
    ])
  })

  it('never puts the total of one year and the member of another on one row', () => {
    const model = report()
    model.periods.prior = {
      ...model.periods.p,
      id: 'prior',
      startDate: '2024-01-01',
      endDate: '2024-12-31',
      end: '2024-12-31',
    }
    model.facts = [{ ...fact('oi-prior', OI, 80), period: 'prior' }, fact('oi-os', OI, 95, [ciOS])]
    const table = buildPivots(model)[0]
    const lines = table.rows
      .filter((r) => r.element.id === OI)
      .map((r) => [r.members.length, r.cells.map((c) => c.value)])
    expect(lines).toEqual([
      [0, [80, null]],
      [1, [null, 95]],
    ])
  })
})

describe('a one-member axis that every figure carries', () => {
  it('stays a slicer, labelled with its member, and its facts bind to cells', () => {
    const model = dicedReport()
    const cfg = defaultPivotConfig(model, model.informationBlocks[0])
    expect(cfg.rows).toEqual(['concept', `dim:${SBS_AXIS}`])
    expect(cfg.slicers).toContain(`dim:${CI_AXIS}`)

    const table = buildPivots(model)[0]
    const chip = table.slicers.find((s) => s.aspect === `dim:${CI_AXIS}`)
    expect(chip?.valueLabel).toBe('Operating Segments')
    expect(
      table.rows
        .filter((r) => r.element.id === OI)
        .map((r) => [r.members[0]?.memberLabel ?? 'total', r.cells[0]?.value])
    ).toEqual([
      ['Compute', 70],
      ['Graphics', 25],
      ['total', 95],
    ])
  })

  it('drops facts at a different coordinate of the slicer axis', () => {
    const model = report([
      fact('oi-elim', OI, -5, [
        {
          axis: CI_AXIS,
          member: ELIM,
          axisLabel: 'Consolidation Items',
          memberLabel: 'Eliminations',
          explicit: true,
        },
      ]),
    ])
    const ib = model.informationBlocks[0]
    // Force the axis to stay a slicer (two members would promote it otherwise).
    const table = buildPivot(model, ib, {
      rows: ['concept'],
      columns: ['period'],
      slicers: ['entity', `dim:${CI_AXIS}`],
      scale: 'auto',
      showAbstracts: true,
      dropSparsePeriods: true,
    })
    const values = table.rows.flatMap((r) => r.cells.map((c) => c.value))
    expect(values).not.toContain(-5)
    const oi = table.rows.find((r) => r.element.id === OI)
    expect(oi?.cells[0]?.value).toBe(95)
  })
})
