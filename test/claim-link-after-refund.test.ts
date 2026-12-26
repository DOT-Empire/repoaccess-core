// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-06: the claim link through a Stripe purchase, its claim, and its
// refund or dispute.
// Modified by DOT-Empire on 2026-12-12: the same walk for a Whop purchase.
// Modified by DOT-Empire on 2026-12-26: GitHub answers which teams a login is in.

import {
  env as testEnv,
  listDurableObjectIds,
  runInDurableObject,
} from 'cloudflare:test'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createWorker } from '../src/create-worker'
import { stripe } from '../src/adapters/stripe'
import { whop } from '../src/adapters/whop'
import { executeAccessWorkflow } from '../src/workflow/workflow'
import { claimSubmittedKey } from '../src/kv-keys'
import {
  defaultClaimTemplate,
  type ClaimView,
} from '../src/claim/claim-template'
import type {
  AccessWorkflowParams,
  PaymentAdapter,
  ProductTeamMap,
  RepoAccessConfig,
  RevokePolicy,
} from '../src/types'
import { hmacHex, makeStep } from './helpers'
import { answerRead } from './fixtures/github'
import * as fx from './fixtures/stripe'
import * as whopFx from './fixtures/whop'

// The claim link a buyer keeps, `/claim/by-txn/<adapter>/<id>`, walked through the real worker: the
// webhook route, the claim routes, and every Workflow instance they enqueue run through the real engine
// against the pool's KV and claim guard. GitHub is the one boundary replaced, by a fake that remembers
// team membership. What is asserted is the view the link hands its template and whether the page polls.

afterEach(async () => {
  vi.restoreAllMocks()
  const { keys } = await testEnv.ENTITLEMENTS.list()
  await Promise.all(keys.map((k) => testEnv.ENTITLEMENTS.delete(k.name)))
  for (const id of await listDurableObjectIds(testEnv.CLAIM_GUARD)) {
    await runInDurableObject(testEnv.CLAIM_GUARD.get(id), (_i, state) =>
      state.storage.deleteAll(),
    )
  }
})

const SECRET = 'whsec_test_secret'
const POLL_MARKER = 'repoaccess_bytxn'

/** The processor a purchase was paid through: its adapter, one sale with no handle, and its signer. */
interface Processor {
  adapter: PaymentAdapter
  product: string
  txn: string
  sale: string
  sign: (raw: string) => Promise<RequestInit>
}

const STRIPE: Processor = {
  adapter: stripe,
  product: 'prod_ABC',
  txn: 'pi_test_123',
  sale: fx.paymentIntentNoHandle.raw,
  sign: async (raw) => {
    const t = Math.floor(Date.now() / 1000)
    const v1 = await hmacHex('SHA-256', SECRET, `${t}.${raw}`)
    return {
      method: 'POST',
      body: raw,
      headers: { 'stripe-signature': `t=${t},v1=${v1}` },
    }
  },
}

const WHOP: Processor = {
  adapter: whop,
  product: 'prod_whop_ABC',
  txn: 'pay_test_123',
  sale: whopFx.paymentSucceeded.raw,
  sign: (raw) => whopFx.whopDelivery(raw),
}

function configFor(
  revoke_policy: RevokePolicy,
  { adapter, product }: Processor,
): RepoAccessConfig {
  const productTeamMap: ProductTeamMap = {
    [adapter.name]: {
      [product]: { teams: ['kit-pro'], grant_mode: 'claim', revoke_policy },
    },
    defaults: { teams: [], revoke_policy: { mode: 'log_only' } },
  }
  return { githubOrg: 'testorg', productTeamMap, branding: { name: 'Acme' } }
}

/** A GitHub that remembers team membership, enough for a grant and its withdrawal. */
function fakeGithub() {
  const members = new Set<string>()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : (input as Request).url
    const path = url.replace('https://api.github.com', '')
    const method = ((init as RequestInit)?.method ?? 'GET').toUpperCase()
    const json = (status: number, body?: unknown) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    const team = /^\/orgs\/[^/]+\/teams\/([^/]+)\/memberships\/([^/]+)$/.exec(
      path,
    )
    const read = answerRead(path, init, members)
    if (read) return json(read.status, read.body)
    if (team) {
      const key = `${team[1]}:${team[2]}`
      if (method === 'PUT') {
        members.add(key)
        return json(200, { state: 'pending' })
      }
      if (method === 'DELETE') {
        members.delete(key)
        return json(204)
      }
      return json(members.has(key) ? 200 : 404, { state: 'pending' })
    }
    if (method === 'GET' && path.startsWith('/orgs/testorg/invitations'))
      return json(200, [])
    return json(method === 'GET' ? 404 : 204)
  })
  return members
}

/**
 * One buyer's worker: the routes, plus a `run()` that executes every Workflow instance the routes have
 * enqueued since its last call, in order, the way the platform would once each one is picked up.
 */
function buyerWorker(
  revoke_policy: RevokePolicy = { mode: 'auto_revoke' },
  processor: Processor = STRIPE,
) {
  const { adapter } = processor
  const link = `/claim/by-txn/${adapter.name}/${processor.txn}`
  const config = configFor(revoke_policy, processor)
  const createBatch = vi.fn(async () => [])
  const env = {
    ...testEnv,
    GITHUB_TOKEN: 'test_token',
    STRIPE_WEBHOOK_SECRET: SECRET,
    WHOP_WEBHOOK_SECRET: whopFx.WHOP_SECRET,
    ACCESS_WORKFLOW: { create: vi.fn(), createBatch },
  } as unknown as CloudflareBindings
  const views: ClaimView[] = []
  const app = createWorker({
    adapters: [stripe, whop],
    config,
    claimTemplate: (ctx) => {
      views.push(ctx.view)
      return defaultClaimTemplate(ctx)
    },
  })
  let ran = 0

  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, init, env)

  async function webhook(raw: string) {
    const res = await request(
      `/wh/${adapter.name}/whpath`,
      await processor.sign(raw),
    )
    expect(res.status).toBe(200)
  }

  async function run() {
    const batches = createBatch.mock.calls as unknown as [
      { id: string; params: AccessWorkflowParams }[],
    ][]
    while (ran < batches.length) {
      for (const { params } of batches[ran++][0])
        await executeAccessWorkflow(
          makeStep().step,
          env,
          config,
          params,
          () => {},
        )
    }
  }

  /** Open the claim link: its status, the view it rendered (if any), and whether the page polls. */
  async function open() {
    const before = views.length
    const res = await request(link)
    const html = await res.text()
    return {
      status: res.status,
      location: res.headers.get('location'),
      view: views.length > before ? views[views.length - 1] : undefined,
      polls: html.includes(POLL_MARKER),
      html,
    }
  }

  /** Pay with no handle, follow the link to the claim, confirm `octocat`, and let the grant finish. */
  async function claimedPurchase() {
    await webhook(processor.sale)
    await run()
    const toClaim = await open()
    expect(toClaim.status).toBe(302)
    const submit = await request(toClaim.location!, {
      method: 'POST',
      body: 'github_username=octocat&confirmed=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(submit.status).toBe(303)
    expect(submit.headers.get('location')).toBe(link)
  }

  return { webhook, run, open, claimedPurchase }
}

/**
 * The claim's completing marker reaches the end of its `CLAIM_SUBMITTED_TTL_SEC`. A claim grant that
 * succeeds leaves the marker to that TTL rather than deleting it, and the marker outranks `ended`, so
 * a link refunded within those minutes of its claim polls `pending` until then. The pool's KV cannot
 * advance its clock, so the lapse is the delete KV's own expiry would make.
 */
async function completingMarkerLapses({ adapter, txn }: Processor = STRIPE) {
  await testEnv.ENTITLEMENTS.delete(claimSubmittedKey(adapter.name, txn))
}

describe('the claim link after a refund or dispute', () => {
  it('a full refund of a claimed purchase → 200 ended view, no poll script', async () => {
    const members = fakeGithub()
    const buyer = buyerWorker()
    await buyer.claimedPurchase()
    await buyer.run()
    expect((await buyer.open()).view).toEqual({
      kind: 'granted',
      username: 'octocat',
    })
    expect([...members]).toEqual(['kit-pro:octocat'])

    await buyer.webhook(fx.chargeRefundedFull.raw)
    await buyer.run()

    expect([...members]).toEqual([])
    await completingMarkerLapses()
    const link = await buyer.open()
    expect(link.status).toBe(200)
    expect(link.view).toEqual({ kind: 'ended' })
    expect(link.polls).toBe(false)
    expect(link.html).not.toContain('<script')
  })

  it('a dispute on a claimed purchase → 200 ended view, no poll script', async () => {
    fakeGithub()
    const buyer = buyerWorker()
    await buyer.claimedPurchase()
    await buyer.run()

    await buyer.webhook(fx.disputeCreated.raw)
    await buyer.run()

    await completingMarkerLapses()
    const link = await buyer.open()
    expect(link.status).toBe(200)
    expect(link.view).toEqual({ kind: 'ended' })
    expect(link.polls).toBe(false)
  })

  it('a full refund before any claim → 200 ended view, where the link redirected to the claim before', async () => {
    fakeGithub()
    const buyer = buyerWorker()
    await buyer.webhook(fx.paymentIntentNoHandle.raw)
    await buyer.run()
    expect((await buyer.open()).status).toBe(302)

    await buyer.webhook(fx.chargeRefundedFull.raw)
    await buyer.run()

    const link = await buyer.open()
    expect(link.status).toBe(200)
    expect(link.location).toBeNull()
    expect(link.view).toEqual({ kind: 'ended' })
    expect(link.polls).toBe(false)
  })

  it('a refund while the claim is still marked completing → pending with the poll script until the marker lapses, then ended', async () => {
    fakeGithub()
    const buyer = buyerWorker()
    await buyer.claimedPurchase()
    await buyer.run()

    await buyer.webhook(fx.chargeRefundedFull.raw)
    await buyer.run()

    const inside = await buyer.open()
    expect(inside.view?.kind).toBe('pending')
    expect(inside.polls).toBe(true)

    await completingMarkerLapses()
    expect((await buyer.open()).view).toEqual({ kind: 'ended' })
  })

  it('a full refund under log_only keeps the granted view, because access was kept', async () => {
    const members = fakeGithub()
    const buyer = buyerWorker({ mode: 'log_only' })
    await buyer.claimedPurchase()
    await buyer.run()

    await buyer.webhook(fx.chargeRefundedFull.raw)
    await buyer.run()

    expect([...members]).toEqual(['kit-pro:octocat'])
    expect((await buyer.open()).view).toEqual({
      kind: 'granted',
      username: 'octocat',
    })
  })

  it('a partial refund under full_refund_only keeps the granted view', async () => {
    fakeGithub()
    const buyer = buyerWorker({ mode: 'auto_revoke', full_refund_only: true })
    await buyer.claimedPurchase()
    await buyer.run()

    await buyer.webhook(fx.chargeRefundedPartial.raw)
    await buyer.run()

    expect((await buyer.open()).view).toEqual({
      kind: 'granted',
      username: 'octocat',
    })
  })
})

describe('the claim link of a Whop order', () => {
  const ENDS = [
    ['a full refund', whopFx.refund('refund.created', 'succeeded').raw],
    [
      'a partial refund',
      whopFx.refund('refund.updated', 'succeeded', '40.0').raw,
    ],
    [
      'a formal dispute',
      whopFx.dispute('dispute.created', 'needs_response').raw,
    ],
  ] as const

  it.each(ENDS)(
    '%s after the claim removes the buyer, and the link shows the ended view',
    async (_label, notice) => {
      const members = fakeGithub()
      const buyer = buyerWorker({ mode: 'auto_revoke' }, WHOP)
      await buyer.claimedPurchase()
      await buyer.run()
      expect((await buyer.open()).view).toEqual({
        kind: 'granted',
        username: 'octocat',
      })
      expect([...members]).toEqual(['kit-pro:octocat'])

      await buyer.webhook(notice)
      await buyer.run()

      expect([...members]).toEqual([])
      await completingMarkerLapses(WHOP)
      expect((await buyer.open()).view).toEqual({ kind: 'ended' })
    },
  )

  it.each(ENDS)(
    '%s before any claim closes the link, where it led to the claim before',
    async (_label, notice) => {
      const members = fakeGithub()
      const buyer = buyerWorker({ mode: 'auto_revoke' }, WHOP)
      await buyer.webhook(WHOP.sale)
      await buyer.run()
      expect((await buyer.open()).status).toBe(302)

      await buyer.webhook(notice)
      await buyer.run()

      const link = await buyer.open()
      expect(link.status).toBe(200)
      expect(link.location).toBeNull()
      expect(link.view).toEqual({ kind: 'ended' })
      expect([...members]).toEqual([])
    },
  )
})

describe('the claim link before its access is settled still polls', () => {
  it('paid, with no record written yet → 200 pending view with the poll script', async () => {
    fakeGithub()
    const buyer = buyerWorker()
    await buyer.webhook(fx.paymentIntentNoHandle.raw)

    const link = await buyer.open()
    expect(link.status).toBe(200)
    expect(link.view?.kind).toBe('pending')
    expect(link.polls).toBe(true)
  })

  it('claimed, with the grant still in flight → 200 pending view with the poll script, then granted with the handle', async () => {
    fakeGithub()
    const buyer = buyerWorker()
    await buyer.claimedPurchase()

    const mid = await buyer.open()
    expect(mid.status).toBe(200)
    expect(mid.view?.kind).toBe('pending')
    expect(mid.polls).toBe(true)

    await buyer.run()
    const done = await buyer.open()
    expect(done.view).toEqual({ kind: 'granted', username: 'octocat' })
    expect(done.polls).toBe(false)
  })
})
