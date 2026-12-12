// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-12: the Whop adapter through the webhook route.

import { describe, it, expect, vi } from 'vitest'
import { createWorker } from '../src/create-worker'
import { whop } from '../src/adapters/whop'
import { verifyRequest, verifyHmac } from '../src/security/verify'
import type { AccessWorkflowParams } from '../src/types'
import { mockConfig, mockEnv } from './helpers'
import * as fx from './fixtures/whop'

// Every delivery goes through the real route, its signature check and the adapter. The Workflow binding
// is the one boundary replaced, by a spy that records what would have been queued.

/** Post each delivery in turn to one worker, and hand back the answers and everything queued. */
async function deliver(requests: RequestInit[]) {
  const env = mockEnv({ WHOP_WEBHOOK_SECRET: fx.WHOP_SECRET })
  const app = createWorker({ adapters: [whop], config: mockConfig() })
  const statuses: number[] = []
  for (const init of requests) {
    const res = await app.request('/wh/whop/whpath', init, env)
    statuses.push(res.status)
  }
  const queued = (
    env.ACCESS_WORKFLOW.createBatch as ReturnType<typeof vi.fn>
  ).mock.calls.map(
    (call) =>
      (call[0] as Array<{ id: string; params: AccessWorkflowParams }>)[0],
  )
  return { statuses, queued }
}

const signed = (...fixtures: { raw: string }[]) =>
  Promise.all(fixtures.map((f) => fx.whopDelivery(f.raw)))

describe('whop adapter - a sale', () => {
  it("queues one grant keyed by Whop's payment id, with Whop's product id and the buyer's email", async () => {
    const { statuses, queued } = await deliver(
      await signed(fx.paymentSucceeded),
    )
    expect(statuses).toEqual([200])
    expect(queued).toEqual([
      {
        id: 'whop-payment_success-pay_test_123',
        params: {
          adapter: 'whop',
          origin: 'webhook',
          event: {
            event_type: 'payment_success',
            product_id: 'prod_whop_ABC',
            transaction_id: 'pay_test_123',
            buyer_email: 'buyer@example.com',
            github_username: null,
            is_full_refund: null,
          },
        },
      },
    ])
  })

  it.each([
    ['only customer_email', fx.paymentNoMetadata, 'whop-login@example.com'],
    ['no email at all', fx.paymentNoEmail, null],
  ])('%s still queues the grant', async (_label, fixture, email) => {
    const { statuses, queued } = await deliver(await signed(fixture))
    expect(statuses).toEqual([200])
    expect(queued).toHaveLength(1)
    expect(queued[0].params.event?.buyer_email).toBe(email)
  })

  it.each([
    ['not paid', fx.paymentOpen],
    ['for no product', fx.paymentNoProduct],
    ['an event type that is not a sale, refund or dispute', fx.unrelatedEvent],
  ])('%s is acknowledged with nothing queued', async (_label, fixture) => {
    const { statuses, queued } = await deliver(await signed(fixture))
    expect(statuses).toEqual([200])
    expect(queued).toEqual([])
  })
})

describe('whop adapter - a delivery Whop did not sign', () => {
  const body = fx.paymentSucceeded.raw

  async function refused(init: RequestInit) {
    const { statuses, queued } = await deliver([init])
    expect(statuses).toEqual([401])
    expect(queued).toEqual([])
  }

  async function without(header: string) {
    const init = await fx.whopDelivery(body)
    delete init.headers[header]
    return init
  }

  it('a changed body', async () => {
    await refused({
      ...(await fx.whopDelivery(body)),
      body: body.replace('prod_whop_ABC', 'prod_whop_XYZ'),
    })
  })

  it('a wrong secret', async () => {
    await refused(await fx.whopDelivery(body, { secrets: ['ws_wrong'] }))
  })

  it('an unset secret', async () => {
    const env = mockEnv()
    const app = createWorker({ adapters: [whop], config: mockConfig() })
    const res = await app.request(
      '/wh/whop/whpath',
      await fx.whopDelivery(body),
      env,
    )
    expect(res.status).toBe(401)
    expect(env.ACCESS_WORKFLOW.createBatch).not.toHaveBeenCalled()
  })

  it.each(['webhook-signature', 'webhook-timestamp', 'webhook-id'])(
    'a missing %s header',
    async (header) => {
      await refused(await without(header))
    },
  )

  it.each([
    ['older than five minutes', -301],
    ['more than five minutes ahead', 320],
  ])('a timestamp %s', async (_label, offset) => {
    const t = Math.floor(Date.now() / 1000) + offset
    await refused(await fx.whopDelivery(body, { t }))
  })

  it.each([
    ['of another scheme', (s: string) => s.replace('v1,', 'v1a,')],
    ['that is not base64', () => 'v1,***'],
    ['that is empty', () => 'v1,'],
    [
      'with its letter case changed',
      (s: string) => `v1,${s.slice(3).toLowerCase()}`,
    ],
  ])('a signature %s', async (_label, change) => {
    const init = await fx.whopDelivery(body)
    init.headers['webhook-signature'] = change(
      init.headers['webhook-signature'],
    )
    await refused(init)
  })
})

describe('whop adapter - a delivery Whop signed', () => {
  it.each([
    ['last', ['ws_retired', fx.WHOP_SECRET]],
    ['first', [fx.WHOP_SECRET, 'ws_retired']],
  ])('the right signature listed %s is accepted', async (_label, secrets) => {
    const { statuses, queued } = await deliver([
      await fx.whopDelivery(fx.paymentSucceeded.raw, { secrets }),
    ])
    expect(statuses).toEqual([200])
    expect(queued).toHaveLength(1)
  })

  it("accepts the worked example in Whop's own webhook guide", async () => {
    // Published at https://docs.whop.com/developer/guides/webhooks under Verify Without An SDK. It is
    // the one signature here this suite's own signer did not make.
    const raw = {
      bodyText:
        '{"id":"msg_bQPHmO2eBnHYtWWuxAN9K3Xd","type":"payment.succeeded","api_version":"v1"}',
      headers: new Headers({
        'webhook-id': 'msg_bQPHmO2eBnHYtWWuxAN9K3Xd',
        'webhook-timestamp': '1786381404',
        'webhook-signature': 'v1,046B11XXOpx7zrQSTM+XYW8FwYZ+NqHCuvMDAF5Wr/A=',
      }),
    }
    const env = mockEnv({
      WHOP_WEBHOOK_SECRET:
        'ws_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    })
    if (whop.verification.kind !== 'hmac') throw new Error('not hmac')
    expect(
      await verifyHmac(whop.verification, raw, env, 1786381404 * 1000),
    ).toEqual({ ok: true })
    expect((await verifyRequest(whop, raw, env)).ok).toBe(false)
  })
})

describe('whop adapter - a refund', () => {
  it.each([
    ['the whole amount', '97.0', true, 'full'],
    ['more than the total, a buyer fee included', '99.5', true, 'full'],
    ['part of the amount', '40.0', false, 'partial'],
    ['one cent short of the amount', '96.99', false, 'partial'],
  ])('that returned %s', async (_label, amount, isFull, scope) => {
    const { statuses, queued } = await deliver(
      await signed(fx.refund('refund.created', 'succeeded', amount)),
    )
    expect(statuses).toEqual([200])
    expect(queued).toHaveLength(1)
    expect(queued[0].id).toBe(`whop-refund-pay_test_123-${scope}`)
    expect(queued[0].params.event).toEqual({
      event_type: 'refund',
      product_id: 'prod_whop_ABC',
      transaction_id: 'pay_test_123',
      buyer_email: 'buyer@example.com',
      github_username: null,
      is_full_refund: isFull,
    })
  })

  it.each([
    ['no total', '{"id":"pay_test_123","total":null,"currency":"usd"}'],
    [
      'a total in another currency',
      '{"id":"pay_test_123","total":97.0,"currency":"eur"}',
    ],
  ])(
    'of a payment with %s is queued as neither full nor partial',
    async (_label, payment) => {
      const { queued } = await deliver(
        await signed(fx.refund('refund.created', 'succeeded', '97.0', payment)),
      )
      expect(queued).toHaveLength(1)
      expect(queued[0].params.event?.is_full_refund).toBeNull()
    },
  )

  it.each(['pending', 'requires_action', 'failed', 'canceled'])(
    'still %s is acknowledged with nothing queued',
    async (status) => {
      const { statuses, queued } = await deliver(
        await signed(
          fx.refund('refund.created', status),
          fx.refund('refund.updated', status),
        ),
      )
      expect(statuses).toEqual([200, 200])
      expect(queued).toEqual([])
    },
  )

  it('that was pending queues once its money is returned', async () => {
    const { queued } = await deliver(
      await signed(
        fx.refund('refund.created', 'pending'),
        fx.refund('refund.updated', 'succeeded'),
      ),
    )
    expect(queued.map((run) => run.id)).toEqual([
      'whop-refund-pay_test_123-full',
    ])
  })
})

describe('whop adapter - a dispute', () => {
  it.each([
    'needs_response',
    'generating_response',
    'under_review',
    'lost',
    'prevented',
  ])('that is formal and %s queues a chargeback', async (status) => {
    const { statuses, queued } = await deliver(
      await signed(fx.dispute('dispute.created', status)),
    )
    expect(statuses).toEqual([200])
    expect(queued).toHaveLength(1)
    expect(queued[0].id).toBe('whop-chargeback-pay_test_123')
    expect(queued[0].params.event).toEqual({
      event_type: 'chargeback',
      product_id: 'prod_whop_ABC',
      transaction_id: 'pay_test_123',
      buyer_email: 'whop-login@example.com',
      github_username: null,
      is_full_refund: null,
    })
  })

  it.each([
    ['an inquiry', 'needs_response', true],
    ['an open warning', 'warning_needs_response', true],
    [
      'a warning Whop does not mark as an inquiry',
      'warning_under_review',
      false,
    ],
    ['a closed warning', 'warning_closed', false],
    ['a won dispute', 'won', false],
  ])(
    '%s is acknowledged with nothing queued',
    async (_label, status, inquiry) => {
      const { statuses, queued } = await deliver(
        await signed(
          fx.dispute('dispute.created', status, inquiry),
          fx.dispute('dispute.updated', status, inquiry),
        ),
      )
      expect(statuses).toEqual([200, 200])
      expect(queued).toEqual([])
    },
  )

  it('an inquiry that becomes a formal dispute queues a chargeback', async () => {
    const { queued } = await deliver(
      await signed(
        fx.dispute('dispute.created', 'warning_needs_response', true),
        fx.dispute('dispute.updated', 'needs_response', false),
      ),
    )
    expect(queued.map((run) => run.id)).toEqual([
      'whop-chargeback-pay_test_123',
    ])
  })
})

describe('whop adapter - repeat notices', () => {
  // The platform starts one run for an id however often it is queued, so one id is one run.
  it.each([
    ['one sale', [fx.paymentSucceeded, fx.paymentSucceeded]],
    [
      'one refund',
      [
        fx.refund('refund.created', 'succeeded'),
        fx.refund('refund.created', 'succeeded'),
        fx.refund('refund.updated', 'succeeded'),
      ],
    ],
    [
      'one dispute',
      [
        fx.dispute('dispute.created', 'needs_response'),
        fx.dispute('dispute.created', 'needs_response'),
        fx.dispute('dispute.updated', 'under_review'),
        fx.dispute('dispute.updated', 'lost'),
      ],
    ],
  ])('of %s carry one run id', async (_label, fixtures) => {
    const { statuses, queued } = await deliver(await signed(...fixtures))
    expect(statuses).toEqual(fixtures.map(() => 200))
    expect(queued).toHaveLength(fixtures.length)
    expect(new Set(queued.map((run) => run.id)).size).toBe(1)
  })
})

describe('whop adapter - a signed body it cannot use answers 400, so Whop shows the failure', () => {
  it.each([
    ['malformed JSON', { raw: '{"type":"payment.succeeded",' }],
    ['JSON that is not an object', { raw: 'null' }],
    ['no event type', { raw: '{"data":{"id":"pay_test_123"}}' }],
    ['no data', { raw: '{"type":"payment.succeeded"}' }],
    ['a sale with no payment id', fx.paymentNoId],
    ['a sale with no status', fx.paymentNoStatus],
    ['a refund with no status', fx.refund('refund.created', '')],
    ['a dispute with no status', fx.dispute('dispute.created', '')],
    [
      'a refund whose payment is gone',
      fx.refund('refund.created', 'succeeded', '97.0', 'null'),
    ],
    ['a dispute with no payment', fx.disputeNoPayment],
  ])('%s', async (_label, fixture) => {
    const { statuses, queued } = await deliver(await signed(fixture))
    expect(statuses).toEqual([400])
    expect(queued).toEqual([])
  })
})
