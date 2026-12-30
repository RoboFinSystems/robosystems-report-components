/**
 * RDF vocabulary and display helpers shared across adapters and projection.
 *
 * A report holon mixes several vocabularies: `rs:` for structure, `skos:` for
 * human labels, and the XBRL family (`xlink:` / `xbrli:` / `link:`) for the
 * networks. These constants are the single source of truth for the full IRIs.
 */

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rs: 'https://robosystems.ai/vocab/',
  rsgaap: 'https://robosystems.ai/taxonomy/rs-gaap/v1/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  xlink: 'http://www.w3.org/1999/xlink#',
  xbrli: 'http://www.xbrl.org/2003/instance#',
  link: 'http://www.xbrl.org/2003/linkbase#',
  iso4217: 'http://www.xbrl.org/2003/iso4217#',
  prov: 'http://www.w3.org/ns/prov#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
} as const

/** Frequently-referenced full IRIs, pre-concatenated for terseness. */
export const IRI = {
  type: NS.rdf + 'type',
  // rs: classes
  Report: NS.rs + 'Report',
  Fact: NS.rs + 'Fact',
  InformationBlock: NS.rs + 'InformationBlock',
  Structure: NS.rs + 'Structure',
  Association: NS.rs + 'Association',
  Element: NS.rs + 'Element',
  Period: NS.rs + 'Period',
  Unit: NS.rs + 'Unit',
  Entity: NS.rs + 'Entity',
  // rs: predicates
  element: NS.rs + 'element',
  period: NS.rs + 'period',
  unit: NS.rs + 'unit',
  entity: NS.rs + 'entity',
  factSet: NS.rs + 'factSet',
  numericValue: NS.rs + 'numericValue',
  stringValue: NS.rs + 'stringValue',
  contentType: NS.rs + 'contentType',
  decimals: NS.rs + 'decimals',
  // A fact's provenance, as xbrlkit writes it: PROV-O where PROV-O has the
  // word, the rs vocabulary for the kind and the content hash.
  sourceKind: NS.rs + 'sourceKind',
  contentHash: NS.rs + 'contentHash',
  hadPrimarySource: NS.prov + 'hadPrimarySource',
  wasAttributedTo: NS.prov + 'wasAttributedTo',
  dimension: NS.rs + 'dimension',
  axis: NS.rs + 'axis',
  member: NS.rs + 'member',
  isExplicit: NS.rs + 'isExplicit',
  typedValue: NS.rs + 'typedValue',
  blockType: NS.rs + 'blockType',
  associationType: NS.rs + 'associationType',
  preferredLabel: NS.rs + 'preferredLabel',
  preferredLabelRole: NS.rs + 'preferredLabelRole',
  hasAssociation: NS.rs + 'hasAssociation',
  roleUri: NS.rs + 'roleUri',
  structure: NS.rs + 'structure',
  structureName: NS.rs + 'structureName',
  structureOrder: NS.rs + 'structureOrder',
  abstract: NS.rs + 'abstract',
  monetary: NS.rs + 'monetary',
  itemType: NS.rs + 'itemType',
  legalName: NS.rs + 'legalName',
  country: NS.rs + 'country',
  // skos:
  prefLabel: NS.skos + 'prefLabel',
  // xlink:
  from: NS.xlink + 'from',
  to: NS.xlink + 'to',
  role: NS.xlink + 'role',
  // xbrli:
  instant: NS.xbrli + 'instant',
  startDate: NS.xbrli + 'startDate',
  endDate: NS.xbrli + 'endDate',
  periodType: NS.xbrli + 'periodType',
  balance: NS.xbrli + 'balance',
  measure: NS.xbrli + 'measure',
  // link:
  order: NS.link + 'order',
  weight: NS.link + 'weight',
  // The ledger behind a report's frozen figures (`<report>#lineage`), as the
  // platform writes it: PROV-O for the skeleton, rs: for the rows. A fact
  // `prov:wasDerivedFrom` a contribution per account; a contribution
  // `prov:hadMember` every line under that account in the figure's window.
  wasDerivedFrom: NS.prov + 'wasDerivedFrom',
  hadMember: NS.prov + 'hadMember',
  wasGeneratedBy: NS.prov + 'wasGeneratedBy',
  wasAssociatedWith: NS.prov + 'wasAssociatedWith',
  comment: NS.rdfs + 'comment',
  Contribution: NS.rs + 'Contribution',
  LedgerEntity: NS.rs + 'LedgerEntity',
  Account: NS.rs + 'Account',
  LineItem: NS.rs + 'LineItem',
  Entry: NS.rs + 'Entry',
  Transaction: NS.rs + 'Transaction',
  Event: NS.rs + 'Event',
  Agent: NS.rs + 'Agent',
  substantiates: NS.rs + 'substantiates',
  account: NS.rs + 'account',
  entry: NS.rs + 'entry',
  transaction: NS.rs + 'transaction',
  reversalOf: NS.rs + 'reversalOf',
  reversedBy: NS.rs + 'reversedBy',
  adjustsEntity: NS.rs + 'adjustsEntity',
  parentEntity: NS.rs + 'parentEntity',
  obligatedBy: NS.rs + 'obligatedBy',
  discharges: NS.rs + 'discharges',
  replaces: NS.rs + 'replaces',
  flowConcept: NS.rs + 'flowConcept',
  debit: NS.rs + 'debit',
  credit: NS.rs + 'credit',
  amount: NS.rs + 'amount',
  priorBalance: NS.rs + 'priorBalance',
  postingDate: NS.rs + 'postingDate',
  transactionDate: NS.rs + 'transactionDate',
  dueDate: NS.rs + 'dueDate',
  occurredAt: NS.rs + 'occurredAt',
  postedAt: NS.rs + 'postedAt',
  frozenAt: NS.rs + 'frozenAt',
  windowStart: NS.rs + 'windowStart',
  windowEnd: NS.rs + 'windowEnd',
  describedFrom: NS.rs + 'describedFrom',
  lineCount: NS.rs + 'lineCount',
  describedLineCount: NS.rs + 'describedLineCount',
  priorLineCount: NS.rs + 'priorLineCount',
  lineOrder: NS.rs + 'lineOrder',
  code: NS.rs + 'code',
  entityRole: NS.rs + 'entityRole',
  entryType: NS.rs + 'entryType',
  entryNumber: NS.rs + 'entryNumber',
  recordedBy: NS.rs + 'recordedBy',
  entryStatus: NS.rs + 'entryStatus',
  memo: NS.rs + 'memo',
  adjustmentKind: NS.rs + 'adjustmentKind',
  transactionType: NS.rs + 'transactionType',
  currency: NS.rs + 'currency',
  merchantName: NS.rs + 'merchantName',
  referenceNumber: NS.rs + 'referenceNumber',
  eventType: NS.rs + 'eventType',
  eventCategory: NS.rs + 'eventCategory',
  eventClass: NS.rs + 'eventClass',
  eventAction: NS.rs + 'eventAction',
  eventStatus: NS.rs + 'eventStatus',
  agentType: NS.rs + 'agentType',
  dimensionMember: NS.rs + 'dimensionMember',
  lineDescription: NS.rs + 'lineDescription',
  category: NS.rs + 'category',
  source: NS.rs + 'source',
} as const

/**
 * Prefixes for compacting concept IRIs to `prefix:Local`. Order matters — the
 * most specific namespace must come first, so `disclosures:` wins over
 * `rs-gaap:` and `rs-gaap:` over `rs:`.
 */
const PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['disclosures', 'https://robosystems.ai/taxonomy/rs-gaap/disclosures/v1/'],
  ['rs-gaap', NS.rsgaap],
  ['us-gaap', 'http://fasb.org/us-gaap/'],
  ['dei', 'http://xbrl.sec.gov/dei/'],
  ['rs', NS.rs],
  ['skos', NS.skos],
  ['xbrli', NS.xbrli],
  ['xlink', NS.xlink],
  ['link', NS.link],
  ['iso4217', NS.iso4217],
]

/**
 * A tenant's own extension taxonomy, whose prefix IS its single path segment
 * (`…/taxonomy/driftline/InventoryRawMaterials` → `driftline:…`). The table
 * above cannot list these: there is one namespace per tenant, minted when the
 * tenant is. Checked after the table, and its single-segment shape can never
 * shadow an entry there — every framework namespace is a deeper path.
 */
const TENANT_TAXONOMY_RE = /^https:\/\/robosystems\.ai\/taxonomy\/([^/]+)\/([^/#]+)$/

/**
 * Prefixes a document declares for itself (its JSON-LD `@context`), as
 * `[prefix, namespace]` pairs. A report read from a company's own document
 * names its concepts in a namespace only that document knows.
 */
export type DocumentPrefixes = ReadonlyArray<readonly [string, string]>

/**
 * Compact a concept IRI to `prefix:Local` (e.g. `rs-gaap:Assets`).
 *
 * A namespace names an IRI only when it is the whole of it up to the local name:
 * the table's own entries first, then the tenant rule, then the prefixes the
 * document declares. A table entry that is merely a parent path (a taxonomy's
 * root, over the namespace of one year's release) comes after all of those, and
 * the release year is no part of the name: `us-gaap:Assets`, whatever the year.
 */
export function qname(iri: string, documentPrefixes: DocumentPrefixes = []): string {
  let underParent: string | null = null
  for (const [prefix, ns] of PREFIXES) {
    if (!iri.startsWith(ns)) continue
    const local = iri.slice(ns.length)
    if (!/[/#]/.test(local)) return `${prefix}:${local}`
    underParent ??= `${prefix}:${local.replace(/^\d{4}(?:-\d{2}-\d{2})?[/#]/, '')}`
  }
  const tenant = TENANT_TAXONOMY_RE.exec(iri)
  if (tenant) {
    return `${tenant[1]}:${tenant[2]}`
  }
  for (const [prefix, ns] of documentPrefixes) {
    if (!iri.startsWith(ns)) continue
    const local = iri.slice(ns.length)
    if (local && !/[/#]/.test(local)) return `${prefix}:${local}`
  }
  if (underParent) return underParent
  const slash = iri.lastIndexOf('/')
  const hash = iri.lastIndexOf('#')
  return iri.slice(Math.max(slash, hash) + 1)
}

/**
 * Readable concept name from a local name when no `skos:prefLabel` is present —
 * splits CamelCase into words (`AssetsCurrent` → `Assets Current`). A graceful
 * fallback for bundles that predate label emit.
 */
export function humanize(iri: string): string {
  const local = qname(iri).split(':').pop() ?? iri
  return local.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, ' ')
}

/**
 * XBRL standard labels tag structural elements with a bracketed role suffix —
 * `Land [Member]`, `Operating Expenses [Abstract]`, and likewise `[Axis]`,
 * `[Table]`, `[Line Items]`, `[Domain]`, `[Roll Forward]`, `[Text Block]`. That
 * tag is metadata, not part of the display name, so strip a trailing one. If
 * stripping would empty the label (a label that is only the tag), keep the
 * original.
 */
// The leading `\s*` is deliberately absent: paired with the `$` anchor it made
// the match quadratic in the length of a run of spaces (CodeQL js/polynomial-redos
// — 40k spaces took ~860ms), and it was redundant anyway because
// `stripRoleSuffix` trims the result.
const ROLE_SUFFIX_RE =
  /\[(?:Abstract|Axis|Member|Table|Line Items|Domain|Roll Forward|Roll Up|Text Block|Policy Text Block|Table Text Block|Extensible List|Extensible Enumeration|Flag)\]\s*$/i
export function stripRoleSuffix(label: string): string {
  const stripped = label.replace(ROLE_SUFFIX_RE, '').trim()
  return stripped || label
}

/**
 * A large text-block / policy fact whose HTML (or plain-text) body is too big to
 * store inline, so the platform externalizes it to the public CDN and the fact's
 * value is the URL (`…/fact_<hash>.html` or `.txt`). The renderer fetches and
 * embeds these instead of printing the raw link.
 */
export function isExternalFactUrl(value: string | null | undefined): boolean {
  return !!value && /^https?:\/\/\S+\/fact_[0-9a-f]+\.(html|txt)$/i.test(value)
}

/** Stable display order for the canonical statement blocks; others fall after. */
export const BLOCK_ORDER: Record<string, number> = {
  balance_sheet: 0,
  income_statement: 1,
  cash_flow_statement: 2,
  equity_statement: 3,
}

/** Friendly section headings keyed by block type. */
export const BLOCK_TITLES: Record<string, string> = {
  balance_sheet: 'Balance Sheet',
  income_statement: 'Income Statement',
  cash_flow_statement: 'Cash Flow Statement',
  equity_statement: 'Statement of Changes in Equity',
}

/**
 * A unit's measure in compact form. A measure written as an IRI is compacted like
 * any other; one already compact (`iso4217:USD/xbrli:shares`) keeps both its sides.
 */
export function measureOf(value: string): string {
  return value.includes('://') ? qname(value) : value
}

/**
 * A unit's name for display, from its compacted measure: the local part of each
 * side (`iso4217:EUR/xbrli:shares` → `EUR/shares`).
 */
export function unitLabelOf(measure: string): string {
  return measure
    .split('/')
    .map((part) => part.split(':').pop() ?? part)
    .join('/')
}
