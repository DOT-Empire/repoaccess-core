/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: the IAGREED Plugin claim pages, passed to createWorker({ claimTemplate }).
// Modified by DOT-Empire on 2026-12-06: ended and taking-longer copy reflects only what the page knows.
// Modified by DOT-Empire on 2026-12-09: every support line links the Support page in place of an email address.
// Modified by DOT-Empire on 2026-12-29: the pages call every purchase an order, because it may hold only Add-Ons.

import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Branding, ClaimTemplate } from '../claim/claim-template'
import { CLAIM_CSS } from './claim-style'

/**
 * The IAGREED Plugin's claim pages: every view Core's claim controller renders, in the sales page's
 * look, each with its own Genie and Meatbag scene. Core's controller keeps every piece of logic; this
 * renders HTML only, and keeps Core's contract - the `claim-form` / `claim-btn` ids and the embedded
 * submit script on `form` and `confirm`, both `confirm` choices as plain submissions, and the poll
 * script with the `bytxn-slow` element on `pending`.
 */

/** One screen per view kind, plus `slow`: the `pending` page once Core's poll script gives up. */
export const CLAIM_SCREENS = [
  'form',
  'confirm',
  'submitted',
  'busy',
  'pending',
  'slow',
  'granted',
  'failed',
  'invalid',
  'ended',
] as const

export type ClaimScreen = (typeof CLAIM_SCREENS)[number]

/** Where the worker serves a screen's scene, from `public/iagreed/scenes/`. */
export const scenePath = (screen: ClaimScreen) =>
  `/iagreed/scenes/${screen}.jpg`

const INVITATION_URL = 'https://github.com/orgs/Dots-Plugins/invitation'
const PRODUCT_NAME = 'IAGREED Plugin'
const CLAIM_STEP = 'Step 1 of 3'
const ACCEPT_STEP = 'Step 2 of 3'

export interface IagreedClaimTemplateOptions {
  /** The buyer's order page, where the install steps continue after the invite is accepted. */
  orderPageUrl: string
  /** The Support page every screen's footer and every dead end links the buyer to. */
  supportUrl: string
}

const SCREEN: Record<
  ClaimScreen,
  { title: string; step?: string; genie: Child; meatbag: Child }
> = {
  form: {
    title: 'Claim your order',
    step: CLAIM_STEP,
    genie: (
      <>
        Name's on the list or it isn't. <strong>GitHub</strong> name, please.
      </>
    ),
    meatbag: "I paid! I'm definitely on the list!",
  },
  confirm: {
    title: 'Is this you?',
    step: CLAIM_STEP,
    genie: (
      <>
        Squint at it. I don't fix typos. I don't fix <strong>anything</strong>.
      </>
    ),
    meatbag: "That's… probably me.",
  },
  submitted: {
    title: 'Adding you now',
    step: CLAIM_STEP,
    genie: "I'm on it.",
    meatbag: "You're lying down.",
  },
  busy: {
    title: 'Already on it',
    step: CLAIM_STEP,
    genie: 'One wish at a time.',
    meatbag: 'But I only made one!',
  },
  pending: {
    title: 'Setting up your access',
    step: CLAIM_STEP,
    genie: (
      <>
        Working. <strong>Very</strong> hard. Don't watch.
      </>
    ),
    meatbag: 'Is that… my paperwork?',
  },
  slow: {
    title: 'Taking longer than usual',
    step: CLAIM_STEP,
    genie: "I've run out of excuses.",
    meatbag: 'You were using the same one.',
  },
  granted: {
    title: "You're in",
    step: ACCEPT_STEP,
    genie: (
      <>
        Wish granted. Now <strong>you</strong> press a button. I'm not doing
        everything.
      </>
    ),
    meatbag: "I'M IN!!",
  },
  failed: {
    title: "That didn't work",
    genie: "That wasn't me.",
    meatbag: (
      <>
        It was <strong>definitely</strong> you.
      </>
    ),
  },
  invalid: {
    title: "This link doesn't work anymore",
    genie: "Link's dead. Don't look at me.",
    meatbag: "I'm looking at you.",
  },
  ended: {
    title: 'Your access has ended',
    genie: (
      <>
        Access ended. The rope goes <strong>back up</strong>.
      </>
    ),
    meatbag: 'Can I at least keep the envelope?',
  },
}

// Emitted first, as Core's own layout does: without it the page lays out in quirks mode.
const DOCTYPE = raw('<!doctype html>\n')

/** The straight IAGREED Plugin logo, drawn as plugin-funnels-web's iagreed-logo.ts and StampInk draw it. */
const Logo = () => (
  <svg
    id="iagreed-plugin-logo"
    class="logo"
    viewBox="0 0 410 136"
    width="410"
    height="136"
    role="img"
    aria-label={PRODUCT_NAME}
  >
    <defs aria-hidden="true">
      <filter
        id="iagreed-plugin-logo-ink"
        x="-5%"
        y="-5%"
        width="110%"
        height="110%"
        color-interpolation-filters="sRGB"
      >
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.022 0.05"
          numOctaves="2"
          seed="11"
          result="blot-noise"
        />
        <feColorMatrix
          in="blot-noise"
          type="matrix"
          values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.6 2.5"
          result="blot"
        />
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.9"
          numOctaves="1"
          seed="4"
          result="grain-noise"
        />
        <feColorMatrix
          in="grain-noise"
          type="matrix"
          values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.2 2.95"
          result="grain"
        />
        <feComposite
          in="SourceGraphic"
          in2="blot"
          operator="in"
          result="blotted"
        />
        <feComposite in="blotted" in2="grain" operator="in" result="inked" />
        <feDisplacementMap
          in="inked"
          in2="grain-noise"
          scale="2.2"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </defs>
    <g filter="url(#iagreed-plugin-logo-ink)" aria-hidden="true">
      <rect x="5" y="5" width="400" height="126" rx="15" stroke-width="7" />
      <path
        d="M272.5 118.5 H384.5 A8 8 0 0 0 392.5 110.5 V25.5 A8 8 0 0 0 384.5 17.5 H25.5 A8 8 0 0 0 17.5 25.5 V110.5 A8 8 0 0 0 25.5 118.5 H137.5"
        stroke-width="2.5"
      />
      <text
        class="word"
        x="205"
        y="95"
        font-size="72"
        letter-spacing="3"
        text-anchor="middle"
      >
        <tspan class="i">I</tspan>AGREED
      </text>
      <text
        class="label"
        x="209.5"
        y="124"
        font-size="19"
        letter-spacing="9"
        text-anchor="middle"
      >
        PLUGIN
      </text>
    </g>
  </svg>
)

const Page = (props: {
  brand: Branding
  screen: ClaimScreen
  supportUrl: string
  children: Child
}) => {
  const { title, step } = SCREEN[props.screen]
  return (
    <>
      {DOCTYPE}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>
            {title} · {PRODUCT_NAME}
          </title>
          {/* No `brand.faviconUrl` or `brand.logoUrl`: either could name another host, and these
              pages request nothing from one. The browser asks this worker for /favicon.ico. */}
          <style>{raw(CLAIM_CSS)}</style>
        </head>
        <body>
          <header class="topbar">
            <Logo />
            <span class="tag">Claim your order</span>
            {step ? <span class="step">{step}</span> : null}
          </header>
          <main>{props.children}</main>
          <footer class="foot">
            <span>
              Stuck? <a href={props.supportUrl}>Open a support ticket</a>. An
              agent replies right away, or I do within 24 hours.
            </span>
            <span>{props.brand.name}</span>
          </footer>
        </body>
      </html>
    </>
  )
}

/**
 * One screen's card beside its scene. The scene and its two bubbles are decoration - the card says
 * everything a buyer needs - so the stage is hidden from assistive technology.
 */
const Screen = (props: {
  screen: ClaimScreen
  id?: string
  hidden?: boolean
  children: Child
}) => {
  const { genie, meatbag } = SCREEN[props.screen]
  return (
    <div
      class="main"
      id={props.id}
      style={props.hidden ? 'display:none' : undefined}
    >
      <div class="card">{props.children}</div>
      <div class="stage" aria-hidden="true">
        <div class="bubble g">{genie}</div>
        <img
          class="scene"
          src={scenePath(props.screen)}
          alt=""
          width="960"
          height="720"
          decoding="async"
          loading={props.hidden ? 'lazy' : undefined}
        />
        <div class="bubble m">{meatbag}</div>
      </div>
    </div>
  )
}

const Working = () => (
  <div class="dots" aria-hidden="true">
    <span></span>
    <span></span>
    <span></span>
  </div>
)

const ClaimForm = (props: {
  token: string
  error?: string
  value?: string
  submitScript: string
}) => (
  <Screen screen="form">
    <p class="eyebrow">Your order went through</p>
    <h1>
      Claim your order with your <strong>GitHub username</strong>
    </h1>
    <p>
      Everything you bought lives in a private home on GitHub. Type the username
      you'll install it with, and I'll send that account an invite.
    </p>
    {props.error ? (
      <p class="bad" id="claim-error" role="alert">
        {props.error}
      </p>
    ) : null}
    <form id="claim-form" method="post" action={`/claim/${props.token}`}>
      <label for="github_username">Your GitHub username</label>
      <input
        id="github_username"
        name="github_username"
        autocomplete="off"
        autocapitalize="none"
        spellcheck={false}
        autofocus
        required
        placeholder="your GitHub username"
        value={props.value ?? ''}
        aria-invalid={props.error ? 'true' : undefined}
        aria-describedby={props.error ? 'claim-error claim-hint' : 'claim-hint'}
      />
      <p class="hint" id="claim-hint">
        Type it exactly. One typo and the invite goes to somebody else, or to
        nobody.
        <br />
        No GitHub account yet?{' '}
        <a
          href="https://github.com/signup"
          target="_blank"
          rel="noopener noreferrer"
        >
          Make a free one
        </a>
        , then come back here.
      </p>
      <button id="claim-btn" class="btn" type="submit">
        Claim my order →
      </button>
    </form>
    <script>{raw(props.submitScript)}</script>
  </Screen>
)

// Both choices are plain submissions, each carrying its marker in a hidden input of its own form, so
// the step works with JavaScript off and the submit script disabling a button can drop no decision.
// The profile link is built from `handle`, the value the grant uses, never from the typed `username`.
const ClaimConfirm = (props: {
  token: string
  username: string
  handle: string
  submitScript: string
}) => (
  <Screen screen="confirm">
    <p class="eyebrow">Check before you send</p>
    <h1>
      Is <span class="hl">this</span> you?
    </h1>
    <p>
      You typed <span class="handle">{props.username}</span>. Open the profile
      and make sure it's yours.
    </p>
    <p class="profile">
      <a
        id="claim-profile-link"
        href={`https://github.com/${props.handle}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open github.com/{props.handle} ↗
      </a>
    </p>
    <p class="warn">
      The invite goes to this account and nobody else's. If it's someone else's,
      they get your order and I can't undo it from here.
    </p>
    <form id="claim-form" method="post" action={`/claim/${props.token}`}>
      <input type="hidden" name="github_username" value={props.username} />
      <input type="hidden" name="confirmed" value="1" />
      <button id="claim-btn" class="btn" type="submit">
        Yes, that's me. Add {props.username}
      </button>
    </form>
    <form method="post" action={`/claim/${props.token}`}>
      <input type="hidden" name="github_username" value={props.username} />
      <input type="hidden" name="edit" value="1" />
      <button class="btn-quiet" type="submit">
        No, change the username
      </button>
    </form>
    <script>{raw(props.submitScript)}</script>
  </Screen>
)

// Core renders this only as a fallback when a submitted claim has no transaction to redirect to, so
// nothing on it moves on by itself.
const ClaimSubmitted = (props: { token: string; username: string }) => (
  <Screen screen="submitted">
    <p class="eyebrow">Hang tight</p>
    <h1>
      Adding <span class="handle">{props.username}</span> now
    </h1>
    <Working />
    <p>
      I'm sending that account its invite. Watch your email and your GitHub
      notifications for it.
    </p>
    <p class="hint">
      Typed the wrong name?{' '}
      <a href={`/claim/${props.token}`}>Go back and fix it</a> before the invite
      goes out.
    </p>
  </Screen>
)

const ClaimBusy = (props: { token: string }) => (
  <Screen screen="busy">
    <p class="eyebrow">Hang on</p>
    <h1>I'm already working on this one</h1>
    <p>
      This claim was already sent. Give it a moment, then refresh to see how it
      went.
    </p>
    <a class="btn" href={`/claim/${props.token}`}>
      Refresh this page
    </a>
    <p class="hint">
      If no invite shows up and you think you typed the wrong username,
      refreshing lets you fix it.
    </p>
  </Screen>
)

// The taking-longer screen comes first and hidden, as `bytxn-slow`. Core's poll script reveals it
// once it stops polling, and the stylesheet then hides the setting-up screen after it.
const ClaimPending = (props: { pollScript: string; supportUrl: string }) => (
  <>
    <Screen screen="slow" id="bytxn-slow" hidden>
      <p class="eyebrow">Still waiting</p>
      <h1>This is taking longer than usual</h1>
      <p class="warn">
        This page hasn't confirmed your access. Refresh it once. If it's still
        here, <a href={props.supportUrl}>open a support ticket</a> with the
        address you used at checkout so we can check your order and access.
      </p>
      <a class="btn" href="">
        Refresh this page
      </a>
      <p class="hint">Tell us what you see on this page, too.</p>
    </Screen>
    <Screen screen="pending">
      <p class="eyebrow">Almost there</p>
      <h1>Setting up your access</h1>
      <Working />
      <p>
        This usually takes under a minute. The page checks again by itself, so
        you can leave it alone.
      </p>
    </Screen>
    <script>{raw(props.pollScript)}</script>
  </>
)

const ClaimGranted = (props: { username?: string; orderPageUrl: string }) => (
  <Screen screen="granted">
    <p class="eyebrow ok">✓ Access granted</p>
    <h1>
      You're in. <strong>One last click.</strong>
    </h1>
    <p>
      GitHub has your invite. Accept it while you're signed in as{' '}
      {props.username ? (
        <span class="handle" id="granted-username">
          {props.username}
        </span>
      ) : (
        'the account you just claimed with'
      )}
      .
    </p>
    <a
      id="accept-invite"
      class="btn"
      href={INVITATION_URL}
      target="_blank"
      rel="noopener noreferrer"
    >
      Accept my GitHub invite →
    </a>
    <ul class="list small">
      <li>
        <b>Nothing to accept?</b> You're probably signed in to GitHub as someone
        else. Sign in as {props.username ?? 'the account you claimed with'} and
        press the button again.
      </li>
      <li>
        <b>Already own one of our plugins?</b> You're already in. Skip this.
      </li>
      <li>
        <b>No invite yet?</b> It usually arrives in minutes, but it can take up
        to a day. It's also in your GitHub email.
      </li>
    </ul>
    <p class="next">
      <b>Then step 3:</b> go back to{' '}
      <a href={props.orderPageUrl}>your order page</a> and paste the install
      prompt into your agent.
    </p>
  </Screen>
)

const ClaimFailed = (props: { supportUrl: string; orderPageUrl: string }) => (
  <Screen screen="failed">
    <p class="eyebrow broke">Something broke</p>
    <h1>
      That didn't work. <strong>Not your fault.</strong>
    </h1>
    <p>I couldn't finish setting up your access. Your purchase is safe.</p>
    <a class="btn" href={props.supportUrl}>
      Open a support ticket →
    </a>
    <p class="hint">
      Give it the email you paid with, so we can find your order. We'll add you
      by hand. In the meantime, the ZIP download on{' '}
      <a href={props.orderPageUrl}>your order page</a> still works.
    </p>
  </Screen>
)

const ClaimInvalid = (props: { supportUrl: string }) => (
  <Screen screen="invalid">
    <p class="eyebrow">Link closed</p>
    <h1>This link doesn't work anymore</h1>
    <ul class="list">
      <li>
        <b>Just claimed?</b> You're probably already in.{' '}
        <a href={INVITATION_URL} target="_blank" rel="noopener noreferrer">
          Check for your GitHub invite
        </a>
        .
      </li>
      <li>
        <b>Got a refund?</b> Then your access has ended, and so has this link.
      </li>
      <li>
        <b>Neither?</b> <a href={props.supportUrl}>Open a support ticket</a>{' '}
        with the email you paid with, and we'll sort it out.
      </li>
    </ul>
  </Screen>
)

const ClaimEnded = (props: { supportUrl: string }) => (
  <Screen screen="ended">
    <p class="eyebrow">Access ended</p>
    <h1>
      Your access has <strong>ended</strong>
    </h1>
    <p>
      This purchase no longer gives you access to what you bought, and this
      claim link is closed.
    </p>
    <p class="hint">
      Think that's a mistake?{' '}
      <a href={props.supportUrl}>Open a support ticket</a> with the email you
      paid with, and we'll look into it.
    </p>
  </Screen>
)

/** The IAGREED Plugin's claim template, for `createWorker({ claimTemplate })`. */
export function createIagreedClaimTemplate({
  orderPageUrl,
  supportUrl,
}: IagreedClaimTemplateOptions): ClaimTemplate {
  return ({ brand, view }) => {
    const page = (screen: ClaimScreen, body: Child) => (
      <Page brand={brand} screen={screen} supportUrl={supportUrl}>
        {body}
      </Page>
    )
    switch (view.kind) {
      case 'form':
        return page(
          'form',
          <ClaimForm
            token={view.token}
            error={view.error}
            value={view.value}
            submitScript={view.submitScript}
          />,
        )
      case 'confirm':
        return page(
          'confirm',
          <ClaimConfirm
            token={view.token}
            username={view.username}
            handle={view.handle}
            submitScript={view.submitScript}
          />,
        )
      case 'submitted':
        return page(
          'submitted',
          <ClaimSubmitted token={view.token} username={view.username} />,
        )
      case 'busy':
        return page('busy', <ClaimBusy token={view.token} />)
      case 'pending':
        return page(
          'pending',
          <ClaimPending pollScript={view.pollScript} supportUrl={supportUrl} />,
        )
      case 'granted':
        return page(
          'granted',
          <ClaimGranted username={view.username} orderPageUrl={orderPageUrl} />,
        )
      case 'failed':
        return page(
          'failed',
          <ClaimFailed supportUrl={supportUrl} orderPageUrl={orderPageUrl} />,
        )
      case 'invalid':
        return page('invalid', <ClaimInvalid supportUrl={supportUrl} />)
      case 'ended':
        return page('ended', <ClaimEnded supportUrl={supportUrl} />)
    }
  }
}
