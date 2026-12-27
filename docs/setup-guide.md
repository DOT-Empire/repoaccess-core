<!-- Modified by DOT-Empire on 2026-12-21: the Stripe event list names payment_intent.succeeded. -->
<!-- Modified by DOT-Empire on 2026-12-26: orders of several products, who leaves the organization, and one claim for later purchases and waiting orders. -->

# Deliver GitHub repo access on payment - setup guide

> _There are two ways to run RepoAccess Core, and this guide covers one of them._
>
> - _**Embed it in your own worker** (`npm install repoaccess-core`) - you are in the right place, read on._
> - _**Clone this repo and deploy it as it is** - see [user-guide-stripe.md](user-guide-stripe.md), which walks
>   that setup by hand, dashboard by dashboard. The setup wizard drives those same steps for you if you would
>   rather it did (see the README)._

This guide gets your **self-hosted RepoAccess Worker** live: a buyer pays through your payment
provider, and they're automatically added to the right GitHub team (which carries access to your
private repo). It runs as a single Cloudflare Worker on your own account: no server, no SaaS fees,
and no cut of your sales.

**Target: ~10 minutes** once you have the accounts below.

## Prerequisites

- A **Cloudflare account** (free) + the `wrangler` CLI (add it to your project as a dev dependency:
  `npm i -D wrangler`, then `npx wrangler login`).
- A **GitHub organization** that owns the private repo(s) you sell.
- A **Stripe** account (core ships the Stripe adapter; the engine itself is provider-agnostic).
- Node.js + npm.

---

## What this costs to run

RepoAccess charges you nothing and takes no cut of a sale. The only resources it uses are Cloudflare's,
and it uses them at the moment a buyer pays you. Inside the free plan's limits that costs you nothing
at all; past them you are paying Cloudflare, never us.

Two of Cloudflare's free-plan limits are the ones that bind here: **1,000 KV writes a day** and
**3,000 Workflow steps a day**. A sale spends a handful of each.

| What happens                                                  | Workflow steps | KV writes | KV deletes |
| ------------------------------------------------------------- | -------------- | --------- | ---------- |
| Sale in `username` mode (the handle arrived with the payment) | 8              | 2         | 0          |
| Sale in `claim` mode (the buyer enters their handle)          | 16             | 8         | 3          |
| Later sale to a buyer who claimed before                      | 10             | 2         | 0          |
| Refund, chargeback or ended access, access revoked            | 12 to 13       | 1         | 1          |
| Refund that names one product in an order of several          | 12 to 15       | 1         | 0          |

Those figures are for the Stripe adapter, one team per product, and a buyer who is not already a
member. One step and one write of each sale is the alias that lets your `success_url` redirect resolve
to the purchase; an adapter whose redirect already carries the transaction id does not pay it. One of the
`claim` mode writes is made by the claim page itself when the buyer submits, not by the Workflow, and three
more are how the worker [remembers the buyer and finds their other orders](#one-claim-covers-later-purchases).
An order given because its buyer claimed another one costs a `claim` sale and one step more. Each team past
the first adds two steps to a sale and one to its refund.

A revoke costs 13 steps while the buyer's invitation is still pending and 12 once it is accepted, and one
more step plus one call per team when it re-issues an invitation for teams another purchase entitles. The
last thing it does before removing anyone from the organization is ask GitHub, in one step, whether they are
still in any team. If GitHub refuses your token that read, the worker lists your teams and checks each one
instead, which costs one step for every 100 teams you have and one for every team it checks. When a buyer
leaves the organization, the worker records the departure with the one KV write shown in the table.
For each saved claim it clears, add one KV write and one KV delete. Clearing a login from a historical
import can add two more deletes per email.

The last row counts both events Stripe sends for such a refund: the refund itself, which names the product,
and a `charge.refunded` beside it, which names nothing and changes nothing. It is the lower figure once the
buyer has accepted their invitation, and the higher one while it is pending, because cancelling it means
inviting them again for the products they keep.

Divide the limits by the table and the free plan carries roughly:

- **about 375 sales a day** in `username` mode,
- **about 125 a day** in `claim` mode, and about 300 to buyers who claimed before,
- **about 140 a day** in `username` mode and **100** in `claim` mode even if every single sale is refunded.

For sales alone, `username` mode runs out of steps first and `claim` mode runs out of writes first.
With a pending-invitation refund on every sale, a sale and refund together use 21 steps and 3 writes
in `username` mode, or 29 steps and 10 writes in `claim` mode with one saved email cleared. The
3,000-step limit still comes first in `username` mode, and the 1,000-write limit in `claim` mode.

If you outgrow that, the Workers Paid plan is **$5 a month** and lifts the same two limits to 1
million KV writes and 500,000 Workflow steps per month, with anything past that costing under a cent
per thousand operations. At the rates in the table that is tens of thousands of sales a month before
usage adds anything to the $5. By the time it does, the bill is a fraction of revenue you have already
taken.

Two smaller ceilings, so you know they exist: the free plan allows 100,000 Worker requests a day
across everything on the account, and 50 outbound calls per invocation. A revoke pages through your
organization's pending invitations, so the second one is worth knowing if your organization runs to
thousands of open invites.

**The table counts writes, not reads, and there is one place where that gap is worth naming.** While a
purchase is still waiting on its grant, the buyer's status page refreshes itself every four seconds, up
to twenty-five times, and each refresh re-reads a few keys. A grant that lands in a second or two costs
one or two of those refreshes; a grant stuck behind a GitHub rate-limit backoff can cost a single buyer
around a hundred KV reads and twenty-five Worker requests instead of one of each. Reads are still not
what runs out first - the free plan allows 100,000 KV reads a day against 1,000 writes, so at the sale
rates above the writes are gone long before the reads are. It is worth knowing as a multiplier you
cannot see in the table, not as a limit you are likely to hit.

---

## Step 1 - Get the worker

Install the core (or, for the Pro adapters, use your Pro build):

```bash
npm install repoaccess-core
```

Your entry composes the adapters you use and passes your typed config. It exports the three things the
Cloudflare runtime needs - the worker (`fetch`), the Workflow class, and the claim-guard Durable Object:

```ts
// src/index.ts
import { createWorker, createAccessWorkflow, ClaimGuard } from 'repoaccess-core'
import { stripe } from 'repoaccess-core/adapters/stripe'
import { config } from './repoaccess.config'

// Pass the SAME adapter list to both: createWorker (verifies + acks the webhook) and
// createAccessWorkflow (the Workflow that grants/revokes - and, for api_callback adapters, fetches
// the authoritative entity). Keep the two lists identical.
const adapters = [stripe]

export default createWorker({ adapters, config })
export class AccessWorkflow extends createAccessWorkflow(config, adapters) {}
export { ClaimGuard }
```

Your settings live in a typed `repoaccess.config.ts` (Step 5) - no escaped-JSON env vars. Secrets stay
in the runtime env (Step 6).

### Your tsconfig

RepoAccess core ships its TypeScript source (AGPL-open, no build step), so YOUR project's build compiles it.
Your `tsconfig.json` `compilerOptions` need:

```jsonc
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "Bundler", // or "NodeNext" - to resolve repoaccess-core's source exports
    "jsx": "react-jsx", // honors core's per-file `@jsxImportSource hono/jsx` pragmas (claim/delivery pages)
    "types": ["./worker-configuration.d.ts"], // your CF Env bindings - generate with the command below
    "strict": true,
    "skipLibCheck": true,
    "target": "ESNext",
  },
}
```

- `moduleResolution: "Bundler"` (or `NodeNext`) resolves `repoaccess-core` and `repoaccess-core/adapters/*`
  from source.
- `jsx: "react-jsx"` is required: core's claim / delivery pages are Hono JSX, and the per-file
  `@jsxImportSource hono/jsx` pragmas need this mode. You do NOT need a global `jsxImportSource` unless you
  also write your own Hono JSX.
- Install `hono` (the peer dependency) so `hono/jsx` resolves.
- `types: ["./worker-configuration.d.ts"]` - generate it with

  ```bash
  npx wrangler types --env-interface CloudflareBindings
  ```

  **The `--env-interface` flag is required, not decorative.** Plain `npx wrangler types` names the generated
  interface `Env`, while core's source refers to the global `CloudflareBindings`; without the flag every file
  you import from core fails with "Cannot find name 'CloudflareBindings'". This is the modern replacement for
  the deprecated `@cloudflare/workers-types` package, and it carries the Workers runtime types + your Env
  bindings. You do NOT need `"node"` in `types`: core's worker source is Node-free (the `node:` builtins in
  this repo live only in the clone-only setup wizard, never in the shipped worker code).

## Step 2 - Cloudflare bindings

Core reads three bindings from your worker's environment. Here is the whole of what it needs, as a
file you can start from - fill in your own `name`, `main` and KV id:

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-worker",
  "main": "src/index.ts", // YOUR entry - the file that calls createWorker() and exports the two classes
  "compatibility_date": "2026-08-09", // YOUR date. Core does not constrain it (see the note below).

  "workflows": [
    {
      "name": "my-worker-access",
      "binding": "ACCESS_WORKFLOW",
      "class_name": "AccessWorkflow",
    },
  ],

  "kv_namespaces": [
    { "binding": "ENTITLEMENTS", "id": "PASTE_YOUR_NAMESPACE_ID" },
  ],

  "durable_objects": {
    "bindings": [{ "name": "CLAIM_GUARD", "class_name": "ClaimGuard" }],
  },
  // REQUIRED alongside the Durable Object: without a migration entry the class cannot be deployed.
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["ClaimGuard"] }],

  "secrets": {
    "required": ["GITHUB_TOKEN", "STRIPE_WEBHOOK_SECRET"],
  },
}
```

**Binding names and class names are different things, and swapping them is the easiest mistake to make
here.** `ACCESS_WORKFLOW`, `ENTITLEMENTS` and `CLAIM_GUARD` are the names core's source reads off the env,
so they are not yours to rename. `AccessWorkflow` and `ClaimGuard` are the CLASSES, and both must be
exported from whatever file `main` points at, or wrangler cannot resolve the binding at all.

**`secrets.required` is also what gives you types.** `npx wrangler types` types only the names listed
there, and declaring a `secrets` block switches off name-inference from `.dev.vars` - so a secret you use
but do not list is a secret your editor does not know about. The values never go in this file: they live
in `.dev.vars` locally and are set on the deployed worker with `npx wrangler secret put` (Step 6).

**On `compatibility_date`: use your own.** It is the one value here that is genuinely yours, and core
imposes no floor on it - that was measured across dates from 2020 to 2030 with identical results, not
assumed. If you hit type errors inside core's `workflow.ts`, the cause is a missing or misnamed binding
above, not the date.

There are **no `vars`** - your non-secret config lives in `repoaccess.config.ts` (Step 5), not in
`wrangler.jsonc`. Create the KV namespace env-correctly:

```bash
# sandbox / dev
npx wrangler kv namespace create <worker-name>-ENTITLEMENTS
# production
npx wrangler kv namespace create <worker-name>-production-ENTITLEMENTS
```

Pass the full prefixed title, not a bare `ENTITLEMENTS`: wrangler titles the namespace exactly what you
type, titles are account-wide, and several workers on one account would collide on the bare name. So the
env-aware convention - `<worker-name>-ENTITLEMENTS` (sandbox) or `<worker-name>-production-ENTITLEMENTS`
(production), with `<worker-name>` the `name` in your `wrangler.jsonc` - is something you type, not
something the tool derives for you. The **binding stays `ENTITLEMENTS`** (the code reads
`env.ENTITLEMENTS`; never rename the binding). Then paste the returned id into `wrangler.jsonc` for the
matching env. (Workflows are available on the free plan.)

> **The Workflow `name` must be unique per worker.** A Workflow `name` is account-global and belongs
> to exactly one worker. If you run more than one RepoAccess worker on the same Cloudflare account
> (e.g. a Pro worker alongside this one, or separate staging/production deploys), give each a
> **distinct** workflow `name` - otherwise the later deploy silently reassigns the Workflow and breaks
> the other worker's binding.

## Step 3 - GitHub

1. **Teams = product tiers.** In your org, create a team per tier (e.g. `pro`). Buyers get added here.
2. **Attach your private repo(s) to the team** (Team → Repositories → **Add repository**). The team
   carries repo access - the worker never adds direct collaborators.
3. **⚠️ Set org Base permissions to `No permission`** (Org → Settings → Member privileges). This is the
   setting that makes per-product isolation actually work. Base permissions are the floor that **every**
   org member gets to **every** repo in the org. If it is `Read` (or higher) -
   and on many orgs the default is `Read` - then any buyer of any product can see all your private repos,
   and team scoping buys you nothing. With `No permission`, members get access **only** through their
   team(s), so buying product A (team A → repo A) grants repo A alone and other products' repos stay
   invisible. Keep the repos **private** (paid repos already are).
4. **Fine-grained PAT** (GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate
   new token):
   - Resource owner = **your org** (enable fine-grained PATs first: Org → Settings → Personal access tokens
     → **Settings**, under Fine-grained personal access tokens).
   - Repository access = **Public repositories** (the minimal option; GitHub no longer offers None - the
     token only manages membership, so do not select your private repos).
   - Organization permissions → **Members: Read and write** (and nothing else).
   - This token → secret `GITHUB_TOKEN` (Step 6). Your org slug goes in `config.githubOrg` (Step 5).
   - ⚠️ New orgs cap invitations at **50/24h for the first month** - age the org before a big launch.

### Harden the org (members = paying customers)

In this org, **"members" are buyers, not teammates** - treat them as untrusted and disable every member
privilege. Access comes **only** through team membership. Org **Owners keep full access regardless** -
these toggles restrict members, never you.

**Org → Settings → Member privileges** (each block has its own Save):

- **Base permissions → `No permission`** - the critical one (above).
- **Repository creation** → uncheck **Public and Private** (members don't create repos).
- **Repository forking** → off (no forking of private repos into member accounts).
- **Projects base permissions** → `No access`.
- **Pages creation** → uncheck **Public and Private**.
- **App access requests** → `Disable app access requests`.
- **GitHub Apps** ("Allow repository admins to install…") → off.
- **Admin repository permissions** → off for all: **Repository visibility change** (else a member-admin
  could flip a private paid repo to **public**), **Repository deletion and transfer**, **Issue deletion**,
  **Branch renames**.
- **Member team permissions → Team creation** → off.

**Org → Settings → Authentication security:**

- **Do NOT** "Require two-factor authentication for everyone" - it **removes** members without 2FA (your
  buyers) and blocks them from accepting invites. Same goes for an IP allow list. Enable 2FA on your own
  **owner** account instead.

**Org → Settings → Third-party Access:**

- **OAuth app policy** → keep **Access restricted** (approved apps only).

**Org → Settings → Personal access tokens → Settings** (this block lives on its own **Settings** subpage,
with three titled sections):

- Under **Fine-grained personal access tokens** → select **Allow access via fine-grained personal access
  tokens** (the worker's `GITHUB_TOKEN` needs this; **Restrict** breaks grants).
- Under **Require approval of fine-grained personal access tokens** → select **Require administrator
  approval**. Your own **owner**-minted token is ready immediately; only members' tokens wait for approval.
- Under **Set maximum lifetimes for personal access tokens** → check **Fine-grained personal access tokens
  must expire** and set the maximum lifetime (**366 days** is the longest). The worker's token expires with
  it - see rotation below.

**Token rotation (operational).** The worker's `GITHUB_TOKEN` is a fine-grained PAT and **will expire**.
Before it does: issue a new token with the same scope → update the `GITHUB_TOKEN` secret
(`npx wrangler secret`) → re-approve it if approval is required. GitHub emails a warning before expiry; set a
calendar reminder too. If it lapses, grants/revokes stop until you rotate.

**Optional - Discussions as a feedback channel.** Enabling "Allow users with read access to create
discussions" gives buyers a built-in Q&A/feedback space. Note: discussions in a **private** repo are
visible to **everyone with access to that repo** (your other buyers) - a shared space, not private 1:1
support.

## Step 4 - Stripe

1. **Create your product + a one-time price** in the Stripe dashboard. Note the **product id** (`prod_…`).
   Core sells one-time access: a checkout for a recurring (subscription) price grants nothing in core.
2. **Create a webhook** (Developers → Webhooks (Event destinations) → Add destination) pointing at your
   worker:
   `https://<your-worker-url>/wh/stripe/<SECRET_PATH>`
   - `<SECRET_PATH>` = a random string you choose
     (`node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"`) - a hard-to-guess URL
     segment for obscurity. It lives **only in this webhook URL** (and your own notes) - it is **not** a
     worker secret. Stripe signs every delivery, and signature verification is the real gate, so the
     worker doesn't validate the path.
   - **Subscribe to exactly these seven events:** `checkout.session.completed` (the purchase),
     `checkout.session.async_payment_succeeded` (a purchase paid by a delayed method, such as a bank
     debit, once the money settles), `payment_intent.succeeded` (a purchase through your own payment
     form, with `product_id` or `lines` in the PaymentIntent's metadata), `charge.refunded`,
     `refund.created` and `refund.updated` (a refund of one product in an order of several, see
     [Orders that hold several products](#orders-that-hold-several-products)), and
     `charge.dispute.created` (the chargeback).
3. **Copy the webhook signing secret** (`whsec_…`) - it becomes the `STRIPE_WEBHOOK_SECRET` secret in
   Step 6.
4. **Set `metadata.product_id`** on your Checkout Session / Payment Link (and, for `username` mode,
   `metadata.github_username`). Stripe's checkout webhook omits line items, so the worker reads the
   product from metadata; if it is missing, the buyer falls through to your `defaults` mapping.
   _No-code Payment Link:_ the link _builder_ has no metadata field, but the **created link's detail page
   has an editable Metadata section** - add `product_id` there (Stripe copies a Payment Link's metadata
   onto every Checkout Session it creates). One-time per link.

You can also test locally with the Stripe CLI. For the same steps click by click, against the current
dashboard, see [user-guide-stripe.md](user-guide-stripe.md).

## Step 5 - Configure (`repoaccess.config.ts`)

All non-secret config is a **typed object** you author - full editor autocomplete, real comments, no
escaped-JSON env vars. Write it from scratch, as below; it is short, and every field is explained
underneath.

**Do not copy the template out of `node_modules`.** The package does ship
`src/config/repoaccess.config.example.ts`, but it is written for the clone-and-deploy path: it exports
`sandbox` and `production` rather than the `config` this page imports, and it pulls its type in over a
relative path that only resolves inside the package. Read it if you want the annotated version of every
field; do not lift it into your project.

(If you clone-and-deploy core's own repo instead of npm-installing it, that template IS the file you
edit, and the setup wizard writes it into place for you - see `docs/user-guide-stripe.md`. Either way the
file you edit is gitignored, so a later update never overwrites it.)

```ts
// src/repoaccess.config.ts
import type { RepoAccessConfig } from 'repoaccess-core'

export const config: RepoAccessConfig = {
  githubOrg: 'your-org',
  productTeamMap: {
    // adapter → product_id → mapping
    stripe: { prod_ABC: { teams: ['pro'], grant_mode: 'username' } },
    // reserved fallback for any unmapped product (keep it neutral - see the warning)
    defaults: {
      teams: [],
      grant_mode: 'claim',
      revoke_policy: { mode: 'log_only' },
    },
  },
  branding: { name: 'Acme', logoUrl: '', faviconUrl: '' }, // optional - claim-page look
  // eventWebhook: { url: "https://you.example/events", allowlist: ["you.example"] }, // optional
}
```

**Where these values come from.** Three of them are read off a provider's or GitHub's own screens, and
two have a form that looks wrong the first time.

- **`githubOrg` is the org SLUG** - the part in the URL, `github.com/YOUR-ORG`. Not the organization's
  display name.
- **`teams` are team SLUGS** - the lowercased, hyphenated tail of the team URL,
  `github.com/orgs/YOUR-ORG/teams/TEAM-SLUG`. **Not the display name.** A team shown as "Pro Buyers" has
  the slug `pro-buyers`, and putting `Pro Buyers` in the map grants nothing at all: the worker asks for
  a team that does not exist, and the sale ends in `access.failed` with the reason `github_error`.
- **`product_id` is the provider's product identifier**, not its price identifier. With Stripe that is
  the `prod_…` id from the product's own page, never `price_…`, and it reaches the worker because you
  set it as `metadata.product_id` in Step 4.

The options, in full:

- **`githubOrg`** (required) - the org slug above. Everything grants and revokes inside this one org.
- **`productTeamMap`** (required) - keyed **adapter → product_id → mapping**. The adapter key is the
  adapter's `name` (`stripe`) and matches its webhook route `/wh/stripe/…`; there is no separate
  "which provider" switch.
  - **`teams`** - the team slugs this product grants. More than one is allowed; the buyer joins all of
    them, and a refund removes them from all of them.
  - **`grant_mode`** (optional) - declares how the buyer's GitHub handle is meant to reach the worker:
    `username` if your checkout collects it, `claim` if it does not. **The route is decided by the event
    itself**, not by this value: a valid handle on the paid event grants directly, and an absent or
    malformed one falls back to the claim page. Set it to match your setup so the config describes it
    truthfully.
  - **`revoke_policy.mode`** - `auto_revoke` removes access on refund or chargeback; `log_only` records
    and does nothing.
  - **`revoke_policy.full_refund_only`** (optional) - when true, only a FULL refund revokes. It gates
    refund events ONLY: under `auto_revoke` a chargeback always revokes, whatever this is set to. To be
    exact, it skips any refund the adapter did not mark as full - Stripe always marks it, but an adapter
    that left that unset would be skipped too.
  - **`defaults`** (required key) - the fallback for any product not in the map. See the warning below;
    keep it empty unless you mean it.
- **`lineTeams`** (optional) - the team slugs each product of an order of several gives, keyed by the
  product's id in that order. A product left out gives the team `addon-<id>`, and an entry that names no
  team stops the worker from running. See
  [Orders that hold several products](#orders-that-hold-several-products).
- **`branding`** (optional) - the look of the claim and delivery pages.
  - **`name`**, **`logoUrl`**, **`faviconUrl`** - a URL may be `http`, `https` or relative. A dangerous
    scheme (`javascript:`, `data:`) is dropped rather than rendered, and the page falls back to your
    name as text.
  - **`theme`** - design tokens that override core's neutral defaults: a `light` and a `dark` palette,
    plus `radius` (the card's corner radius) and `font` (the font stack). Each palette takes `brand`,
    `brandContrast`, `bg`, `surface`, `text`, `textMuted` and `border`. Anything you leave out keeps
    core's value, so you can set one token and nothing else.
  - **`customCss`** - raw CSS appended after the base theme. Your rules genuinely win: every selector
    in the worker's own stylesheet is held at or below one class of specificity - a shipped test holds
    that line - so a single-class rule of yours, arriving later, overrides it. The one exception is
    `button[disabled]`: a disabled control refuses to look pressable, and out-styling that takes more
    than one class, on purpose. A `</style>` inside it is ESCAPED, not deleted, so a stray closing tag
    cannot break out of the block and your CSS is never silently truncated.
- **`eventWebhook`** (optional) - outbound delivery of `access.granted` / `access.revoked` / `claim.*`.
  - **`url`** - unset or empty means delivery is a no-op and the events are logged only.
  - **`allowlist`** - the SSRF host allowlist, matched exactly or by suffix. **Unset or empty means ANY
    public host is accepted**, so set it whenever you set a `url`.
  - **`origin`** - an event carries it when the worker knows how the grant was authorized: `webhook`
    when a provider webhook the worker verified started it, `rpc` when a worker you compose around this
    engine enqueued it directly instead. It is absent only where the worker never recorded the answer.
    It is there so a month's grants can be reconciled against your provider's dashboard by channel
    rather than by hand.
  - **`kept_teams`** - on `access.revoked`, the teams the revoke left in place because another purchase by
    the same buyer still entitles them; absent when it kept none, and `teams` still names every team on the
    refunded grant. A purchase whose grant fails after a refund kept a team for it gets an `access.revoked`
    of its own, naming only the team it withdraws.
  - **`trigger`** - on `access.revoked`, what ended the access: `refund`, `chargeback`, or `access_ended`
    when the access itself ran out (a subscription ended, a term expired) rather than money going back.
    Core's Stripe adapter never sends `access_ended`; an adapter that sells subscriptions or time-limited
    access does, and the worker revokes on it whatever the product's `revoke_policy` says, because that
    policy governs refunds.
  - **`sequence`** - `access.granted`, `access.revoked`, and an `access.failed` whose `reason` is
    `transaction_revoked` carry a number. For one transaction, the event with the higher `sequence` is
    the current state, whatever order they arrive in; `timestamp` is when the event was sent, not an
    ordering key. An instance that was already running when the worker was upgraded can send its event
    without `sequence`: treat an absent `sequence` as older than any present one.
    An `access.failed` with reason `transaction_revoked` and the `access.revoked` for the same transaction
    can share a `sequence`: they describe one transition, the refund's, and neither outranks the other.
    An `access.revoked` for one product of an order of several carries no `sequence`. It names only the
    teams that product gave, and the rest of the order still stands.
- **`e2e`** (optional) - settings for the synthetic end-to-end check, read by setup tooling only and
  never on the request or Workflow path. **`testUsername` must be an account YOU own**: the check sends
  it a real org invitation, then takes it back by sending the worker a matching synthetic full refund -
  so the check cleans up through the worker, leaves nothing that would make a later refund keep a team,
  and proves the revoke path while it is at it. (On a product whose `revoke_policy` is not
  `auto_revoke`, a refund is meant to keep access, so the refund is skipped with a warning and the
  invitation is cancelled directly.) `productId` pins which product mapping to grant into (omitted, it
  takes the first Stripe product that maps to a team); `url` is the deployed worker to hit;
  `secretPath` is the `/wh/stripe/:path` segment.

**Auto-revoke horizon:** the worker keeps each grant record for **180 days**, so `auto_revoke` covers
refunds and card chargebacks within that window (a typical refund window plus the ~120-day chargeback
window). A dispute after 180 days won't auto-revoke - handle it manually.

> **Chargebacks & disputes.** A chargeback (the buyer's bank reverses the charge, bypassing you) is
> handled separately from a refund. Under `auto_revoke` the worker revokes access **when the dispute
> is raised** (`charge.dispute.created`), while pre-dispute _early-warning_ signals are deliberately
> ignored. The worker
> **never auto-restores** access if you later win the dispute - re-grant manually (Team → Members → **Add a
> member**, or re-issue the claim link); it reconciles around manual changes.

### Orders that hold several products

One payment can sell several products, each with its own team. List them in the PaymentIntent's metadata
under `lines`, in place of `product_id`:

```
lines = my-plugin:9700,invoice-page:4900,sales-stack:9900
```

- **An entry is `<id>:<paid cents>`**, or `<id>:<paid cents>:<bundle id>` for a product bought in a bundle.
  The cents are a whole number above zero. An id is lowercase letters, digits and hyphens, starts with a
  letter or a digit, has 40 characters at most, and appears once in an order.
- **One key holds five entries.** Fill `lines` first, then go on in `lines_2`, up to `lines_5`.
- **The buyer makes one claim** and joins every product's teams. A handle that came with the payment skips
  the claim page, as it does for one product. `productTeamMap` plays no part in such an order, and its
  refunds revoke as the table below says.
- **A list the worker cannot read grants nothing.** It sends `access.failed` with the reason
  `unreadable_lines`, and the Workflow instance ends Errored.

**To refund one product, put its id in the refund's own metadata** under `product`:

| What Stripe reports                                            | What ends                         |
| -------------------------------------------------------------- | --------------------------------- |
| A refund whose metadata names a `product` of the order         | That product, whatever its status |
| A full refund, or a dispute                                    | Every product                     |
| Any refund of an order of one product                          | That product                      |
| A partial refund that names no product, in an order of several | Nothing                           |

You can add `product` to a refund after making it: the worker acts on the `refund.updated` Stripe then sends.
When the buyer has not claimed yet, their claim gives them everything but the refunded product.

### What a revoke actually removes (and what it leaves alone)

A refund revokes **the product that was refunded** - not the buyer. This matters the moment you sell more
than one thing, so it is worth being precise:

1. **The teams on that grant only.** The worker removes the buyer from the teams mapped to the refunded
   product. Teams that came from a _different_ purchase, or from another product of the same order, are not
   touched.
2. **Any pending invitation** for that buyer is cancelled (an unaccepted invite is still a grant in flight).
   When another purchase still entitles the buyer to a team, the worker then invites them again for exactly
   those teams, so a purchase they have not accepted yet survives the refund of a different one. That costs
   one invitation from your organization's daily invitation quota and sends the buyer a second invitation
   email: a buyer's unaccepted teams all travel on one organization invitation, and cancelling it is how
   the refunded team is kept from being accepted later. When the refund keeps a team of its own (see below),
   the invitation still carries that team and is left alone.
3. **Org membership goes last, and only when nothing says to keep it.** A buyer with another live purchase
   **keeps their org membership** and everything that purchase entitles them to. Otherwise the worker asks
   GitHub whether the buyer is still in any team of the organization, and one is enough to keep them. Only a
   buyer in **no** team at all is removed from the organization - because an org member with no team gets
   nothing anyway (Base permissions are `No permission`), so leaving them there would be untidy, not
   generous. If GitHub's answer cannot be read, the worker removes nobody and logs why.

So the case sellers worry about is already handled: a buyer who owns product A, then buys product B and
refunds B, loses B and **keeps A**. The last check is made against GitHub itself, not against the worker's
records, so it stays correct even after a grant record has aged out of the 180-day window. It covers every
team in the organization, so a buyer you put in a team by hand (a `beta-testers` team, say) stays too.

> **A team two purchases share is kept while another purchase still entitles it.** If two products map to
> the **same** team (two price points for one repository, an item and a bundle that contains it), refunding one keeps
> that team, and any pending invitation that carries it, for as long as another purchase by the same buyer
> still entitles it, including one whose grant is still being processed. The team goes when the last
> purchase that entitles it is refunded, and if the purchase it was kept for fails to be granted instead,
> the worker removes the team then. A purchase counts for the 180 days its grant record lasts, and an order
> with `lines` for as long as its products stand. Purchases granted before 3.2.0 are not in the worker's
> record of what each buyer holds, so they revoke as before: refunding one removes its teams unless a
> purchase granted since still entitles them, and no refund counts an older purchase as keeping a team.

> **Keep `defaults` empty / `log_only` unless you mean it.** Any product that isn't in the map - and
> any stray webhook from an adapter you composed - falls through to `defaults`. Empty `defaults.teams`
> is a safe no-op; a real team there becomes a **catch-all** that grants on anything. Only set a
> non-empty `defaults` if you genuinely want a catch-all tier.

### Configurations, and what the buyer sees in each

The product map above decides everything a buyer experiences after paying, and GitHub sends the emails, not
the worker (RepoAccess never emails anyone; the delivery page is the only thing it shows a buyer). Each
of the first four configurations below was run end to end against a live organization, with a real
payment and a real refund, before it was written down; the bundle case follows from them. Two facts hold
for all of them:

- **The invitation goes to the buyer's GitHub account, not to the checkout email.** GitHub mails it to the
  primary address on that account, so a buyer who paid with one address and has GitHub on another will find
  it in the other inbox. The claim page and the delivery page tell them to watch their email and their
  GitHub notifications for it, and the notification reaches them whichever address the email went to.
- **The invitation expires after seven days.** The worker does not re-issue it yet. If a buyer let it lapse,
  invite them again by hand from your organization's People page; a later refund still revokes as usual,
  because the worker cancels any pending invitation for the buyer and removes whatever teams the purchase
  carried.

**One product, one team.** The configuration the setup wizard writes. Purchase: one "invited you to join the
organization" email from GitHub; after the buyer accepts, one "added you to the team" email. Refund: one
"removed from the team" email and one "removed from the organization" email. Events: `access.granted`, then
`access.revoked`.

**Two products, two teams.** The buyer owns A (team `kit-a`) and later buys B (team `kit-b`). The second
purchase sends no invitation: the buyer is already a member, so the worker adds them to the team directly
and GitHub sends only the "added you to the team" email. Refunding B removes `kit-b` and nothing else; the
buyer stays in the organization and keeps A, and gets one "removed from the team" email. Refunding A
afterwards removes `kit-a` and the organization membership, with both emails.

**Two products, one team.** Both map to the same team. The second purchase changes nothing on GitHub and
sends no email at all; the worker still emits `access.granted`, because the purchase happened. Refunding
either one changes nothing on GitHub and sends no email either: the other purchase still entitles the team,
so the worker keeps it and says so on the event (`access.revoked` with `kept_teams`). Refunding the last one
removes the team and the organization membership. This is the shape of a duplicate purchase (a buyer pays
twice by mistake and you refund the second), of two price points for one repository, and of an add-on that
maps to the team the buyer already holds.

**One product, two teams.** Purchase: one invitation carrying both teams, then, after acceptance, one
"added you to the team" email per team. Refund: both teams removed and the organization membership with
them.

**A bundle and one of its items.** The bundle maps to `['kit-a', 'kit-b']`, the item to `['kit-a']`. A buyer
who owns the item and then buys the bundle is added to `kit-b` only (no invitation, one team email).
Refunding the bundle removes `kit-b` and keeps `kit-a`, because the item still entitles it. Refunding the
item keeps `kit-a` too, because the bundle still entitles it. Only when neither purchase stands does the
team go.

**A buyer who was already a member of your organization** before their first purchase, for any reason, never
receives an invitation: every purchase adds them to teams directly, and every refund removes teams and, when
they are in no team at all, the organization membership. If they should keep that membership regardless, put
them in any team of the organization.

### Sandbox vs production (optional)

`env` isn't available at module load in Workers, so pick the profile **at build time**, not from a
runtime var. Two clean options:

- **Single env (simplest):** export one `config` and point both `createWorker` / `createAccessWorkflow`
  at it (as in Step 1). Most deployers need only this.
- **Sandbox/prod split:** export two profiles from `repoaccess.config.ts` (e.g. `sandbox` and
  `production` sharing a base), add a second tiny entry `src/index.production.ts` that imports
  `production`, and set `[env.production].main = "src/index.production.ts"` in `wrangler.jsonc`.
  `npx wrangler deploy --env=""` then uses the sandbox profile; `npx wrangler deploy --env production` uses the prod one.

### Collecting the buyer's GitHub username

The buyer always supplies their own username - you never type it per-buyer. Two ways, matching the
two `grant_mode`s:

- **At checkout (`username` mode).** Add a **custom field** to your Stripe checkout, so the buyer fills
  it in while paying. On the Payment Link create form: **Advanced options → Add custom fields**, add one
  field - Type **Text**, Label **GitHub username**. On a link that already exists: open the link, use
  the **...** menu, choose **Edit**, then **Advanced options → Add custom fields**. (Or set
  `custom_fields` when creating the Checkout Session.) The label is not an example - Stripe derives the
  field's key from it, and the worker resolves the field by matching a key that contains `github`, so
  give it exactly that label. The worker reads it from the `checkout.session.completed` event. Leave
  **Mark as optional** off under the field, so it stays required and every buyer has to give a handle.
  A typo that matches no GitHub account sends the buyer to the claim page to correct it; a typo that
  matches someone else's account invites that account instead.
  - _Your own checkout page:_ if you collect the username yourself before checkout, pass it through as
    `metadata.github_username` and the worker reads it from the same event.
- **After checkout (`claim` mode).** Collect nothing at checkout. The buyer receives a one-time claim
  link after paying and enters their username on the claim page. Use this if you can't (or don't want
  to) add a checkout field. `username` mode automatically falls back to `claim` when the username is
  missing, malformed or matches no GitHub account. A buyer claims once: see
  [One claim covers later purchases](#one-claim-covers-later-purchases).

> **Where a purchase has a pending claim, treat its transaction id as a delivery credential - even
> though your provider doesn't.** The post-checkout redirect hands the worker a transaction (or checkout
> session) id and the worker answers with that purchase's state. **If that purchase is waiting on a
> claim, the answer is its claim page**, so anyone holding the id can enter a GitHub username there
> until it is claimed or expires. That covers every `claim`-mode purchase by a buyer who has not claimed
> before, and any `username`-mode purchase whose handle was missing, malformed or matched no GitHub account,
> so the worker fell back to a claim. A purchase that granted directly has no claim to reach - the id answers
> with an "access is set up" page that names the GitHub account and nothing else. Your provider treats that id as an ordinary
> reference and puts it in dashboards, receipts and logs, so wherever a claim may be pending, keep it
> out of shared channels: don't paste one into a group chat, a public ticket or a screenshot.

**What if the buyer mistypes it?** The worker never grants access directly - GitHub sends an
**invitation that only the real owner of that account can accept**. A handle that matches no GitHub
account sends no invitation: the buyer lands on the claim page and corrects it there. A handle that
matches someone else's account invites that person, so ask buyers to check it;
[the troubleshooting section below](#a-buyer-says-they-didnt-get-access) says what to do if it happens.
There's deliberately **no "Login with GitHub"** step - the invite-acceptance is the
ownership check, and the worker never phones home.

### One claim covers later purchases

When a claim is granted, the worker remembers which GitHub account goes with the checkout email. A later
purchase with that email and no username, of any product, is granted to that account at once, and its claim
link opens on the page that says access is set up. Upper and lower case in the email make no difference.

**Orders already waiting are covered too.** A buyer can pay twice before they claim, such as for an add-on a
minute after the main product. When their first claim is granted, the worker submits the claim of every
other order waiting under the same email for the same account. Each one sends its own `access.granted` and
`claim.completed`.

- **An order that claim missed** is given when the buyer opens its `/claim/by-txn/` link. The page says
  access is being set up, and there is nothing to type. It can miss one paid for within about the last minute,
  because the store can take that long to list it. The `/claim/<token>` address in the `claim.pending` event
  still opens on the form.
- **An order refunded or disputed while it waits** is never given. If one product of it was refunded, the
  others are given.
- **If a waiting order cannot be given**, the first grant still stands. The order's link opens on the claim
  form with the reason, or says access could not be set up when no username would help. The worker does not
  try the same account for it again by itself.

The buyer is asked again when:

- they check out with another email,
- the account no longer exists on GitHub. A renamed account counts as gone, unless somebody else has taken
  the old name, and then that person is invited,
- a refund took them out of the organization, which makes the worker forget the account and every email that
  led to it,
- they buy within about a minute of their first claim, because the store can take that long to show it.
  Opening that purchase's link again after the minute gives it to the remembered account,
- the username that came with the payment was malformed or matched no GitHub account, so its link opens on the
  form that says so.

A username that arrives with the payment always wins, and is not remembered.

**What is stored.** Two entries in your `ENTITLEMENTS` KV namespace for each email, and neither expires. A
third marks each order while it waits on a claim. It goes when that claim is granted or revoked, and after 30
days at the latest:

| Key                                          | Value               |
| -------------------------------------------- | ------------------- |
| `buyer_login:<hash>`                         | The GitHub username |
| `buyer_of:<username in lower case>:<hash>`   | `1`                 |
| `waiting:<hash>:<provider>:<transaction id>` | `1`                 |

`<hash>` is the SHA-256 of the email, trimmed and in lower case. The address itself is never in these
entries, but anyone who can read your KV and already knows an address can hash it and look it up, so treat
them as personal data.

**To make the worker ask one buyer again**, because they changed GitHub account or asked you to erase their
data, delete both entries. Add `--env production` for the production worker:

```
npx wrangler kv key delete "buyer_login:<hash>" --binding ENTITLEMENTS --remote
npx wrangler kv key delete "buyer_of:<username in lower case>:<hash>" --binding ENTITLEMENTS --remote
```

> **The email is not checked, so it decides who gets the access.** Whoever pays with an address that claimed
> before is buying for the account that claimed with it, and their claim link names that account. A claim made
> with an address also takes every order still waiting under it. If a buyer says their purchase went to an
> account that is not theirs, someone claimed with their address first, often through a typo. Delete the two
> entries that name the account and add the buyer by hand.

## Step 6 - Secrets

**Only secrets** go in the runtime env - everything non-secret is in `repoaccess.config.ts` (Step 5).
Local dev → `.dev.vars`; production → `npx wrangler secret put <NAME>` (add `--env production` for a
separate prod environment):

```
GITHUB_TOKEN           # the fine-grained PAT (Step 3)
STRIPE_WEBHOOK_SECRET  # Stripe's signing secret, whsec_... (Step 4)
EVENT_WEBHOOK_SECRET   # optional - signs outbound events (32-byte hex; same node one-liner with 32)
```

Not secrets, so **not** here (they're in `repoaccess.config.ts`): `githubOrg`, the product map,
branding, and `eventWebhook` (url + allowlist). Your webhook path segment isn't a secret either - it
lives in the webhook URL (Step 4), not the env, and the worker doesn't validate it. Never commit
`.dev.vars` (git-ignored by default).

## Step 7 - Deploy

```bash
npx wrangler deploy --env="" --secrets-file .dev.vars
```

(`--env=""` targets the top-level (sandbox) environment explicitly - without it wrangler warns that
several environments exist and picks one for you, so you cannot tell which worker you shipped to.
`secrets.required` in `wrangler.jsonc` gates the deploy, so upload the secrets inline the first time.
For a separate prod env: `npx wrangler deploy --env production --secrets-file .dev.vars.production`.)

Take the resulting `https://<worker>.workers.dev` URL and make sure your Stripe webhook points at
`…/wh/stripe/<SECRET_PATH>`. (Optional: put it on a custom domain via `wrangler` routes.)

## Step 8 - Test it

Do a **test purchase** in a Stripe sandbox or test mode (card `4242 4242 4242 4242`, any future expiry /
CVC). Use a
**second GitHub account** as the buyer, not your org-owner account: the buyer loop is invite, accept, then
refund, and an account already in the org never receives an invite at all. You should see:

- the buyer added to the right team (username mode), **or** a `claim.pending` event with a claim
  link (claim mode) → buyer opens it, enters their GitHub username, gets added;
- a refund/chargeback (if `auto_revoke`) removes them and cancels any pending invite.

`npx wrangler tail` shows structured logs of exactly what the worker did and why.

## Troubleshooting

- **Signature verification fails:** the worker must see the raw request body byte-for-byte. If you
  proxy/transform requests, don't re-serialize the body before it reaches the worker.
- **Buyer not added:** check `config.productTeamMap` has the exact Stripe `product_id` (`prod_…`, not a
  price id); check `metadata.product_id` is set on the link; check the PAT has `Members: Read & write` on
  the org; check the team is attached to the repo.
- **`429` from GitHub:** invitation rate limit - the worker backs off and retries automatically;
  if you're launching, age the org first.
- **Webhook never arrives:** verify the URL + secret path; re-send the event from the Stripe dashboard
  (the endpoint is idempotent - replays are safe).

## A buyer says they didn't get access

Most "I paid but I'm not in" tickets are an **unaccepted invite** or a **mistyped username** - both
are quick to resolve. Work down this list.

**First, tell the buyer to check for the invite.** Adding someone to a team sends a GitHub
**invitation** they must accept - access isn't active until they do.

1. Check email (incl. spam) for a GitHub invite to your org, **and** the dashboard:
   `https://github.com/orgs/<your-org>` shows a pending-invitation banner; the org invite link is
   `https://github.com/orgs/<your-org>/invitation`.
2. Accept it → they land in the team that carries the repo. Done in the common case.

**If there's no invite, diagnose on your side:**

1. **Read the event / logs.** Your outbound events tell you exactly what happened:
   `access.granted` (it worked - it's an unaccepted invite, see above), `access.failed` with a
   `reason` (e.g. user not found, rate-limited), or `claim.pending` (claim mode - they never opened
   the link). No event store? Run `npx wrangler tail` and re-send the event from Stripe.
2. **`access.failed` → user not found** = a handle the buyer entered on the claim page matches no GitHub
   account. The claim link still works: the buyer enters the correct handle on the same page. (In
   `username` mode a checkout handle that matches no account never gets here: the worker falls back to
   a claim and sends `claim.pending`.) If the buyer is stuck, invite them by hand (Team → Members →
   **Add a member**).
3. **`access.failed → github_token_degraded`** = the worker's GitHub token can no longer manage
   members (expired, revoked, or the org restricted fine-grained tokens). **On a refund this needs
   your hands right away (as `revoke_error` below does): the buyer's access was NOT revoked.** Rotate the
   token first - mint a fresh fine-grained PAT, paste it into your secrets file, redeploy - then
   finish that revoke manually: Org → People → remove the buyer from the product team (and from the
   org if they hold no other product team). The event carries the username and teams, and the grant
   record is kept in KV as your diagnostic.
4. **`access.failed → revoke_error`** = a refund or chargeback could not finish: GitHub kept failing
   through every retry (about three hours of them), or something else broke mid-revoke. **The buyer's
   access may NOT have been removed.** When the worker had already read the purchase, the event carries
   the username and teams: remove the buyer from the product team by hand (and from the org if they hold
   no other product team), then look in your worker's log for the cause.
5. **`access.failed → rate-limited` (`429`)** = new-org invite cap (50/24h in the first month). The
   worker backs off and retries automatically - it'll land within the window. For a launch, age the
   org first.
6. **`access.failed → github_error`** = GitHub refused the grant for a reason the buyer cannot fix. The
   usual one is a team that does not exist: check that every slug the product gives, `addon-<id>` included,
   is a real team in your organization. Create it, then add the buyer by hand.
7. **`access.failed → unreadable_lines`** = the payment listed several products in a form the worker could
   not read, and nothing was granted. Correct what writes `lines` (see
   [Orders that hold several products](#orders-that-hold-several-products)), then add the buyer by hand.
8. **`claim.pending`, never completed** = the buyer didn't finish the claim page. Claim links are
   **single-use and expire after 30 days** - re-issue a fresh link if theirs lapsed.
9. **No event at all** = the webhook didn't arrive or didn't verify. Check Stripe sent it (re-send it
   from the dashboard), the URL + secret path are right, and signature verification passed (a
   transformed/re-serialized body breaks the HMAC - see above).

**Fastest manual override (any case):** as an org owner, add them directly - Team → Members → **Add a
member** → their GitHub username. The worker reconciles around manual changes, so this won't conflict
with it.

> **Why there's no "Login with GitHub":** the worker never logs the buyer in or phones home. The
> GitHub invitation _is_ the identity check - only the real owner of an account can accept it.
>
> **That makes a mistyped handle harmless in one case and not the other, so treat them apart.** If the
> handle belongs to **nobody**, no invitation is sent: GitHub answers that the user does not exist, the
> worker falls back to a claim (`claim.pending`), and the buyer enters the correct handle on the claim
> page, which the post-payment redirect opens with the reason shown. If it belongs to **somebody else**, that person can accept it, and
> the identity check has done its job on the wrong person. Act on which stage it is in. **Still
> pending:** cancel it (Org → People → **Pending invitations**) and invite the correct handle.
> **Already accepted:** remove that account from the product team, then from the organization if that
> team was the only thing they held - the same reconciliation the worker does, and the same caveat
> applies, so leave the org membership alone if they legitimately bought something else. Then invite
> the buyer. **If the wrong handle was entered on the claim page,** the worker also remembers it for the
> buyer's next purchase, so delete its two entries as
> [One claim covers later purchases](#one-claim-covers-later-purchases) shows.
>
> **What bounds this:** the worker only ever grants against a signature-verified paid event. So the
> worst a wrong handle can cost you is a purchase delivered to the wrong account - never access
> without payment.

## A buyer refunded one thing and asks if they lost everything

This ticket writes itself, so here is the answer before it arrives. GitHub's own emails are the cause, and
there are two of them. Every revoke sends a **team**-removal notice, which is accurate and unalarming. A
buyer left in no team at all - which is what refunding your **only** product does - gets a SECOND one saying
they were removed from the **organization**, and that is the one that reads as if their account was banned.
It was not, and nothing else was touched.

What actually happened: the refund removed that product's team, and nothing else. Organization membership
went with it only because that team was the last one the buyer was in - an organization member with no team
has no access to anything, so there was nothing left to be a member for. A buyer who still holds another
purchase stays in that purchase's team, keeps that product, and never sees the organization email.

If a buyer with a _second, still-paid_ product does somehow lose access, that is a real bug and not this
behavior. The one known exception is a team both products share when one of them was bought before 3.2.0: see
the shared-team note under "What a revoke actually removes".

---

## Other providers

The engine itself is provider-agnostic - it normalizes any webhook-capable provider behind the adapter
contract, and the exported types (`PaymentAdapter`, `VerificationStrategy`) are what an adapter
implements. Core ships Stripe as the reference adapter. Ready-made adapters for Paddle
(Merchant-of-Record), Creem (Merchant-of-Record), Gumroad, Razorpay and Telegram Stars ship in
**RepoAccess Pro**, along with their provider-specific wiring. See the
[RepoAccess page](https://edgekits.dev/en/tools/repoaccess/).
