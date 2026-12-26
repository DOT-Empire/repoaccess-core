// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 DOT-Empire
// Added by DOT-Empire on 2026-12-26: one claim covers every later purchase from the same email.

import {
  env as testEnv,
  listDurableObjectIds,
  runInDurableObject,
} from 'cloudflare:test'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { buyerHistoryGuard } from '../src/claim/claim-guard'
import { recallLogin, rememberLogin } from '../src/claim/remembered-login'
import { makeMemoStep } from './helpers'
import { fakeGithub } from './fixtures/github'
import {
  chargeRefunded,
  orderWorker,
  paid,
  paramsOf,
  TEAMS,
} from './fixtures/order-worker'

// Every purchase below enters through the signed Stripe webhook and the claim page, and runs through the
// real engine against the pool's KV and claim guard. GitHub is the one boundary replaced.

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
const HASH = '6a6c26195c3682faa816966af789717c3bfa834eee6c599d667d2b3429c27cfd'
const PLUGIN = { product_id: 'prod_plugin' }
const ADD_ON = { lines: 'invoice-page:4900' }
const FULL = 24500

const from = (email: string, order: Record<string, string>) => ({
  ...order,
  email,
})

async function historicalLogin(login: string) {
  await testEnv.ENTITLEMENTS.put(`buyer_history_of:${login}:${HASH}`, '1')
  await testEnv.ENTITLEMENTS.put(`buyer_history_login:${HASH}`, login)
}

/** What the store holds about who claimed with which email. */
async function remembered() {
  const { keys } = await testEnv.ENTITLEMENTS.list({ prefix: 'buyer_' })
  return Object.fromEntries(
    await Promise.all(
      keys.map(async ({ name, expiration }) => [
        name,
        { value: await testEnv.ENTITLEMENTS.get(name), expiration },
      ]),
    ),
  )
}

describe('a purchase from an email that claimed before', () => {
  for (const [name, first, second] of [
    ['an order of products', PLUGIN, ADD_ON],
    ['an order of the plugin alone', ADD_ON, PLUGIN],
  ] as const) {
    it(`${name} is granted to that login with no claim, and its link says so`, async () => {
      const gh = fakeGithub({ teams: TEAMS })
      const worker = orderWorker()
      await worker.buys(from(' Buyer@Example.COM', first), 'pi_first')

      worker.events.length = 0
      await worker.stripeSends(paid(from(EMAIL, second), 'pi_second'))
      expect(await worker.openLink('pi_second')).toEqual({
        claim: null,
        view: { kind: 'granted', username: 'octocat' },
      })
      expect(worker.events).toMatchObject([
        { event_type: 'access.granted', github_username: 'octocat' },
      ])
      expect(gh.teamsOf('octocat')).toEqual(['addon-invoice-page', 'iagreed'])
    })
  }

  it('asks again when GitHub no longer holds the login, and then remembers the new one', async () => {
    let gone = false
    const gh = fakeGithub({
      teams: TEAMS,
      users: ['octocat', 'newcat'],
      override: (method, path) =>
        gone && method === 'PUT' && path.endsWith('/octocat')
          ? { status: 404 }
          : null,
    })
    const worker = orderWorker()
    await worker.buys(from(EMAIL, PLUGIN), 'pi_first')

    gone = true
    await worker.stripeSends(paid(from(EMAIL, ADD_ON), 'pi_second'))
    const form = await worker.openForm('pi_second')
    expect(form).toMatchObject({ kind: 'form' })
    // The buyer typed nothing this time, so there is no mistake of theirs to explain.
    expect(form).not.toMatchObject({ error: expect.anything() })

    await worker.submitClaim('pi_second', 'newcat')
    await worker.run()
    await worker.stripeSends(paid(from(EMAIL, PLUGIN), 'pi_third'))
    expect(gh.teamsOf('newcat')).toEqual(['addon-invoice-page', 'iagreed'])
  })

  it('refunded while access is being given leaves the buyer without it', async () => {
    let landed = false
    const gh = fakeGithub({
      teams: TEAMS,
      onPut: async (slug) => {
        if (slug !== 'addon-invoice-page') return
        landed = true
        await worker.execute(paramsOf(chargeRefunded(FULL, 'pi_second')))
      },
    })
    const worker = orderWorker()
    await worker.buys(from(EMAIL, PLUGIN), 'pi_first')
    await worker.stripeSends(paid(from(EMAIL, ADD_ON), 'pi_second'))
    expect(landed).toBe(true)
    expect(gh.teamsOf('octocat')).toEqual(['iagreed'])
    expect((await worker.openLink('pi_second')).view).toEqual({ kind: 'ended' })
  })
})

describe('a historical fill', () => {
  it('supplies the login when no claim saved one', async () => {
    fakeGithub({ teams: TEAMS })
    await historicalLogin('octocat')
    const worker = orderWorker()
    await worker.stripeSends(paid(from(EMAIL, PLUGIN), 'pi_history'))
    expect((await worker.openLink('pi_history')).view).toEqual({
      kind: 'granted',
      username: 'octocat',
    })
  })

  it('stays behind a concurrent claim when KV still answers that the claim key is absent', async () => {
    fakeGithub({ teams: TEAMS, users: ['oldcat', 'octocat'] })
    const worker = orderWorker()
    await worker.buys(from(EMAIL, PLUGIN), 'pi_claim')
    await historicalLogin('oldcat')
    expect(await testEnv.ENTITLEMENTS.get(`buyer_login:${HASH}`)).toBe('octocat')
    expect(await testEnv.ENTITLEMENTS.get(`buyer_of:octocat:${HASH}`)).toBe('1')

    // Model a region still serving the earlier KV miss for this key.
    await testEnv.ENTITLEMENTS.delete(`buyer_login:${HASH}`)
    await worker.stripeSends(paid(from(EMAIL, ADD_ON), 'pi_next'))
    expect((await worker.openLink('pi_next')).claim).not.toBeNull()
    expect(worker.events).not.toContainEqual(expect.objectContaining({
      github_username: 'oldcat',
    }))
  })

  it('clears the historical index and ignores an in-flight fill after a logout', async () => {
    fakeGithub({ teams: TEAMS })
    await historicalLogin('octocat')
    const worker = orderWorker()
    await worker.stripeSends(
      paid(from(EMAIL, PLUGIN), 'pi_history'),
      chargeRefunded(FULL, 'pi_history'),
    )
    expect(await testEnv.ENTITLEMENTS.get(`buyer_history_login:${HASH}`)).toBeNull()
    expect(await testEnv.ENTITLEMENTS.get(`buyer_history_of:octocat:${HASH}`)).toBeNull()

    await historicalLogin('octocat')
    // Model a region still serving the earlier KV miss for the logout marker.
    await testEnv.ENTITLEMENTS.delete('buyer_history_left:octocat')
    await worker.stripeSends(paid(from(EMAIL, ADD_ON), 'pi_next'))
    expect((await worker.openLink('pi_next')).claim).not.toBeNull()
  })

  it('asks again when a later claiming login leaves even if earlier history has another login', async () => {
    fakeGithub({ teams: TEAMS, users: ['oldcat', 'octocat'] })
    const worker = orderWorker()
    await worker.buys(from(EMAIL, PLUGIN), 'pi_claim')
    await historicalLogin('oldcat')
    await worker.stripeSends(
      chargeRefunded(FULL, 'pi_claim'),
      paid(from(EMAIL, ADD_ON), 'pi_next'),
    )
    expect((await worker.openLink('pi_next')).claim).not.toBeNull()
    expect(await testEnv.ENTITLEMENTS.get(`buyer_of:octocat:${HASH}`)).toBeNull()
  })
})

describe('what the worker remembers', () => {
  it('refuses to recall a saved login after its departure is recorded', async () => {
    await rememberLogin(testEnv, EMAIL, 'octocat')
    expect(await recallLogin(testEnv, EMAIL)).toBe('octocat')

    await buyerHistoryGuard(testEnv, 'left', 'octocat').blockBuyerHistory()

    expect(await recallLogin(testEnv, EMAIL)).toBeNull()
  })

  it('refuses to recall a saved login when ownership cannot be checked', async () => {
    await rememberLogin(testEnv, EMAIL, 'octocat')
    const unavailable = {
      ...testEnv,
      get CLAIM_GUARD(): CloudflareBindings['CLAIM_GUARD'] {
        throw new Error('Ownership store unavailable')
      },
    }

    const login = await recallLogin(unavailable, EMAIL).catch(() => null)
    expect(login).toBeNull()
  })

  it('is the login under a hash of the email, found from either side, for good', async () => {
    fakeGithub({ teams: TEAMS })
    await orderWorker().buys(from(EMAIL, PLUGIN))
    expect(await remembered()).toEqual({
      [`buyer_login:${HASH}`]: { value: 'octocat', expiration: undefined },
      [`buyer_of:octocat:${HASH}`]: { value: '1', expiration: undefined },
    })
  })

  it('goes for every email of a login that leaves the organization, and for no other login', async () => {
    fakeGithub({ teams: TEAMS, users: ['octocat', 'octocat-2'] })
    const worker = orderWorker()
    await worker.buys(from('one@example.com', PLUGIN), 'pi_one')
    await worker.buys(from('two@example.com', ADD_ON), 'pi_two')
    await worker.buys(from('other@example.com', PLUGIN), 'pi_3', 'octocat-2')

    // One purchase still stands, so the buyer stays and is not asked again.
    await worker.stripeSends(chargeRefunded(FULL, 'pi_one'))
    await worker.stripeSends(paid(from('one@example.com', PLUGIN), 'pi_four'))
    expect((await worker.openLink('pi_four')).claim).toBeNull()

    await worker.stripeSends(
      chargeRefunded(FULL, 'pi_two'),
      chargeRefunded(FULL, 'pi_four'),
      paid(from('one@example.com', PLUGIN), 'pi_five'),
      paid(from('two@example.com', PLUGIN), 'pi_six'),
      paid(from('other@example.com', ADD_ON), 'pi_seven'),
    )
    expect((await worker.openLink('pi_five')).claim).not.toBeNull()
    expect((await worker.openLink('pi_six')).claim).not.toBeNull()
    expect((await worker.openLink('pi_seven')).view).toEqual({
      kind: 'granted',
      username: 'octocat-2',
    })
  })

  it('is nothing after a claim that was not granted', async () => {
    fakeGithub({ teams: ['iagreed'] })
    const worker = orderWorker()
    await worker.buys(from(EMAIL, ADD_ON), 'pi_first')
    expect((await worker.openLink('pi_first')).view).toEqual({ kind: 'failed' })

    await worker.stripeSends(paid(from(EMAIL, PLUGIN), 'pi_second'))
    expect((await worker.openLink('pi_second')).claim).not.toBeNull()
    expect(await remembered()).toEqual({})
  })

  it('is nothing after a purchase with no email', async () => {
    fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    for (const blank of ['', ' ']) {
      await worker.buys(from(blank, PLUGIN), `pi_a${blank.length}`)
      await worker.stripeSends(paid(from(blank, ADD_ON), `pi_b${blank.length}`))
      const { claim } = await worker.openLink(`pi_b${blank.length}`)
      expect(claim).not.toBeNull()
    }
    expect(await remembered()).toEqual({})
  })

  it('is nothing when a refund took the login out before the grant had finished', async () => {
    const gh = fakeGithub({ teams: TEAMS })
    const worker = orderWorker()
    await worker.stripeSends(paid(from(EMAIL, PLUGIN), 'pi_first'))
    await worker.submitClaim('pi_first')

    // The platform suspends the claim's instance just after its grant is committed.
    const { step, resume } = makeMemoStep('claim-guard-commit')
    const { params } = worker.queued.shift()!
    await worker.execute(params, step).catch(() => {})
    await worker.stripeSends(chargeRefunded(FULL, 'pi_first'))
    expect([...gh.orgMembers]).toEqual([])

    resume()
    await worker.execute(params, step)
    expect(await remembered()).toEqual({
      'buyer_history_left:octocat': { value: '1', expiration: undefined },
    })
  })
})
