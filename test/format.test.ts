import { describe, expect, it } from 'vitest'
import {
  currencySymbolFor,
  formatDateValue,
  formatValue,
  humanizeDuration,
  symbolForUnit,
} from '../src/format'

describe('symbolForUnit', () => {
  const unit = (measure: string, symbol: string | null = null) => ({
    id: 'u',
    measure,
    label: measure,
    symbol,
  })

  it('prints a plain decimal as money only when its unit is a currency', () => {
    expect(symbolForUnit(unit('iso4217:EUR'), 'other')).toBe('€')
    expect(symbolForUnit(unit('utr:MWh'), 'other')).toBe('')
    expect(symbolForUnit(undefined, 'other')).toBe('')
  })

  it('keeps the dollar fallback for a monetary fact with no readable unit', () => {
    expect(symbolForUnit(unit('iso4217:GBP', '£'), 'monetary')).toBe('£')
    expect(symbolForUnit(undefined, 'monetary')).toBe('$')
  })
})

describe('formatValue — numeric kinds', () => {
  it('scales a percent fact ×100 and suffixes % (0.10 → 10%)', () => {
    expect(formatValue(0.1, { numericKind: 'percent' })).toBe('10%')
    expect(formatValue(0.1025, { numericKind: 'percent' })).toBe('10.25%')
    // An egregious effective tax rate: −1.069 is −106.9%, not −1.1%.
    expect(formatValue(-1.069, { numericKind: 'percent' })).toBe('(106.9%)')
    expect(formatValue(0.001, { numericKind: 'percent' })).toBe('0.1%')
  })

  it('renders a pure ratio as a plain decimal, never a percentage', () => {
    expect(formatValue(2.5, { numericKind: 'pure' })).toBe('2.5')
    expect(formatValue(0.1, { numericKind: 'pure' })).toBe('0.1')
  })

  it('keeps the places of a plain decimal, and its currency when it has one', () => {
    const eps = { numericKind: 'other', symbol: '€', scaleFactor: 1e6 } as const
    expect(formatValue(1.36, eps)).toBe('€1.36')
    expect(formatValue(3.1, eps)).toBe('€3.10')
    expect(formatValue(-0.04, eps)).toBe('€(0.04)')
    expect(formatValue(12.5, { numericKind: 'other' })).toBe('12.5')
    expect(formatValue(1234, { numericKind: 'other' })).toBe('1,234')
  })

  it('formats monetary values with the unit symbol and section scale', () => {
    expect(formatValue(1234.5, { numericKind: 'monetary', symbol: '$' })).toBe('$1,234.50')
    // In millions → 0 decimals, no fractional noise.
    expect(
      formatValue(157293000000, { numericKind: 'monetary', symbol: '$', scaleFactor: 1e6 })
    ).toBe('$157,293')
    // Non-USD units keep their own symbol (never a hard-coded $).
    expect(formatValue(1000, { numericKind: 'monetary', symbol: '€' })).toBe('€1,000.00')
    // Negatives in accounting parentheses.
    expect(formatValue(-150, { numericKind: 'monetary', symbol: '$' })).toBe('$(150.00)')
  })

  it('never rescales per-share amounts or share counts', () => {
    expect(formatValue(4.93, { numericKind: 'perShare', symbol: '$', scaleFactor: 1e6 })).toBe(
      '$4.93'
    )
    expect(formatValue(24441000000, { numericKind: 'shares', scaleFactor: 1e6 })).toBe(
      '24,441,000,000'
    )
  })

  it('renders absent values as an em-dash', () => {
    expect(formatValue(null)).toBe('—')
    expect(formatValue(undefined)).toBe('—')
  })
})

describe('formatValue: the places a section states', () => {
  it('shows a scaled amount to the places it is given', () => {
    expect(formatValue(33_300_000, { symbol: '$', scaleFactor: 1e6, fractionDigits: 1 })).toBe(
      '$33.3'
    )
    expect(formatValue(-400_000, { symbol: '$', scaleFactor: 1e6, fractionDigits: 1 })).toBe(
      '$(0.4)'
    )
  })

  it('drops the cents from whole dollars when told there are none', () => {
    expect(formatValue(10_000_000, { symbol: '$', fractionDigits: 0 })).toBe('$10,000,000')
    expect(formatValue(10_000_000, { symbol: '$' })).toBe('$10,000,000.00')
  })
})

describe('formatDateValue', () => {
  it('reads a date a fact states as its value', () => {
    expect(formatDateValue('2030-08-13')).toBe('Aug 13, 2030')
  })

  it('leaves anything else alone', () => {
    expect(formatDateValue('Senior secured loan due 2030-08-13')).toBeNull()
    expect(formatDateValue('P10Y')).toBeNull()
    expect(formatDateValue(null)).toBeNull()
  })
})

describe('humanizeDuration', () => {
  it('humanizes ISO-8601 durations', () => {
    expect(humanizeDuration('P10Y')).toBe('10 years')
    expect(humanizeDuration('P1Y')).toBe('1 year')
    expect(humanizeDuration('P12M')).toBe('12 months')
    expect(humanizeDuration('P1Y6M')).toBe('1 year 6 months')
    expect(humanizeDuration('P30D')).toBe('30 days')
    expect(humanizeDuration('PT30M')).toBe('30 minutes')
  })

  it('returns null for non-duration strings so prose facts are untouched', () => {
    expect(humanizeDuration('NVIDIA CORP')).toBeNull()
    expect(humanizeDuration('Promissory Notes')).toBeNull()
    expect(humanizeDuration('P')).toBeNull()
    expect(humanizeDuration(null)).toBeNull()
  })
})

describe('currencySymbolFor', () => {
  it('maps ISO-4217 codes to symbols, falling back to the code (never a wrong $)', () => {
    expect(currencySymbolFor('iso4217:USD')).toBe('$')
    expect(currencySymbolFor('iso4217:EUR')).toBe('€')
    expect(currencySymbolFor('iso4217:GBP')).toBe('£')
    expect(currencySymbolFor('iso4217:SEK')).toBe('SEK ')
    expect(currencySymbolFor('xbrli:shares')).toBeNull()
    expect(currencySymbolFor(null)).toBeNull()
  })
})
