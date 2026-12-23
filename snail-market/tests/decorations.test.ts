/**
 * Mod shell decorations (`decorations.json`): parsed and namespaced per mod,
 * found by `getDecoration` next to the base catalogue, and exclusive — the
 * Dressing Room path (`customizeShell`) can keep or remove one but never
 * add it; only the mod's script does (`addShellDecoration`), and only on a
 * shell the crab owns.
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import path from 'path'
import {
  loadOneMod,
  validateDecorationDefinition,
} from '@server/game/controllers/mods/parsers'
import {
  addShellDecoration,
  customizeShell,
} from '@server/game/controllers/housing/ShellLifecycleController'
import { setRegisteredMods } from '@config/game/mods'
import {
  getAllDecorations,
  getDecoration,
} from '@config/housing/shell-decorations'
import { GameObjectType } from '#types/world/game-objects'
import type { GameState } from '@server/game/state/GameState'
import type { CrabId, ShellId, StoreItemId } from '#types/ids'

const MOD_ID = 'snail-market'
const CROWN = 'mod:snail-market/coral-crown' as StoreItemId
const BASE = 'naturalPolish' as StoreItemId
const CRAB = 'crab-1' as CrabId
const SHELL = 'shell-1' as ShellId
const noWarn = (): void => {}

beforeAll(async () => {
  const outcome = await loadOneMod(
    MOD_ID,
    path.join(process.cwd(), 'server', 'mods', MOD_ID),
    () => {},
    { extraKnownTypes: new Set<string>(Object.values(GameObjectType)) }
  )
  setRegisteredMods([outcome.mod!])
})

afterAll(() => setRegisteredMods([]))

describe('validateDecorationDefinition', () => {
  const RAW = {
    id: 'glow-up',
    emoji: '✨',
    tier: 'luxury',
    category: 'paint',
    happinessBoost: 99,
    inequalityEffect: 3,
    visualEffect: {
      color: '#aabbcc',
      glowIntensity: 2,
      particleEffect: 'fairy',
    },
  }

  test('namespaces the id and clamps the numbers', () => {
    expect(validateDecorationDefinition('my-mod', RAW, noWarn)).toEqual({
      id: 'mod:my-mod/glow-up',
      emoji: '✨',
      tier: 'luxury',
      category: 'paint',
      happinessBoost: 30,
      inequalityEffect: 3,
      visualEffect: {
        color: '#aabbcc',
        glowIntensity: 1,
        particleEffect: 'fairy',
      },
    })
  })

  test('an unknown tier is refused', () => {
    expect(
      validateDecorationDefinition('my-mod', { ...RAW, tier: 'mythic' }, noWarn)
    ).toBeNull()
  })

  test('a particle effect the renderer has no drawing for is dropped', () => {
    expect(
      validateDecorationDefinition(
        'my-mod',
        { ...RAW, visualEffect: { particleEffect: 'confetti' } },
        noWarn
      )!.visualEffect
    ).toEqual({})
  })
})

describe('the decoration registry', () => {
  test('finds a mod decoration, exclusive and free', () => {
    expect(getDecoration(CROWN)).toMatchObject({
      exclusive: true,
      price: 0,
      nameKey: 'game:mod.snail-market/decorations.coral-crown.name',
    })
  })

  test('keeps mod decorations out of the shop list', () => {
    expect(getAllDecorations().some((d) => d.id === CROWN)).toBe(false)
  })

  test('still finds base decorations', () => {
    expect(getDecoration(BASE)?.exclusive).toBeUndefined()
  })
})

interface Shell {
  id: ShellId
  ownerId?: CrabId
  customization?: { decorations: StoreItemId[]; color?: string; name?: string }
}

let shell: Shell
let crab: { id: CrabId; currentShellId: ShellId | null }
let gameState: GameState

beforeEach(() => {
  shell = {
    id: SHELL,
    ownerId: CRAB,
    customization: { decorations: [BASE], color: '#123456', name: 'Home' },
  }
  crab = { id: CRAB, currentShellId: SHELL }
  gameState = {
    gameDay: 4,
    crabs: new Map([[CRAB, crab]]),
    economy: { shells: new Map([[SHELL, shell]]) },
  } as unknown as GameState
})

describe('customizeShell (the Dressing Room)', () => {
  test("can't add an exclusive decoration", () => {
    expect(customizeShell(gameState, SHELL, [BASE, CROWN])).toBe(false)
  })

  test('leaves the shell untouched when refusing', () => {
    customizeShell(gameState, SHELL, [CROWN])
    expect(shell.customization!.decorations).toEqual([BASE])
  })

  test('keeps an exclusive decoration the shell already wears', () => {
    shell.customization!.decorations = [CROWN]
    expect(customizeShell(gameState, SHELL, [CROWN, BASE])).toBe(true)
  })

  test('can take an exclusive decoration off', () => {
    shell.customization!.decorations = [CROWN]
    customizeShell(gameState, SHELL, [])
    expect(shell.customization!.decorations).toEqual([])
  })
})

describe('addShellDecoration (a mod shop)', () => {
  test('adds it to the shell the crab owns, keeping its look', () => {
    addShellDecoration(gameState, CRAB, CROWN)
    expect(shell.customization).toMatchObject({
      decorations: [BASE, CROWN],
      color: '#123456',
      name: 'Home',
      lastCustomizedDay: 4,
    })
  })

  test('refuses a shell the crab only rents', () => {
    shell.ownerId = 'landlord' as CrabId
    expect(addShellDecoration(gameState, CRAB, CROWN)).toBe(false)
  })

  test('refuses a homeless crab', () => {
    crab.currentShellId = null
    expect(addShellDecoration(gameState, CRAB, CROWN)).toBe(false)
  })

  test('refuses a decoration already on the shell', () => {
    addShellDecoration(gameState, CRAB, CROWN)
    expect(addShellDecoration(gameState, CRAB, CROWN)).toBe(false)
  })

  test('refuses an unknown decoration', () => {
    expect(
      addShellDecoration(
        gameState,
        CRAB,
        'mod:snail-market/nope' as StoreItemId
      )
    ).toBe(false)
  })

  test('works on a shell that was never customised', () => {
    delete shell.customization
    addShellDecoration(gameState, CRAB, CROWN)
    expect(shell.customization!.decorations).toEqual([CROWN])
  })
})
