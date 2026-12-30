/** Reading a fact's `decimals`: which of two statements is exact, and how far one may be off. */
import type { Fact } from './model'

/** `decimals` as a number: `INF` is exact, an unstated precision below every stated one. */
export function precisionOf(decimals: string | null): number {
  if (decimals === null) return -Infinity
  if (decimals.trim().toUpperCase() === 'INF') return Infinity
  const places = Number(decimals)
  return Number.isNaN(places) ? -Infinity : places
}

/** Whether `a` states a value more precisely than `b`. */
export function morePrecise(a: string | null, b: string | null): boolean {
  return precisionOf(a) > precisionOf(b)
}

/** How far a stated value may be from the true one: half a unit at its last place. */
export function roundingOf(fact: Fact | null): number {
  const places = precisionOf(fact?.decimals ?? null)
  return Number.isFinite(places) ? 0.5 * 10 ** -places : 0
}
