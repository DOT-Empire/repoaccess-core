// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: an order of several products, granted and refunded line by line.

import {
  env as testEnv,
  listDurableObjectIds,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createWorker } from '../src/create-worker'
import { stripe } from '../src/adapters/stripe'
import { executeAccessWorkflow } from '../src/workflow/workflow'
import type { EventEnvelope } from '../src/events'
import type { ClaimView } from '../src/claim/claim-template'
import type { AccessWorkflowParams, RepoAccessConfig } from '../src/types'
import { hmacHex, makeStep } from './helpers'
import { fakeGithub } from './fixtures/github'

// Every order below enters through the signed Stripe webhook and the claim page, and each Workflow
// instance the routes enqueue runs through the real engine against the pool's KV and claim guard.
// GitHub is the one boundary replaced.

afterEach(async () => {
  vi.restoreAllMocks()
  const { keys } = await testEnv.ENTITLEMENTS.list()
  await Promise.all(keys.map((k) => testEnv.ENTITLEMENTS.delete(k.name)))
  for (const id of await listDurableObjectIds(testEnv.CLAIM_GUARD)) {
    await runInDurableObject(testEnv.CLAIM_GUARD.get(id), async (_i, s) => {
      await s.storage.deleteAlarm()
      await s.storage.deleteAll()
    })
  }
})

const ORG = 'testorg'
const SECRET = 'whsec_test_secret'
const TXN = 'pi_order_1'
const DAY_MS = 24 * 60 * 60 * 1000

// The site's reader is tested on these same three values.
const ONE = 'invoice-page:4900'
const THREE = 'iagreed-plugin:9700,invoice-page:4900,sales-stack:9900'
const BUNDLE =
  'invoice-page:2487:starter-bundle,quote-page:2487:starter-bundle,sales-stack:5026:starter-bundle'

const TEAMS = [
  'iagreed',
  'addon-invoice-page',
  'addon-quote-page',
  'addon-sales-stack',
]

const CONFIG: RepoAccessConfig = {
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

const paid = (metadata: Record<string, string>, txn = TXN) =>
  event('payment_intent.succeeded', {
    id: txn,
    object: 'payment_intent',
    status: 'succeeded',
    metadata: { email: 'buyer@example.com', ...metadata },
  })

const refund = (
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

const chargeRefunded = (amount_refunded: number, txn = TXN) =>
  event('charge.refunded', {
    payment_intent: txn,
    amount: 24500,
    amount_refunded,
  })

const dispute = event('charge.dispute.created', { payment_intent: TXN })

/** The deployed worker as Stripe and one buyer meet it. */
function orderWorker(config: RepoAccessConfig = CONFIG) {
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

  const execute = (params: AccessWorkflowParams) =>
    executeAccessWorkflow(
      makeStep().step,
      env,
      config,
      params,
      (e) => void events.push(e),
    )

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

  /** Pay for `metadata`, claim it as `octocat` and let the grant finish. */
  async function buys(metadata: Record<string, string>, txn = TXN) {
    await stripeSends(paid(metadata, txn))
    await submitClaim(txn)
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
    submitClaim,
    buys,
  }
}

const typesOf = (events: EventEnvelope[]) => events.map((e) => e.event_type)
const removals = (calls: string[]) =>
  calls.filter((c) => c.startsWith('DELETE '))
const LEFT_ORG = `DELETE /orgs/${ORG}/memberships/octocat`

const ledger = () =>
  testEnv.CLAIM_GUARD.get(testEnv.CLAIM_GUARD.idFromName('buyer:octocat'))

describe('an order of several products is granted line by line', () => {
  for (const [name, lines, teams] of [
    ['one add-on', ONE, ['addon-invoice-page']],
    [
      'a plugin and two add-ons',
      THREE,
      ['addon-invoice-page', 'addon-sales-stack', 'iagreed'],
    ],
    [
      'a bundle',
      BUNDLE,
      ['addon-invoice-page', 'addon-quote-page', 'addon-sales-stack'],
    ],
  ] as const) {
    it(`one claim gives every team of ${name}`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      await worker.buys({ lines })
      expect(gh.teamsOf('octocat')).toEqual(teams)
      expect(
        typesOf(worker.events).filter((t) => t === 'claim.pending'),
      ).toHaveLength(1)
      expect((await worker.openLink()).view).toEqual({
        kind: 'granted',
        username: 'octocat',
      })
    })
  }

  it('an order that runs over one metadata key gives the lines of every key', async () => {
    // `constructor` is a name every object answers to, and must not be found in `lineTeams`.
    const ids = ['a', 'b', 'c', 'constructor', 'd', 'e', 'f']
    const gh = fakeGithub({ teams: ids.map((id) => `addon-${id}`) })
    await orderWorker().buys({
      lines: 'a:100,b:100,c:100,d:100,e:100',
      lines_2: 'f:100,constructor:100',
    })
    expect(gh.teamsOf('octocat')).toEqual(ids.map((id) => `addon-${id}`))
  })

  for (const [name, metadata] of [
    ['an entry with no price', { lines: 'invoice-page' }],
    ['a price that is not whole cents', { lines: 'invoice-page:49.00' }],
    ['an id no product can have', { lines: 'Invoice Page:4900' }],
    ['one id twice', { lines: 'invoice-page:4900,invoice-page:4900' }],
    ['one readable entry and one not', { lines: `${ONE},sales-stack` }],
    [
      'a missing key in the middle',
      { lines: 'a:1,b:1,c:1,d:1,e:1', lines_3: 'f:1' },
    ],
    ['a later key without the first', { lines_2: ONE }],
  ] as [string, Record<string, string>][]) {
    it(`${name} grants nothing and is reported as failed`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      expect(await worker.deliver(paid(metadata))).toBe(200)
      expect(worker.queued).toHaveLength(1)
      await expect(worker.run()).rejects.toThrow()
      expect(worker.events).toMatchObject([
        { event_type: 'access.failed', reason: 'unreadable_lines' },
      ])
      expect(gh.calls).toEqual([])
      expect((await worker.openLink()).view).toEqual({ kind: 'failed' })
    })
  }
})

describe('a refund that names a product', () => {
  it('ends that product alone, and a second one on the same payment ends the second', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })

    // Stripe sends both events for each refund, in either order.
    await worker.stripeSends(refund('invoice-page'), chargeRefunded(4900))
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])

    await worker.stripeSends(chargeRefunded(14800), refund('sales-stack'))
    expect(gh.teamsOf('octocat')).toEqual(['iagreed'])

    const revoked = worker.events.filter(
      (e) => e.event_type === 'access.revoked',
    )
    expect(revoked.map((e) => e.teams)).toEqual([
      ['addon-invoice-page'],
      ['addon-sales-stack'],
    ])
    expect((await worker.openLink()).view).toMatchObject({ kind: 'granted' })
  })

  it('ends its product in any status, a failed refund included', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund('invoice-page', { status: 'failed' }))
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
  })

  it('named only later still ends its product, and the same refund again changes nothing', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund(null), chargeRefunded(4900))
    expect(gh.teamsOf('octocat')).toHaveLength(3)

    const named = refund('invoice-page', { type: 'refund.updated' })
    expect(await worker.deliver(named)).toBe(200)
    const [{ params }] = worker.queued
    await worker.run()
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])

    // Stripe sends it again, and once more after the platform has forgotten the first run.
    gh.calls.length = 0
    const told = worker.events.length
    await worker.stripeSends(named)
    await worker.execute(params)
    expect(gh.calls).toEqual([])
    expect(worker.events).toHaveLength(told)
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
  })

  it('whose removal GitHub refused is finished by the next refund event', async () => {
    let refused = true
    const gh = fakeGithub({
      teams: TEAMS,
      override: (method) =>
        refused && method === 'DELETE' ? { status: 401 } : null,
    })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    expect(await worker.deliver(refund('invoice-page'))).toBe(200)
    await expect(worker.run()).rejects.toThrow()
    expect(worker.events.at(-1)).toMatchObject({
      event_type: 'access.failed',
      reason: 'github_token_degraded',
    })
    expect(gh.teamsOf('octocat')).toHaveLength(3)

    refused = false
    await worker.stripeSends(chargeRefunded(4900))
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
  })

  it('that arrives before the claim leaves the product out of it', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(paid({ lines: THREE }))
    await worker.stripeSends(refund('invoice-page'), chargeRefunded(4900))
    const { claim } = await worker.openLink()
    expect(
      await testEnv.ENTITLEMENTS.get(
        `claim:${claim!.slice('/claim/'.length)}`,
        'json',
      ),
    ).toMatchObject({ teams: ['iagreed', 'addon-sales-stack'] })

    await worker.submitClaim()
    await worker.run()
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
    expect(
      gh.calls.filter((c) => c.includes('/teams/addon-invoice-page/')),
    ).toEqual([])
  })

  it('that arrives before the payment event leaves the product out too', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(refund('invoice-page'), chargeRefunded(4900))
    await worker.buys({ lines: THREE })
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
  })

  for (const [when, landsOn, writes] of [
    ['before that team is written', 'iagreed', 0],
    ['as that team is written', 'addon-invoice-page', 1],
    ['after that team is written', 'addon-sales-stack', 1],
  ] as const) {
    it(`that arrives while access is being given, ${when}, leaves the buyer without that team`, async () => {
      let landed = false
      const gh = fakeGithub({
        teams: TEAMS,
        onPut: async (slug) => {
          if (landed || slug !== landsOn) return
          landed = true
          await worker.execute({
            adapter: 'stripe',
            event: stripe.parse({
              bodyText: refund('invoice-page'),
              headers: new Headers(),
            })!,
          })
        },
      })
      const worker = orderWorker()
      await worker.buys({ lines: THREE })
      expect(landed).toBe(true)
      expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
      expect(
        gh.calls.filter((c) => /^PUT .*\/addon-invoice-page\//.test(c)),
      ).toHaveLength(writes)
      expect(typesOf(worker.events)).toContain('access.granted')
      expect(
        await testEnv.ENTITLEMENTS.get(`grant:stripe:${TXN}`, 'json'),
      ).toMatchObject({ teams: ['iagreed', 'addon-sales-stack'] })
    })
  }

  it('on an invitation not accepted yet invites the buyer again for what they keep', async () => {
    const gh = fakeGithub({ teams: TEAMS, invites: true })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund('invoice-page'))
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack', 'iagreed'])
    expect([...gh.invited.values()]).toEqual(['octocat'])
  })
})

describe('what a refund that names no product ends', () => {
  it('a full refund ends every product and closes the link', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(chargeRefunded(24500))
    expect(gh.teamsOf('octocat')).toEqual([])
    expect(await testEnv.ENTITLEMENTS.get(`grant:stripe:${TXN}`)).toBeNull()
  })

  it('a dispute ends every product, after a named refund too', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund('invoice-page'), dispute)
    expect(gh.teamsOf('octocat')).toEqual([])
    expect([...gh.orgMembers]).toEqual([])
  })

  it('a full refund before the claim destroys it', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(paid({ lines: THREE }), chargeRefunded(24500))
    expect((await worker.openLink()).view).toEqual({ kind: 'ended' })
  })

  it('any refund ends an order of one product', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: ONE })
    await worker.stripeSends(chargeRefunded(100))
    expect(gh.teamsOf('octocat')).toEqual([])
  })

  it('a partial refund ends nothing in an order of several, one product left standing included', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: `${ONE},sales-stack:9900` })
    await worker.stripeSends(chargeRefunded(100))
    expect(gh.teamsOf('octocat')).toEqual([
      'addon-invoice-page',
      'addon-sales-stack',
    ])
    await worker.stripeSends(refund('invoice-page'), chargeRefunded(5000))
    expect(gh.teamsOf('octocat')).toEqual(['addon-sales-stack'])
  })

  it('a partial refund before the claim leaves the whole claim standing', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(paid({ lines: THREE }), chargeRefunded(100))
    await worker.submitClaim()
    await worker.run()
    expect(gh.teamsOf('octocat')).toHaveLength(3)
  })
})

describe('a team another product still gives', () => {
  it('is kept for the other product of the same order', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker({
      ...CONFIG,
      lineTeams: {
        'iagreed-plugin': ['iagreed'],
        'sales-stack': ['iagreed', 'addon-sales-stack'],
      },
    })
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund('iagreed-plugin'))
    expect(gh.teamsOf('octocat')).toContain('iagreed')
    await worker.stripeSends(refund('sales-stack'))
    expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page'])
  })

  it('is kept for another order, a plugin bought alone and an order of several alike', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ product_id: 'prod_plugin' }, 'pi_plugin')
    await worker.buys({ lines: THREE })
    await worker.buys({ lines: BUNDLE }, 'pi_bundle')

    await worker.stripeSends(refund('iagreed-plugin'), refund('sales-stack'))
    expect(gh.teamsOf('octocat')).toEqual([...TEAMS].sort())

    await worker.stripeSends(chargeRefunded(24500, 'pi_plugin'))
    expect(gh.teamsOf('octocat')).not.toContain('iagreed')
    await worker.stripeSends(refund('sales-stack', { txn: 'pi_bundle' }))
    expect(gh.teamsOf('octocat')).toEqual([
      'addon-invoice-page',
      'addon-quote-page',
    ])
  })
})

describe('who leaves the organization', () => {
  it('a buyer who keeps an add-on after a plugin refund stays, and leaves with the last one', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ product_id: 'prod_plugin' }, 'pi_plugin')
    await worker.buys({ lines: ONE })
    await worker.stripeSends(chargeRefunded(24500, 'pi_plugin'))
    expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page'])
    expect([...gh.orgMembers]).toEqual(['octocat'])

    await worker.stripeSends(refund('invoice-page'))
    expect([...gh.orgMembers]).toEqual([])
  })

  it('a buyer in a team the ledger knows nothing of stays', async () => {
    const gh = fakeGithub({ teams: [...TEAMS, 'beta-testers'] })
    const worker = orderWorker()
    await worker.buys({ product_id: 'prod_plugin' })
    gh.members.add('beta-testers:octocat')
    await worker.stripeSends(chargeRefunded(24500))
    expect([...gh.orgMembers]).toEqual(['octocat'])
  })

  const noTeams = { organization: { teams: { nodes: [] } } }
  for (const [name, body] of [
    ['no body', null],
    ['no list of teams', { data: { user: { login: 'octocat' } } }],
    ['an account that does not exist', { data: { user: null, ...noTeams } }],
    [
      'an error beside an empty list',
      {
        data: { user: { login: 'octocat' }, ...noTeams },
        errors: [{ type: 'INTERNAL' }],
      },
    ],
  ] as [string, unknown][]) {
    it(`an answer with ${name} removes nobody`, async () => {
      const gh = fakeGithub({
        teams: TEAMS,
        override: (_m, path) =>
          path === '/graphql' ? { status: 200, body } : null,
      })
      const worker = orderWorker()
      await worker.buys({ product_id: 'prod_plugin' })
      await worker.stripeSends(chargeRefunded(24500))
      expect(gh.teamsOf('octocat')).toEqual([])
      expect(gh.calls).not.toContain(LEFT_ORG)
      expect(typesOf(worker.events)).toContain('access.revoked')
    })
  }

  const REFUSALS = [
    ['a 403', { status: 403 }],
    [
      'a forbidden read',
      {
        status: 200,
        body: {
          data: { user: { login: 'octocat' }, organization: null },
          errors: [{ type: 'FORBIDDEN', path: ['organization', 'teams'] }],
        },
      },
    ],
  ] as const
  for (const [name, answer] of REFUSALS) {
    it(`${name} checks each team of the organization instead`, async () => {
      const gh = fakeGithub({
        teams: [...TEAMS, 'beta-testers'],
        override: (_m, path) => (path === '/graphql' ? answer : null),
      })
      const worker = orderWorker()
      await worker.buys({ product_id: 'prod_plugin' })
      gh.members.add('beta-testers:octocat')
      await worker.stripeSends(chargeRefunded(24500))
      expect([...gh.orgMembers]).toEqual(['octocat'])

      gh.members.clear()
      await worker.buys({ product_id: 'prod_plugin' }, 'pi_again')
      await worker.stripeSends(chargeRefunded(24500, 'pi_again'))
      expect([...gh.orgMembers]).toEqual([])
    })
  }

  for (const [name, broken] of [
    [
      'a list of teams GitHub does not give',
      (path: string) => /\/teams\?/.test(path) && { status: 200, body: [] },
    ],
    [
      'one team that cannot be checked',
      (path: string) =>
        path.includes('/teams/addon-quote-page/') && { status: 418 },
    ],
  ] as [string, (path: string) => false | { status: number }][]) {
    it(`after a refused read, ${name} removes nobody`, async () => {
      const gh = fakeGithub({
        teams: TEAMS,
        override: (_m, path) =>
          path === '/graphql' ? { status: 403 } : broken(path) || null,
      })
      const worker = orderWorker()
      await worker.buys({ product_id: 'prod_plugin' })
      await worker.stripeSends(chargeRefunded(24500))
      expect(gh.calls).not.toContain(LEFT_ORG)
    })
  }
})

describe("the buyer's ledger of an order with lines", () => {
  const stored = () =>
    runInDurableObject(ledger(), async (_i, s) => ({
      entries: Object.fromEntries(await s.storage.list({ prefix: 'ledger:' })),
      alarm: await s.storage.getAlarm(),
    }))

  it('outlasts 180 days, while an order with none lapses as it does today', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ product_id: 'prod_plugin' }, 'pi_plugin')
    await worker.buys({ lines: `iagreed-plugin:9700,${ONE}` })
    const plain = (await stored()).entries['ledger:stripe:pi_plugin']
    expect(Object.keys(plain as object).sort()).toEqual([
      'expires_at',
      'teams',
      'written',
    ])

    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 181 * DAY_MS)
    expect(await runDurableObjectAlarm(ledger())).toBe(true)
    const { entries, alarm } = await stored()
    expect(entries).toEqual({
      [`ledger:stripe:${TXN}`]: expect.objectContaining({
        teams: ['iagreed', 'addon-invoice-page'],
        lines: [
          { id: 'iagreed-plugin', teams: ['iagreed'] },
          { id: 'invoice-page', teams: ['addon-invoice-page'] },
        ],
      }),
    })
    expect(alarm).toBeNull()

    // It still speaks for its teams: another purchase of the plugin is refunded and the team stays.
    await worker.buys({ product_id: 'prod_plugin' }, 'pi_late')
    await worker.stripeSends(chargeRefunded(24500, 'pi_late'))
    expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page', 'iagreed'])
  })

  it('lists only the lines that still stand', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    await worker.stripeSends(refund('invoice-page'))
    expect((await stored()).entries[`ledger:stripe:${TXN}`]).toMatchObject({
      teams: ['iagreed', 'addon-sales-stack'],
      lines: [
        { id: 'iagreed-plugin', teams: ['iagreed'] },
        { id: 'sales-stack', teams: ['addon-sales-stack'] },
      ],
    })
  })
})

describe('a team that does not exist', () => {
  it('fails the grant as our error and gives back what it had written', async () => {
    const gh = fakeGithub({ teams: ['iagreed', 'addon-invoice-page'] })
    const worker = orderWorker()
    await worker.buys({ lines: THREE })
    expect(worker.events.at(-1)).toMatchObject({ event_type: 'access.revoked' })
    expect(
      worker.events.find((e) => e.event_type === 'access.failed'),
    ).toMatchObject({ reason: 'github_error' })
    expect((await worker.openLink()).view).toEqual({ kind: 'failed' })
    expect(gh.teamsOf('octocat')).toEqual([])
  })

  it('never blames a username that arrived with the payment either', async () => {
    fakeGithub({ teams: [] })
    const worker = orderWorker()
    await worker.stripeSends(
      paid({ product_id: 'prod_plugin', github_username: 'octocat' }),
    )
    expect(worker.events).toMatchObject([
      { event_type: 'access.failed', reason: 'github_error' },
    ])
    expect((await worker.openLink()).view).toEqual({ kind: 'failed' })
  })

  it('a username GitHub does not know is still handed back to correct', async () => {
    fakeGithub({ teams: TEAMS, users: ['octocat'] })
    const worker = orderWorker()
    await worker.stripeSends(paid({ lines: ONE }))
    await worker.submitClaim(TXN, 'nobody-here')
    await worker.run()
    expect(worker.events.at(-1)).toMatchObject({
      event_type: 'access.failed',
      reason: 'invalid_username',
    })
    expect((await worker.openLink()).claim).not.toBeNull()
  })
})
