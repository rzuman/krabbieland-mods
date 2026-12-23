import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildKnownIds,
  validateQuestList,
} from '@server/game/controllers/mods/parsers/quest-validators'
import type { ModLocales } from '#types/system/mods/mods'
import { renderQuestJson } from '../../../../../scripts/mods/quest-json'
import questSource from '../quests'

describe('king-donald-crab quests', () => {
  const readLocale = (lang: string) =>
    JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          `server/mods/king-donald-crab/locales/${lang}/game.json`
        ),
        'utf-8'
      )
    )
  const modLocales: ModLocales = {
    en: { game: readLocale('en') },
    nl: { game: readLocale('nl') },
  }
  const crabKnown = buildKnownIds({
    characterIds: [],
    objectIds: ['sandcastle', 'goldengate', 'smartphone', 'ornate-gate'],
    locales: modLocales,
  })

  it('the TypeScript source generates the committed quests.json', () => {
    const committed = readFileSync(
      join(process.cwd(), 'server/mods/king-donald-crab/quests.json'),
      'utf-8'
    )
    expect(committed).toBe(renderQuestJson(questSource))
  })

  it('loads premium-sand-empire with no warnings', () => {
    const warnings: string[] = []
    const quests = validateQuestList(
      'king-donald-crab',
      questSource.quests,
      (m) => warnings.push(m),
      crabKnown
    )
    expect(warnings).toEqual([])
    expect(quests.map((q) => q.configId)).toEqual([
      'mod:king-donald-crab/premium-sand-empire',
    ])
    expect(quests[0]?.reward.unlock?.quests as string[] | undefined).toEqual([
      'brand_expansion',
    ])
  })
})
