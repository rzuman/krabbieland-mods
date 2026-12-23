#!/usr/bin/env bun
/**
 * Scaffold a new mod folder as a sibling of this one.
 *
 * Usage (from the mod folder):
 *   bun run scaffold my-new-mod
 *   bun run scaffold my-new-mod --author "Your Name"
 *
 * Drops the new mod next to this one in the mods folder, under its id. The new
 * mod is fully self-contained: manifest, object and instance definitions,
 * locales for en and nl, README, .gitkeep for `models/`, plus its own
 * `package.json` and a verbatim copy of the validate and scaffold scripts
 * so the new mod has the same `bun run validate` / `bun run scaffold`
 * surface as this one.
 *
 * Refuses to overwrite existing folders. Validates the id format —
 * lowercase alphanumeric/dashes, starts with alphanumeric — same rule
 * the server enforces.
 */

import {
  existsSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  statSync,
  readdirSync,
} from 'fs'
import { resolve, dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { MOD_SCHEMA_VERSION } from '../../../../types/system/mods/mods'

const MOD_ID_REGEX = /^[a-z0-9][a-z0-9-]*$/

/** Mods directory — the parent of *this* mod. */
const MODS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function fail(msg: string): never {
  process.stderr.write(`${msg}\n`)
  process.exit(1)
}

function parseArgs(): { id: string; author?: string } {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    fail(
      'Usage: bun run scaffold <id> [--author "Name"]\n' +
        '       id must be lowercase alphanumeric/dashes, starting with alphanumeric'
    )
  }
  let id: string | undefined
  let author: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--author') {
      author = args[++i]
      if (!author) fail('--author needs a value')
    } else if (!id) {
      id = a
    } else {
      fail(`unexpected argument: ${a}`)
    }
  }
  if (!id) fail('mod id is required')
  if (!MOD_ID_REGEX.test(id)) {
    fail(
      `invalid mod id "${id}": must be lowercase alphanumeric/dashes, starting with alphanumeric`
    )
  }
  return { id, author }
}

function ensureDir(p: string): void {
  if (!existsSync(p)) mkdirSync(p, { recursive: true })
}

function writeJson(p: string, value: unknown): void {
  writeFileSync(p, JSON.stringify(value, null, 2) + '\n', 'utf-8')
}

function readdirSafe(p: string): string[] {
  try {
    return readdirSync(p)
  } catch {
    return []
  }
}

function toTitleCase(id: string): string {
  return id
    .split('-')
    .map((seg) => (seg ? seg[0]!.toUpperCase() + seg.slice(1) : seg))
    .join(' ')
}

function collapseId(id: string): string {
  return id.replace(/-/g, '')
}

function readme(id: string, author: string | undefined): string {
  return `# ${toTitleCase(id)}

A Krabbieland mod scaffolded by \`bun run scaffold ${id}\`${author ? ` for ${author}` : ''}.

See \`server/mods/README.md\` for the full design and
\`server/mods/example-crystal-tower/\` for a worked example.

## Layout

- \`mod.json\` — manifest (id, name, version, compatVersion)
- \`objects.json\` — object types + model references
- \`instances.json\` — world placements
- \`models/\` — GLB files
- \`locales/{en,nl}/game.json\` — tooltip strings

## Workflow

\`\`\`
bun run validate    # validate this mod
bun run scaffold X  # scaffold a sibling mod
\`\`\`

Then restart the server to load the mod.
`
}

function main(): void {
  const { id, author } = parseArgs()

  const modDir = join(MODS_DIR, id)
  if (existsSync(modDir)) {
    if (!statSync(modDir).isDirectory()) {
      fail(`${modDir} exists but is not a directory`)
    }
    if (readdirSafe(modDir).length > 0) {
      fail(`${modDir} already exists and is not empty — refusing to overwrite`)
    }
  }

  ensureDir(modDir)
  ensureDir(join(modDir, 'models'))
  ensureDir(join(modDir, 'locales/en'))
  ensureDir(join(modDir, 'locales/nl'))

  writeJson(join(modDir, 'mod.json'), {
    id,
    name: toTitleCase(id),
    ...(author ? { author } : {}),
    version: '0.1.0',
    compatVersion: MOD_SCHEMA_VERSION,
  })

  // The server rejects objects whose model file is missing, so the scaffold
  // won't load until the author drops in the GLB. That's the intended
  // workflow signal.
  writeJson(join(modDir, 'objects.json'), {
    models: [{ id: 'placeholder', path: 'models/placeholder.glb' }],
    objects: [
      {
        id: collapseId(id) + 'thing',
        name: toTitleCase(id) + ' Thing',
        emoji: '✨',
        description: 'Replace this with your own object description.',
        category: 'decoration',
        modelId: `mod:${id}/placeholder`,
        baseWeight: 1,
        defaultIdleDuration: 5,
      },
    ],
  })

  writeJson(join(modDir, 'instances.json'), { instances: [] })

  writeFileSync(join(modDir, 'models/.gitkeep'), '', 'utf-8')
  writeFileSync(join(modDir, 'README.md'), readme(id, author), 'utf-8')

  // Make the new mod self-contained: drop in its own package.json and
  // copy the validate and scaffold scripts verbatim so it has the same `bun
  // run validate` / `bun run scaffold` surface this mod has. The scripts
  // are mod-id-agnostic — they resolve targets via `import.meta.url`.
  writeJson(join(modDir, 'package.json'), {
    name: `@krabbieland-mod/${id}`,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      validate: 'bun scripts/validate.ts',
      scaffold: 'bun scripts/scaffold.ts',
    },
    krabbieland: {
      modId: id,
      compatVersion: MOD_SCHEMA_VERSION,
    },
  })

  ensureDir(join(modDir, 'scripts'))
  const myScriptsDir = dirname(fileURLToPath(import.meta.url))
  for (const file of ['validate.ts', 'scaffold.ts']) {
    copyFileSync(join(myScriptsDir, file), join(modDir, 'scripts', file))
  }

  process.stdout.write(`✓ scaffolded ${modDir}/\n`)
  process.stdout.write('\nNext steps:\n')
  process.stdout.write(`  1. drop a GLB at ${id}/models/placeholder.glb\n`)
  process.stdout.write(`  2. tune objects.json (scale, collider, effects)\n`)
  process.stdout.write(`  3. add placements to instances.json\n`)
  process.stdout.write(`  4. cd ../${id} && bun run validate\n`)
  process.stdout.write(`  5. restart the server\n`)
}

main()
