// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-26: the login that claimed with an email is kept under two keys, and
// a pending claim is listed under its email.

// Centralized ENTITLEMENTS key builders + TTL. Shared by the grant/revoke workflow and
// the claim flow so the wire formats can never drift apart.

export const CLAIM_TTL_SEC = 30 * 24 * 60 * 60 // 30 days

// 180 days - covers the refund window + the ~120d card-chargeback window, and bounds KV accumulation
// so records don't grow unbounded.
export const GRANT_TTL_SEC = 180 * 24 * 60 * 60

// 24 hours - a terminal grant-failure marker so a buyer returning to /claim/by-txn within a day sees
// the `failed` state instead of perpetual `pending`. Deliberately short: this is a transient,
// best-effort UX signal; the authoritative failure record is the emitted access.failed event.
export const FAIL_TTL_SEC = 24 * 60 * 60

// 5 minutes - a short-lived "claim completing" marker written when a buyer submits a handle, so
// /claim/by-txn shows the polling `pending` view (not a 302 back to the still-present claim form) while
// the async grant runs. Only needs to bridge the ~1.5s grant + the ~60s KV miss-cache window; the
// workflow clears it on any terminal/fallback outcome, and this TTL is the backstop so it never lingers.
export const CLAIM_SUBMITTED_TTL_SEC = 5 * 60

/** Grant correlation record - 180d TTL, also deleted on revoke. */
export const grantKey = (adapter: string, txn: string) =>
  `grant:${adapter}:${txn}`

/** Pending claim by single-use token. */
export const claimKey = (token: string) => `claim:${token}`

/** Reverse index so revoke can find a still-pending claim by transaction (KV can't query by value). */
export const claimIndexKey = (adapter: string, txn: string) =>
  `claim_txn:${adapter}:${txn}`

/**
 * A pending claim, found by the hex SHA-256 of its buyer's trimmed lower-case email. Written with the
 * claim, for as long, and removed with it. Value `1`.
 */
export const waitingKey = (emailHash: string, adapter: string, txn: string) =>
  `${waitingPrefix(emailHash)}${adapter}:${txn}`

export const waitingPrefix = (emailHash: string) => `waiting:${emailHash}:`

/**
 * Terminal grant-failure marker, keyed by transaction so /claim/by-txn can show a `failed` state for a
 * doomed transaction instead of looping on `pending`. Value is the coarse, non-sensitive failure code
 * only (never handle/teams/secret). FAIL_TTL_SEC; written by the workflow's terminal-failure paths.
 */
export const failKey = (adapter: string, txn: string) =>
  `fail:${adapter}:${txn}`

/**
 * Short-lived "claim completing" marker, keyed by transaction. Written by `completeClaim` on a
 * successful grant enqueue; read by `resolveByTxn` (BEFORE the claim key) so a just-submitted claim
 * shows the polling "setting up" page instead of bouncing back to the still-present claim form.
 * Existence is all that matters (the value is a fixed sentinel; never handle/teams/secret). Cleared by
 * the workflow on any terminal/fallback outcome; CLAIM_SUBMITTED_TTL_SEC is the backstop.
 */
export const claimSubmittedKey = (adapter: string, txn: string) =>
  `claim_submitted:${adapter}:${txn}`

/**
 * Alias index: a merchant redirect id (e.g. Stripe checkout session id cs_...) -> transaction_id, so
 * /claim/by-txn resolves a redirect whose id differs from the claim/grant key. GRANT_TTL_SEC so it
 * outlives both the claim and the grant window. Adapters whose redirect id IS the transaction_id
 * write no alias.
 */
export const sessionTxnKey = (adapter: string, id: string) =>
  `session_txn:${adapter}:${id}`

/**
 * The GitHub login that claimed with an email, under the hex SHA-256 of the trimmed lower-case address.
 * It never expires. These two keys live in KV and are not the buyer's ledger, which is a `CLAIM_GUARD`
 * object named `buyer:{login}`.
 */
export const buyerLoginKey = (emailHash: string) => `buyer_login:${emailHash}`

/** The same fact from the login's side, so every email that led to a login can be found. Value `1`. */
export const buyerOfKey = (login: string, emailHash: string) =>
  `${buyerOfPrefix(login)}${emailHash}`

export const buyerOfPrefix = (login: string) =>
  `buyer_of:${login.toLowerCase()}:`

// The backfill writes these separate keys. A direct claim or a cleared direct login takes priority.
export const buyerHistoryLoginKey = (emailHash: string) =>
  `buyer_history_login:${emailHash}`

export const buyerHistoryOfPrefix = (login: string) =>
  `buyer_history_of:${login.toLowerCase()}:`

export const buyerHistoryLeftKey = (login: string) =>
  `buyer_history_left:${login.toLowerCase()}`

export const FORGOTTEN_BUYER_LOGIN = '-'
