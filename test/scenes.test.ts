// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: the claim pages' scene drawings, served as static assets.

import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'

const SCREENS = [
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
]

const WIDTH = 960
const HEIGHT = 720
const MAX_BYTES = 80 * 1024

/** The frame size a baseline or progressive JPEG declares in its start-of-frame segment. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let at = 2
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]
    const length = (bytes[at + 2] << 8) | bytes[at + 3]
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (isFrame) {
      return {
        height: (bytes[at + 5] << 8) | bytes[at + 6],
        width: (bytes[at + 7] << 8) | bytes[at + 8],
      }
    }
    at += 2 + length
  }
  return null
}

// The deployed worker answers a path its static assets hold before its own routes run. The test pool's
// SELF skips that router, so the scenes are fetched from the same assets binding it reads.
async function fetchScene(name: string) {
  const res = await env.ASSETS.fetch(
    `https://access.example/iagreed/scenes/${name}.jpg`,
  )
  return { res, bytes: new Uint8Array(await res.arrayBuffer()) }
}

describe('the worker serves one scene drawing per claim screen', () => {
  it.each(SCREENS)('%s is a 960 by 720 JPEG of 80 KB or less', async (name) => {
    const { res, bytes } = await fetchScene(name)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^image\/jpeg/)
    expect(jpegSize(bytes)).toEqual({ width: WIDTH, height: HEIGHT })
    expect(bytes.length).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('a scene name with no drawing is not served as a picture', async () => {
    const { res } = await fetchScene('no-such-screen')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type') ?? '').not.toMatch(/^image\//)
  })
})
