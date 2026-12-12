// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-06: serves the IAGREED Plugin claim pages.
// Modified by DOT-Empire on 2026-12-09: the claim pages link the Support page in place of the support email.
// Modified by DOT-Empire on 2026-12-12: listens for Whop beside Stripe.

import { createWorker } from './create-worker'
import { createAccessWorkflow } from './workflow/workflow'
import { stripe } from './adapters/stripe'
import { whop } from './adapters/whop'
import { sandbox as config } from './config/repoaccess.config'
import { createIagreedClaimTemplate } from './iagreed/claim-template'

/**
 * Core example worker entry (sandbox/default env) - selected by wrangler's top-level `main`.
 * Composes the Stripe and Whop adapters with the neutral `sandbox` config profile. A downstream
 * distribution composes `[stripe, …]` with a longer adapter list from its own entry; the
 * router/engine/Workflow are identical, only the adapter list + config differ.
 *
 * This file is a DEPLOY entry only, NOT the npm barrel - that is `src/lib.ts` (`exports['.']`), which
 * imports no config so a library consumer resolves it without the deployer's gitignored
 * `repoaccess.config.ts`. Here we DO import the config (the `sandbox` profile) and instantiate the
 * worker, and re-export just the binding classes wrangler must resolve from `main`: `ClaimGuard`
 * (Durable Object) and `AccessWorkflow` (Workflows), the latter built via the config-bound factory so
 * `extends createAccessWorkflow(config, adapters)` yields a named class wrangler can resolve
 * `class_name` against. The adapter list goes to BOTH `createWorker` (ack path) and
 * `createAccessWorkflow` (Workflow path) so an api_callback adapter can run its entity fetch + parse
 * in-step; keep the two identical.
 */
export { ClaimGuard } from './claim/claim-guard'
const adapters = [stripe, whop]
export class AccessWorkflow extends createAccessWorkflow(config, adapters) {}
// The test worker links to the live site's order page, which keeps the test copy's address out of
// this public repository.
const claimTemplate = createIagreedClaimTemplate({
  orderPageUrl: 'https://iagreedplugin.com/confirmation',
  supportUrl: 'https://iagreedplugin.com/support',
})
export default createWorker({ adapters, config, claimTemplate })
