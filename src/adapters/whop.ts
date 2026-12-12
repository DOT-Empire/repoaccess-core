// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-12: the Whop adapter.

import type { NormalizedEvent, PaymentAdapter, RawRequest } from '../types'

/**
 * Whop adapter, for a webhook pinned to API version 2026-12-09-3 that sends `payment.succeeded`,
 * `refund.created`, `refund.updated`, `dispute.created` and `dispute.updated`.
 *
 * Verification (docs.whop.com/developer/guides/webhooks, the Standard Webhooks scheme): HMAC-SHA256 over
 * `{webhook-id}.{webhook-timestamp}.{raw body}`, keyed by the UTF-8 bytes of the whole `ws_` secret, its
 * prefix included. `webhook-signature` lists one `v1,<base64>` for each active secret, parted by spaces.
 */

const ID_HEADER = 'webhook-id'
const TIMESTAMP_HEADER = 'webhook-timestamp'
const SIGNATURE_HEADER = 'webhook-signature'
const TOLERANCE_SEC = 300

type Fields = Record<string, unknown>

/**
 * The v1 signatures as lowercase hex, which is what the engine compares. It lowercases each candidate
 * first, and that would destroy base64, where letter case carries data.
 */
function v1Signatures(header: string): string[] {
  const signatures: string[] = []
  for (const entry of header.split(' ')) {
    if (!entry.startsWith('v1,')) continue
    try {
      const bytes = Uint8Array.from(atob(entry.slice(3)), (c) =>
        c.charCodeAt(0),
      )
      signatures.push(
        [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''),
      )
    } catch {
      // Not base64, so it is no signature. Another entry may still match.
    }
  }
  return signatures
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asFields(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null ? (value as Fields) : null
}

/** The address the buyer typed at the seller's checkout, else the one on their Whop login. */
function buyerEmail(payment: Fields, whopEmail: unknown): string | null {
  return asString(asFields(payment.metadata)?.email) ?? asString(whopEmail)
}

/**
 * Whether one refund returned the whole payment, or null when the two amounts cannot be compared. Whop
 * sends no running total, so a payment refunded in parts reads as partial on every part, the last one
 * included: `full_refund_only` never revokes on it.
 */
function isFullRefund(refund: Fields, payment: Fields): boolean | null {
  if (typeof refund.amount !== 'number' || typeof payment.total !== 'number')
    return null
  if (refund.currency !== payment.currency) return null
  return refund.amount >= payment.total
}

/** What a verified delivery means: an event to queue, or why there is nothing to do. */
type Outcome = { event: NormalizedEvent } | { nothing: string }

function saleOutcome(payment: Fields): Outcome | null {
  const transactionId = asString(payment.id)
  if (!transactionId) return null
  if (payment.status !== 'paid') return { nothing: 'payment not paid' }
  const productId = asString(payment.product_id)
  if (!productId) return { nothing: 'no product on the payment' }
  return {
    event: {
      event_type: 'payment_success',
      product_id: productId,
      transaction_id: transactionId,
      buyer_email: buyerEmail(payment, payment.customer_email),
      github_username: null,
      is_full_refund: null,
    },
  }
}

function refundOutcome(refund: Fields): Outcome | null {
  // `refund.updated` follows when the money goes back.
  if (refund.status !== 'succeeded') return { nothing: 'no money returned' }
  const payment = asFields(refund.payment)
  const transactionId = asString(payment?.id)
  if (!payment || !transactionId) return null
  return {
    event: {
      event_type: 'refund',
      product_id: asString(asFields(payment.product)?.id) ?? '',
      transaction_id: transactionId,
      buyer_email: buyerEmail(payment, asFields(payment.user)?.email),
      github_username: null,
      is_full_refund: isFullRefund(refund, payment),
    },
  }
}

function disputeOutcome(dispute: Fields, status: string): Outcome | null {
  // An inquiry moves no money. One that turns into a chargeback arrives as `dispute.updated`.
  if (dispute.inquiry === true || status.startsWith('warning_'))
    return { nothing: 'not a formal dispute' }
  if (status === 'won') return { nothing: 'dispute won' }
  const transactionId = asString(asFields(dispute.payment)?.id)
  if (!transactionId) return null
  return {
    event: {
      event_type: 'chargeback',
      product_id: asString(dispute.product_id) ?? '',
      transaction_id: transactionId,
      buyer_email: asString(asFields(dispute.buyer)?.email),
      github_username: null,
      is_full_refund: null,
    },
  }
}

/** Null is a delivery that should have meant something and cannot be read, which the route answers 400. */
function outcomeOf(type: string, data: Fields): Outcome | null {
  const status = asString(data.status)
  switch (type) {
    case 'payment.succeeded':
      return status ? saleOutcome(data) : null
    case 'refund.created':
    case 'refund.updated':
      return status ? refundOutcome(data) : null
    case 'dispute.created':
    case 'dispute.updated':
      return status ? disputeOutcome(data, status) : null
    default:
      // Whop switches off a webhook whose deliveries keep failing, and sales with it, so an event
      // nobody here needs is acknowledged rather than refused.
      return { nothing: 'not a sale, refund or dispute' }
  }
}

function readDelivery(
  raw: RawRequest,
): { type: string; outcome: Outcome } | null {
  let body: Fields | null
  try {
    body = asFields(JSON.parse(raw.bodyText))
  } catch {
    return null
  }
  const type = asString(body?.type)
  const data = asFields(body?.data)
  if (!type || !data) return null
  const outcome = outcomeOf(type, data)
  return outcome && { type, outcome }
}

export const whop: PaymentAdapter = {
  name: 'whop',

  verification: {
    kind: 'hmac',
    algo: 'SHA-256',
    // Widened here rather than declared on the deployer's env type, for the reason given at
    // `outboundSigningSecret` in events.ts: a deployer who sells only through Stripe never sets it.
    secret: (env) =>
      (env as CloudflareBindings & { WHOP_WEBHOOK_SECRET?: string })
        .WHOP_WEBHOOK_SECRET,
    canonical: (raw) =>
      [
        raw.headers.get(ID_HEADER) ?? '',
        raw.headers.get(TIMESTAMP_HEADER) ?? '',
        raw.bodyText,
      ].join('.'),
    extract: (headers) => ({
      signature: v1Signatures(headers.get(SIGNATURE_HEADER) ?? ''),
      ts: headers.get(TIMESTAMP_HEADER) ?? undefined,
    }),
    toleranceSec: TOLERANCE_SEC,
  },

  handle: async (raw) => {
    const delivery = readDelivery(raw)
    if (!delivery || !('nothing' in delivery.outcome)) return null
    console.log(
      JSON.stringify({
        level: 'info',
        msg: 'whop webhook acknowledged, nothing to do',
        event_type: delivery.type,
        reason: delivery.outcome.nothing,
      }),
    )
    return new Response('ok', { status: 200 })
  },

  parse: (raw) => {
    const delivery = readDelivery(raw)
    return delivery && 'event' in delivery.outcome
      ? delivery.outcome.event
      : null
  },
}
