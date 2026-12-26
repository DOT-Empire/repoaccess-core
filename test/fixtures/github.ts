// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: a GitHub that remembers its teams, for orders of several products.

import { vi } from 'vitest'

export interface Answer {
  status: number
  body?: unknown
}

/** What GitHub's one-read check answers for a login: the user, and one of the teams it is in. */
export const teamsAnswer = (login: string, teams: string[]): Answer => ({
  status: 200,
  body: {
    data: {
      user: { login },
      organization: {
        teams: { nodes: teams.slice(0, 1).map((slug) => ({ slug })) },
      },
    },
  },
})

/** The login a one-read check asked about, from the call's own body. */
export const askedLogin = (init: unknown): string =>
  (
    JSON.parse(String((init as RequestInit).body)) as {
      variables: { login: string }
    }
  ).variables.login

/**
 * GitHub's answer to the two reads a withdrawal or a failed grant makes that no membership path covers:
 * which teams a login is in, from `members` (`<slug>:<login>`), and whether a team exists, which every
 * team does. Null for any other call.
 */
export function answerRead(
  path: string,
  init: unknown,
  members: Iterable<string> = [],
): Answer | null {
  if (path === '/graphql') {
    const login = askedLogin(init)
    return teamsAnswer(
      login,
      [...members]
        .filter((key) => key.endsWith(`:${login}`))
        .map((key) => key.slice(0, key.indexOf(':'))),
    )
  }
  return /^\/orgs\/[^/]+\/teams\/[^/?]+$/.test(path)
    ? { status: 200, body: {} }
    : null
}

interface GithubOptions {
  /** The organization's teams. A team outside this list does not exist. */
  teams: string[]
  /** GitHub accounts that exist. */
  users?: string[]
  /** Answers one call in place of the state below, when it returns something. */
  override?: (method: string, path: string) => Answer | null | undefined
  /** Runs before a team write is answered, which is where a test lands an event mid-grant. */
  onPut?: (slug: string) => Promise<unknown>
  /** Leaves a new member on a pending invitation instead of making them active at once. */
  invites?: boolean
}

/**
 * GitHub as the worker meets it: teams that exist or do not, members, one pending invitation for each
 * login that carries every team it was asked into, and organization members. A missing team and a
 * missing account both answer a team write 404, as the real one does.
 */
export function fakeGithub(options: GithubOptions) {
  const teams = new Set(options.teams)
  const users = new Set(options.users ?? ['octocat'])
  const members = new Set<string>()
  const orgMembers = new Set<string>()
  const invited = new Map<number, string>()
  const calls: string[] = []
  let nextInvitation = 1
  const teamsOf = (login: string) =>
    [...members]
      .filter((key) => key.endsWith(`:${login}`))
      .map((key) => key.slice(0, key.indexOf(':')))
      .sort()

  async function answer(
    method: string,
    path: string,
    init: unknown,
  ): Promise<Answer> {
    const forced = options.override?.(method, path)
    if (forced) return forced
    if (path === '/graphql') {
      const login = askedLogin(init)
      return teamsAnswer(login, teamsOf(login))
    }
    const membership =
      /^\/orgs\/[^/]+\/teams\/([^/]+)\/memberships\/([^/]+)$/.exec(path)
    if (membership) {
      const [, slug, login] = membership
      const key = `${slug}:${login}`
      if (method === 'PUT') {
        if (!teams.has(slug) || !users.has(login)) return { status: 404 }
        await options.onPut?.(slug)
        members.add(key)
        if (!options.invites) orgMembers.add(login)
        else if (![...invited.values()].includes(login))
          invited.set(nextInvitation++, login)
        return { status: 200, body: { state: 'active' } }
      }
      if (method === 'DELETE') {
        members.delete(key)
        return { status: 204 }
      }
      return { status: members.has(key) ? 200 : 404, body: {} }
    }
    const team = /^\/orgs\/[^/]+\/teams\/([^/?]+)$/.exec(path)
    if (team) return { status: teams.has(team[1]) ? 200 : 404, body: {} }
    if (/^\/orgs\/[^/]+\/teams\?/.test(path))
      return {
        status: 200,
        body: path.endsWith('&page=1')
          ? [...teams].map((slug) => ({ slug }))
          : [],
      }
    if (/^\/orgs\/[^/]+\/invitations\?/.test(path))
      return {
        status: 200,
        body: [...invited].map(([id, login]) => ({ id, login })),
      }
    const invitation = /^\/orgs\/[^/]+\/invitations\/(\d+)$/.exec(path)
    if (invitation && method === 'DELETE') {
      const login = invited.get(Number(invitation[1]))
      invited.delete(Number(invitation[1]))
      for (const slug of login ? teamsOf(login) : [])
        members.delete(`${slug}:${login}`)
      return { status: 204 }
    }
    const org = /^\/orgs\/[^/]+\/memberships\/([^/]+)$/.exec(path)
    if (org && method === 'DELETE') {
      orgMembers.delete(org[1])
      for (const slug of teamsOf(org[1])) members.delete(`${slug}:${org[1]}`)
      return { status: 204 }
    }
    return { status: 400 }
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : (input as Request).url
    const path = url.replace('https://api.github.com', '')
    const method = ((init as RequestInit)?.method ?? 'GET').toUpperCase()
    calls.push(`${method} ${path}`)
    const { status, body } = await answer(method, path, init)
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  })
  return { members, orgMembers, invited, calls, teamsOf }
}
