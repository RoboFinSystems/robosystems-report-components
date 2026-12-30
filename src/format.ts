/**
 * Pure formatting helpers shared by the projection and the components. No React
 * here, so the projection can depend on it without pulling in a renderer.
 */
import type { ElementInfo, NumericKind, PeriodInfo, UnitInfo } from './model'

/**
 * Accounting-style money: negatives in parentheses, no sign, an em-dash for
 * absent values. Matches the RoboLedger statement renderer.
 */
export function formatMoney(
  value: number | null | undefined,
  opts: { currencySymbol?: string } = {}
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  const symbol = opts.currencySymbol ?? '$'
  const abs = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return value < 0 ? `${symbol}(${abs})` : `${symbol}${abs}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2024-03-31` → `Mar 31, 2024`. Falls back to the raw string if unparseable. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return iso
  const [, year, month, day] = m
  const idx = Number(month) - 1
  return `${MONTHS[idx] ?? month} ${Number(day)}, ${year}`
}

/**
 * Humanize an ISO-8601 duration value (`P10Y` → "10 years", `P1Y6M` → "1 year 6
 * months", `P30D` → "30 days"), or null when the string is not a duration — so a
 * non-numeric fact that happens to start with "P" (a company name) is untouched.
 * XBRL `durationItemType` facts (debt maturities, lease terms) arrive as these
 * strings in the text path.
 */
export function humanizeDuration(value: string | null | undefined): string | null {
  if (!value) return null
  const m =
    /^(-)?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value.trim()
    )
  if (!m) return null
  const [, sign, y, mo, w, d, h, min, s] = m
  const parts: string[] = []
  const push = (n: string | undefined, unit: string): void => {
    if (n) parts.push(`${n} ${unit}${Number(n) === 1 ? '' : 's'}`)
  }
  push(y, 'year')
  push(mo, 'month')
  push(w, 'week')
  push(d, 'day')
  push(h, 'hour')
  push(min, 'minute')
  push(s, 'second')
  if (!parts.length) return null
  return `${sign ?? ''}${parts.join(' ')}`
}

/**
 * A date a fact states as its value (`2030-08-13`, a maturity date) → `Aug 13,
 * 2030`, or null when the text is anything else.
 */
export function formatDateValue(value: string | null | undefined): string | null {
  const text = value?.trim() ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? formatDate(text) : null
}

/** A human description of a period — "As of …" for instants, a span for durations. */
export function formatPeriod(period: PeriodInfo): string {
  if (period.type === 'instant') {
    return `As of ${formatDate(period.instant ?? period.end)}`
  }
  return `${formatDate(period.startDate)} – ${formatDate(period.endDate ?? period.end)}`
}

/** The effective numeric kind of an element (explicit, else derived from monetary). */
export function numericKindOf(el: ElementInfo): NumericKind {
  return el.numericKind ?? (el.monetary ? 'monetary' : 'other')
}

/** Common currency symbols by ISO-4217 code; null for a non-currency unit. */
const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CNY: '¥',
  CHF: 'CHF ',
  CAD: 'CA$',
  AUD: 'A$',
  HKD: 'HK$',
  INR: '₹',
  KRW: '₩',
}

/**
 * A display prefix for a monetary unit measure (`iso4217:USD` → `$`), else null.
 * Unknown currencies fall back to their code (`CHF `, `SEK `) rather than a wrong
 * dollar sign — this is what fixes non-USD facts rendering as `$`.
 */
export function currencySymbolFor(measure: string | null | undefined): string | null {
  if (!measure) return null
  // An amount per something (`iso4217:EUR/xbrli:shares`) is in the currency
  // before the slash.
  const code = (measure.split('/')[0].split(':').pop() ?? '').toUpperCase()
  if (CURRENCY_SYMBOLS[code]) return CURRENCY_SYMBOLS[code]
  // A currency-shaped code (3 letters) we don't have a glyph for → code prefix.
  return /^[A-Z]{3}$/.test(code) ? `${code} ` : null
}

/**
 * The symbol a value is printed with. A fact that states no unit falls back to
 * `$`; one whose unit is not a currency we can read takes none, never a wrong
 * dollar sign. A plain decimal takes one only from an ISO currency, so a
 * quantity (`utr:MWh`) is never printed as money.
 */
export function symbolForUnit(unit: UnitInfo | undefined, kind: NumericKind): string {
  if (kind === 'other' && !/^iso4217:/i.test(unit?.measure ?? '')) return ''
  if (!unit) return '$'
  return unit.symbol ?? currencySymbolFor(unit.measure) ?? ''
}

/** Most decimal places a stated figure carries; a value with more was computed. */
const MAX_STATED_PLACES = 10

/** The decimal places a number is written with, or null when it was never written out. */
function statedPlaces(value: number): number | null {
  for (let places = 0; places <= MAX_STATED_PLACES; places++) {
    if (Number(value.toFixed(places)) === value) return places
  }
  return null
}

export interface ValueFormat {
  /** Drives symbol, scaling opt-out, and decimal places. Defaults to `monetary`. */
  numericKind?: NumericKind
  /** Currency symbol for monetary/per-share values (from the fact's unit). */
  symbol?: string | null
  /** Divide monetary values by this (e.g. 1e6 to show millions); default 1. */
  scaleFactor?: number
  /**
   * Decimal places for a monetary value, when the section's own precision says
   * (a schedule stated in millions to one place; whole dollars with no cents).
   * Default: none when scaled, two when not.
   */
  fractionDigits?: number
}

/**
 * Format a fact value for display: accounting style (negatives in parentheses,
 * em-dash for absent), the fact's own currency symbol (never a hard-coded `$`),
 * and the section scale — with per-share amounts and share counts never rescaled
 * (an EPS of 4.93 stays 4.93 under "in millions"). A `percent` fact stores a
 * decimal fraction, so it is scaled ×100 and suffixed with `%` (0.10 → 10%); a
 * `pure` fact is a bare ratio, shown as a plain decimal (no `%`).
 * An `other` fact (a decimal item type) is never rescaled.
 *
 * Every kind but `monetary` keeps the places the figure states (a par value of
 * 0.00001, a 3.625% coupon); the places below are the fewest shown, and the most
 * only for a computed value with no end of digits. A monetary value follows the
 * section's scale, except that a figure is never printed as 0 unless it is 0.
 */
export function formatValue(value: number | null | undefined, fmt: ValueFormat = {}): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  const kind = fmt.numericKind ?? 'monetary'
  const scale = kind === 'monetary' ? (fmt.scaleFactor ?? 1) : 1
  // ×100 leaves binary noise (0.03625 → 3.6249999999999996); 15 digits are exact.
  const scaled = kind === 'percent' ? Number((value * 100).toPrecision(15)) : value / scale

  let minFrac = 0
  let maxFrac = 0
  if (kind === 'perShare') {
    minFrac = maxFrac = 2
  } else if (kind === 'monetary') {
    minFrac = maxFrac = fmt.fractionDigits ?? (scale > 1 ? 0 : 2)
  } else if (kind === 'percent') {
    maxFrac = 2
  } else if (kind === 'pure') {
    maxFrac = 4
  } else if (kind === 'other') {
    // One in a currency (an amount per share whose concept does not say so)
    // reads as money: 3.1 → €3.10.
    maxFrac = 4
    if (fmt.symbol && !Number.isInteger(scaled)) minFrac = 2
  }

  if (kind !== 'monetary') {
    maxFrac = Math.max(maxFrac, statedPlaces(scaled) ?? 0)
  } else if (value !== 0 && Number(scaled.toFixed(maxFrac)) === 0) {
    // Its first two digits: 5,000 in millions is 0.005, not 0.
    maxFrac = Math.min(20, 1 - Math.floor(Math.log10(Math.abs(scaled))))
  }

  const abs = Math.abs(scaled).toLocaleString('en-US', {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: maxFrac,
  })
  const inCurrency = kind === 'monetary' || kind === 'perShare' || kind === 'other'
  const symbol = inCurrency ? (fmt.symbol ?? '') : ''
  const suffix = kind === 'percent' ? '%' : ''
  return scaled < 0 ? `${symbol}(${abs}${suffix})` : `${symbol}${abs}${suffix}`
}
