// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: which GitHub login claimed with which email.

import {
  buyerHistoryLeftKey,
  buyerHistoryLoginKey,
  buyerHistoryOfPrefix,
  buyerLoginKey,
  buyerOfKey,
  buyerOfPrefix,
  FORGOTTEN_BUYER_LOGIN,
} from '../kv-keys'
import { isValidGithubUsername } from '../username'
import { sha256Hex } from '../workflow/workflow-id'
import { buyerHistoryGuard } from './claim-guard'

interface LoginMetadata {
  generation: number
}

/** Null for an email that is absent or blank, so purchases with none never share an entry. */
export async function emailHash(email: string | null): Promise<string | null> {
  const address = email?.trim().toLowerCase()
  return address ? sha256Hex(address) : null
}

/** The login that last claimed a purchase made with this email, null when none has. */
export async function recallLogin(
  env: CloudflareBindings,
  email: string | null,
): Promise<string | null> {
  const hash = await emailHash(email)
  if (hash === null) return null
  const { value: login, metadata } =
    await env.ENTITLEMENTS.getWithMetadata<LoginMetadata>(buyerLoginKey(hash))
  if (login !== null) {
    if (!isValidGithubUsername(login)) return null
    const { generation, pending } = await buyerHistoryGuard(
      env, 'left', login,
    ).buyerDeparture()
    const claimedGeneration = metadata === null ? 0 : metadata.generation
    return !pending && claimedGeneration === generation ? login : null
  }
  const history = await env.ENTITLEMENTS.get(buyerHistoryLoginKey(hash))
  if (!isValidGithubUsername(history)) return null
  // KV can still answer with a cached miss after a claim or a departure.
  const [claimed, left, leftInKv] = await Promise.all([
    buyerHistoryGuard(env, 'claimed', hash).hasBlockedBuyerHistory(),
    buyerHistoryGuard(env, 'left', history).hasBlockedBuyerHistory(),
    env.ENTITLEMENTS.get(buyerHistoryLeftKey(history)),
  ])
  return claimed || left || leftInKv !== null ? null : history
}

export async function rememberLogin(
  env: CloudflareBindings,
  email: string | null,
  login: string,
  canRemember?: () => Promise<boolean>,
): Promise<boolean> {
  const hash = await emailHash(email)
  if (hash === null) return false
  // Read the generation before the ledger. A refund can invalidate this write between the two,
  // and a grant whose ledger entry was already withdrawn must never write for the new generation.
  const { generation, pending } = await buyerHistoryGuard(
    env, 'left', login,
  ).buyerDeparture()
  if (pending || (canRemember && !(await canRemember()))) return false
  await buyerHistoryGuard(env, 'claimed', hash).blockBuyerHistory()
  // The entry `forgetLogin` searches by goes first, so a login that can be recalled can be forgotten.
  await env.ENTITLEMENTS.put(buyerOfKey(login, hash), '1')
  await env.ENTITLEMENTS.put(buyerLoginKey(hash), login, {
    metadata: { generation },
  })
  return true
}

/** Forget every email that led to this login. An email whose buyer has since claimed as another stays. */
export async function forgetLogin(
  env: CloudflareBindings,
  login: string,
): Promise<void> {
  const guard = buyerHistoryGuard(env, 'left', login)
  const { generation } = await guard.buyerDeparture()
  // A resumed workflow may have already run its GitHub step before it began fencing departures.
  if (generation === 0) await guard.blockBuyerHistory()
  // An apply already in flight can still write a historical entry after the index is cleared.
  await env.ENTITLEMENTS.put(buyerHistoryLeftKey(login), '1')
  await forgetIndexed(
    env.ENTITLEMENTS,
    login,
    buyerOfPrefix(login),
    buyerLoginKey,
    generation || 1,
  )
  await forgetIndexed(env.ENTITLEMENTS, login, buyerHistoryOfPrefix(login), buyerHistoryLoginKey)
}

async function forgetIndexed(
  kv: KVNamespace,
  login: string,
  prefix: string,
  keyForHash: (hash: string) => string,
  generation?: number,
): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await kv.list({ prefix, cursor })
    for (const { name } of page.keys) {
      const key = keyForHash(name.slice(prefix.length))
      const { value: held, metadata } = generation === undefined
        ? { value: await kv.get(key), metadata: null }
        : await kv.getWithMetadata<LoginMetadata>(key)
      if (
        generation !== undefined &&
        metadata && metadata.generation >= generation &&
        held?.toLowerCase() === login.toLowerCase()
      )
        continue // A fresh claim in the current generation must survive a cleanup retry.
      if (held === null || held.toLowerCase() === login.toLowerCase()) {
        if (generation === undefined) await kv.delete(key)
        else await kv.put(key, FORGOTTEN_BUYER_LOGIN)
      }
      await kv.delete(name)
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
}
