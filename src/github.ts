// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-26: reads which teams a login is in with one GraphQL call.

// Minimal GitHub REST client over `fetch` - no Octokit/SDK, no Node APIs (Workers-only). Auth is a
// fine-grained PAT (Members: R&W) from env.GITHUB_TOKEN (a secret); the org is passed in by the
// caller from `config.githubOrg`. Teams are addressed by SLUG (the product→team map
// carries slugs).

import type { Json, JsonObject } from './types'

const GITHUB_API = 'https://api.github.com'
const USER_AGENT = 'repoaccess-worker' // GitHub rejects requests without a User-Agent.
const API_VERSION = '2022-11-28'

// Page size for the org-invitations listing (GitHub's max). Exported so the revoke path's
// pagination loop can tell a full page (maybe more) from a short one (the last page) without drift.
export const INVITE_PAGE_SIZE = 100

// Page size for the organization's teams listing, for the same reason.
export const TEAM_PAGE_SIZE = 100

/** Serializable result - it is JSON-stringified across a durable step boundary, so it must not
 * contain a live Response. */
export interface GithubResult {
  status: number
  json: Json
  retryAfterSec: number | null
  rateLimitRemaining: number | null
  rateLimitResetSec: number | null
}

function header(value: string | null): number | null {
  if (value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

async function githubRequest(
  env: CloudflareBindings,
  method: string,
  path: string,
  body?: unknown,
): Promise<GithubResult> {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': USER_AGENT,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }
  const res = await fetch(`${GITHUB_API}${path}`, init)
  const text = await res.text()
  let json: Json = null
  if (text) {
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
  }
  return {
    status: res.status,
    json,
    retryAfterSec: header(res.headers.get('retry-after')),
    rateLimitRemaining: header(res.headers.get('x-ratelimit-remaining')),
    rateLimitResetSec: header(res.headers.get('x-ratelimit-reset')),
  }
}

// Path segments are URL-encoded as defense-in-depth (usernames are validated upstream and
// slugs come from trusted config, but never interpolate raw user input into a URL path).
const enc = encodeURIComponent

const TEAMS_OF_LOGIN_QUERY = `query ($org: String!, $login: String!) {
  user(login: $login) { login }
  organization(login: $org) {
    teams(first: 1, userLogins: [$login]) { nodes { slug } }
  }
}`

export const github = {
  getTeamMembership: (
    env: CloudflareBindings,
    org: string,
    slug: string,
    username: string,
  ) =>
    githubRequest(
      env,
      'GET',
      `/orgs/${enc(org)}/teams/${enc(slug)}/memberships/${enc(username)}`,
    ),

  addTeamMembership: (
    env: CloudflareBindings,
    org: string,
    slug: string,
    username: string,
  ) =>
    githubRequest(
      env,
      'PUT',
      `/orgs/${enc(org)}/teams/${enc(slug)}/memberships/${enc(username)}`,
    ),

  removeTeamMembership: (
    env: CloudflareBindings,
    org: string,
    slug: string,
    username: string,
  ) =>
    githubRequest(
      env,
      'DELETE',
      `/orgs/${enc(org)}/teams/${enc(slug)}/memberships/${enc(username)}`,
    ),

  getTeam: (env: CloudflareBindings, org: string, slug: string) =>
    githubRequest(env, 'GET', `/orgs/${enc(org)}/teams/${enc(slug)}`),

  listTeams: (env: CloudflareBindings, org: string, page: number) =>
    githubRequest(
      env,
      'GET',
      `/orgs/${enc(org)}/teams?per_page=${TEAM_PAGE_SIZE}&page=${page}`,
    ),

  /**
   * Which of the organization's teams a login is in, for `readTeamsAnswer`. GraphQL reports a rate limit
   * as a 200 with an error in the body, so that answer is given the status every other limit has.
   */
  teamsOfLogin: async (
    env: CloudflareBindings,
    org: string,
    login: string,
  ): Promise<GithubResult> => {
    const result = await githubRequest(env, 'POST', '/graphql', {
      query: TEAMS_OF_LOGIN_QUERY,
      variables: { org, login },
    })
    const limited = graphqlErrors(result).some(({ type }) =>
      type.startsWith('RATE_LIMIT'),
    )
    return limited ? { ...result, status: 429 } : result
  },

  listInvitations: (env: CloudflareBindings, org: string, page = 1) =>
    githubRequest(
      env,
      'GET',
      `/orgs/${enc(org)}/invitations?per_page=${INVITE_PAGE_SIZE}&page=${page}`,
    ),

  cancelInvitation: (
    env: CloudflareBindings,
    org: string,
    invitationId: number,
  ) =>
    githubRequest(
      env,
      'DELETE',
      `/orgs/${enc(org)}/invitations/${invitationId}`,
    ),

  removeOrgMembership: (
    env: CloudflareBindings,
    org: string,
    username: string,
  ) =>
    githubRequest(
      env,
      'DELETE',
      `/orgs/${enc(org)}/memberships/${enc(username)}`,
    ),
}

/** 429, or 403 carrying a rate-limit signal (primary or secondary limit). */
export function isRateLimited(result: GithubResult): boolean {
  if (result.status === 429) return true
  if (result.status === 403) {
    return result.rateLimitRemaining === 0 || result.retryAfterSec !== null
  }
  return false
}

function field(value: Json | undefined, key: string): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonObject)[key]
    : undefined
}

/** Each error in a GraphQL answer, empty when it has none. */
function graphqlErrors(result: GithubResult): { type: string; on: string }[] {
  const errors = field(result.json, 'errors') ?? []
  const list = (Array.isArray(errors) ? errors : [errors]) as Json[]
  return list.map((error) => {
    const path = field(error, 'path')
    return {
      type: String(field(error, 'type')),
      on: Array.isArray(path) ? String(path[0]) : '',
    }
  })
}

/** GitHub hides an organization the token may not see by saying it was not found. */
const isRefusal = ({ type, on }: { type: string; on: string }): boolean =>
  type === 'FORBIDDEN' ||
  type === 'INSUFFICIENT_SCOPES' ||
  (type === 'NOT_FOUND' && on === 'organization')

/** `refused`: the token may not make this read. `unreadable`: the answer says nothing either way. */
export type TeamsAnswer = 'in-a-team' | 'in-no-team' | 'refused' | 'unreadable'

/**
 * What a `teamsOfLogin` answer says. An empty list alone is not `in-no-team`: GitHub gives the same
 * empty list, with no error, for a login that does not exist, so the account has to be in the answer.
 */
export function readTeamsAnswer(
  result: GithubResult,
  login: string,
): TeamsAnswer {
  const { status, json } = result
  if (status === 401 || status === 403) return 'refused'
  const errors = graphqlErrors(result)
  if (errors.some(isRefusal)) return 'refused'
  const data = field(json, 'data')
  const nodes = field(field(field(data, 'organization'), 'teams'), 'nodes')
  if (status !== 200 || !Array.isArray(nodes)) return 'unreadable'
  if (nodes.length > 0) return 'in-a-team'
  const found = field(field(data, 'user'), 'login')
  return errors.length === 0 &&
    typeof found === 'string' &&
    found.toLowerCase() === login.toLowerCase()
    ? 'in-no-team'
    : 'unreadable'
}
