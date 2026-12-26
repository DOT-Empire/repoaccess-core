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

/** Null for an email that is absent or blank, so purchases with none never share an entry. */
async function emailHash(email: string | null): Promise<string | null> {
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
  const login = await env.ENTITLEMENTS.get(buyerLoginKey(hash))
  if (login !== null) return isValidGithubUsername(login) ? login : null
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
): Promise<void> {
  const hash = await emailHash(email)
  if (hash === null) return
  await buyerHistoryGuard(env, 'claimed', hash).blockBuyerHistory()
  // The entry `forgetLogin` searches by goes first, so a login that can be recalled can be forgotten.
  await env.ENTITLEMENTS.put(buyerOfKey(login, hash), '1')
  await env.ENTITLEMENTS.put(buyerLoginKey(hash), login)
}

/** Forget every email that led to this login. An email whose buyer has since claimed as another stays. */
export async function forgetLogin(
  env: CloudflareBindings,
  login: string,
): Promise<void> {
  // An apply already in flight can still write a historical entry after the index is cleared.
  await buyerHistoryGuard(env, 'left', login).blockBuyerHistory()
  await env.ENTITLEMENTS.put(buyerHistoryLeftKey(login), '1')
  await forgetIndexed(
    env.ENTITLEMENTS,
    login,
    buyerOfPrefix(login),
    buyerLoginKey,
    FORGOTTEN_BUYER_LOGIN,
  )
  await forgetIndexed(env.ENTITLEMENTS, login, buyerHistoryOfPrefix(login), buyerHistoryLoginKey)
}

async function forgetIndexed(
  kv: KVNamespace,
  login: string,
  prefix: string,
  keyForHash: (hash: string) => string,
  forgotten?: string,
): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await kv.list({ prefix, cursor })
    for (const { name } of page.keys) {
      const key = keyForHash(name.slice(prefix.length))
      const held = await kv.get(key)
      if (held === null || held.toLowerCase() === login.toLowerCase()) {
        if (forgotten === undefined) await kv.delete(key)
        else await kv.put(key, forgotten)
      }
      await kv.delete(name)
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
}
