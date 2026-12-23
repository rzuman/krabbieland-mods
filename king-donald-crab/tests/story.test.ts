import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { loadStoryCharacters } from '@server/game/controllers/mods/parsers/story-character-validators'

const MOD_DIR = path.join(process.cwd(), 'server', 'mods', 'king-donald-crab')

describe('king-donald-crab story characters', () => {
  it('the mod file parses into a story character with every field the game reads', async () => {
    const warnings: string[] = []
    const characters = await loadStoryCharacters(
      'king-donald-crab',
      MOD_DIR,
      (msg) => warnings.push(msg)
    )
    expect(warnings).toEqual([])
    const king = characters.find((c) => c.id === 'crabKing')
    expect(king).toBeDefined()
    expect(king?.kind).toBe('story')
    expect(king?.name).toBe('Donald Schaar')
    expect(king?.emoji).toBeDefined()
    expect(king?.role).toBeDefined()
    expect(king?.color).toMatch(/^#[0-9a-fA-F]{6}$/)
    expect(king?.size).toBe('giant')
    expect(king?.modelId).toBe('mod:king-donald-crab/king-crab')
    expect(king?.position).toBeDefined()
    expect(king?.dialogue?.length ?? 0).toBeGreaterThan(0)
    expect(king?.profileImage).toBeDefined()
  })
})
