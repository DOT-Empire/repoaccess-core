// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: bakes the claim pages' scene drawings.

// Bakes every drawing in scenes/ into public/iagreed/scenes/, which the worker serves at
// /iagreed/scenes/. Run it after a drawing changes and commit what it writes:
// node scripts/bake-scenes.mjs
//
// sharp is not a dependency of this package. It is installed with wrangler, and adding it here would
// give every deployer one more package to install.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(ROOT, 'scenes')
const TARGET = path.join(ROOT, 'public', 'iagreed', 'scenes')
const WHITE = '#ffffff'
const WIDTH = 960
const HEIGHT = 720

// A drawing is ink on a ground a shade off white. Lifting that ground to pure white lets the page's
// multiply blend drop it without a pale box showing.
async function bake(file) {
  return sharp(path.join(SOURCE, file))
    .resize(WIDTH, HEIGHT, { fit: 'contain', background: WHITE })
    .flatten({ background: WHITE })
    .linear(1.07, 0)
    .jpeg({ quality: 78, mozjpeg: true })
    .toBuffer()
}

const drawings = readdirSync(SOURCE).filter((name) => name.endsWith('.png'))

mkdirSync(TARGET, { recursive: true })
for (const file of drawings) {
  const baked = await bake(file)
  const out = `${path.basename(file, '.png')}.jpg`
  writeFileSync(path.join(TARGET, out), baked)
  const { width, height } = await sharp(baked).metadata()
  const size = `${(baked.length / 1024).toFixed(0)} KB`
  console.info(`public/iagreed/scenes/${out}  ${width} x ${height}  ${size}`)
}
