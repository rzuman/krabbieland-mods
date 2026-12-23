#!/usr/bin/env bun
/**
 * Per-mod validator. Wraps the same `loadOneMod` parser the server uses,
 * but defaults to validating just this mod (the folder containing the
 * `package.json` we were invoked from, i.e. `../`).
 *
 * Usage (from the mod folder):
 *   bun run validate                         # validate this mod
 *   bun run validate ../some-other-mod       # validate any mod folder
 *
 * Exit-code policy:
 *   - hard failures (manifest missing/invalid, wrong compatVersion) → exit 1
 *   - per-field warnings (unknown effect kind, missing GLB) → exit 0 with
 *     loud stderr output, matching what the server does on startup
 */

import { existsSync, statSync } from 'fs'
import { resolve, basename, dirname } from 'path'
import { fileURLToPath } from 'url'
import { loadOneMod } from '../../../../server/src/game/controllers/mods/parsers'

const RESET = '\x1b[0m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const GREEN = '\x1b[32m'
const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const isTTY = process.stderr.isTTY === true
const c = (color: string, s: string) => (isTTY ? `${color}${s}${RESET}` : s)

/** This mod's folder (parent of `scripts/`). Used as the default target. */
const THIS_MOD_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

interface ModResult {
  modId: string
  modDir: string
  warnings: string[]
  failed: boolean
  summary?: {
    objects: number
    models: number
    instances: number
    locales: number
    characters: number
    jobs: number
  }
}

async function validateOne(modDir: string): Promise<ModResult> {
  const modId = basename(modDir)
  const warnings: string[] = []
  const warn = (msg: string) => warnings.push(msg)

  if (!existsSync(modDir) || !statSync(modDir).isDirectory()) {
    return {
      modId,
      modDir,
      warnings: ['folder does not exist or is not a directory'],
      failed: true,
    }
  }

  try {
    const outcome = await loadOneMod(modId, modDir, warn)
    if (outcome.status !== 'loaded' || !outcome.mod) {
      return {
        modId,
        modDir,
        warnings: outcome.message ? [...warnings, outcome.message] : warnings,
        failed: true,
      }
    }
    const mod = outcome.mod
    return {
      modId,
      modDir,
      warnings,
      failed: false,
      summary: {
        objects: mod.objects.length,
        models: mod.models.length,
        instances: mod.instances.length,
        locales: Object.keys(mod.locales).length,
        characters: mod.characters.length,
        jobs: mod.jobs.length,
      },
    }
  } catch (err) {
    return {
      modId,
      modDir,
      warnings: [
        ...warnings,
        `unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      ],
      failed: true,
    }
  }
}

function printResult(r: ModResult): void {
  const status = r.failed
    ? c(RED + BOLD, '[FAIL]')
    : r.warnings.length > 0
      ? c(YELLOW + BOLD, '[WARN]')
      : c(GREEN + BOLD, ' [OK] ')

  process.stderr.write(`${status} ${c(BOLD, r.modId)} ${c(DIM, r.modDir)}\n`)

  if (r.summary) {
    const { objects, models, instances, locales, characters, jobs } = r.summary
    process.stderr.write(
      c(
        DIM,
        `       ${objects} objects · ${models} models · ${instances} instances · ${locales} locales · ${characters} characters · ${jobs} jobs\n`
      )
    )
  }
  for (const w of r.warnings) {
    process.stderr.write(`       ${c(YELLOW, '⚠')} ${w}\n`)
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const targets =
    args.length === 0
      ? [THIS_MOD_DIR]
      : args.map((a) => resolve(process.cwd(), a))

  process.stderr.write(c(BOLD, `Validating ${targets.length} mod folder(s):\n`))

  let failures = 0
  let warnings = 0
  for (const dir of targets) {
    const result = await validateOne(dir)
    printResult(result)
    if (result.failed) failures++
    warnings += result.warnings.length
  }

  process.stderr.write('\n')
  if (failures > 0) {
    process.stderr.write(
      c(RED + BOLD, `${failures} mod(s) failed to load.`) + '\n'
    )
    process.exit(1)
  }
  if (warnings > 0) {
    process.stderr.write(
      c(
        YELLOW,
        `${warnings} warning(s) — server will skip the bad bits but the mod loads.`
      ) + '\n'
    )
  } else {
    process.stderr.write(c(GREEN, 'All mods clean.') + '\n')
  }
}

main().catch((err) => {
  process.stderr.write(
    `validator crashed: ${err instanceof Error ? err.stack : String(err)}\n`
  )
  process.exit(2)
})
