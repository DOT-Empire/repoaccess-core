// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: which GitHub login claimed with which email.

import { buyerLoginKey, buyerOfKey, buyerOfPrefix } from '../kv-keys'
import { isValidGithubUsername } from '../username'
import { sha256Hex } from '../workflow/workflow-id'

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
  return isValidGithubUsername(login) ? login : null
}

export async function rememberLogin(
  env: CloudflareBindings,
  email: string | null,
  login: string,
): Promise<void> {
  const hash = await emailHash(email)
  if (hash === null) return
  // The entry `forgetLogin` searches by goes first, so a login that can be recalled can be forgotten.
  await env.ENTITLEMENTS.put(buyerOfKey(login, hash), '1')
  await env.ENTITLEMENTS.put(buyerLoginKey(hash), login)
}

/** Forget every email that led to this login. An email whose buyer has since claimed as another stays. */
export async function forgetLogin(
  env: CloudflareBindings,
  login: string,
): Promise<void> {
  const prefix = buyerOfPrefix(login)
  let cursor: string | undefined
  do {
    const page = await env.ENTITLEMENTS.list({ prefix, cursor })
    for (const { name } of page.keys) {
      const loginKey = buyerLoginKey(name.slice(prefix.length))
      const held = await env.ENTITLEMENTS.get(loginKey)
      // An entry this location cannot see yet reads as absent, and must go too.
      if (held === null || held.toLowerCase() === login.toLowerCase())
        await env.ENTITLEMENTS.delete(loginKey)
      await env.ENTITLEMENTS.delete(name)
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
}
