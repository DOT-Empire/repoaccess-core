// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: the lines of an order of several products.

import type { NormalizedEvent } from './types'

/** One product of an order, with the teams it gives. */
export interface OrderLine {
  id: string
  teams: string[]
}

const LINE_ID = '[a-z0-9][a-z0-9-]{0,39}'
const LINE_ID_PATTERN = new RegExp(`^${LINE_ID}$`)
/** `<id>:<paidCents>` or `<id>:<paidCents>:<bundle id>`. */
const ENTRY_PATTERN = new RegExp(`^(${LINE_ID}):[1-9]\\d*(?::${LINE_ID})?$`)
const LINES_KEYS = ['lines', 'lines_2', 'lines_3', 'lines_4', 'lines_5']
const LINES_KEY_PATTERN = /^lines(?:_\d+)?$/
const ENTRIES_PER_KEY = 5

export const isLineId = (value: string): boolean => LINE_ID_PATTERN.test(value)

/**
 * The product ids a payment's metadata lists, in order. `undefined` when it lists none, which is every
 * order of one product sold by `product_id`. `null` when it lists some and any part cannot be read: a
 * partly readable order is never granted in part, because nobody would hear of the rest.
 */
export function readLines(
  metadata: Record<string, unknown> | undefined,
): string[] | null | undefined {
  const keys = Object.keys(metadata ?? {}).filter((key) =>
    LINES_KEY_PATTERN.test(key),
  )
  if (!metadata || keys.length === 0) return undefined
  const ids: string[] = []
  for (const [index, key] of LINES_KEYS.slice(0, keys.length).entries()) {
    const value = metadata[key]
    if (typeof value !== 'string') return null
    const entries = value.split(',')
    const full = entries.length === ENTRIES_PER_KEY
    if (index < keys.length - 1 ? !full : entries.length > ENTRIES_PER_KEY)
      return null
    for (const entry of entries) {
      const id = ENTRY_PATTERN.exec(entry)?.[1]
      if (id === undefined || ids.includes(id)) return null
      ids.push(id)
    }
  }
  return keys.length > LINES_KEYS.length ? null : ids
}

/** The teams each line gives: what `lineTeams` lists for it, else the team named for the add-on. */
export function orderLines(
  ids: string[],
  lineTeams: Record<string, string[]> = {},
): OrderLine[] {
  return ids.map((id) => ({
    id,
    teams: Object.hasOwn(lineTeams, id) ? [...lineTeams[id]] : [`addon-${id}`],
  }))
}

export function teamsOf(lines: Iterable<Pick<OrderLine, 'teams'>>): string[] {
  const teams = new Set<string>()
  for (const line of lines) for (const slug of line.teams) teams.add(slug)
  return [...teams]
}

/** What a refund, dispute or ended access says, as far as ending a line goes. */
type EndingFacts = Pick<NormalizedEvent, 'event_type' | 'is_full_refund'> & {
  line?: string
}

/** Whether an event ends the whole of an order whose lines are `lines`, all of them, ended ones included. */
export function endsOrder(lines: OrderLine[], facts: EndingFacts): boolean {
  return (
    facts.event_type !== 'refund' ||
    facts.is_full_refund === true ||
    lines.length === 1
  )
}

/**
 * The lines of an order that still stand after `refunds`. The site ends a line by this same rule: a full
 * refund or a dispute ends every line, any refund ends the one line of a one-line order, a refund that
 * names a product ends that line, and any other partial refund ends nothing.
 *
 * `lines` is the WHOLE order, never what an earlier refund left of it. Stripe sends an unnamed
 * `charge.refunded` beside every named refund, and judged against one remaining line it would end it.
 */
export function standingLines(
  lines: OrderLine[],
  refunds: EndingFacts[],
): OrderLine[] {
  if (refunds.some((facts) => endsOrder(lines, facts))) return []
  const named = new Set(refunds.map((facts) => facts.line))
  return lines.filter((line) => !named.has(line.id))
}
