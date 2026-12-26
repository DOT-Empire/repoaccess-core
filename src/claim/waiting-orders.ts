// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: which orders wait on a claim under which email.

import { CLAIM_TTL_SEC, waitingKey, waitingPrefix } from '../kv-keys'
import { emailHash } from './remembered-login'

export interface WaitingOrder {
  adapter: string
  txn: string
}

/** List a pending claim under its buyer's email. An order with no email is listed nowhere. */
export async function markWaiting(
  env: CloudflareBindings,
  email: string | null,
  adapter: string,
  txn: string,
): Promise<void> {
  const hash = await emailHash(email)
  if (hash === null) return
  await env.ENTITLEMENTS.put(waitingKey(hash, adapter, txn), '1', {
    expirationTtl: CLAIM_TTL_SEC,
  })
}

export async function clearWaiting(
  env: CloudflareBindings,
  email: string | null,
  adapter: string,
  txn: string,
): Promise<void> {
  const hash = await emailHash(email)
  if (hash !== null)
    await env.ENTITLEMENTS.delete(waitingKey(hash, adapter, txn))
}

/** Every order the store lists as waiting under an email's hash. A new one can take a minute to show. */
export async function listWaiting(
  env: CloudflareBindings,
  hash: string,
): Promise<WaitingOrder[]> {
  const prefix = waitingPrefix(hash)
  const orders: WaitingOrder[] = []
  let cursor: string | undefined
  do {
    const page = await env.ENTITLEMENTS.list({ prefix, cursor })
    for (const { name } of page.keys) {
      // A Workflow id takes no colon, so an adapter's name holds none. A transaction id may.
      const [adapter, ...txn] = name.slice(prefix.length).split(':')
      orders.push({ adapter, txn: txn.join(':') })
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
  return orders
}
