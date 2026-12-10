// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: renders every IAGREED Plugin claim screen locally, without a purchase.
// Modified by DOT-Empire on 2026-12-09: passes the Support page's address in place of the support email.

// Serves every claim screen the IAGREED Plugin template renders, with sample values, beside the
// worker's own static assets, so each can be looked at and captured without a purchase:
// node scripts/claim-preview.mjs [--port 8790]
//
// It prints one address per screen and serves until stopped. The forms on it post nowhere useful:
// the claim controller is not running, only the template.
//
// esbuild is not a dependency of this package. It is installed with wrangler, as sharp is for
// scripts/bake-scenes.mjs, and adding it here would give every deployer one more package to install.

import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC = path.join(ROOT, 'public')

const portAt = process.argv.indexOf('--port')
const PORT = portAt === -1 ? 8790 : Number(process.argv[portAt + 1])
if (!Number.isInteger(PORT) || PORT <= 0) {
  console.error(
    'claim-preview: --port takes a port number, such as --port 8790',
  )
  process.exit(1)
}

// The template is TSX, so it is bundled once into a scratch folder outside the repo and imported.
const scratch = mkdtempSync(path.join(tmpdir(), 'claim-preview-'))
const bundled = path.join(scratch, 'claim-template.mjs')
try {
  const { outputFiles } = await build({
    entryPoints: [path.join(ROOT, 'src', 'iagreed', 'claim-template.tsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'error',
  })
  writeFileSync(bundled, outputFiles[0].contents)
} catch (error) {
  rmSync(scratch, { recursive: true, force: true })
  throw error
}
const { createIagreedClaimTemplate, CLAIM_SCREENS } = await import(
  pathToFileURL(bundled).href
)
rmSync(scratch, { recursive: true, force: true })

const template = createIagreedClaimTemplate({
  orderPageUrl: 'https://iagreedplugin.com/confirmation',
  supportUrl: 'https://iagreedplugin.com/support',
})
const brand = { name: 'Dots Plugins', logoUrl: '', faviconUrl: '' }
const token = 'preview'
const handle = 'meatbag-ceo'

// What Core's poll script does once it stops polling, run at once, so `slow` shows without the wait.
const REVEAL_SLOW = `document.getElementById('bytxn-slow').style.display = ''`

const VIEWS = {
  form: { kind: 'form', token, submitScript: '' },
  'form-error': {
    kind: 'form',
    token,
    value: 'meatbag--ceo',
    error:
      'Enter a valid GitHub username - letters, digits and single hyphens, up to 39 characters.',
    submitScript: '',
  },
  confirm: {
    kind: 'confirm',
    token,
    username: handle,
    handle,
    submitScript: '',
  },
  submitted: { kind: 'submitted', token, username: handle },
  busy: { kind: 'busy', token },
  pending: { kind: 'pending', pollScript: '' },
  slow: { kind: 'pending', pollScript: REVEAL_SLOW },
  granted: { kind: 'granted', username: handle },
  'granted-no-username': { kind: 'granted' },
  failed: { kind: 'failed' },
  invalid: { kind: 'invalid' },
  ended: { kind: 'ended' },
}

for (const screen of CLAIM_SCREENS) {
  if (!(screen in VIEWS))
    throw new Error(`claim-preview: no sample view for ${screen}`)
}

const TYPES = {
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
}

function asset(urlPath) {
  const file = path.normalize(path.join(PUBLIC, decodeURIComponent(urlPath)))
  if (!file.startsWith(PUBLIC + path.sep)) return null
  const type = TYPES[path.extname(file)]
  if (!type) return null
  try {
    return { type, body: readFileSync(file) }
  } catch {
    return null
  }
}

const index = () =>
  `<!doctype html><meta charset="utf-8"><title>Claim screens</title><ul>${Object.keys(
    VIEWS,
  )
    .map((name) => `<li><a href="/${name}">${name}</a></li>`)
    .join('')}</ul>`

const server = createServer(async (req, res) => {
  const urlPath = new URL(req.url ?? '/', 'http://localhost').pathname
  const name = urlPath.slice(1)
  if (urlPath === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(index())
  }
  if (Object.hasOwn(VIEWS, name)) {
    const html = await template({ brand, view: VIEWS[name] })
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(String(html))
  }
  const found = asset(urlPath)
  if (found) {
    res.writeHead(200, { 'content-type': found.type })
    return res.end(found.body)
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('not found')
})

server.listen(PORT, '127.0.0.1', () => {
  console.info(`Claim screens at http://127.0.0.1:${PORT}/`)
  for (const name of Object.keys(VIEWS)) {
    console.info(`  http://127.0.0.1:${PORT}/${name}`)
  }
  console.info('Stop with Ctrl+C.')
})
