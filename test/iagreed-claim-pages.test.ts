// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: the IAGREED Plugin claim pages, through the template and the claim routes.
// Modified by DOT-Empire on 2026-12-07: guard against unsupported claims about payments and access.
// Modified by DOT-Empire on 2026-12-09: every support line links the Support page, never a mailto.
// Modified by DOT-Empire on 2026-12-29: no page calls the order a plugin, because it may hold only Add-Ons.

import {
  env as testEnv,
  listDurableObjectIds,
  runInDurableObject,
} from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorker } from '../src/create-worker'
import {
  defaultClaimTemplate,
  type ClaimView,
} from '../src/claim/claim-template'
import {
  CLAIM_SCREENS,
  createIagreedClaimTemplate,
  scenePath,
} from '../src/iagreed/claim-template'
import { FONT_FILES, fontPath } from '../src/iagreed/claim-style'
import type { Branding, RepoAccessConfig } from '../src/types'
import { stubAdapter } from './helpers'

// The deploy entries import the deployer's own config, which in a fresh clone is the neutral example
// whose empty org makes the worker refuse every request. Only that config is replaced here; the entries,
// the router and the claim controller are the real ones.
vi.mock('../src/config/repoaccess.config', () => {
  const config = {
    githubOrg: 'testorg',
    productTeamMap: { defaults: { teams: [] } },
  }
  return { sandbox: config, production: config }
})

const ORDER_PAGE = 'https://shop.example.test/confirmation'
const SUPPORT = 'https://shop.example.test/support'
const SUBMIT = '/*submit-script*/'
const POLL = '/*poll-script*/'
const INVITATION = 'https://github.com/orgs/Dots-Plugins/invitation'

const template = createIagreedClaimTemplate({
  orderPageUrl: ORDER_PAGE,
  supportUrl: SUPPORT,
})
const brand: Branding = { name: 'Acme Kits', logoUrl: '', faviconUrl: '' }

// One view of every kind the controller renders. A `Record` over the kind, so a kind added to Core's
// contract fails to compile here until it has a row.
const VIEWS: Record<ClaimView['kind'], ClaimView> = {
  form: { kind: 'form', token: 'tok_abc', submitScript: SUBMIT },
  confirm: {
    kind: 'confirm',
    token: 'tok_abc',
    username: ' octocat ',
    handle: 'octocat',
    submitScript: SUBMIT,
  },
  submitted: { kind: 'submitted', token: 'tok_abc', username: 'octocat' },
  busy: { kind: 'busy', token: 'tok_abc' },
  pending: { kind: 'pending', pollScript: POLL },
  granted: { kind: 'granted', username: 'octocat' },
  failed: { kind: 'failed' },
  invalid: { kind: 'invalid' },
  ended: { kind: 'ended' },
}
const KINDS = Object.keys(VIEWS) as ClaimView['kind'][]

const render = async (view: ClaimView, b: Branding = brand) =>
  String(await template({ brand: b, view }))

/** Every scene path a page's markup names, in document order. */
const scenesIn = (html: string) =>
  [...html.matchAll(/<img\b[^>]*\bsrc="(\/iagreed\/scenes\/[^"]+)"/g)].map(
    (m) => m[1],
  )

/** The opening tag of the element carrying `id`, or undefined when there is none. */
const tagWithId = (html: string, id: string) =>
  new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0]

/** Every anchor in `markup` that opens the Support page. */
const supportLinksIn = (markup: string, address = SUPPORT) =>
  [...markup.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].filter(
    (m) => m[1] === address,
  )

/** The card of a page that shows one screen: everything a buyer reads beside the scene. */
const cardOf = (html: string) =>
  /<div class="card">([\s\S]*?)<\/div>\s*<div class="stage"/.exec(html)?.[1] ??
  ''

const pageText = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:apos|#39|#x27);/gi, "'")
    .replace(/\s+/g, ' ')

/**
 * Every address the page makes the browser FETCH on its own: subresource attributes, and every
 * `url(...)` or `@import` in its styles. Navigations a buyer chooses - anchors and form actions -
 * request nothing until clicked, so they are not read.
 */
function fetchedBy(html: string): string[] {
  const found: string[] = []
  const subresource =
    /<(img|script|link|iframe|source|video|audio|embed|object|input)\b[^>]*?\s(src|href|srcset|data|poster)="([^"]*)"/g
  for (const m of html.matchAll(subresource)) {
    if (m[1] === 'input' && m[2] !== 'src') continue
    found.push(m[3])
  }
  for (const m of html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g))
    found.push(m[1])
  for (const m of html.matchAll(/@import\s+["']([^"']+)["']/g)) found.push(m[1])
  return found
}

// A `#fragment` names something in the page itself, such as the logo's ink filter.
const ownOrigin = (address: string) =>
  address.startsWith('#') ||
  address.startsWith('data:') ||
  (address.startsWith('/') && !address.startsWith('//'))

describe('every claim view renders through the IAGREED template', () => {
  it.each(KINDS)('%s never calls the order a plugin', async (kind) => {
    const html = await render(VIEWS[kind])
    expect(html).not.toMatch(/\b(?:your|my|the) (?:plugin|copy)\b/i)
  })

  it.each(KINDS)(
    '%s opens with a doctype and carries its scene, the logo and a link to the Support page',
    async (kind) => {
      const html = await render(VIEWS[kind])
      expect(html.slice(0, 15).toLowerCase()).toBe('<!doctype html>')
      expect(scenesIn(html)).toContain(scenePath(kind))
      expect(tagWithId(html, 'iagreed-plugin-logo')).toMatch(/^<svg\b/)
      expect(supportLinksIn(html)).not.toHaveLength(0)
      expect(html).not.toContain('mailto:')
    },
  )

  it.each(['failed', 'invalid', 'ended'] as const)(
    "%s sends the buyer to the Support page from the screen's own card",
    async (kind) => {
      const card = cardOf(await render(VIEWS[kind]))
      expect(supportLinksIn(card)).toHaveLength(1)
      expect(card).not.toContain('mailto:')
    },
  )

  it('each view shows a scene of its own, and pending carries the taking-longer scene too', async () => {
    const shown = new Map<string, string[]>()
    for (const kind of KINDS)
      shown.set(kind, scenesIn(await render(VIEWS[kind])))
    for (const kind of KINDS) {
      expect(shown.get(kind)).toEqual(
        kind === 'pending'
          ? [scenePath('slow'), scenePath('pending')]
          : [scenePath(kind)],
      )
    }
    expect(new Set([...shown.values()].flat()).size).toBe(CLAIM_SCREENS.length)
  })

  it.each(['form', 'confirm'] as const)(
    "%s embeds Core's submit script and gives its form and button Core's ids",
    async (kind) => {
      const html = await render(VIEWS[kind])
      expect(html).toContain(`<script>${SUBMIT}</script>`)
      const claimForm =
        /<form\b[^>]*\bid="claim-form"[^>]*>([\s\S]*?)<\/form>/.exec(html)
      expect(claimForm?.[0]).toContain('action="/claim/tok_abc"')
      expect(claimForm?.[0]).toContain('method="post"')
      expect(claimForm?.[1]).toMatch(
        /<button\b[^>]*\bid="claim-btn"[^>]*type="submit"/,
      )
      expect(claimForm?.[1]).toMatch(/<input\b[^>]*\bname="github_username"/)
    },
  )

  it("pending embeds Core's poll script and the hidden bytxn-slow element it reveals", async () => {
    const html = await render(VIEWS.pending)
    expect(html).toContain(`<script>${POLL}</script>`)
    expect(tagWithId(html, 'bytxn-slow')).toContain('style="display:none"')
  })

  it('ended leaves the payment outcome open in the card and speech bubbles', async () => {
    const text = pageText(await render(VIEWS.ended))
    expect(text).not.toMatch(
      /\b(?:payment|purchase|order) (?:was |is |has been )?(?:refunded|disputed)\b/i,
    )
    expect(text).not.toMatch(
      /\b(?:refund|dispute|chargeback)(?:'s| is| was) (?:done|complete|processed|settled)\b/i,
    )
  })

  it('the taking-longer panel links to support without promising a saved claim or an invitation', async () => {
    const html = await render(VIEWS.pending)
    const slowPanel =
      /<div\b[^>]*\bid="bytxn-slow"[^>]*>([\s\S]*?)(?=<div class="main">)/.exec(
        html,
      )?.[1] ?? ''

    expect(supportLinksIn(slowPanel)).toHaveLength(1)
    expect(slowPanel).not.toContain('mailto:')
    const text = pageText(slowPanel)
    expect(text).not.toMatch(/\bclaim (?:is|are|was|were) (?:both )?saved\b/i)
    expect(text).not.toMatch(
      /\b(?:we(?:'ll| will)|support will) (?:manually )?(?:add|invite|grant)\b/i,
    )
  })

  it('the views that carry no script embed none', async () => {
    for (const kind of KINDS.filter(
      (k) => k !== 'form' && k !== 'confirm' && k !== 'pending',
    )) {
      expect(await render(VIEWS[kind])).not.toContain('<script')
    }
  })

  it('confirm links the profile from the handle the grant uses, off-site without a referrer', async () => {
    const anchor = tagWithId(await render(VIEWS.confirm), 'claim-profile-link')
    expect(anchor).toContain('href="https://github.com/octocat"')
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
  })

  it('granted names the claimed account, links to the invitation and back to the order page', async () => {
    const html = await render(VIEWS.granted)
    expect(
      /<[a-z]+\b[^>]*\bid="granted-username"[^>]*>([^<]*)</.exec(html)?.[1],
    ).toBe('octocat')
    const invite = tagWithId(html, 'accept-invite')
    expect(invite).toContain(`href="${INVITATION}"`)
    expect(invite).toContain('rel="noopener noreferrer"')
    expect(html).toContain(`href="${ORDER_PAGE}"`)
  })

  it('granted without a handle names no account and still links to the invitation', async () => {
    const html = await render({ kind: 'granted' })
    expect(tagWithId(html, 'granted-username')).toBeUndefined()
    expect(tagWithId(html, 'accept-invite')).toContain(`href="${INVITATION}"`)
  })

  it('a typed value and an error are escaped, never markup', async () => {
    const hostile = '"><script>alert(1)</script>'
    const html = await render({
      kind: 'form',
      token: 'tok_abc',
      value: hostile,
      error: hostile,
      submitScript: SUBMIT,
    })
    expect(html).not.toContain('<script>alert(1)')
    expect(html.match(/<script\b/g)).toHaveLength(1)
  })
})

describe('the claim pages request nothing from another host', () => {
  // A seller brand that names another host for its logo and favicon: the template must not fetch them.
  const offsite: Branding = {
    name: 'Acme Kits',
    logoUrl: 'https://cdn.example.test/logo.png',
    faviconUrl: 'https://cdn.example.test/favicon.ico',
  }

  it.each(KINDS)('%s fetches only its own paths', async (kind) => {
    const fetched = fetchedBy(await render(VIEWS[kind], offsite))
    expect(fetched.filter((address) => !ownOrigin(address))).toEqual([])
    expect(fetched).toContain(scenePath(kind))
  })

  it('the check catches a page that fetches from another host', () => {
    const planted = [
      '<img src="https://cdn.example.test/a.jpg">',
      '<link rel="icon" href="//cdn.example.test/f.ico">',
      '<style>@font-face{src:url("https://fonts.example.test/x.woff2")}</style>',
      '<style>@import "https://cdn.example.test/x.css";</style>',
      '<script src="https://cdn.example.test/x.js"></script>',
    ]
    for (const html of planted) {
      expect(fetchedBy(html).some((address) => !ownOrigin(address))).toBe(true)
    }
  })
})

describe("the scene and font paths the pages name are the worker's static assets", () => {
  // The deployed worker answers a path its static assets hold before its own routes run, and the test
  // pool's SELF skips that router, so each path is fetched from the assets binding it reads.
  const served = (address: string) =>
    testEnv.ASSETS.fetch(`https://access.example${address}`)

  async function namedPaths() {
    const named = new Set<string>()
    for (const kind of KINDS) {
      for (const address of fetchedBy(await render(VIEWS[kind]))) {
        if (address.startsWith('/iagreed/')) named.add(address)
      }
    }
    return [...named]
  }

  it('the pages name all ten scenes and all four fonts', async () => {
    const named = await namedPaths()
    for (const screen of CLAIM_SCREENS)
      expect(named).toContain(scenePath(screen))
    for (const file of FONT_FILES) expect(named).toContain(fontPath(file))
    expect(named).toHaveLength(CLAIM_SCREENS.length + FONT_FILES.length)
  })

  it('every one of them is served, as a picture or a font', async () => {
    for (const address of await namedPaths()) {
      const res = await served(address)
      expect(res.status, address).toBe(200)
      expect(res.headers.get('content-type'), address).toMatch(
        address.endsWith('.woff2') ? /^font\/woff2/ : /^image\/jpeg/,
      )
      await res.arrayBuffer()
    }
  })

  it('each font is served with its licence beside it', async () => {
    for (const file of FONT_FILES) {
      const licence = fontPath(file).replace(
        /-[A-Za-z]+\.woff2$/,
        '-LICENSE.txt',
      )
      const res = await served(licence)
      expect(res.status, licence).toBe(200)
      await res.arrayBuffer()
    }
  })

  it('a path with no asset behind it is not served', async () => {
    const res = await served('/iagreed/fonts/NoSuchFont-Variable.woff2')
    expect(res.status).toBe(404)
    await res.arrayBuffer()
  })
})

// The routes, through `createWorker` with the IAGREED template: real ENTITLEMENTS KV, real CLAIM_GUARD,
// and a mocked Workflow binding, as the claim suite sets them up.
describe('the claim routes serve the IAGREED pages', () => {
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

  const config: RepoAccessConfig = {
    githubOrg: 'testorg',
    productTeamMap: { defaults: { teams: [] } },
  }
  const app = createWorker({
    adapters: [stubAdapter()],
    config,
    claimTemplate: template,
  })

  const makeEnv = () =>
    ({
      ...testEnv,
      ACCESS_WORKFLOW: { create: vi.fn(), createBatch: vi.fn(async () => []) },
    }) as unknown as CloudflareBindings

  async function seedClaim(env: CloudflareBindings, token = 'tok_abc') {
    const pending = {
      adapter: 'stub',
      product_id: 'prod_x',
      teams: ['kit-pro'],
      buyer_email: 'buyer@example.com',
      transaction_id: 'txn_1',
    }
    await env.ENTITLEMENTS.put(`claim:${token}`, JSON.stringify(pending), {
      expirationTtl: 60,
    })
    await env.ENTITLEMENTS.put('claim_txn:stub:txn_1', token, {
      expirationTtl: 60,
    })
    return token
  }

  const post = (body: string): RequestInit => ({
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })

  // What a browser with JavaScript off does: drop every script, find the form carrying `marker` in a
  // hidden input, and send its action its fields. Throws when no such form is in the markup.
  function submitForm(html: string, marker: string) {
    const scriptless = html.replace(/<script[\s\S]*?<\/script>/g, '')
    const forms = scriptless.match(/<form\b[\s\S]*?<\/form>/g) ?? []
    const target = forms.find((f) =>
      [...f.matchAll(/<input\b[^>]*>/g)].some(
        (m) =>
          m[0].includes('type="hidden"') && m[0].includes(`name="${marker}"`),
      ),
    )
    if (!target) throw new Error(`no scriptless form carrying "${marker}"`)
    expect(target).toContain('method="post"')
    const action = /action="([^"]*)"/.exec(target)?.[1] ?? ''
    const fields: string[] = []
    for (const input of target.matchAll(/<input\b[^>]*>/g)) {
      const name = /name="([^"]*)"/.exec(input[0])?.[1]
      if (!name) continue
      const value = /value="([^"]*)"/.exec(input[0])?.[1] ?? ''
      fields.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    }
    return { action, init: post(fields.join('&')), form: target }
  }

  const batchCalls = (env: CloudflareBindings) =>
    (env.ACCESS_WORKFLOW.createBatch as ReturnType<typeof vi.fn>).mock.calls

  async function confirmScreen(env: CloudflareBindings) {
    const token = await seedClaim(env)
    const res = await app.request(
      `/claim/${token}`,
      post('github_username=octocat'),
      env,
    )
    expect(res.status).toBe(200)
    return { token, html: await res.text() }
  }

  it('confirming from the scriptless confirm page grants to the handle', async () => {
    const env = makeEnv()
    const { token, html } = await confirmScreen(env)
    expect(scenesIn(html)).toEqual([scenePath('confirm')])

    const { action, init, form } = submitForm(html, 'confirmed')
    expect(action).toBe(`/claim/${token}`)
    // The marker rides in a hidden input, never on a button the submit script may disable.
    expect(form).not.toMatch(/<button\b[^>]*\bname=/)
    const res = await app.request(action, init, env)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/claim/by-txn/stub/txn_1')
    expect(batchCalls(env)).toHaveLength(1)
    expect(batchCalls(env)[0][0][0].id).toBe(
      'stub-claim_completed-txn_1-octocat',
    )
  })

  it('changing the username from the scriptless confirm page returns the form with the value, spending nothing', async () => {
    const env = makeEnv()
    const { html } = await confirmScreen(env)

    const { action, init, form } = submitForm(html, 'edit')
    expect(form).not.toMatch(/<button\b[^>]*\bname=/)
    const res = await app.request(action, init, env)
    expect(res.status).toBe(200)
    const back = await res.text()
    expect(scenesIn(back)).toEqual([scenePath('form')])
    expect(back).toMatch(
      /<input\b[^>]*name="github_username"[^>]*value="octocat"/,
    )
    expect(batchCalls(env)).toHaveLength(0)
  })

  it("a claim link with nothing resolved yet serves the setting-up page with Core's poll script", async () => {
    const env = makeEnv()
    const res = await app.request('/claim/by-txn/stub/txn_none', {}, env)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(scenesIn(html)).toEqual([scenePath('slow'), scenePath('pending')])
    expect(html).toContain('repoaccess_bytxn:')
    expect(tagWithId(html, 'bytxn-slow')).toContain('style="display:none"')
  })
})

describe('both deploy entries serve the IAGREED pages', () => {
  const env = () =>
    ({
      ...testEnv,
      ACCESS_WORKFLOW: { create: vi.fn(), createBatch: vi.fn(async () => []) },
    }) as unknown as CloudflareBindings

  const coreDefault = async () =>
    String(
      await defaultClaimTemplate({
        brand: { name: 'RepoAccess', logoUrl: '', faviconUrl: '' },
        view: { kind: 'invalid' },
      }),
    )

  it.each([
    ['the test worker', () => import('../src/index')],
    ['the live worker', () => import('../src/index.production')],
  ])('%s', async (_name, entry) => {
    const worker = (await entry()).default
    const res = await worker.request('/claim/nope', {}, env())
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(scenesIn(html)).toEqual([scenePath('invalid')])
    expect(tagWithId(html, 'iagreed-plugin-logo')).toBeDefined()
    expect(
      supportLinksIn(html, 'https://iagreedplugin.com/support'),
    ).not.toHaveLength(0)
    expect(html).not.toContain('mailto:')
    expect(html).not.toBe(await coreDefault())
  })
})
