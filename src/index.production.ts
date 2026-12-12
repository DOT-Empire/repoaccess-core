// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-06: serves the IAGREED Plugin claim pages.
// Modified by DOT-Empire on 2026-12-09: the claim pages link the Support page in place of the support email.
// Modified by DOT-Empire on 2026-12-12: listens for Whop beside Stripe.

import { createWorker } from './create-worker'
import { createAccessWorkflow } from './workflow/workflow'
import { stripe } from './adapters/stripe'
import { whop } from './adapters/whop'
import { production as config } from './config/repoaccess.config'
import { createIagreedClaimTemplate } from './iagreed/claim-template'

/**
 * Core PRODUCTION worker entry - selected by wrangler's per-env `main` override
 * (`[env.production].main`). Identical composition to `src/index.ts`, but bound to the
 * `production` config profile. This file is a deploy entry only (never the npm barrel), so it
 * re-exports just the binding classes wrangler must resolve from `main`.
 */
export { ClaimGuard } from './claim/claim-guard'
// Same adapter list to both factories (ack path + Workflow path) - see src/index.ts.
const adapters = [stripe, whop]
export class AccessWorkflow extends createAccessWorkflow(config, adapters) {}
const claimTemplate = createIagreedClaimTemplate({
  orderPageUrl: 'https://iagreedplugin.com/confirmation',
  supportUrl: 'https://iagreedplugin.com/support',
})
export default createWorker({ adapters, config, claimTemplate })
