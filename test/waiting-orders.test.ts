// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: one claim covers the orders already waiting under the same email.

import {
  env as testEnv,
  listDurableObjectIds,
  runInDurableObject,
} from 'cloudflare:test'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { resolveByTxn } from '../src/claim/claim'
import { claimGuard } from '../src/claim/claim-guard'
import { fakeGithub } from './fixtures/github'
import {
  chargeRefunded,
  dispute,
  orderWorker,
  paid,
  refund,
  TEAMS,
  TXN,
} from './fixtures/order-worker'

// Every order below enters through the signed Stripe webhook and the claim page, and each Workflow
// instance runs through the real engine against the pool's KV and claim guard. GitHub is the one boundary
// replaced.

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

const EMAIL = 'buyer@example.com'
const PLUGIN_TXN = 'pi_plugin'
const ADD_ON_TXN = TXN
const FULL = 24500
const GRANTED = {
  claim: null,
  view: { kind: 'granted', username: 'octocat' },
}

type Worker = ReturnType<typeof orderWorker>

const plugin = (email = EMAIL) =>
  paid({ product_id: 'prod_plugin', email }, PLUGIN_TXN)
const addOn = (email = EMAIL, txn = ADD_ON_TXN, lines = 'invoice-page:4900') =>
  paid({ lines, email }, txn)

const keysUnder = async (prefix: string) =>
  (await testEnv.ENTITLEMENTS.list({ prefix })).keys.map((k) => k.name)

/** Model a store that does not show the waiting entries yet, so the buyer's first claim misses them. */
async function hideWaiting() {
  for (const name of await keysUnder('waiting:'))
    await testEnv.ENTITLEMENTS.delete(name)
}

/** Model a region that still serves everything it held about pending claims before `change`. */
async function withStaleClaims(change: () => Promise<unknown>) {
  const names = [...(await keysUnder('claim')), ...(await keysUnder('waiting'))]
  const held = await Promise.all(
    names.map(async (name) => ({
      name,
      value: (await testEnv.ENTITLEMENTS.get(name))!,
    })),
  )
  await change()
  for (const { name, value } of held)
    await testEnv.ENTITLEMENTS.put(name, value)
}

/** The buyer gives their username for the plugin alone. */
async function claimPlugin(worker: Worker) {
  await worker.submitClaim(PLUGIN_TXN)
  await worker.run()
}

const eventsOf = (worker: Worker, txn: string) =>
  worker.events.filter((e) => e.transaction_id === txn).map((e) => e.event_type)

describe('a granted claim', () => {
  for (const [pluginEmail, addOnEmail] of [
    [EMAIL, EMAIL],
    [' Buyer@Example.COM', EMAIL],
    [EMAIL, 'BUYER@example.com '],
  ]) {
    it(`for "${pluginEmail}" also grants the order waiting under "${addOnEmail}"`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      await worker.stripeSends(plugin(pluginEmail), addOn(addOnEmail))
      await claimPlugin(worker)

      expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page', 'iagreed'])
      expect(await worker.openLink(PLUGIN_TXN)).toEqual(GRANTED)
      expect(await worker.openLink(ADD_ON_TXN)).toEqual(GRANTED)
      expect(eventsOf(worker, ADD_ON_TXN)).toEqual([
        'claim.pending',
        'access.granted',
        'claim.completed',
      ])
      for (const prefix of ['claim:', 'claim_txn:', 'waiting:'])
        expect(await keysUnder(prefix)).toEqual([])
    })
  }

  it('leaves an order under another email, and one with no email, waiting', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    const others = { pi_other: 'other@example.com', pi_none: '', pi_blank: ' ' }
    await worker.stripeSends(
      plugin(),
      ...Object.entries(others).map(([txn, email]) => addOn(email, txn)),
    )
    await claimPlugin(worker)

    for (const txn of Object.keys(others)) {
      expect((await worker.openLink(txn)).claim).not.toBeNull()
      expect(eventsOf(worker, txn)).toEqual(['claim.pending'])
    }
    expect(worker.queued).toEqual([])
    expect(gh.teamsOf('octocat')).toEqual(['iagreed'])
  })

  it('stands when a waiting order cannot be started, and that order is given by its own link', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(plugin(), addOn())

    let down = true
    const { createBatch } = worker.env.ACCESS_WORKFLOW
    worker.env.ACCESS_WORKFLOW.createBatch = async (batch) => {
      if (down && batch.some(({ id }) => id?.includes(ADD_ON_TXN)))
        throw new Error('Workflows unavailable')
      return createBatch(batch)
    }
    await claimPlugin(worker)
    expect(eventsOf(worker, PLUGIN_TXN)).toEqual([
      'claim.pending',
      'access.granted',
      'claim.completed',
    ])
    expect(gh.teamsOf('octocat')).toEqual(['iagreed'])

    down = false
    expect((await worker.openLink(ADD_ON_TXN)).view?.kind).toBe('pending')
    await worker.run()
    expect(await worker.openLink(ADD_ON_TXN)).toEqual(GRANTED)
  })

  it('finishes a start that was cut short after it had taken the claim', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(plugin(), addOn())
    await claimGuard(worker.env, 'stripe', ADD_ON_TXN).acquireOnce('octocat')

    await claimPlugin(worker)
    expect(await worker.openLink(ADD_ON_TXN)).toEqual(GRANTED)
  })
})

describe('the link of an order its buyer’s claim missed', () => {
  it('starts its grant for the login that claimed, which reading its state does not', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(plugin(), addOn())
    await hideWaiting()
    await claimPlugin(worker)

    const read = await resolveByTxn(worker.env, 'stripe', ADD_ON_TXN)
    expect(read.state).toBe('claim')
    expect(worker.queued).toEqual([])

    const opened = await worker.openLink(ADD_ON_TXN)
    expect(opened.claim).toBeNull()
    expect(opened.view?.kind).toBe('pending')
    await worker.run()
    expect(await worker.openLink(ADD_ON_TXN)).toEqual(GRANTED)
    expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page', 'iagreed'])
  })

  for (const [name, status] of [
    ['GitHub no longer holds the login', 404],
    ['GitHub never answered', 500],
  ] as const) {
    it(`shows the form with the reason once a grant has failed because ${name}`, async () => {
      let failing = false
      fakeGithub({
        teams: TEAMS,
        override: (method, path) =>
          failing && method === 'PUT' && path.endsWith('/octocat')
            ? { status }
            : null,
      })
      const worker = orderWorker()
      await worker.stripeSends(plugin(), addOn())
      await hideWaiting()
      await claimPlugin(worker)

      failing = true
      expect((await worker.openLink(ADD_ON_TXN)).view?.kind).toBe('pending')
      await worker.run().catch(() => {})
      failing = false

      expect(await worker.openForm(ADD_ON_TXN)).toMatchObject({
        kind: 'form',
        error: expect.stringContaining('octocat'),
      })
      // A region may still serve the claim as it was before the reason was written on it.
      const [name] = await keysUnder('claim:')
      const claim = JSON.parse((await testEnv.ENTITLEMENTS.get(name))!)
      delete claim.last_error
      await testEnv.ENTITLEMENTS.put(name, JSON.stringify(claim))
      expect((await worker.openLink(ADD_ON_TXN)).claim).not.toBeNull()
      expect(worker.queued).toEqual([])
    })
  }
})

describe('a waiting order', () => {
  for (const [name, ending] of [
    ['refunded', chargeRefunded(FULL, ADD_ON_TXN)],
    ['disputed', dispute],
  ]) {
    it(`${name} while it waits is given by neither the claim nor its link`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      await worker.stripeSends(plugin(), addOn())
      await withStaleClaims(() => worker.stripeSends(ending))
      await claimPlugin(worker)
      await worker.openLink(ADD_ON_TXN)
      await worker.run()

      expect(eventsOf(worker, ADD_ON_TXN)).toEqual([
        'claim.pending',
        'access.revoked',
      ])
      expect(gh.teamsOf('octocat')).toEqual(['iagreed'])
    })
  }

  for (const way of ['claim', 'link'] as const) {
    it(`with one product refunded gives only the products that stand, by the ${way}`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      await worker.stripeSends(
        plugin(),
        addOn(EMAIL, ADD_ON_TXN, 'invoice-page:4900,quote-page:4900'),
        refund('quote-page'),
      )
      if (way === 'link') await hideWaiting()
      await claimPlugin(worker)
      if (way === 'link') {
        await worker.openLink(ADD_ON_TXN)
        await worker.run()
      }

      expect(await worker.openLink(ADD_ON_TXN)).toEqual(GRANTED)
      expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page', 'iagreed'])
    })
  }

  it('is granted once when the claim’s grant runs twice', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(plugin(), addOn())
    await worker.submitClaim(PLUGIN_TXN)
    const { params } = worker.queued.shift()!
    await worker.execute(params)
    await worker.execute(params)
    await worker.run()
    await worker.execute(params)
    await worker.run()

    expect(eventsOf(worker, ADD_ON_TXN)).toEqual([
      'claim.pending',
      'access.granted',
      'claim.completed',
    ])
  })

  it('is granted once when its link is opened twice', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(plugin(), addOn())
    await hideWaiting()
    await claimPlugin(worker)
    const open = async () => (await worker.openLink(ADD_ON_TXN)).view?.kind
    expect(await open()).toBe('pending')
    // A region that has not seen the first opening's marker asks the claim guard again.
    await testEnv.ENTITLEMENTS.delete(`claim_submitted:stripe:${ADD_ON_TXN}`)
    expect(await open()).toBe('pending')
    await worker.run()

    expect(await open()).toBe('granted')
    expect(eventsOf(worker, ADD_ON_TXN)).toEqual([
      'claim.pending',
      'access.granted',
      'claim.completed',
    ])
  })
})
