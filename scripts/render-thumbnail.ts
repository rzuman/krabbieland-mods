/**
 * render-thumbnail.ts — Render a mod's preview image for the KrabbieMatrix
 * Mods tab.
 *
 *   bun server/mods/scripts/render-thumbnail.ts <modId> <ModelId|path-to-glb>
 *
 * Renders the model's three-quarter view with the shared GLB preview
 * renderer, trims the transparent border, centres it on a square canvas,
 * encodes WebP and writes `server/mods/{modId}/thumbnail.webp`. Then points
 * `mod.json#thumbnail` at it (if it isn't already).
 *
 * The model doesn't have to belong to the mod: flat-island's main object is
 * the base-game siren shell that portals into it.
 *
 * Current thumbnails:
 *   bun server/mods/scripts/render-thumbnail.ts krusty-kelp-restaurant server/mods/krusty-kelp-restaurant/models/restaurant-exterior.glb
 *   bun server/mods/scripts/render-thumbnail.ts flat-island iridescent-siren
 *   bun server/mods/scripts/render-thumbnail.ts example-crystal-tower server/mods/example-crystal-tower/models/crystal-tower.glb
 */

import { spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { encodeWebp } from '../../../scripts/media/webp'
import { resolveModel } from '../../../scripts/models/glb-mesh-utils'
import { previewDir } from '../../../scripts/models/previews/utils'

const THUMBNAIL_FILE = 'thumbnail.webp'
// Shown at 64 px; 256 keeps it crisp on 4× displays.
const THUMBNAIL_EDGE = 256
// Breathing room around the trimmed model, as a fraction of the square.
const PADDING = 0.06
// Render well above the output size so the trimmed model still has
// enough pixels after cropping away the empty frame.
const RENDER_SIZE = 1024

const [modId, modelArg] = process.argv.slice(2)
if (!modId || !modelArg) {
  console.error(
    'usage: bun server/mods/scripts/render-thumbnail.ts <modId> <ModelId|path-to-glb>'
  )
  process.exit(1)
}

const modDir = join(process.cwd(), 'server', 'mods', modId)
const manifestPath = join(modDir, 'mod.json')
if (!existsSync(manifestPath)) {
  console.error(`No mod.json at ${manifestPath}`)
  process.exit(1)
}

const model = resolveModel(modelArg)

const render = spawnSync(
  'bun',
  [
    'scripts/models/previews/render-model-views.ts',
    modelArg,
    `--size=${RENDER_SIZE}`,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
)
if (render.status !== 0) {
  console.error(
    (render.stderr || '').trim() ||
      (render.stdout || '').trim() ||
      'render failed'
  )
  process.exit(1)
}

const viewPath = join(
  previewDir(model.stem),
  'views-materials',
  'three-quarter.png'
)

// Trim the transparent frame, then pad back out to a centred square.
const trimmed = await sharp(viewPath).trim().png().toBuffer({
  resolveWithObject: true,
})
const { width, height } = trimmed.info
const edge = Math.ceil(Math.max(width, height) / (1 - 2 * PADDING))
const squared = await sharp(trimmed.data)
  .extend({
    top: Math.floor((edge - height) / 2),
    bottom: Math.ceil((edge - height) / 2),
    left: Math.floor((edge - width) / 2),
    right: Math.ceil((edge - width) / 2),
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png()
  .toBuffer()

const outPath = join(modDir, THUMBNAIL_FILE)
writeFileSync(outPath, await encodeWebp(squared, { maxEdge: THUMBNAIL_EDGE }))
console.log(`Wrote ${outPath}`)

// Edit the manifest as text, not via JSON.stringify, so the author's
// formatting (one-line `spawn` objects, `1.0`) survives untouched.
const manifestRaw = readFileSync(manifestPath, 'utf-8')
const manifest = JSON.parse(manifestRaw) as Record<string, unknown>
if (manifest.thumbnail !== THUMBNAIL_FILE) {
  const line = `"thumbnail": ${JSON.stringify(THUMBNAIL_FILE)}`
  const updated =
    'thumbnail' in manifest
      ? manifestRaw.replace(/"thumbnail"\s*:\s*"[^"]*"/, line)
      : manifestRaw.replace(
          /^(\s*)("compatVersion"\s*:\s*\d+,?)$/m,
          (_match, indent: string, entry: string) =>
            `${indent}${entry.endsWith(',') ? entry : `${entry},`}\n${indent}${line}${entry.endsWith(',') ? ',' : ''}`
        )
  if (updated === manifestRaw) {
    console.error(
      `Could not place "thumbnail" in ${manifestPath} — add ${line} by hand.`
    )
    process.exit(1)
  }
  writeFileSync(manifestPath, updated)
  console.log(`Set ${line} in ${manifestPath}`)
  if (typeof manifest.signature === 'string') {
    console.warn(
      'mod.json carries a signature — re-sign it, the manifest content changed.'
    )
  }
}
