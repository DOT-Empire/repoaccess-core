// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-12: both deploy entries listen for Stripe and Whop.

import { describe, it, expect, vi } from 'vitest'
import { stripe } from '../src/adapters/stripe'
import { whop } from '../src/adapters/whop'
import type { PaymentAdapter, RepoAccessConfig } from '../src/types'
import { hmacHex, mockEnv } from './helpers'
import { paymentIntentSucceeded } from './fixtures/stripe'
import { paymentSucceeded, whopDelivery, WHOP_SECRET } from './fixtures/whop'

// The entries import the deployer's own gitignored config, which a clone has only as a neutral template
// the worker refuses to run on. It is replaced here, and the Workflow factory is the real one behind a
// spy, because the adapter list it is handed shows nowhere on the class it returns.
vi.mock('../src/config/repoaccess.config', () => {
  const config: RepoAccessConfig = {
    githubOrg: 'testorg',
    productTeamMap: { defaults: { teams: [] } },
  }
  return { sandbox: config, production: config }
})

const workflowAdapters = vi.hoisted(() => vi.fn())
vi.mock('../src/workflow/workflow', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/workflow/workflow')>()
  return {
    ...actual,
    createAccessWorkflow: (
      config: RepoAccessConfig,
      adapters: PaymentAdapter[],
    ) => {
      workflowAdapters(adapters)
      return actual.createAccessWorkflow(config, adapters)
    },
  }
})

const STRIPE_SECRET = 'whsec_test_secret'

async function stripeDelivery(raw: string): Promise<RequestInit> {
  const t = Math.floor(Date.now() / 1000)
  const v1 = await hmacHex('SHA-256', STRIPE_SECRET, `${t}.${raw}`)
  return {
    method: 'POST',
    body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${v1}` },
  }
}

describe.each([
  ['the test worker', () => import('../src/index')],
  ['the live worker', () => import('../src/index.production')],
])('%s', (_name, entry) => {
  it('queues a Stripe sale and a Whop sale, and gives its workflow the same two adapters', async () => {
    workflowAdapters.mockClear()
    const worker = (await entry()).default
    const env = mockEnv({
      STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
      WHOP_WEBHOOK_SECRET: WHOP_SECRET,
    })

    const fromStripe = await worker.request(
      '/wh/stripe/whpath',
      await stripeDelivery(paymentIntentSucceeded.raw),
      env,
    )
    const fromWhop = await worker.request(
      '/wh/whop/whpath',
      await whopDelivery(paymentSucceeded.raw),
      env,
    )

    expect([fromStripe.status, fromWhop.status]).toEqual([200, 200])
    const createBatch = env.ACCESS_WORKFLOW.createBatch as ReturnType<
      typeof vi.fn
    >
    expect(createBatch.mock.calls.map(([batch]) => batch[0].id)).toEqual([
      'stripe-payment_success-pi_test_123',
      'whop-payment_success-pay_test_123',
    ])
    expect(workflowAdapters.mock.calls).toEqual([[[stripe, whop]]])
  })
})
