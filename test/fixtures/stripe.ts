// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-05: added the payment_intent.succeeded fixtures.
// Modified by DOT-Empire on 2026-12-06: added a claim purchase's payment_intent.succeeded fixture.

import type { WebhookFixture } from './format'

/**
 * Synthetic Stripe fixtures in the canonical format (test/fixtures/format.ts). Raw bytes are
 * verbatim string literals - the route signs and the adapter parses these exact bytes, so they
 * model a live capture without ever round-tripping through JSON.stringify.
 *
 * SYNTHETIC ONLY - no real captured Stripe payloads in core (Pro-isolation). The shapes
 * follow the provider reference: `payment_intent` is the stable correlation key,
 * carried identically on the session and its later refund/dispute.
 */

const CAPTURE_DATE = '2026-06-16'

function fixture(description: string, raw: string): WebhookFixture {
  return {
    provider: 'stripe',
    capture_date: CAPTURE_DATE,
    synthetic: true,
    description,
    raw,
  }
}

/** checkout.session.completed, paid - username via metadata. → payment_success, pi_test_123. */
export const sessionPaid = fixture(
  'checkout.session.completed (paid), github_username in metadata',
  '{"type":"checkout.session.completed","data":{"object":{"payment_status":"paid","payment_intent":"pi_test_123","customer_details":{"email":"buyer@example.com"},"metadata":{"product_id":"prod_ABC","github_username":"octocat"}}}}',
)

/**
 * checkout.session.completed, paid - includes the checkout session id (cs_...) on `object.id`. The
 * success_url redirect carries this id, NOT the payment_intent, so the adapter maps it to
 * redirect_alias_id for the /claim/by-txn session->txn alias (transaction_id stays the pi_).
 */
export const sessionPaidWithSession = fixture(
  'checkout.session.completed (paid) with checkout session id for the redirect alias',
  '{"type":"checkout.session.completed","data":{"object":{"id":"cs_test_abc","payment_status":"paid","payment_intent":"pi_test_123","metadata":{"product_id":"prod_ABC","github_username":"octocat"}}}}',
)

/** checkout.session.completed, paid - username via a github custom field instead of metadata. */
export const sessionPaidCustomField = fixture(
  'checkout.session.completed (paid), github_username in a custom field',
  '{"type":"checkout.session.completed","data":{"object":{"payment_status":"paid","payment_intent":"pi_cf_1","metadata":{"product_id":"prod_ABC"},"custom_fields":[{"key":"github_username","text":{"value":"viacustomfield"}}]}}}',
)

/** checkout.session.completed, NOT paid - gate rejects it → parse returns null. */
export const sessionUnpaid = fixture(
  'checkout.session.completed (unpaid) - payment_status gate',
  '{"type":"checkout.session.completed","data":{"object":{"payment_status":"unpaid","payment_intent":"pi_unpaid"}}}',
)

/**
 * A delayed-notification payment method (a bank debit or a voucher), the two halves of one purchase.
 * The session completes BEFORE the money settles (`payment_status: unpaid`), and Stripe sends
 * `checkout.session.async_payment_succeeded` for the same session once it does. Both carry the full
 * session shape: id, payment_intent, email, product metadata and the github custom field.
 */
const DELAYED_SESSION_FIELDS =
  '"id":"cs_test_delayed","payment_intent":"pi_delayed_1","customer_details":{"email":"buyer@example.com"},"metadata":{"product_id":"prod_ABC"},"custom_fields":[{"key":"github_username","text":{"value":"octocat"}}]'

export const sessionDelayedUnpaid = fixture(
  'checkout.session.completed (unpaid) - delayed payment method, money not settled yet',
  `{"type":"checkout.session.completed","data":{"object":{${DELAYED_SESSION_FIELDS},"payment_status":"unpaid"}}}`,
)

export const sessionDelayedSucceeded = fixture(
  'checkout.session.async_payment_succeeded - the same session once the delayed payment settles',
  `{"type":"checkout.session.async_payment_succeeded","data":{"object":{${DELAYED_SESSION_FIELDS},"payment_status":"paid"}}}`,
)

/** The session shape a paid `completed` would carry for the same purchase - the grant must be identical. */
export const sessionDelayedPaidCompleted = fixture(
  'checkout.session.completed (paid) - same session as the delayed pair, for comparison',
  `{"type":"checkout.session.completed","data":{"object":{${DELAYED_SESSION_FIELDS},"payment_status":"paid"}}}`,
)

export const sessionDelayedFailed = fixture(
  'checkout.session.async_payment_failed - the delayed payment did not settle',
  `{"type":"checkout.session.async_payment_failed","data":{"object":{${DELAYED_SESSION_FIELDS},"payment_status":"unpaid"}}}`,
)

/** checkout.session.completed with nothing to pay (e.g. a 100% discount). */
export const sessionNoPaymentRequired = fixture(
  'checkout.session.completed (no_payment_required)',
  '{"type":"checkout.session.completed","data":{"object":{"id":"cs_test_free","payment_status":"no_payment_required","payment_intent":null,"metadata":{"product_id":"prod_ABC","github_username":"octocat"}}}}',
)

/**
 * A Checkout Session for a recurring price (`mode: subscription`). Core sells one-time access, and a
 * subscription-mode session never carries a `payment_intent` (the first payment belongs to the
 * subscription's invoice), so neither kind below can grant. Paid at checkout, and a free trial, which
 * completes with nothing to pay yet.
 */
const SUBSCRIPTION_SESSION_FIELDS =
  '"id":"cs_test_sub","mode":"subscription","payment_intent":null,"subscription":"sub_test_1","customer_details":{"email":"buyer@example.com"},"metadata":{"product_id":"prod_ABC","github_username":"octocat"}'

export const sessionSubscriptionPaid = fixture(
  'checkout.session.completed (paid) for a subscription - no payment_intent',
  `{"type":"checkout.session.completed","data":{"object":{${SUBSCRIPTION_SESSION_FIELDS},"payment_status":"paid"}}}`,
)

export const sessionSubscriptionTrial = fixture(
  'checkout.session.completed (no_payment_required) for a subscription with a free trial',
  `{"type":"checkout.session.completed","data":{"object":{${SUBSCRIPTION_SESSION_FIELDS},"payment_status":"no_payment_required"}}}`,
)

/**
 * payment_intent.succeeded for a PaymentIntent a seller's own form made, the same payment as
 * sessionPaid (pi_test_123). The seller writes the product, the buyer's email and the GitHub handle
 * into the PaymentIntent's metadata. → payment_success, pi_test_123, no redirect alias.
 */
export const paymentIntentSucceeded = fixture(
  'payment_intent.succeeded (succeeded) with product, email and github_username in metadata',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_test_123","object":"payment_intent","status":"succeeded","amount":5000,"currency":"usd","receipt_email":null,"metadata":{"product_id":"prod_ABC","email":"buyer@example.com","github_username":"octocat"}}}}',
)

/** payment_intent.succeeded with no `metadata.email` - the buyer email falls back to `receipt_email`. */
export const paymentIntentReceiptEmail = fixture(
  'payment_intent.succeeded (succeeded), buyer email only in receipt_email',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_receipt_1","object":"payment_intent","status":"succeeded","amount":5000,"currency":"usd","receipt_email":"receipt@example.com","metadata":{"product_id":"prod_ABC","github_username":"octocat"}}}}',
)

/**
 * payment_intent.succeeded for the same payment as sessionPaid (pi_test_123), with the product and the
 * buyer's email but no GitHub handle, so the grant falls back to a claim the buyer completes. Its
 * refund and dispute are chargeRefundedFull and disputeCreated.
 */
export const paymentIntentNoHandle = fixture(
  'payment_intent.succeeded (succeeded) with product and email but no github_username - a claim purchase',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_test_123","object":"payment_intent","status":"succeeded","amount":5000,"currency":"usd","receipt_email":null,"metadata":{"product_id":"prod_ABC","email":"buyer@example.com"}}}}',
)

/**
 * payment_intent.succeeded for a PaymentIntent a Payment Link's Checkout Session made. It carries no
 * `metadata.product_id`, because the session holds the metadata, so it grants nothing and leaves the
 * instance id to the session's own grant.
 */
export const paymentIntentNoProduct = fixture(
  'payment_intent.succeeded (succeeded) with no metadata.product_id - a Payment Link payment',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_link_1","object":"payment_intent","status":"succeeded","amount":5000,"currency":"usd","receipt_email":null,"metadata":{}}}}',
)

export const paymentIntentEmptyProduct = fixture(
  'payment_intent.succeeded (succeeded) with an empty metadata.product_id',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_empty_1","object":"payment_intent","status":"succeeded","metadata":{"product_id":"","email":"buyer@example.com"}}}}',
)

export const paymentIntentNoMetadata = fixture(
  'payment_intent.succeeded (succeeded) with no metadata object at all',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_nometa_1","object":"payment_intent","status":"succeeded"}}}',
)

/** payment_intent.succeeded whose object is not `status: succeeded` - the status gate rejects it. */
export const paymentIntentProcessing = fixture(
  'payment_intent.succeeded carrying status processing - status gate',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_processing_1","object":"payment_intent","status":"processing","metadata":{"product_id":"prod_ABC","email":"buyer@example.com","github_username":"octocat"}}}}',
)

export const paymentIntentRequiresPaymentMethod = fixture(
  'payment_intent.succeeded carrying status requires_payment_method - status gate',
  '{"type":"payment_intent.succeeded","data":{"object":{"id":"pi_declined_1","object":"payment_intent","status":"requires_payment_method","metadata":{"product_id":"prod_ABC"}}}}',
)

/** A succeeded PaymentIntent with a product but no id - malformed, nothing to key a grant on. */
export const paymentIntentNoId = fixture(
  'payment_intent.succeeded (succeeded) with metadata.product_id but no id',
  '{"type":"payment_intent.succeeded","data":{"object":{"object":"payment_intent","status":"succeeded","metadata":{"product_id":"prod_ABC"}}}}',
)

/** charge.refunded, full (amount_refunded === amount) → refund, is_full_refund true, same pi. */
export const chargeRefundedFull = fixture(
  'charge.refunded (full) - same payment_intent as sessionPaid',
  '{"type":"charge.refunded","data":{"object":{"payment_intent":"pi_test_123","amount":5000,"amount_refunded":5000,"billing_details":{"email":"buyer@example.com"}}}}',
)

/** charge.refunded, partial (amount_refunded < amount) → refund, is_full_refund false. */
export const chargeRefundedPartial = fixture(
  'charge.refunded (partial)',
  '{"type":"charge.refunded","data":{"object":{"payment_intent":"pi_test_123","amount":5000,"amount_refunded":2000}}}',
)

/** charge.dispute.created → chargeback, is_full_refund null, same pi. */
export const disputeCreated = fixture(
  'charge.dispute.created → chargeback',
  '{"type":"charge.dispute.created","data":{"object":{"payment_intent":"pi_test_123","amount":5000}}}',
)
