/**
 * The fact pivot engine — a `NormalizedReport` section → a `PivotTable`.
 *
 * A section is an XBRL hypercube; rendering it is pivoting its fact table. Every
 * fact is a point in aspect space (concept · period · entity · unit · dimensions);
 * a `PivotConfig` assigns each aspect a role — row, column, or slicer — and the
 * cells fall out. The default arrangement (concept hierarchy + multi-member
 * dimensions on rows, period on columns, entity and single-member dimensions as
 * slicers) is derived per section, but nothing is hardcoded: a caller can move
 * any aspect to any role (the Pesseract "override the default view" model) —
 * `pivotDimensionsOn` flips dimensions between rows and columns for the toggle.
 *
 * This supersedes the collision-prone `(element, period.end)` cell keying of the
 * legacy `buildStatement`. A cell is the one fact whose *full* aspect signature —
 * element, period, and dimensional coordinate — matches its row and column, so
 * segment/component breakdowns and consolidated totals occupy distinct cells
 * instead of silently overwriting one another. Because every cell owns its fact,
 * the fact's own period/unit metadata is exact (no borrowing from a merged
 * column), which is what fixes the wrong-metadata symptom too.
 */
import { BLOCK_ORDER, BLOCK_TITLES, humanize, qname, stripRoleSuffix } from './constants'
import { formatDate, numericKindOf } from './format'
import type {
  AspectKey,
  DimensionQualifier,
  ElementInfo,
  Fact,
  InformationBlock,
  NormalizedReport,
  PeriodInfo,
  PivotColumn,
  PivotColumnHeader,
  PivotConfig,
  PivotList,
  PivotRow,
  PivotSlicer,
  PivotTable,
  ResolvedScale,
  Scale,
  StructureInfo,
} from './model'
import { morePrecise, precisionOf } from './precision'
import { calcSubtotals } from './project'
import type { SectionKind } from './sections'

// ── Aspect / signature helpers ──────────────────────────────────────────────

/** The domain-total coordinate for an axis (a fact with no member on it). */
const DOMAIN = '∅' // ∅

/** The `dim:<axis>` aspect key for an axis IRI/qname. */
function dimKey(axis: string): AspectKey {
  return `dim:${axis}`
}

/** The axis IRI behind a `dim:<axis>` key, or null for a builtin aspect. */
function axisOf(key: AspectKey): string | null {
  return key.startsWith('dim:') ? key.slice(4) : null
}

/** The dimension axes named by a role's aspect list, in order. */
function dimAxes(keys: AspectKey[]): string[] {
  return keys.map(axisOf).filter((a): a is string => a !== null)
}

/** A fact's members keyed by axis (empty when consolidated). */
function memberByAxis(fact: Fact): Map<string, DimensionQualifier> {
  const m = new Map<string, DimensionQualifier>()
  for (const d of fact.dimensions ?? []) m.set(d.axis, d)
  return m
}

/** The signature key one qualifier contributes: member, typed value, or domain. */
function memberKey(d: DimensionQualifier | null | undefined): string {
  return d?.member ?? d?.typedValue ?? DOMAIN
}

/**
 * The ISO date one day before `date`. XBRL dates a beginning-of-period instant
 * as the prior period's end (FY2026 runs 2025-01-27 → 2026-01-25; its opening
 * balance is the instant 2025-01-26), so a `periodStart*` row binds the instant
 * at the duration's start date minus one day (with the exact start date as a
 * fallback for non-SEC conventions).
 */
function isoDayBefore(date: string): string {
  const t = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(t.getTime())) return date
  t.setUTCDate(t.getUTCDate() - 1)
  return t.toISOString().slice(0, 10)
}

/**
 * A fact's coordinate along a chosen set of axes, as a stable signature. A fact
 * with no member on an axis contributes the domain-total marker, so the
 * consolidated total gets its own coordinate distinct from every member.
 */
function coordinate(byAxis: Map<string, DimensionQualifier>, axes: string[]): string {
  return axes.map((a) => `${a}=${memberKey(byAxis.get(a))}`).join('|')
}

/** Facts belonging to one section (its Information Block's factset). */
function sectionFacts(model: NormalizedReport, ib: InformationBlock): Fact[] {
  const target = ib.factSet
  if (target === null) return []
  // Membership, not equality: a fact may belong to several factSets (a summary
  // concept presented in multiple structures), so include it when THIS section is
  // among them. Fall back to the single `factSet` for adapters that set only one.
  return model.facts.filter((f) =>
    (f.factSets ?? (f.factSet !== null ? [f.factSet] : [])).includes(target)
  )
}

/** The local part of a qname (`us-gaap:Assets` → `Assets`). */
function localName(qname: string): string {
  return qname.includes(':') ? (qname.split(':').pop() as string) : qname
}

/**
 * Local names of every element in a structure's presentation network. A section
 * only *owns* the dimension axes declared here (its hypercube's axes appear as
 * presentation nodes); facts carrying any other axis are a different table's
 * breakdown — e.g. segment revenue tagged to the income-statement role — and must
 * not be pivoted into this statement. Matched by local name so a company-specific
 * axis (`nvda:FooAxis`) lines up regardless of prefix.
 */
function presentationNodeLocals(model: NormalizedReport, structureId: string): Set<string> {
  const out = new Set<string>()
  for (const a of model.presAssociations) {
    if (a.structure !== structureId) continue
    out.add(localName(a.parent))
    out.add(localName(a.child))
  }
  return out
}

interface PresentationScope {
  /** Local names of every presentation node (axes, members, line items). */
  declared: Set<string>
  /** Whether the presentation lists explicit members (a closed member set). */
  listsMembers: boolean
}

/**
 * The section's dimensional scope. Many "Details" disclosures share one hypercube
 * factset (every debt instrument, every segment), and are distinguished only by
 * which *members* each network's presentation declares — so "DEBT, DuQuoin State
 * Bank" and "DEBT, CREM Loan" pull from the same facts but must show different
 * rows. When the presentation lists members, a fact whose member on any axis is
 * not declared belongs to a sibling disclosure and is out of scope.
 */
function presentationScope(model: NormalizedReport, structureId: string): PresentationScope {
  const declared = presentationNodeLocals(model, structureId)
  let listsMembers = false
  for (const l of declared) {
    if (l.endsWith('Member')) {
      listsMembers = true
      break
    }
  }
  return { declared, listsMembers }
}

/** Whether a dimension is in a section's declared scope (axis + member). */
function dimensionInScope(scope: PresentationScope, d: DimensionQualifier): boolean {
  if (!scope.declared.has(localName(d.axis))) return false
  return !scope.listsMembers || d.member === null || scope.declared.has(localName(d.member))
}

// ── Presentation tree ───────────────────────────────────────────────────────

/**
 * One presentation arc as the row walk consumes it: the child plus the arc's
 * preferred-label choice. `binding` is the roll-forward semantic — a
 * `periodStart*` / `periodEnd*` role means this arc's row binds the instant
 * fact at the START (respectively end) of each duration column, so the same
 * concept legitimately appears twice (beginning and ending balance).
 */
interface PresArcRef {
  child: string
  label: string | null
  binding: 'start' | 'end' | null
  negated: boolean
}

interface PresentationTree {
  /** Ordered child arcs per parent (by arc order). */
  childrenOf: Map<string, PresArcRef[]>
  /** Presentation roots (a `from` that is never a `to`), in filing sequence. */
  roots: string[]
  /** Pre-order position of each element — the member/row ordering key. */
  indexOf: Map<string, number>
}

function arcRef(a: {
  child: string
  preferredLabel?: string | null
  preferredLabelRole?: string | null
}): PresArcRef {
  const role = a.preferredLabelRole ?? ''
  return {
    child: a.child,
    label: a.preferredLabel ?? null,
    binding: /periodStart/i.test(role) ? 'start' : /periodEnd/i.test(role) ? 'end' : null,
    negated: /negated/i.test(role),
  }
}

/**
 * Index one structure's presentation arcs: ordered child arcs per parent, the
 * roots, and each element's pre-order position (used to order dimension members).
 * The row walk itself (in `buildPivot`) is a hybrid — abstract headers emit
 * before their children, concrete concepts after — so a subtotal renders after
 * its components whether the taxonomy models it as an abstract's last child
 * (us-gaap) or as the presentation parent of its components (rs-gaap).
 */
function presentationTree(model: NormalizedReport, structureId: string): PresentationTree {
  const children = new Map<string, Array<[number, PresArcRef]>>()
  const froms = new Set<string>()
  const tos = new Set<string>()
  for (const assoc of model.presAssociations) {
    if (assoc.structure !== structureId) continue
    const kids = children.get(assoc.parent) ?? []
    kids.push([assoc.order, arcRef(assoc)])
    children.set(assoc.parent, kids)
    froms.add(assoc.parent)
    tos.add(assoc.child)
  }
  const childrenOf = new Map<string, PresArcRef[]>()
  for (const [parent, kids] of children) {
    childrenOf.set(
      parent,
      kids.sort((a, b) => a[0] - b[0]).map(([, arc]) => arc)
    )
  }
  const rootKey = (root: string): number => {
    const kids = children.get(root)
    return kids && kids.length ? kids[0][0] : 0
  }
  const roots = [...froms].filter((f) => !tos.has(f)).sort((a, b) => rootKey(a) - rootKey(b))

  // Keyed by *local name* so member ordering matches a dimension qualifier's
  // member regardless of prefix (a company member `mrmd:RetailMember` reaches the
  // renderer as the bare local `RetailMember`).
  const indexOf = new Map<string, number>()
  const seen = new Set<string>()
  const pre = (node: string): void => {
    if (seen.has(node)) return
    seen.add(node)
    const ln = localName(node)
    if (!indexOf.has(ln)) indexOf.set(ln, indexOf.size)
    for (const arc of childrenOf.get(node) ?? []) pre(arc.child)
  }
  for (const root of roots) pre(root)
  return { childrenOf, roots, indexOf }
}

/** The structure supplying a block's networks (by id, else by block type). */
/** A section's display title: its structure's name, else the block's label or type. */
function sectionTitle(ib: InformationBlock, structure: StructureInfo | null): string {
  return ib.structureId
    ? (structure?.structureName ?? ib.label ?? BLOCK_TITLES[ib.blockType] ?? ib.blockType)
    : (BLOCK_TITLES[ib.blockType] ?? ib.label ?? ib.blockType)
}

function structureForBlock(model: NormalizedReport, ib: InformationBlock): StructureInfo | null {
  if (ib.structureId) {
    const byId = model.structures.find((s) => s.id === ib.structureId)
    if (byId) return byId
  }
  return model.structures.find((s) => s.blockType === ib.blockType) ?? null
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

const elementOf = (model: NormalizedReport, id: string): ElementInfo =>
  model.elements[id] ?? fallbackElement(id)

/**
 * Pure XBRL hypercube plumbing: a `[Table]` (the hypercube itself) and its
 * `[Line Items]` container. These abstracts exist only to hang dimensional facts
 * off of — they carry no data, and once their role tag is stripped for display
 * they collapse to a bare, duplicated "Statement" heading. So they are never a
 * meaningful row: skip the header and promote their children in their place.
 * Keyed off the concept's local name (identical across the store and SEC routes,
 * which key elements by IRI vs qname respectively) so both render the same.
 */
const SCAFFOLD_LOCAL_RE = /(?:Table|LineItems)$/
function isStructuralScaffold(el: ElementInfo): boolean {
  return el.abstract && SCAFFOLD_LOCAL_RE.test(localName(el.qname))
}

/** Words a title can go without. */
const TITLE_FILLER = new Set(['a', 'and', 'consolidated', 'in', 'of', 'the'])

/** What a title says, whatever its order: its words, less filler and plurals. */
function titleWords(text: string): Set<string> {
  const words = stripRoleSuffix(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
  return new Set((words ?? []).filter((w) => !TITLE_FILLER.has(w)).map((w) => w.replace(/s$/, '')))
}

/**
 * A heading row that says only what the section header above it already says:
 * "Statement of Cash Flows" under "Cash Flow Statement". Compared on every
 * word, so a genuine sub-heading ("Supplemental Cash Flow Information") is
 * never swallowed.
 */
function restatesTitle(label: string, title: string): boolean {
  const said = titleWords(label)
  const named = titleWords(title)
  return said.size > 0 && said.size === named.size && [...said].every((word) => named.has(word))
}

// ── Default configuration ───────────────────────────────────────────────────

/**
 * Derive the default pivot for a section from the aspects its facts actually
 * carry: concept on rows, period on columns, entity a slicer, and each dimension
 * axis on rows when it has more than one member (a real breakdown) or a slicer
 * when it has just one (diced to a single member, e.g. `Consolidated [Domain]`).
 *
 * A slicer names its member over the whole table, so a one-member axis is one only
 * where every figure carries it. Where the section also reports figures without the
 * member, the axis goes to rows: a reported total is never hidden by the member nor
 * shown under its name, and the member has a row of its own.
 */
export function defaultPivotConfig(model: NormalizedReport, ib: InformationBlock): PivotConfig {
  const facts = sectionFacts(model, ib)
  const structure = structureForBlock(model, ib)
  // Only the axes *and members* this section's presentation/hypercube declares
  // belong in its view — so an axis that's a single declared member becomes a
  // slicer, not a spurious multi-member breakdown from a sibling disclosure.
  const scope = structure
    ? presentationScope(model, structure.id)
    : { declared: new Set<string>(), listsMembers: false }
  const membersByAxis = new Map<string, Set<string>>()
  let hasEntity = false
  for (const f of facts) {
    if (f.entity) hasEntity = true
    for (const d of f.dimensions ?? []) {
      if (!dimensionInScope(scope, d)) continue
      const set = membersByAxis.get(d.axis) ?? new Set<string>()
      set.add(d.member ?? d.typedValue ?? DOMAIN)
      membersByAxis.set(d.axis, set)
    }
  }
  const axes = [...membersByAxis.keys()].sort()
  const memberAxes = axes.filter((a) => (membersByAxis.get(a)?.size ?? 0) > 1)
  const loneAxes = axes.filter((a) => (membersByAxis.get(a)?.size ?? 0) <= 1)
  const listAxis = listAxisOf(facts, scope)
  const figures = facts.filter(
    (f) =>
      (f.value !== null || !!f.textValue) &&
      (f.dimensions ?? []).every((d) => dimensionInScope(scope, d))
  )
  const carriedByAll = (axis: string): boolean =>
    figures.every((f) => (f.dimensions ?? []).some((d) => d.axis === axis))
  const slicerAxes = loneAxes.filter(carriedByAll)
  // Innermost, so a member's row sits with the figure it is a part of.
  const heldAxes = loneAxes.filter((a) => !slicerAxes.includes(a))

  // Dimensions default to *rows* (nested under the concept): financial statements
  // are tall, not wide, so member breakdowns stack more legibly than they spread
  // across columns. `pivotDimensionsOn` flips them to columns for the matrix view.
  const statement: PivotConfig = {
    rows: ['concept', ...[...memberAxes, ...heldAxes].map(dimKey)],
    columns: ['period'],
    slicers: [...(hasEntity ? (['entity'] as AspectKey[]) : []), ...slicerAxes.map(dimKey)],
    scale: 'auto',
    showAbstracts: true,
    dropSparsePeriods: true,
  }
  // A schedule — one member per holding, a handful of concepts reported of each — is a
  // list, not a statement: nested under concepts it repeats every holding once
  // per concept, and across columns it runs to thousands of them.
  if (!listAxis) return statement
  // The other axes group the list, the one with fewest members outermost.
  const arity = (a: string): number => membersByAxis.get(a)?.size ?? 0
  const groups = memberAxes.filter((a) => a !== listAxis).sort((a, b) => arity(a) - arity(b))
  return pivotAsList(
    { ...statement, rows: ['concept', ...[...groups, ...heldAxes].map(dimKey)] },
    listAxis
  )
}

/** Fewest members an axis must carry before its section reads as a list. */
const LIST_MIN_MEMBERS = 10

/**
 * The axis that makes a section a list, or null when it is an ordinary table:
 * the axis with the most members, when it has at least `LIST_MIN_MEMBERS` of
 * them, at least two concepts are reported against it, and it has at least
 * twice as many members as concepts. A Schedule of Investments (a member per
 * holding, nine concepts), a table of notes outstanding (twenty notes; their
 * principal, carrying value and rate) and a table of dividends declared
 * qualify. A segment note (six segments, forty line items) and a statement of
 * equity (eight components, twenty line items) do not. Nor does a breakdown of
 * one concept, however many members it has: with its members down the rows and
 * its periods across, the statement arrangement is already that list, and it
 * keeps the comparative a list's single date would drop.
 */
function listAxisOf(facts: Fact[], scope: PresentationScope): string | null {
  const members = new Map<string, Set<string>>()
  const concepts = new Map<string, Set<string>>()
  for (const f of facts) {
    for (const d of f.dimensions ?? []) {
      if (!dimensionInScope(scope, d)) continue
      let m = members.get(d.axis)
      if (!m) members.set(d.axis, (m = new Set()))
      m.add(d.member ?? d.typedValue ?? DOMAIN)
      let c = concepts.get(d.axis)
      if (!c) concepts.set(d.axis, (c = new Set()))
      c.add(f.element)
    }
  }
  let best: string | null = null
  for (const [axis, set] of members) {
    if (best === null || set.size > (members.get(best)?.size ?? 0)) best = axis
  }
  if (best === null) return null
  const count = members.get(best)?.size ?? 0
  const reported = concepts.get(best)?.size ?? 0
  return count >= LIST_MIN_MEMBERS && reported >= 2 && count >= 2 * reported ? best : null
}

/** True when `config` is the list arrangement: concepts across, one date. */
function isList(config: PivotConfig): boolean {
  return config.columns.includes('concept')
}

/**
 * Arrange a section as a list on `axis`: one row per member of it (grouped by
 * the section's other axes), a column per concept, and the period a slicer —
 * one date at a time, chosen by `config.period`. The inverse of
 * `pivotDimensionsOn`, which puts concepts back on rows and periods on columns.
 */
export function pivotAsList(config: PivotConfig, axis: string): PivotConfig {
  const isDim = (k: AspectKey): boolean => k.startsWith('dim:')
  const groups = [...config.rows, ...config.columns].filter((k) => isDim(k) && axisOf(k) !== axis)
  return {
    ...config,
    rows: [...groups, dimKey(axis)],
    columns: ['concept'],
    slicers: [...config.slicers.filter((k) => k !== 'period'), 'period'],
  }
}

/**
 * Move every dimension axis to one side of the pivot — the toggle behind a
 * "dimensions as rows / columns" control. Concept stays on rows and period on
 * columns; only `dim:*` aspects move. Rows (nested breakdowns) is the default;
 * columns gives the side-by-side matrix (equity components across the top).
 */
export function pivotDimensionsOn(config: PivotConfig, placement: 'rows' | 'columns'): PivotConfig {
  const isDim = (k: AspectKey): boolean => k.startsWith('dim:')
  const dims = [...config.rows, ...config.columns].filter(isDim)
  // A list arrangement holds concept on columns and period as a slicer; either
  // placement here is the statement arrangement, so both go back.
  const rows: AspectKey[] = ['concept', ...config.rows.filter((k) => !isDim(k) && k !== 'concept')]
  const columns: AspectKey[] = [
    'period',
    ...config.columns.filter((k) => !isDim(k) && k !== 'concept' && k !== 'period'),
  ]
  const slicers = config.slicers.filter((k) => k !== 'period')
  if (placement === 'rows') rows.push(...dims)
  else columns.push(...dims)
  return { ...config, rows, columns, slicers }
}

// ── Columns ─────────────────────────────────────────────────────────────────

/** Fraction of the densest period a column must reach to count as a real one. */
const PERIOD_DENSITY_FRACTION = 0.2

/**
 * Drop "incomplete" period columns — incidental context dates that aren't real
 * reporting periods: a transaction date (a single fact), a prior-year opening
 * balance, a stub period. The SEC/Arelle renderer selects reporting periods by
 * type + recency (most-recent instants aligned to the fiscal year-end for a
 * balance sheet, day-count-classified durations for income); we approximate that
 * with density, which separates the same set here — a real comparative repeats
 * most line items and clears the bar, while an incidental date is sparse. Keep a
 * period whose populated-fact count is at least `PERIOD_DENSITY_FRACTION` of the
 * densest (min 2), when the densest is non-trivial. Metadata-safe: cells still
 * own their own facts, so a dropped column can never mislabel a kept one.
 */
function pruneSparsePeriods(
  model: NormalizedReport,
  facts: Fact[],
  periods: PeriodInfo[]
): PeriodInfo[] {
  const count = new Map<string, number>()
  for (const f of facts) {
    const populated = f.value !== null || (f.textValue != null && f.textValue !== '')
    const period = model.periods[f.period]
    if (!period?.end || !populated) continue
    const key = periodKey(period)
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  // A column's density is its own period's facts. The closing instants at a
  // duration's end render inside it but do not make it a reporting period: a
  // fourth-quarter stub a filer tags in an annual roll-forward has two facts of
  // its own and shares the year's closing balances — those must not keep it.
  const density = (p: PeriodInfo): number => count.get(periodKey(p)) ?? 0
  const max = Math.max(0, ...periods.map(density))
  if (max < 5) return periods
  const threshold = Math.max(2, max * PERIOD_DENSITY_FRACTION)
  const kept = periods.filter((p) => density(p) >= threshold)
  // A balance date is folded into a duration ending on it. When that duration
  // goes and no other one ends that day, a date dense enough by its own balances
  // keeps a column of its own.
  const ends = new Set(kept.map((p) => p.end))
  const balances = new Map<string, PeriodInfo>()
  for (const f of facts) {
    const p = model.periods[f.period]
    if (p?.type === 'instant' && !ends.has(p.end) && density(p) >= threshold) balances.set(p.end, p)
  }
  return balances.size ? [...kept, ...balances.values()].sort(comparePeriods) : kept
}

/**
 * The key a period column is built on. A duration is its whole span, so the
 * three- and six-month columns a 10-Q reports to the same date stay distinct
 * instead of collapsing into one column that shows whichever fact was indexed
 * last; an instant is its date.
 */
function periodKey(period: PeriodInfo): string {
  return period.type === 'duration' && period.startDate
    ? `${period.startDate}/${period.end}`
    : period.end
}

/**
 * The fact keys a column reads: its own period and, for a duration, the instant
 * at its end — a closing balance sits inside the flow column that ends on it.
 */
function columnPeriodKeys(period: PeriodInfo | null): string[] {
  if (!period) return ['']
  const key = periodKey(period)
  return key === period.end ? [key] : [key, period.end]
}

/** The dates of the balance a duration opens with, in the order to try them. */
function openingKeys(period: PeriodInfo | null): string[] {
  const start = period?.startDate
  return start ? [isoDayBefore(start), start] : []
}

/** Days a duration covers; 0 for an instant or a duration without a start. */
function spanDays(period: PeriodInfo): number {
  if (period.type !== 'duration' || !period.startDate) return 0
  const start = Date.parse(period.startDate)
  const end = Date.parse(period.endDate ?? period.end)
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  return Math.round((end - start) / 86_400_000)
}

/** Whole months a duration covers, so a 52- and a 53-week year read as the same span. */
function spanMonths(period: PeriodInfo): number {
  const days = spanDays(period)
  return days === 0 ? 0 : Math.max(1, Math.round(days / 30.44))
}

const MONTH_WORDS = [
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
]

/**
 * The header a duration column carries above its date when a table reports
 * more than a plain year: "Three months ended" over the quarter columns, "Six
 * months ended" over the year-to-date ones. An instant has no span.
 */
function spanLabel(period: PeriodInfo): string {
  const months = spanMonths(period)
  if (months === 0) return ''
  if (months === 12) return 'Year ended'
  const word = MONTH_WORDS[months - 1] ?? String(months)
  return `${word} month${months === 1 ? '' : 's'} ended`
}

/** Shorter spans first (the quarters before the year-to-date), then by date. */
function comparePeriods(a: PeriodInfo, b: PeriodInfo): number {
  return (
    spanMonths(a) - spanMonths(b) ||
    (a.startDate ?? a.end).localeCompare(b.startDate ?? b.end) ||
    a.end.localeCompare(b.end)
  )
}

/**
 * Period columns: every duration, keyed by its whole span, plus the instants no
 * duration ends on. An instant that shares a duration's end is that column's
 * closing balance, not a column of its own.
 */
function derivePeriods(model: NormalizedReport, facts: Fact[]): PeriodInfo[] {
  const durations = new Map<string, PeriodInfo>()
  const instants = new Map<string, PeriodInfo>()
  for (const fact of facts) {
    const period = model.periods[fact.period]
    if (!period || !period.end) continue
    if (period.type === 'duration') durations.set(periodKey(period), period)
    else instants.set(period.end, period)
  }
  const durationEnds = new Set([...durations.values()].map((p) => p.end))
  return [
    ...durations.values(),
    ...[...instants.values()].filter((p) => !durationEnds.has(p.end)),
  ].sort(comparePeriods)
}

interface MemberCombo {
  /** Signature over the chosen axes (domain-total for a missing member). */
  sig: string
  /** One qualifier per axis — null where this combo is the axis's domain total. */
  members: DimensionQualifier[]
  /** Header segment labels, one per axis. */
  labels: string[]
}

/**
 * The distinct member combinations present across `facts` for the chosen axes,
 * ordered by each member's presentation position. The union across periods, so
 * the grid is regular (a member absent in one period shows an empty cell rather
 * than a ragged set). `domainLast` places the domain total (the consolidated,
 * memberless combo) after its members — a trailing "Total" column, or on rows the
 * concept's summing total below its member breakdown. The one member of an axis is
 * no breakdown that sums to the total: it always follows the total it is part of.
 */
function memberCombos(
  facts: Fact[],
  axes: string[],
  order: Map<string, number>,
  domainLast: boolean
): MemberCombo[] {
  if (axes.length === 0) return [{ sig: '', members: [], labels: [] }]

  // Distinct members seen per axis (+ whether a domain total exists), plus a
  // representative qualifier so we can render a member's label without re-joining.
  const perAxis = axes.map((axis) => {
    const byMember = new Map<string, DimensionQualifier | null>()
    let hasDomain = false
    for (const f of facts) {
      const d = (f.dimensions ?? []).find((x) => x.axis === axis)
      if (d) byMember.set(d.member ?? d.typedValue ?? DOMAIN, d)
      else hasDomain = true
    }
    const members = [...byMember.entries()]
      .map(([key, qual]) => ({ key, qual }))
      .sort((a, b) => {
        const ao = a.qual?.member ? (order.get(localName(a.qual.member)) ?? Infinity) : Infinity
        const bo = b.qual?.member ? (order.get(localName(b.qual.member)) ?? Infinity) : Infinity
        return ao - bo || (a.qual?.memberLabel ?? a.key).localeCompare(b.qual?.memberLabel ?? b.key)
      })
    if (hasDomain) {
      const domain = { key: DOMAIN, qual: null }
      if (domainLast && members.length > 1) members.push(domain)
      else members.unshift(domain)
    }
    return { axis, members }
  })

  // The combos the facts occupy, in the order of the cartesian product across
  // axes. Only an occupied combo can carry a row or a column, and the full product
  // can run to tens of millions (a holdings table with six axes, one of them a
  // member per investment) where the facts occupy a few thousand.
  const indexOf = perAxis.map(({ members }) => new Map(members.map((m, i) => [m.key, i])))
  const seen = new Set<string>()
  const occupied: number[][] = []
  for (const f of facts) {
    const tuple = perAxis.map(({ axis }, a) => {
      const d = (f.dimensions ?? []).find((x) => x.axis === axis)
      return indexOf[a].get(d ? (d.member ?? d.typedValue ?? DOMAIN) : DOMAIN) ?? -1
    })
    if (tuple.includes(-1)) continue
    const id = tuple.join(',')
    if (seen.has(id)) continue
    seen.add(id)
    occupied.push(tuple)
  }
  occupied.sort((x, y) => {
    for (let a = 0; a < x.length; a++) if (x[a] !== y[a]) return x[a] - y[a]
    return 0
  })
  return occupied.map((tuple) => {
    const combo: MemberCombo = { sig: '', members: [], labels: [] }
    tuple.forEach((i, a) => {
      const { axis, members } = perAxis[a]
      const { key, qual } = members[i]
      combo.sig = combo.sig ? `${combo.sig}|${axis}=${key}` : `${axis}=${key}`
      if (qual) combo.members.push(qual)
      combo.labels.push(qual ? qual.memberLabel : 'Total')
    })
    return combo
  })
}

/** Run-length-encode leaf-column segment tuples into spanning header levels. */
function headerLevels(segsPerColumn: string[][]): PivotColumnHeader[][] {
  const levels = segsPerColumn[0]?.length ?? 0
  const out: PivotColumnHeader[][] = []
  for (let level = 0; level < levels; level++) {
    const row: PivotColumnHeader[] = []
    let i = 0
    while (i < segsPerColumn.length) {
      // Merge consecutive columns equal at this level *and* all ancestor levels.
      let span = 1
      while (
        i + span < segsPerColumn.length &&
        segsPerColumn[i + span][level] === segsPerColumn[i][level] &&
        Array.from({ length: level + 1 }, (_, l) => l).every(
          (l) => segsPerColumn[i + span][l] === segsPerColumn[i][l]
        )
      ) {
        span++
      }
      row.push({ label: segsPerColumn[i][level], span })
      i += span
    }
    out.push(row)
  }
  return out
}

// ── Scale ───────────────────────────────────────────────────────────────────

const SCALE_FACTOR: Record<Exclude<Scale, 'auto'>, { factor: number; label: string }> = {
  ones: { factor: 1, label: '' },
  thousands: { factor: 1e3, label: 'thousands' },
  millions: { factor: 1e6, label: 'millions' },
  billions: { factor: 1e9, label: 'billions' },
}

/**
 * Resolve the section's display scale. `auto` picks the most common rounding
 * (`decimals`) among monetary facts — `-6` → millions, `-3..-5` → thousands, and
 * no scale where most state whole units or finer — and captions it, noting the
 * per-share exception when the section also has EPS or share-count facts (which
 * are never rescaled).
 */
function resolveScale(facts: Fact[], model: NormalizedReport, requested: Scale): ResolvedScale {
  const kindOf = (id: string): string => numericKindOf(elementOf(model, id))

  let factor = 1
  let label = ''
  let fractionDigits: number | undefined
  if (requested !== 'auto') {
    ;({ factor, label } = SCALE_FACTOR[requested])
  } else {
    const decimalsCount = new Map<number, number>()
    let whole = 0
    let finer = 0
    let exact = 0
    for (const f of facts) {
      if (f.value === null || kindOf(f.element) !== 'monetary') continue
      const d = precisionOf(f.decimals)
      if (d === -Infinity || d > 0) finer++
      else if (d === 0) whole++
      // A zero reads the same at any scale, and an unstated precision says nothing.
      if (d >= 0 && f.value !== 0) exact++
      if (d === -Infinity || d >= 0) continue
      decimalsCount.set(d, (decimalsCount.get(d) ?? 0) + 1)
    }
    let dominant = 0
    let best = 0
    for (const [d, count] of decimalsCount) {
      if (count > best) {
        best = count
        dominant = d
      }
    }
    if (exact > best) dominant = 0
    if (dominant <= -9) ({ factor, label } = SCALE_FACTOR.billions)
    else if (dominant <= -4) ({ factor, label } = SCALE_FACTOR.millions)
    else if (dominant <= -3) ({ factor, label } = SCALE_FACTOR.thousands)
    // Amounts rounded to hundred-thousands are printed in millions to one
    // place (29,477.5), not in thousands with two idle zeros; whole dollars are
    // printed without cents.
    if (factor > 1) fractionDigits = Math.max(0, dominant + Math.log10(factor))
    else if (whole > 0 && finer === 0) fractionDigits = 0
  }

  let caption: string | null = null
  if (factor > 1) {
    const hasPerShare = facts.some((f) => {
      const k = kindOf(f.element)
      return f.value !== null && (k === 'perShare' || k === 'shares')
    })
    caption = hasPerShare ? `In ${label}, except per-share amounts` : `In ${label}`
  }
  // Said only where it differs from what the formatter does unasked.
  const unasked = factor > 1 ? 0 : 2
  return fractionDigits === undefined || fractionDigits === unasked
    ? { factor, label, caption }
    : { factor, label, caption, fractionDigits }
}

// ── Units ───────────────────────────────────────────────────────────────────

/**
 * A cell's facts, one per unit. A filer reports a foreign holding's fair value
 * twice — in the reporting currency and in the holding's own — as two facts
 * with the same concept, period and dimensions. Neither is the other's
 * duplicate, so a cell keeps both: the one in the section's most-used unit is
 * its value, the rest ride along as `alternates`.
 */
class CellIndex {
  private readonly cells = new Map<string, Fact[]>()
  private readonly unitUse = new Map<string, number>()

  constructor(facts: Fact[]) {
    for (const f of facts) {
      if (f.unit) this.unitUse.set(f.unit, (this.unitUse.get(f.unit) ?? 0) + 1)
    }
  }

  /**
   * File `fact` under `key`. A fact with a different dimensional coordinate
   * from the cell's current one is a more specific slice and replaces it (the
   * caller inserts in ascending specificity); one at the same coordinate in
   * another unit joins it. A figure stated twice, once exactly and once rounded,
   * keeps the more precise statement, whichever the document gives last.
   */
  put(key: string, fact: Fact): void {
    const held = this.cells.get(key)
    if (!held || fullCoordinate(held[0]) !== fullCoordinate(fact)) {
      this.cells.set(key, [fact])
      return
    }
    const same = held.findIndex((f) => f.unit === fact.unit)
    if (same < 0) held.push(fact)
    else if (!morePrecise(held[same].decimals, fact.decimals)) held[same] = fact
    held.sort(
      (a, b) =>
        (this.unitUse.get(b.unit ?? '') ?? 0) - (this.unitUse.get(a.unit ?? '') ?? 0) ||
        (a.unit ?? '').localeCompare(b.unit ?? '')
    )
  }

  get(key: string): Fact[] | undefined {
    return this.cells.get(key)
  }
}

/** A fact's whole dimensional coordinate, as a stable signature. */
function fullCoordinate(fact: Fact): string {
  return (fact.dimensions ?? [])
    .map((d) => `${d.axis}=${memberKey(d)}`)
    .sort()
    .join('|')
}

/** A cell from the facts that share its coordinate (most-used unit first). */
function cellOf(facts: Fact[] | undefined): PivotRow['cells'][number] {
  const fact = facts?.[0]
  if (!fact) return { value: null, fact: null, textValue: null }
  const cell: PivotRow['cells'][number] = {
    value: fact.value ?? null,
    fact,
    textValue: fact.value === null ? (fact.textValue ?? null) : null,
  }
  if (facts.length > 1) cell.alternates = facts.slice(1)
  return cell
}

// ── Slicers ─────────────────────────────────────────────────────────────────

function buildSlicers(
  model: NormalizedReport,
  config: PivotConfig,
  diced: Map<string, DimensionQualifier | null>
): PivotSlicer[] {
  const slicers: PivotSlicer[] = []
  for (const key of config.slicers) {
    if (key === 'entity') {
      if (model.entity) {
        slicers.push({
          aspect: 'entity',
          label: 'Reporting Entity',
          valueLabel: model.entity.name,
        })
      }
      continue
    }
    const axis = axisOf(key)
    if (!axis) continue
    // A slicer dimension is diced to a single member (or its domain total) —
    // the same coordinate the fact index binds cells against, so the chip
    // states exactly what the cells show.
    const qual = diced.get(axis) ?? null
    const axisLabel = qual?.axisLabel ?? humanize(axis)
    slicers.push({
      aspect: key,
      label: `${axisLabel} [Axis]`,
      valueLabel: qual ? qual.memberLabel : 'Consolidated',
    })
  }
  return slicers
}

// ── Build ───────────────────────────────────────────────────────────────────

/**
 * Pivot one section into a `PivotTable`. Pass `config` to override the default
 * arrangement (e.g. move a high-arity axis from columns to rows).
 */
export function buildPivot(
  model: NormalizedReport,
  ib: InformationBlock,
  config: PivotConfig = defaultPivotConfig(model, ib)
): PivotTable {
  if (isList(config)) return buildListPivot(model, ib, config)
  const structure = structureForBlock(model, ib)
  const tree: PresentationTree = structure
    ? presentationTree(model, structure.id)
    : { childrenOf: new Map(), roots: [], indexOf: new Map() }

  const rowDimAxes = dimAxes(config.rows)
  const colDimAxes = dimAxes(config.columns)
  const allowedAxes = new Set([...rowDimAxes, ...colDimAxes, ...dimAxes(config.slicers)])
  const scope: PresentationScope = structure
    ? presentationScope(model, structure.id)
    : { declared: new Set(), listsMembers: false }

  // In-table facts: drop any carrying an axis this configuration doesn't place,
  // or (when the section lists members) a member its presentation doesn't declare
  // — a sibling disclosure's row that shares this hypercube's factset.
  const facts = sectionFacts(model, ib).filter((f) =>
    (f.dimensions ?? []).every((d) => allowedAxes.has(d.axis) && dimensionInScope(scope, d))
  )

  // Each slicer axis is diced to one coordinate: the (single) member its facts
  // carry, or the domain total when no fact carries the axis. Cell binding and
  // the slicer chips both read this map, so the chip states exactly which
  // coordinate the cells show.
  const dicedSlicers = new Map<string, DimensionQualifier | null>()
  for (const axis of dimAxes(config.slicers)) {
    const qual = facts.flatMap((f) => f.dimensions ?? []).find((d) => d.axis === axis) ?? null
    dicedSlicers.set(axis, qual)
  }

  // A fact belongs in the table when every dimension it carries is either shown
  // on rows/columns (where it contributes to the cell signature) or sits on a
  // slicer axis at the diced coordinate. A fact on an axis this pivot doesn't
  // place at all is a finer breakdown of a coarser cell; a fact at a different
  // slicer coordinate is a sibling slice. Both are dropped — indexing either
  // would collide with the cell's rightful fact.
  const shownAxes = new Set([...rowDimAxes, ...colDimAxes])
  const tableFacts = facts.filter((f) =>
    (f.dimensions ?? []).every(
      (d) =>
        shownAxes.has(d.axis) ||
        (dicedSlicers.has(d.axis) && memberKey(d) === memberKey(dicedSlicers.get(d.axis)))
    )
  )

  // Columns: period (outer) × member combos over the column axes (inner).
  const periodOnColumns = config.columns.includes('period')
  let periods = periodOnColumns ? derivePeriods(model, tableFacts) : []
  if (periodOnColumns && config.dropSparsePeriods !== false) {
    periods = pruneSparsePeriods(model, tableFacts, periods)
  }
  // A roll-forward's opening instants render as beginning-balance rows *inside*
  // the duration columns (periodStart binding below); a standalone column for the
  // same instant would only repeat them. It stays when it also holds a figure of a
  // concept with no beginning-balance row, which would show nowhere else.
  const opened = new Set<string>()
  for (const arcs of tree.childrenOf.values()) {
    for (const arc of arcs) if (arc.binding === 'start') opened.add(arc.child)
  }
  if (periodOnColumns && opened.size > 0) {
    const openingDates = new Set(periods.flatMap(openingKeys))
    const unopened = new Set<string>()
    for (const f of tableFacts) {
      const period = model.periods[f.period]
      if (period?.type !== 'instant' || opened.has(f.element)) continue
      if (f.value !== null || f.textValue) unopened.add(period.end)
    }
    periods = periods.filter(
      (p) => p.type !== 'instant' || !openingDates.has(p.end) || unopened.has(p.end)
    )
  }
  const colCombos = memberCombos(tableFacts, colDimAxes, tree.indexOf, true)

  // Column coordinates that actually carry a fact. The member-combo union (and
  // cross-product across axes) yields many (period × member) columns that never
  // occur; drop the empty ones — the column analog of only emitting member rows
  // that have facts.
  const occupiedCols = new Set<string>()
  for (const f of tableFacts) {
    const period = model.periods[f.period]
    const key = period ? periodKey(period) : ''
    occupiedCols.add(`${key}#${coordinate(memberByAxis(f), colDimAxes)}`)
  }
  // An opening balance shows in the column of the period it opens, so a member
  // with nothing else in that period still has a column.
  const openings = new Set<string>()
  for (const f of tableFacts) {
    const period = model.periods[f.period]
    if (period?.type !== 'instant' || !opened.has(f.element)) continue
    openings.add(`${period.end}#${coordinate(memberByAxis(f), colDimAxes)}`)
  }
  const occupied = (period: PeriodInfo | null, sig: string): boolean =>
    columnPeriodKeys(period).some((key) => occupiedCols.has(`${key}#${sig}`)) ||
    openingKeys(period).some((key) => openings.has(`${key}#${sig}`))

  // A table that reports anything other than plain years — a 10-Q's three- and
  // six-month columns end on the same date — carries the span as a header level
  // above the dates. A 10-K's year columns stay as they were.
  const showSpans =
    periodOnColumns && periods.some((p) => p.type === 'duration' && spanLabel(p) !== 'Year ended')

  const columns: PivotColumn[] = []
  const columnSegs: string[][] = []
  const periodList = periodOnColumns ? periods : [null]
  for (const period of periodList) {
    for (const combo of colCombos) {
      if (!occupied(period, combo.sig)) continue
      const key = period ? periodKey(period) : ''
      const periodLabel = period ? formatDate(period.end) : ''
      columns.push({
        key: `${key}#${combo.sig}`,
        period,
        members: combo.members,
        label: combo.labels.length ? combo.labels[combo.labels.length - 1] : periodLabel,
      })
      const periodSegs = periodOnColumns
        ? [...(showSpans ? [period ? spanLabel(period) : ''] : []), periodLabel]
        : []
      columnSegs.push([...periodSegs, ...combo.labels])
    }
  }
  const columnHeaders = headerLevels(columnSegs)

  // Index every in-table fact by (element, rowCombo, periodKey, colCombo) so a
  // cell is an O(1) exact-signature lookup — no last-write-wins collisions.
  //
  // A fact that doesn't carry a slicer axis is that axis's domain total and may
  // still bind, but a fact AT the diced coordinate is more specific and wins the
  // cell: with Consolidation Items diced to `Operating Segments`, the
  // operating-segments total owns the aggregate cell, not the consolidated
  // face-statement fact that shares its factset. Ascending-specificity insertion
  // makes the map's last write the most specific fact.
  const slicerSpecificity = (f: Fact): number =>
    (f.dimensions ?? []).filter((d) => !shownAxes.has(d.axis)).length
  const factIndex = new CellIndex(tableFacts)
  // The row signatures each concept has any fact at, so a row combo with none is
  // ruled out without probing every column (a schedule of investments carries
  // one combo per holding: thousands of combos times every concept).
  const rowSigsByElement = new Map<string, Set<string>>()
  for (const f of [...tableFacts].sort((a, b) => slicerSpecificity(a) - slicerSpecificity(b))) {
    const byAxis = memberByAxis(f)
    const period = model.periods[f.period]
    const key = period ? periodKey(period) : ''
    const rowSig = coordinate(byAxis, rowDimAxes)
    const colSig = coordinate(byAxis, colDimAxes)
    factIndex.put(`${f.element}␟${rowSig}␟${key}␟${colSig}`, f)
    let sigs = rowSigsByElement.get(f.element)
    if (!sigs) rowSigsByElement.set(f.element, (sigs = new Set()))
    sigs.add(rowSig)
  }

  const factfulConcepts = new Set(tableFacts.map((f) => f.element))

  // The period keys a row binds against in a column. Default (and `periodEnd`)
  // rows read the column's own span, then the instant at its end; a `periodStart`
  // row reads the instant at the column duration's start — dated the day before
  // the start (the XBRL/SEC convention), with the exact start date as fallback.
  const periodKeysFor = (col: PivotColumn, binding: 'start' | 'end' | null): string[] => {
    return binding === 'start' ? openingKeys(col.period) : columnPeriodKeys(col.period)
  }

  // Each column's signature, computed once rather than on every cell probe.
  const colSigs = new Map<PivotColumn, string>()
  const colSigOf = (col: PivotColumn): string => {
    let sig = colSigs.get(col)
    if (sig === undefined) {
      sig = coordinate(new Map(col.members.map((m) => [m.axis, m])), colDimAxes)
      colSigs.set(col, sig)
    }
    return sig
  }

  const lookupFact = (
    element: string,
    rowSig: string,
    col: PivotColumn,
    binding: 'start' | 'end' | null
  ): Fact[] | undefined => {
    const colSig = colSigOf(col)
    for (const end of periodKeysFor(col, binding)) {
      const facts = factIndex.get(`${element}␟${rowSig}␟${end}␟${colSig}`)
      if (facts) return facts
    }
    return undefined
  }

  // Domain total last on rows too: member rows list first, then the concept's
  // own (memberless) total below and outdented — the accounting "components then
  // total" layout, so the total reads as the sum of the members above it.
  const rowCombos = memberCombos(tableFacts, rowDimAxes, tree.indexOf, true)
  const combosForConcept = (element: string, binding: 'start' | 'end' | null): MemberCombo[] => {
    const occupied = (combo: MemberCombo): boolean =>
      columns.some((col) => lookupFact(element, combo.sig, col, binding) !== undefined)
    if (rowDimAxes.length === 0) {
      // A start/end row with no bindable fact anywhere must not render at all.
      return binding === null || occupied(rowCombos[0]) ? rowCombos : []
    }
    const sigs = rowSigsByElement.get(element)
    if (!sigs) return []
    return rowCombos.filter((combo) => sigs.has(combo.sig) && occupied(combo))
  }

  const cellsFor = (
    element: string,
    rowSig: string,
    binding: 'start' | 'end' | null
  ): PivotRow['cells'] => columns.map((col) => cellOf(lookupFact(element, rowSig, col, binding)))

  const subtotals = calcSubtotals(model)

  // Prune empty subtrees: only walk into a node that itself has facts or has a
  // fact-bearing descendant, so empty sections (and their headers) don't show.
  const hasFactMemo = new Map<string, boolean>()
  const subtreeHasFact = (id: string): boolean => {
    const cached = hasFactMemo.get(id)
    if (cached !== undefined) return cached
    hasFactMemo.set(id, false) // guard against cycles
    let has = factfulConcepts.has(id)
    for (const arc of tree.childrenOf.get(id) ?? []) {
      if (subtreeHasFact(arc.child)) has = true
    }
    hasFactMemo.set(id, has)
    return has
  }

  const rows: PivotRow[] = []
  const emitConcept = (id: string, depth: number, arc: PresArcRef | null): void => {
    const el = elementOf(model, id)
    const binding = arc?.binding ?? null
    const combos = combosForConcept(id, binding)
    if (!combos.length) return
    const rowLabel = arc?.label ?? undefined
    const negated = arc?.negated || undefined
    // A roll-forward concept renders once per arc (beginning / ending balance);
    // the binding suffix keeps those rows' keys distinct.
    const variant = binding ? `${id}␟rf:${binding}` : id
    // With dimensions on rows, a concept's own total row heads its indented member
    // breakdown and supplies the concept name. When the concept has *no*
    // consolidated total (only per-member facts — common in detail disclosures),
    // emit a valueless heading row so the members aren't orphaned member-only
    // labels (`CREM Loan · Mortgages` with no idea what is being measured).
    if (combos.every((c) => c.members.length > 0)) {
      rows.push({
        key: variant,
        element: el,
        depth,
        header: false,
        isSubtotal: subtotals.has(id),
        members: [],
        cells: columns.map(() => ({ value: null, fact: null, textValue: null })),
        label: rowLabel,
        negated,
      })
    }
    for (const combo of combos) {
      // The domain-total combo (no members) keys by the element alone — it's the
      // concept's own total row, identical to the undimensioned case. Only member
      // sub-rows carry the dimensional signature in their key.
      rows.push({
        key: combo.members.length ? `${variant}␟${combo.sig}` : variant,
        element: el,
        depth: depth + (combo.members.length ? 1 : 0),
        header: false,
        isSubtotal: subtotals.has(id),
        members: combo.members,
        cells: cellsFor(id, combo.sig, binding),
        label: rowLabel,
        negated,
      })
    }
  }

  // Hybrid walk: an abstract emits its header *before* its children (so the
  // `[Roll Up]` header sits above its section); a concrete concept emits *after*
  // its children (so a subtotal lands below its components) — correct whether the
  // subtotal is an abstract's last child (us-gaap) or the parent itself (rs-gaap).
  //
  // Dedup is per (element, binding): a roll-forward concept appears under TWO
  // arcs — beginning balance at the top of the network, ending balance at the
  // bottom — and each emits its own row; every other repeat of an element is a
  // genuine duplicate and drops.
  const title = sectionTitle(ib, structure)

  const seenInTree = new Set<string>()
  const walkedConcepts = new Set<string>()
  const walk = (arc: PresArcRef, depth: number): void => {
    const id = arc.child
    if (!subtreeHasFact(id)) return
    const el = elementOf(model, id)
    const dedupKey = el.abstract ? id : `${id}␟${arc.binding ?? ''}`
    if (seenInTree.has(dedupKey)) return
    seenInTree.add(dedupKey)
    walkedConcepts.add(id)
    if (el.abstract) {
      // Hypercube scaffolding ([Table]/[Line Items]) is not a heading — hide its
      // row and keep its children at the current depth so the tree stays flat.
      // A root abstract that only restates the section's own title is the same
      // kind of non-heading: it would print "Income Statement" immediately
      // under the heading "Income Statement". rs-gaap gives some statements
      // such a root and the balance sheet none, so hiding it also helps
      // the four read alike.
      const scaffold =
        isStructuralScaffold(el) || (depth === 0 && restatesTitle(arc.label ?? el.label, title))
      if (config.showAbstracts && !scaffold) {
        rows.push({
          key: id,
          element: el,
          depth,
          header: true,
          isSubtotal: false,
          members: [],
          cells: [],
          label: arc.label ?? undefined,
        })
      }
      const childDepth = scaffold ? depth : depth + 1
      for (const child of tree.childrenOf.get(id) ?? []) walk(child, childDepth)
    } else {
      for (const child of tree.childrenOf.get(id) ?? []) walk(child, depth + 1)
      emitConcept(id, depth, arc)
    }
  }
  for (const root of tree.roots) {
    walk({ child: root, label: null, binding: null, negated: false }, 0)
  }
  // Concepts with facts but absent from the presentation network — append after.
  for (const id of factfulConcepts) {
    if (walkedConcepts.has(id) || elementOf(model, id).abstract) continue
    emitConcept(id, 0, null)
  }

  return {
    ib,
    blockType: ib.blockType,
    title,
    structureName: ib.structureId ? null : (structure?.structureName ?? ib.label ?? null),
    definition: structure?.definition ?? null,
    kind: structure?.kind ?? null,
    slicers: buildSlicers(model, config, dicedSlicers),
    columnHeaders,
    columns,
    rows,
    scale: resolveScale(tableFacts, model, config.scale),
    config,
    ...listOffer(sectionFacts(model, ib), scope),
  }
}

/** The `list` a statement-arranged table carries when its section could be one. */
function listOffer(facts: Fact[], scope: PresentationScope): { list?: PivotList } {
  const axis = listAxisOf(facts, scope)
  return axis ? { list: { axis, active: false, periods: [], period: null } } : {}
}

// ── List arrangement ────────────────────────────────────────────────────────

/** The period shown for one date: the instant at it, else the longest span ending on it. */
function periodForDate(periods: PeriodInfo[]): PeriodInfo {
  return [...periods].sort(
    (a, b) =>
      Number(b.type === 'instant') - Number(a.type === 'instant') || spanDays(b) - spanDays(a)
  )[0]
}

/** What a filer writes between the parts of an item's name: `Issuer | Instrument`. */
const NAME_SEPARATOR = ' | '

/**
 * `items` with those that share a lead (within one group) brought together at
 * the place of the first; everything else stays where it was.
 */
function gatherByLead<T>(
  items: T[],
  groupSig: (item: T) => string,
  leadOf: (item: T) => string | null
): T[] {
  const buckets = new Map<string, T[]>()
  const order: T[][] = []
  for (const item of items) {
    const lead = leadOf(item)
    if (lead === null) {
      order.push([item])
      continue
    }
    const key = `${groupSig(item)}␟${lead}`
    let bucket = buckets.get(key)
    if (!bucket) {
      buckets.set(key, (bucket = []))
      order.push(bucket)
    }
    bucket.push(item)
  }
  return order.flat()
}

/**
 * Pivot one section as a list: a row per member of its list axis, a column per
 * concept, one date. The arrangement a Schedule of Investments is filed in —
 * each holding on a line with its rate, principal, cost and fair value — where
 * the statement arrangement would repeat every holding under every concept.
 *
 * Rows follow the section's other axes as groups (an industry heading over its
 * holdings, then that industry's total when the filer reports one), then the
 * totals reported with no member of the list axis, and the grand total last.
 * A concept dated by a span (an acquisition date tagged over the period) shows
 * beside the balances at the span's end.
 */
function buildListPivot(
  model: NormalizedReport,
  ib: InformationBlock,
  config: PivotConfig
): PivotTable {
  const structure = structureForBlock(model, ib)
  const tree: PresentationTree = structure
    ? presentationTree(model, structure.id)
    : { childrenOf: new Map(), roots: [], indexOf: new Map() }
  const scope: PresentationScope = structure
    ? presentationScope(model, structure.id)
    : { declared: new Set(), listsMembers: false }

  const rowAxes = dimAxes(config.rows)
  const listAxis = rowAxes[rowAxes.length - 1]
  const groupAxes = rowAxes.slice(0, -1)
  const allowedAxes = new Set([...rowAxes, ...dimAxes(config.slicers)])
  const facts = sectionFacts(model, ib).filter((f) =>
    (f.dimensions ?? []).every((d) => allowedAxes.has(d.axis) && dimensionInScope(scope, d))
  )
  const dicedSlicers = new Map<string, DimensionQualifier | null>()
  for (const axis of dimAxes(config.slicers)) {
    dicedSlicers.set(
      axis,
      facts.flatMap((f) => f.dimensions ?? []).find((d) => d.axis === axis) ?? null
    )
  }
  const shownAxes = new Set(rowAxes)
  const tableFacts = facts.filter((f) =>
    (f.dimensions ?? []).every(
      (d) =>
        shownAxes.has(d.axis) ||
        (dicedSlicers.has(d.axis) && memberKey(d) === memberKey(dicedSlicers.get(d.axis)))
    )
  )

  // The dates the list itself is reported at — a date only a total carries is
  // not a list to show — newest first, and the one this table is diced to.
  const onList = (f: Fact): boolean => (f.dimensions ?? []).some((d) => d.axis === listAxis)
  const byDate = new Map<string, PeriodInfo[]>()
  for (const f of tableFacts) {
    if (!onList(f)) continue
    const period = model.periods[f.period]
    if (!period) continue
    const held = byDate.get(period.end) ?? []
    if (!held.includes(period)) held.push(period)
    byDate.set(period.end, held)
  }
  const dates = [...byDate.keys()].sort().reverse()
  // A schedule is a list as of a date: most of its items are reported at each
  // balance date. A table of dividends declared is a list with no date of its
  // own — every item carries its own — so dicing it to one date would show one
  // item. When no date holds a third of the items, each shows its latest period.
  const itemsAt = new Map<string, Set<string>>()
  const allItems = new Set<string>()
  for (const f of tableFacts) {
    const item = (f.dimensions ?? []).find((d) => d.axis === listAxis)
    const end = model.periods[f.period]?.end
    if (!item || !end) continue
    allItems.add(memberKey(item))
    let at = itemsAt.get(end)
    if (!at) itemsAt.set(end, (at = new Set()))
    at.add(memberKey(item))
  }
  const fullest = Math.max(0, ...[...itemsAt.values()].map((at) => at.size))
  const asOf = fullest * 3 >= allItems.size
  const date = !asOf
    ? null
    : config.period && byDate.has(config.period)
      ? config.period
      : (dates[0] ?? null)
  const periods = asOf ? dates.map((d) => periodForDate(byDate.get(d) ?? [])) : []
  const period = date ? periodForDate(byDate.get(date) ?? []) : null

  // The facts shown. As of a date: those ending on it, and where a concept
  // reports one coordinate over two periods ending on it, the instant, else
  // the longest span. With no date: each coordinate's most recent period.
  const ending = asOf
    ? tableFacts.filter((f) => model.periods[f.period]?.end === date)
    : tableFacts.filter((f) => model.periods[f.period] !== undefined)
  const keyOf = (f: Fact): string => `${f.element}␟${coordinate(memberByAxis(f), rowAxes)}`
  const later = (a: PeriodInfo, b: PeriodInfo): PeriodInfo =>
    a.end === b.end ? periodForDate([a, b]) : a.end > b.end ? a : b
  const shownPeriod = new Map<string, PeriodInfo>()
  for (const f of ending) {
    const key = keyOf(f)
    const held = shownPeriod.get(key)
    const mine = model.periods[f.period]
    shownPeriod.set(key, held ? later(held, mine) : mine)
  }
  const dated = ending.filter((f) => shownPeriod.get(keyOf(f)) === model.periods[f.period])
  const index = new CellIndex(dated)
  const sigsByElement = new Map<string, Set<string>>()
  for (const f of dated) {
    const key = keyOf(f)
    index.put(key, f)
    let sigs = sigsByElement.get(f.element)
    if (!sigs) sigsByElement.set(f.element, (sigs = new Set()))
    sigs.add(key.slice(f.element.length + 1))
  }

  // Columns: the concepts the list reports, in presentation order.
  const listed = new Set(dated.filter(onList).map((f) => f.element))
  const columns: PivotColumn[] = []
  const placed = new Set<string>()
  const place = (id: string, label: string | null): void => {
    if (placed.has(id) || !listed.has(id)) return
    const element = elementOf(model, id)
    if (element.abstract || element.itemType === 'textBlock') return
    placed.add(id)
    columns.push({
      key: id,
      period,
      members: [],
      label: stripRoleSuffix(label ?? element.label),
      element,
    })
  }
  const seen = new Set<string>()
  const walk = (arc: PresArcRef): void => {
    if (seen.has(arc.child)) return
    seen.add(arc.child)
    place(arc.child, arc.label)
    for (const child of tree.childrenOf.get(arc.child) ?? []) walk(child)
  }
  for (const root of tree.roots) walk({ child: root, label: null, binding: null, negated: false })
  for (const id of listed) place(id, null)

  const cellsAt = (sig: string): PivotRow['cells'] =>
    columns.map((col) => cellOf(index.get(`${col.key}␟${sig}`)))
  const reports = (sig: string): boolean =>
    columns.some((col) => sigsByElement.get(col.key)?.has(sig))

  // Rows. `memberCombos` orders by the group axes, then the list axis, with
  // each axis's own total after its members.
  const axisElement = elementOf(model, listAxis)
  const combos = memberCombos(dated, rowAxes, tree.indexOf, true).filter((c) => reports(c.sig))
  const groupOf = (c: MemberCombo): DimensionQualifier[] =>
    c.members.filter((m) => m.axis !== listAxis)
  const groupSig = (c: MemberCombo): string =>
    coordinate(new Map(groupOf(c).map((m) => [m.axis, m])), groupAxes)
  const hasItem = (c: MemberCombo): boolean => c.members.some((m) => m.axis === listAxis)
  const labelOf = (members: DimensionQualifier[]): string =>
    members.map((m) => m.memberLabel).join(' · ')

  const totals = combos.filter((c) => !hasItem(c))
  // A filer that names each item `Issuer | Instrument` has written the group
  // into the name. Where most names are written that way and the leading part
  // repeats, it heads its items once and each row keeps the rest.
  const nameOf = (c: MemberCombo): string =>
    c.members.find((m) => m.axis === listAxis)?.memberLabel ?? ''
  const leadOf = (c: MemberCombo): string | null => {
    const name = nameOf(c)
    const at = name.indexOf(NAME_SEPARATOR)
    return at > 0 ? name.slice(0, at) : null
  }
  const listedItems = combos.filter(hasItem)
  const led = listedItems.filter((c) => leadOf(c) !== null)
  const byName =
    led.length * 2 >= listedItems.length &&
    new Set(led.map((c) => `${groupSig(c)}␟${leadOf(c)}`)).size < led.length
  // Items that share a lead sit together, where the first of them stood.
  const items = byName ? gatherByLead(listedItems, groupSig, leadOf) : listedItems
  const totalBySig = new Map(totals.map((c) => [groupSig(c), c]))
  const usedTotals = new Set<MemberCombo>()

  const rows: PivotRow[] = []
  const pushTotal = (c: MemberCombo, label: string, depth: number): void => {
    rows.push({
      key: `total␟${c.sig}`,
      element: axisElement,
      depth,
      header: false,
      isSubtotal: true,
      members: [],
      cells: cellsAt(c.sig),
      label,
    })
  }
  let open: MemberCombo | null = null
  let openLead: string | null = null
  const closeGroup = (): void => {
    if (!open) return
    const total = totalBySig.get(groupSig(open))
    if (total && groupOf(open).length) {
      usedTotals.add(total)
      pushTotal(total, `Total ${labelOf(groupOf(open))}`, 1)
    }
    open = null
  }
  for (const c of items) {
    const group = groupOf(c)
    if (!open || groupSig(open) !== groupSig(c)) {
      closeGroup()
      open = c
      openLead = null
      if (group.length) {
        rows.push({
          key: `group␟${groupSig(c)}`,
          element: elementOf(model, group[group.length - 1].member ?? group[0].axis),
          depth: 0,
          header: true,
          isSubtotal: false,
          members: [],
          cells: [],
          label: labelOf(group),
        })
      }
    }
    const base = group.length ? 1 : 0
    const lead = byName ? leadOf(c) : null
    if (lead !== null && lead !== openLead) {
      rows.push({
        key: `name␟${groupSig(c)}␟${lead}`,
        element: axisElement,
        depth: base,
        header: true,
        isSubtotal: false,
        members: [],
        cells: [],
        label: lead,
        named: true,
      })
    }
    openLead = lead
    const own = c.members.filter((m) => m.axis === listAxis)
    rows.push({
      key: c.sig,
      element: axisElement,
      depth: lead === null ? base : base + 1,
      header: false,
      isSubtotal: false,
      // Under its lead a row is named by the rest; the fact keeps the whole name.
      members:
        lead === null
          ? own
          : own.map((m) => ({
              ...m,
              memberLabel: m.memberLabel.slice(lead.length + NAME_SEPARATOR.length),
            })),
      cells: cellsAt(c.sig),
    })
  }
  closeGroup()

  // Totals the filer reports by another axis alone (a fund that names each
  // holding by a sentence and totals by industry separately), under a heading
  // naming the axes, then the grand total.
  // One heading per set of axes, the single-axis totals before the crossed ones.
  const axesOf = (c: MemberCombo): string => c.members.map((m) => m.axis).join('|')
  const loose = totals
    .filter((c) => !usedTotals.has(c) && c.members.length)
    .map((c, i) => ({ c, i }))
    .sort(
      (a, b) =>
        a.c.members.length - b.c.members.length ||
        axesOf(a.c).localeCompare(axesOf(b.c)) ||
        a.i - b.i
    )
    .map(({ c }) => c)
  let heading: string | null = null
  for (const c of loose) {
    const by = [...new Set(c.members.map((m) => m.axisLabel || humanize(m.axis)))].join(' · ')
    if (axesOf(c) !== heading) {
      heading = axesOf(c)
      rows.push({
        key: `by␟${heading}`,
        element: elementOf(model, c.members[0].axis),
        depth: 0,
        header: true,
        isSubtotal: false,
        members: [],
        cells: [],
        label: `By ${by}`,
      })
    }
    pushTotal(c, labelOf(c.members), 1)
  }
  const grand = totals.find((c) => !c.members.length)
  if (grand) pushTotal(grand, 'Total', 0)

  return {
    ib,
    blockType: ib.blockType,
    title: sectionTitle(ib, structure),
    structureName: ib.structureId ? null : (structure?.structureName ?? ib.label ?? null),
    definition: structure?.definition ?? null,
    kind: structure?.kind ?? null,
    slicers: buildSlicers(model, config, dicedSlicers),
    columnHeaders: [columns.map((c) => ({ label: c.label, span: 1 }))],
    columns,
    rows,
    scale: resolveScale(dated, model, config.scale),
    config,
    list: { axis: listAxis, active: true, periods, period },
  }
}

/**
 * Section metadata (id + display title, full definition, kind) in canonical
 * order. Read from the structures: the same title, definition and kind
 * `buildPivot` reports, without projecting a single section.
 */
export function reportSections(
  model: NormalizedReport
): Array<{ id: string; title: string; definition: string | null; kind: SectionKind | null }> {
  return orderedBlocks(model).map((ib) => {
    const structure = structureForBlock(model, ib)
    return {
      id: ib.id,
      title: sectionTitle(ib, structure),
      definition: structure?.definition ?? null,
      kind: structure?.kind ?? null,
    }
  })
}

/** A report's information blocks in canonical order: structure order, then block type. */
function orderedBlocks(model: NormalizedReport): InformationBlock[] {
  const order = (ib: InformationBlock): number => {
    if (ib.structureId) {
      const s = model.structures.find((x) => x.id === ib.structureId)
      if (s?.order !== undefined) return s.order
    }
    return BLOCK_ORDER[ib.blockType] ?? 99
  }
  return [...model.informationBlocks].sort(
    (a, b) => order(a) - order(b) || a.blockType.localeCompare(b.blockType)
  )
}

/**
 * Pivot every section of a report, in canonical block order. `configFor` may
 * transform each section's default config before it is built — e.g. to apply a
 * "dimensions as rows / columns" toggle across the whole report.
 */
export function buildPivots(
  model: NormalizedReport,
  configFor?: (ib: InformationBlock, defaultConfig: PivotConfig) => PivotConfig
): PivotTable[] {
  return orderedBlocks(model).map((ib) =>
    configFor
      ? buildPivot(model, ib, configFor(ib, defaultPivotConfig(model, ib)))
      : buildPivot(model, ib)
  )
}
