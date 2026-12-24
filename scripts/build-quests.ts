/**
 * Writes `quests.json` for every mod that has a `quests.ts`.
 *
 *   bun run quests               write the JSON files
 *   bun run quests:check         exit 1 if a committed JSON is out of date
 *
 * The TypeScript source is the one a mod author edits: the compiler checks it,
 * and this script turns it into the JSON the server loads.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModQuestFile } from '#types/system/mods/mods'
import { renderQuestJson } from './quest-json'

async function main(): Promise<number> {
  const check = process.argv.includes('--check')
  const modsDir = process.cwd()
  let stale = 0
  for (const modId of readdirSync(modsDir)) {
    const source = join(modsDir, modId, 'quests.ts')
    if (!existsSync(source)) continue
    const file = (await import(source)).default as ModQuestFile
    const json = join(modsDir, modId, 'quests.json')
    const text = renderQuestJson(file)
    if (check) {
      const current = existsSync(json) ? readFileSync(json, 'utf-8') : ''
      if (current !== text) {
        console.error(
          `${modId}: quests.json is out of date — run bun run quests`
        )
        stale++
      }
    } else {
      writeFileSync(json, text)
      console.log(`${modId}: wrote quests.json`)
    }
  }
  return stale > 0 ? 1 : 0
}

process.exit(await main())
