/**
 * scatter-legacy-objects.ts — regenerate the island-cove object placements
 * so every `legacy-*` statue lands on a random *flat* tile of the flat
 * island, deterministically seeded so re-runs produce the same layout.
 *
 * Why this exists: the legacy folder is a graveyard of retired crab / shell
 * models. Hand-placed positions in `rooms/island-cove/objects.json` drift
 * whenever the terrain shape changes (see
 * `scripts/terrain/generate-island-terrain.ts`) — a statue authored at
 * (7, 0.5, -7) ends up in the sea the moment the plateau shrinks. This
 * script reads the current `terrain.rapier`, finds every plateau vertex,
 * and scatters the statues across it with a min-spacing constraint.
 *
 * The base-room exit portal at (4, 0.8, 0) stays where the mod ships it —
 * it's the entry point from the beach, so it needs a predictable spot.
 * Everything else gets shuffled.
 *
 * Terrain contract (must match `generate-island-terrain.ts`):
 *   - 81×81 heightmap, column-major float32 in the .rapier file
 *   - room spans -terrainSize/2 .. +terrainSize/2 on both axes
 *   - vertex (col, row) at world (col*step - half, row*step - half)
 *   - "flat" = height >= FLAT_THRESHOLD (i.e. the plateau, not sea floor)
 *
 * Usage:
 *   bun server/mods/scripts/scatter-legacy-objects.ts             # default seed
 *   bun server/mods/scripts/scatter-legacy-objects.ts --seed 42   # reshuffle
 */

import { promises as fs } from 'fs'
import path from 'path'

const ROOM_OBJECTS_PATH = 'server/mods/flat-island/rooms/island-cove/objects.json'
const TERRAIN_PATH = 'data/mods/flat-island/rooms/island-cove/terrain.rapier'

// Must match `mod.json` room.size doubled — see
// `registerModRoomConfigs` in `server/src/game/controllers/mods/index.ts`.
const TERRAIN_SIZE = 40

// Any vertex above this counts as walkable plateau. The current terrain
// script writes 0.8 on the plateau and -2.0 in the sea; 0.5 leaves a
// wide margin either way.
const FLAT_THRESHOLD = 0.5

// Drop vertices within this many world units of a non-flat neighbour so
// statues don't spawn right at the cliff edge. One grid cell for an
// 81×81 heightmap of side 40 is 0.5u; two cells is a full 1u ring back.
const SHORE_MARGIN_CELLS = 2

// Minimum world-unit distance between any two placed objects (and between
// an object and the exit portal). All legacy statues have
// colliderSize [1,1,1], so 2u leaves visible breathing room.
const MIN_SPACING = 2.0

// Y coordinate to write for placed statues. Matches the hand-authored
// value that existed before this script (plateau is at y=0.8, statues
// sit slightly bedded at 0.5 — the MoveableObject collider offset lifts
// their visible mesh back up).
const PLACEMENT_Y = 0.5

// Hand-placed non-legacy objects preserved verbatim. Their positions
// double as "avoid" spots during rejection sampling.
interface Placement {
  id: string
  type: string
  position: { x: number; y: number; z: number }
  rotation: number
}

const FIXED_PLACEMENTS: Placement[] = [
  {
    id: 'exit_portal-1',
    type: 'exit_portal',
    position: { x: 4, y: 0.8, z: 0 },
    rotation: 0,
  },
]

// One placement per legacy type. Order is preserved from the pre-script
// hand-authored file so diffs read as pure position changes.
const LEGACY_TYPES = [
  'legacy-mr-crabs',
  'legacy-crab-no-shell',
  'legacy-crab-with-shell',
  'legacy-crab-worldskills',
  'legacy-crab-robot',
  'legacy-crabsky',
  'legacy-plushie-hermit-crab',
  'legacy-senior-snippy',
  'legacy-crab-hat',
  'legacy-krabbel',
  'legacy-shell-04-snail',
  'legacy-tropical-shell-05-stramonita',
  'legacy-shell-06-limpet',
  'legacy-tropical-shell-06-grinning-tun',
  'legacy-pearl-shell-05-conch',
] as const

// Mulberry32 — 32-bit deterministic PRNG. Same generator as the texture
// scripts under scripts/models/, inlined here so this file has no
// dependencies beyond fs/path.
function mulberry32(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function parseSeed(argv: string[]): number {
  const idx = argv.indexOf('--seed')
  if (idx === -1) return 0x1_5ea1_15e // "seal isle", the default reshuffle
  const raw = argv[idx + 1]
  if (raw === undefined) throw new Error('--seed requires a value')
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`--seed must be an integer, got "${raw}"`)
  }
  return n
}

async function loadTerrain(): Promise<{
  heights: Float32Array
  vertsPerSide: number
  step: number
  half: number
}> {
  const abs = path.resolve(process.cwd(), TERRAIN_PATH)
  const buffer = await fs.readFile(abs)
  const totalVerts = buffer.length / 4
  const vertsPerSide = Math.sqrt(totalVerts)
  if (!Number.isInteger(vertsPerSide)) {
    throw new Error(
      `terrain.rapier at ${abs} has ${totalVerts} verts — not a square grid`
    )
  }
  const heights = new Float32Array(
    buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength
    )
  )
  const segments = vertsPerSide - 1
  return {
    heights,
    vertsPerSide,
    step: TERRAIN_SIZE / segments,
    half: TERRAIN_SIZE / 2,
  }
}

/**
 * Collect every column-major heightmap vertex whose height is above
 * `FLAT_THRESHOLD` AND whose Chebyshev-distance neighbours (out to
 * SHORE_MARGIN_CELLS) are all also above threshold. That second test
 * peels off the shoreline so statues don't teeter on the cliff.
 */
function collectFlatVertices(
  heights: Float32Array,
  vertsPerSide: number,
  step: number,
  half: number
): Array<{ x: number; z: number }> {
  const idx = (col: number, row: number): number => col * vertsPerSide + row
  const isFlat = (col: number, row: number): boolean => {
    const h = heights[idx(col, row)]
    return h !== undefined && h >= FLAT_THRESHOLD
  }

  const out: Array<{ x: number; z: number }> = []
  for (
    let col = SHORE_MARGIN_CELLS;
    col < vertsPerSide - SHORE_MARGIN_CELLS;
    col++
  ) {
    for (
      let row = SHORE_MARGIN_CELLS;
      row < vertsPerSide - SHORE_MARGIN_CELLS;
      row++
    ) {
      if (!isFlat(col, row)) continue
      let interior = true
      for (
        let dc = -SHORE_MARGIN_CELLS;
        dc <= SHORE_MARGIN_CELLS && interior;
        dc++
      ) {
        for (let dr = -SHORE_MARGIN_CELLS; dr <= SHORE_MARGIN_CELLS; dr++) {
          if (!isFlat(col + dc, row + dr)) {
            interior = false
            break
          }
        }
      }
      if (!interior) continue
      out.push({ x: col * step - half, z: row * step - half })
    }
  }
  return out
}

function distSq(
  a: { x: number; z: number },
  b: { x: number; z: number }
): number {
  const dx = a.x - b.x
  const dz = a.z - b.z
  return dx * dx + dz * dz
}

interface ScatterResult {
  placements: Placement[]
  attempts: number
  candidatePoolSize: number
}

function scatter(
  candidates: Array<{ x: number; z: number }>,
  fixed: Placement[],
  seed: number
): ScatterResult {
  const rng = mulberry32(seed)
  const minSq = MIN_SPACING * MIN_SPACING
  const placed: Array<{ x: number; z: number }> = fixed.map((f) => ({
    x: f.position.x,
    z: f.position.z,
  }))

  const placements: Placement[] = []
  let attempts = 0
  const maxAttempts = candidates.length * 8

  for (const type of LEGACY_TYPES) {
    let picked: { x: number; z: number } | null = null
    while (attempts < maxAttempts) {
      attempts++
      const c = candidates[Math.floor(rng() * candidates.length)]!
      if (placed.every((p) => distSq(p, c) >= minSq)) {
        picked = c
        break
      }
    }
    if (!picked) {
      throw new Error(
        `Could not place ${type} — ${attempts} attempts against ` +
          `${candidates.length} candidates with min-spacing ${MIN_SPACING}u ` +
          `(placed ${placements.length}/${LEGACY_TYPES.length} so far).`
      )
    }
    placed.push(picked)
    placements.push({
      id: `${type}-1`,
      type,
      position: { x: picked.x, y: PLACEMENT_Y, z: picked.z },
      // Random Y-axis facing in [0, 2π).
      rotation: Math.round(rng() * 2 * Math.PI * 1000) / 1000,
    })
  }

  return { placements, attempts, candidatePoolSize: candidates.length }
}

async function main(): Promise<void> {
  const seed = parseSeed(process.argv.slice(2))
  const terrain = await loadTerrain()
  const candidates = collectFlatVertices(
    terrain.heights,
    terrain.vertsPerSide,
    terrain.step,
    terrain.half
  )
  if (candidates.length < LEGACY_TYPES.length) {
    throw new Error(
      `Only ${candidates.length} flat-interior vertices available for ` +
        `${LEGACY_TYPES.length} statues. Lower SHORE_MARGIN_CELLS or ` +
        `enlarge the plateau in generate-island-terrain.ts.`
    )
  }

  const result = scatter(candidates, FIXED_PLACEMENTS, seed)

  // Round positions to 2 decimals so the diff reads like the hand-authored
  // file did before this script existed.
  const rounded = result.placements.map((p) => ({
    ...p,
    position: {
      x: Math.round(p.position.x * 100) / 100,
      y: p.position.y,
      z: Math.round(p.position.z * 100) / 100,
    },
  }))

  const out = {
    instances: [...FIXED_PLACEMENTS, ...rounded],
  }
  const abs = path.resolve(process.cwd(), ROOM_OBJECTS_PATH)
  await fs.writeFile(abs, JSON.stringify(out, null, 2) + '\n')

  console.log(
    `Wrote ${abs}\n` +
      `  seed: ${seed}\n` +
      `  candidate flat vertices (post shore-margin): ${result.candidatePoolSize}\n` +
      `  placed: ${result.placements.length} legacy + ${FIXED_PLACEMENTS.length} fixed\n` +
      `  rejection-sampling attempts: ${result.attempts}`
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
