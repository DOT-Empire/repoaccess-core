// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: the deployed worker as Stripe and a buyer meet it.

import { env as testEnv } from 'cloudflare:test'
import { expect } from 'vitest'
import { createWorker } from '../../src/create-worker'
import { stripe } from '../../src/adapters/stripe'
import { executeAccessWorkflow } from '../../src/workflow/workflow'
import type { EventEnvelope } from '../../src/events'
import type { ClaimView } from '../../src/claim/claim-template'
import type { AccessWorkflowParams, RepoAccessConfig } from '../../src/types'
import { hmacHex, makeStep } from '../helpers'

export const ORG = 'testorg'
export const TXN = 'pi_order_1'
const SECRET = 'whsec_test_secret'

export const TEAMS = [
  'iagreed',
  'addon-invoice-page',
  'addon-quote-page',
  'addon-sales-stack',
]

export const CONFIG: RepoAccessConfig = {
  githubOrg: ORG,
  productTeamMap: {
    stripe: {
      prod_plugin: {
        teams: ['iagreed'],
        grant_mode: 'claim',
        revoke_policy: { mode: 'auto_revoke' },
      },
    },
    defaults: { teams: [], revoke_policy: { mode: 'log_only' } },
  },
  lineTeams: { 'iagreed-plugin': ['iagreed'] },
}

const event = (type: string, object: Record<string, unknown>) =>
  JSON.stringify({ type, data: { object } })

/** Each payment comes from its own email, unless `metadata` names one. */
export const paid = (metadata: Record<string, string>, txn = TXN) =>
  event('payment_intent.succeeded', {
    id: txn,
    object: 'payment_intent',
    status: 'succeeded',
    metadata: { email: `${txn}@example.com`, ...metadata },
  })

export const refund = (
  product: string | null,
  { type = 'refund.created', status = 'succeeded', txn = TXN } = {},
) =>
  event(type, {
    id: 're_1',
    object: 'refund',
    status,
    payment_intent: txn,
    metadata: product === null ? {} : { product },
  })

export const chargeRefunded = (amount_refunded: number, txn = TXN) =>
  event('charge.refunded', {
    payment_intent: txn,
    amount: 24500,
    amount_refunded,
  })

export const dispute = event('charge.dispute.created', { payment_intent: TXN })

/** A signed event's body as the Workflow params the webhook route makes of it. */
export const paramsOf = (raw: string): AccessWorkflowParams => ({
  adapter: 'stripe',
  event: stripe.parse({ bodyText: raw, headers: new Headers() })!,
})

/** The deployed worker as Stripe and one buyer meet it. */
export function orderWorker(config: RepoAccessConfig = CONFIG) {
  const queued: { id: string; params: AccessWorkflowParams }[] = []
  const seen = new Set<string>()
  const events: EventEnvelope[] = []
  const views: ClaimView[] = []
  const env = {
    ...testEnv,
    GITHUB_TOKEN: 'test_token',
    STRIPE_WEBHOOK_SECRET: SECRET,
    ACCESS_WORKFLOW: {
      // The platform drops an instance whose id it has already run.
      createBatch: async (batch: typeof queued) => {
        for (const instance of batch) {
          if (seen.has(instance.id)) continue
          seen.add(instance.id)
          queued.push(instance)
        }
        return []
      },
    },
  } as unknown as CloudflareBindings
  const app = createWorker({
    adapters: [stripe],
    config,
    claimTemplate: ({ view }) => {
      views.push(view)
      return '<p>view</p>' as unknown as ReturnType<
        NonNullable<Parameters<typeof createWorker>[0]['claimTemplate']>
      >
    },
  })

  const execute = (params: AccessWorkflowParams, step = makeStep().step) =>
    executeAccessWorkflow(step, env, config, params, (e) => void events.push(e))

  async function deliver(raw: string): Promise<number> {
    const t = Math.floor(Date.now() / 1000)
    const v1 = await hmacHex('SHA-256', SECRET, `${t}.${raw}`)
    const res = await app.request(
      '/wh/stripe/path',
      {
        method: 'POST',
        body: raw,
        headers: { 'stripe-signature': `t=${t},v1=${v1}` },
      },
      env,
    )
    return res.status
  }

  async function run() {
    while (queued.length > 0) await execute(queued.shift()!.params)
  }

  /** Deliver each event and let its instance finish before the next. */
  async function stripeSends(...raws: string[]) {
    for (const raw of raws) {
      expect(await deliver(raw)).toBe(200)
      await run()
    }
  }

  async function openLink(txn = TXN) {
    const res = await app.request(`/claim/by-txn/stripe/${txn}`, {}, env)
    return {
      claim: res.headers.get('location'),
      view: res.status === 200 ? views.at(-1) : undefined,
    }
  }

  /** The claim form a buyer's link leads to. */
  async function openForm(txn = TXN) {
    const { claim } = await openLink(txn)
    expect(claim).not.toBeNull()
    await app.request(claim!, {}, env)
    return views.at(-1)
  }

  async function submitClaim(txn = TXN, login = 'octocat') {
    const { claim } = await openLink(txn)
    expect(claim).not.toBeNull()
    const res = await app.request(
      claim!,
      {
        method: 'POST',
        body: `github_username=${login}&confirmed=1`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      },
      env,
    )
    expect(res.status).toBe(303)
  }

  /** Pay for `metadata`, claim it as `login` and let the grant finish. */
  async function buys(
    metadata: Record<string, string>,
    txn = TXN,
    login = 'octocat',
  ) {
    await stripeSends(paid(metadata, txn))
    await submitClaim(txn, login)
    await run()
  }

  return {
    env,
    events,
    queued,
    deliver,
    run,
    execute,
    stripeSends,
    openLink,
    openForm,
    submitClaim,
    buys,
  }
}
