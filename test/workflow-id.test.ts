// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Gary Stupak
// Modified by DOT-Empire on 2026-12-26: a refund that names a product has an id of its own.

import { describe, it, expect } from 'vitest'
import {
  workflowInstanceId,
  WORKFLOW_INSTANCE_ID_PATTERN,
  MAX_WORKFLOW_INSTANCE_ID_LENGTH,
} from '../src/workflow/workflow-id'

describe('workflowInstanceId', () => {
  it('returns the readable form for charset-safe components', async () => {
    expect(
      await workflowInstanceId('stripe', 'payment_success', 'pi_123', null),
    ).toBe('stripe-payment_success-pi_123')
  })

  it('access_ended → <adapter>-access_ended-<transaction_id>, with no refund scope suffix', async () => {
    expect(
      await workflowInstanceId('stripe', 'access_ended', 'pi_123', null),
    ).toBe('stripe-access_ended-pi_123')
    // A stray full-refund flag cannot add a scope: the suffix is gated on the refund event type.
    expect(
      await workflowInstanceId('stripe', 'access_ended', 'pi_123', true),
    ).toBe('stripe-access_ended-pi_123')
  })

  it('hashes an out-of-charset transaction_id instead of throwing, staying valid + bounded', async () => {
    const id = await workflowInstanceId(
      'stripe',
      'refund',
      'txn:weird/id with spaces',
      true,
    )
    expect(id.startsWith('stripe-refund-')).toBe(true)
    expect(WORKFLOW_INSTANCE_ID_PATTERN.test(id)).toBe(true)
    expect(id.length).toBeLessThanOrEqual(MAX_WORKFLOW_INSTANCE_ID_LENGTH)
  })

  it('is deterministic (same inputs → same id, so idempotency holds)', async () => {
    const a = await workflowInstanceId('stripe', 'refund', 'txn:weird', true)
    const b = await workflowInstanceId('stripe', 'refund', 'txn:weird', true)
    expect(a).toBe(b)
  })

  it('distinct out-of-charset txns → distinct ids (collision-resistant, not lossy)', async () => {
    const a = await workflowInstanceId('stripe', 'refund', 'bad id A', true)
    const b = await workflowInstanceId('stripe', 'refund', 'bad id B', true)
    expect(a).not.toBe(b)
  })

  it('a refund that names a product has an id of its own, for each product, at any length', async () => {
    const refundId = (txn: string, line?: string) =>
      workflowInstanceId('stripe', 'refund', txn, false, line)
    expect(await refundId('pi_123', 'sales-stack')).not.toBe(
      await refundId('pi_123'),
    )
    const long = 'x'.repeat(39)
    const ids = await Promise.all(
      ['a', 'b'].map((last) => refundId('y'.repeat(60), long + last)),
    )
    expect(ids[0]).not.toBe(ids[1])
    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(MAX_WORKFLOW_INSTANCE_ID_LENGTH)
      expect(WORKFLOW_INSTANCE_ID_PATTERN.test(id)).toBe(true)
    }
  })

  it('over-long transaction_id → hashed, ≤100 chars, valid', async () => {
    const id = await workflowInstanceId(
      'stripe',
      'payment_success',
      'x'.repeat(200),
      null,
    )
    expect(id.length).toBeLessThanOrEqual(MAX_WORKFLOW_INSTANCE_ID_LENGTH)
    expect(WORKFLOW_INSTANCE_ID_PATTERN.test(id)).toBe(true)
  })
})
