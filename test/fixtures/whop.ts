// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-12: synthetic Whop webhook fixtures and the signer that delivers them.

import type { WebhookFixture } from './format'
import { hmacHex } from '../helpers'

/**
 * Synthetic Whop fixtures in the canonical format (test/fixtures/format.ts). The shapes follow Whop's
 * OpenAPI file for webhooks pinned to API version 2026-12-09-3, trimmed to the fields the adapter reads
 * and the ones beside them a careless reader could take instead. Every id and address is made up.
 */

const CAPTURE_DATE = '2026-12-12'

function fixture(description: string, raw: string): WebhookFixture {
  return {
    provider: 'whop',
    capture_date: CAPTURE_DATE,
    synthetic: true,
    description,
    raw,
  }
}

/** One event as Whop wraps it. `data` is verbatim JSON text, so the signed bytes are never re-serialized. */
function event(type: string, data: string): string {
  return `{"id":"msg_test_1","type":"${type}","api_version":"v1","api_version_date":"2026-12-09-3","timestamp":"2026-12-12T10:00:00.000Z","account_id":"biz_test_1","data":${data}}`
}

/** The seller's own metadata: its `product_id` is the seller's key, never Whop's product. */
const METADATA =
  '"metadata":{"product_id":"prod_sellers_own_key","package":"kit","email":"buyer@example.com","seats":"1"}'

// --- sales ------------------------------------------------------------------------------------------

export const paymentSucceeded = fixture(
  'payment.succeeded (paid) - buyer email in metadata and on the payment',
  event(
    'payment.succeeded',
    `{"id":"pay_test_123","status":"paid","substatus":"succeeded","product_id":"prod_whop_ABC","variant_id":"plan_test_1","customer_email":"whop-login@example.com","total":{"amount":"97.00","currency":"usd","decimals":2,"display_decimals":2},${METADATA}}`,
  ),
)

export const paymentNoMetadata = fixture(
  'payment.succeeded (paid) with null metadata - buyer email only in customer_email',
  event(
    'payment.succeeded',
    '{"id":"pay_test_123","status":"paid","product_id":"prod_whop_ABC","customer_email":"whop-login@example.com","metadata":null}',
  ),
)

export const paymentNoEmail = fixture(
  'payment.succeeded (paid) with no buyer email anywhere',
  event(
    'payment.succeeded',
    '{"id":"pay_test_123","status":"paid","product_id":"prod_whop_ABC","customer_email":null,"metadata":{}}',
  ),
)

export const paymentNoProduct = fixture(
  'payment.succeeded (paid) for a variant with no product',
  event(
    'payment.succeeded',
    `{"id":"pay_test_123","status":"paid","product_id":null,${METADATA}}`,
  ),
)

export const paymentOpen = fixture(
  'payment.succeeded carrying status open - status gate',
  event(
    'payment.succeeded',
    `{"id":"pay_test_123","status":"open","product_id":"prod_whop_ABC",${METADATA}}`,
  ),
)

export const paymentNoId = fixture(
  'payment.succeeded (paid) with no payment id - malformed',
  event(
    'payment.succeeded',
    `{"status":"paid","product_id":"prod_whop_ABC",${METADATA}}`,
  ),
)

export const paymentNoStatus = fixture(
  'payment.succeeded with no status - malformed',
  event(
    'payment.succeeded',
    `{"id":"pay_test_123","product_id":"prod_whop_ABC",${METADATA}}`,
  ),
)

// --- refunds ----------------------------------------------------------------------------------------

/** A refund of pay_test_123, whose total is 97 usd. */
export function refund(
  type: 'refund.created' | 'refund.updated',
  status: string,
  amount = '97.0',
  payment = `{"id":"pay_test_123","total":97.0,"usd_total":97.0,"currency":"usd","product":{"id":"prod_whop_ABC","title":"Kit"},"user":{"id":"user_test_1","email":"whop-login@example.com"},${METADATA}}`,
): WebhookFixture {
  return fixture(
    `${type} (${status}), ${amount} usd back`,
    event(
      type,
      `{"id":"ref_test_1","amount":${amount},"currency":"usd","status":"${status}","payment":${payment}}`,
    ),
  )
}

// --- disputes ---------------------------------------------------------------------------------------

/** A dispute of pay_test_123. `inquiry` is Whop's own word for one that is not a formal chargeback. */
export function dispute(
  type: 'dispute.created' | 'dispute.updated',
  status: string,
  inquiry = false,
): WebhookFixture {
  return fixture(
    `${type} (${status}), inquiry ${inquiry}`,
    event(
      type,
      `{"id":"dspt_test_1","status":"${status}","inquiry":${inquiry},"amount":97.0,"currency":"usd","product_id":"prod_whop_ABC","buyer":{"user_id":"user_test_1","email":"whop-login@example.com"},"payment":{"id":"pay_test_123","amount":97.0,"currency":"usd"}}`,
    ),
  )
}

export const disputeNoPayment = fixture(
  'dispute.created with no payment - malformed',
  event(
    'dispute.created',
    '{"id":"dspt_test_1","status":"needs_response","inquiry":false}',
  ),
)

/** An event type the webhook was never meant to send, as a wider selection in the dashboard would. */
export const unrelatedEvent = fixture(
  'membership.activated - not a sale, refund or dispute',
  event('membership.activated', '{"id":"mem_test_1","status":"active"}'),
)

// --- delivery ---------------------------------------------------------------------------------------

/** Whop signs with the UTF-8 bytes of the whole `ws_` string, prefix included. */
export const WHOP_SECRET = 'ws_0000000000000000000000000000test'

const WEBHOOK_ID = 'msg_test_1'

const nowSec = () => Math.floor(Date.now() / 1000)

/** Whop's `v1,<base64>` signature over `{webhook-id}.{webhook-timestamp}.{raw body}`. */
export async function whopSignature(
  raw: string,
  t: number,
  secret = WHOP_SECRET,
): Promise<string> {
  const hex = await hmacHex('SHA-256', secret, `${WEBHOOK_ID}.${t}.${raw}`)
  const bytes = hex.match(/../g)!.map((pair) => parseInt(pair, 16))
  return `v1,${btoa(String.fromCharCode(...bytes))}`
}

/** The POST Whop makes for `raw`, signed with each secret in turn, the way a rotation lists them. */
export async function whopDelivery(
  raw: string,
  {
    t = nowSec(),
    secrets = [WHOP_SECRET],
  }: { t?: number; secrets?: string[] } = {},
): Promise<RequestInit & { headers: Record<string, string> }> {
  const signatures = await Promise.all(
    secrets.map((secret) => whopSignature(raw, t, secret)),
  )
  return {
    method: 'POST',
    body: raw,
    headers: {
      'content-type': 'application/json',
      'webhook-id': WEBHOOK_ID,
      'webhook-timestamp': String(t),
      'webhook-signature': signatures.join(' '),
    },
  }
}
