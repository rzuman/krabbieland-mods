/**
 * Objects a mod's script spawns while the room runs (`krab.objects.*`):
 * only types the mod provides, only its own spawns can be removed, the
 * spawns are never saved, and they go when the mod's runtime does.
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
  footprintRadius,
  listModObjects,
  MAX_SPAWNED_OBJECTS_PER_MOD,
  MIN_FOOTPRINT_RADIUS,
  parseSpawnOptions,
  removeModObject,
  spawnModObject,
} from '@server/game/controllers/mods/objects'
import { ModStates } from '@server/game/controllers/mods/mod-state'
import { loadOneMod } from '@server/game/controllers/mods/parsers'
import { LuaRuntime } from '@server/game/controllers/mods/scripting/runtime'
import { objectPositionsPersistence } from '@server/game/state/persistence/object-state'
import { deserializeObjectData } from '@server/game/validation/proto/index'
import { setRegisteredMods } from '@config/game/mods'
import { installModCrabActions } from '@server/game/controllers/mods/crab-actions'
import { GameObjectType } from '#types/world/game-objects'
import type { GameState } from '@server/game/state/GameState'
import type { Room } from '@server/game/state/Room'
import type { GameObject } from '#types/system/network/game-object'
import type { GameObjectId } from '#types/ids'
import type { TickContext } from '@server/game/state/systems/tick-context'

const MOD_ID = 'snail-market'
const STALL = 'market_stall'
const AT = { x: 0, y: 0.5, z: 0 }
const noWarn = (): void => {}

/** 50×50 grid over 100 world units (2 units per cell); `walkable` cells only. */
function terrain(walkable: (col: number, row: number) => boolean) {
  const flatSquares: boolean[] = []
  for (let row = 0; row < 50; row++) {
    for (let col = 0; col < 50; col++) flatSquares.push(walkable(col, row))
  }
  return { width: 50, height: 50, terrainSize: 100, flatSquares }
}

let objects: GameObject[]
let mods: ModStates
let walkable: (col: number, row: number) => boolean
let gameState: GameState

beforeAll(async () => {
  const outcome = await loadOneMod(
    MOD_ID,
    path.join(process.cwd(), 'server', 'mods', MOD_ID),
    () => {},
    { extraKnownTypes: new Set<string>(Object.values(GameObjectType)) }
  )
  // The loaded-mod registries `modProvidesObjectType` reads.
  setRegisteredMods([outcome.mod!])
  installModCrabActions([outcome.mod!])
})

afterAll(() => {
  setRegisteredMods([])
  installModCrabActions([])
})

beforeEach(() => {
  objects = []
  mods = new ModStates()
  walkable = () => true
  gameState = {
    mods,
    terrainMetadata: { terrainSize: 100 },
    world: {
      get gameObjects() {
        return objects
      },
      getGameObjectById: (id: string) => objects.find((o) => o.id === id),
    },
    getPathfindingTerrain: () => terrain(walkable),
    addRuntimeObject: (obj: GameObject) => objects.push(obj),
    removeRuntimeObject: (id: string) => {
      objects = objects.filter((o) => o.id !== id)
    },
  } as unknown as GameState
})

function spawn(
  type: string = STALL,
  modId: string = MOD_ID,
  opts = {}
): GameObjectId | null {
  return spawnModObject(gameState, modId, type, AT, 0.5, opts, noWarn)
}

describe('spawnModObject', () => {
  test('adds an object of a type the mod provides, with its model', () => {
    spawn()
    expect(objects[0]).toMatchObject({
      type: STALL,
      position: AT,
      rotation: 0.5,
      modelId: 'mod:snail-market/market-stall',
    })
  })

  test("refuses a type the mod doesn't provide", () => {
    expect(spawn(GameObjectType.WORKPOOL)).toBeNull()
  })

  test("refuses another mod's type", () => {
    expect(spawn(STALL, 'other-mod')).toBeNull()
  })

  test('refuses a position outside the room', () => {
    expect(
      spawnModObject(
        gameState,
        MOD_ID,
        STALL,
        { x: 5000, y: 0, z: 0 },
        0,
        {},
        noWarn
      )
    ).toBeNull()
  })

  test('gives each spawn its own id', () => {
    expect(spawn()).not.toBe(spawn())
  })

  test(`stops at ${MAX_SPAWNED_OBJECTS_PER_MOD} spawns per mod`, () => {
    for (let i = 0; i < MAX_SPAWNED_OBJECTS_PER_MOD; i++) spawn()
    expect(spawn()).toBeNull()
  })

  test('snap moves the object onto walkable ground', () => {
    // Only column 30 (world x ≈ 11) is walkable.
    walkable = (col) => col === 30
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({ snap: { minDistance: 0, maxDistance: 20 } })
    )
    expect(Math.round(objects[0]!.position.x)).toBe(11)
  })

  test('snap with a minimum distance keeps it off the spot itself', () => {
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({ snap: { minDistance: 3, maxDistance: 8 } })
    )
    expect(
      Math.hypot(objects[0]!.position.x, objects[0]!.position.z)
    ).toBeGreaterThanOrEqual(3)
  })

  test('snap with no walkable ground in reach refuses', () => {
    walkable = () => false
    expect(
      spawn(
        STALL,
        MOD_ID,
        parseSpawnOptions({ snap: { minDistance: 0, maxDistance: 4 } })
      )
    ).toBeNull()
  })
})

describe('snap with clear — keeping out of other objects’ way', () => {
  /** A prop at the origin with an interaction circle of `radius`. */
  function prop(radius: number): GameObjectId {
    const id = 'prop-1' as GameObjectId
    objects.push({
      id,
      type: 'prop' as GameObjectType,
      position: { x: 0, y: 0.5, z: 0 },
      interactionRadius: radius,
    })
    return id
  }

  function distanceFromOrigin(): number {
    const placed = objects.find((o) => (o.type as string) === STALL)!.position
    return Math.hypot(placed.x, placed.z)
  }

  // The stall's own footprint is its collider's half-diagonal, √(1.4² + 1.3²).
  const STALL_FOOTPRINT = Math.hypot(1.4, 1.3)

  test("lands outside another object's interaction circle", () => {
    prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 30, clear: true },
      })
    )
    expect(distanceFromOrigin()).toBeGreaterThanOrEqual(3 + STALL_FOOTPRINT)
  })

  test('margin keeps that much more room free', () => {
    prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 30, clear: true, margin: 4 },
      })
    )
    expect(distanceFromOrigin()).toBeGreaterThanOrEqual(3 + STALL_FOOTPRINT + 4)
  })

  test('stays as close to the requested spot as it can', () => {
    prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 30, clear: true },
      })
    )
    // Grid cells are ~2 units apart, so the first clear one is within a cell.
    expect(distanceFromOrigin()).toBeLessThan(3 + STALL_FOOTPRINT + 2.1)
  })

  test('objects in ignore may be overlapped', () => {
    const id = prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 30, clear: true, ignore: [id] },
      })
    )
    expect(distanceFromOrigin()).toBeLessThan(2)
  })

  test('without room for the margin it still takes a clear spot', () => {
    // Clear starts at 3 + footprint ≈ 4.9; the margin would need ≈ 8.9.
    prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 6, clear: true, margin: 4 },
      })
    )
    expect(distanceFromOrigin()).toBeGreaterThanOrEqual(3 + STALL_FOOTPRINT)
  })

  test('with nothing clear in reach it takes the least crowded spot', () => {
    // Clear starts at ≈ 4.9; within 4.8 the cells (2.04 apart) sit at
    // 1.44, 3.22 and 4.33 from the prop — the last overlaps it least.
    prop(3)
    spawn(
      STALL,
      MOD_ID,
      parseSpawnOptions({
        snap: { minDistance: 0, maxDistance: 4.8, clear: true },
      })
    )
    expect(distanceFromOrigin()).toBeGreaterThan(4)
  })

  test('with no walkable ground in reach it is refused', () => {
    walkable = () => false
    expect(
      spawn(
        STALL,
        MOD_ID,
        parseSpawnOptions({
          snap: { minDistance: 0, maxDistance: 3, clear: true },
        })
      )
    ).toBeNull()
  })
})

describe('footprintRadius', () => {
  test('a prop with nothing declared still takes room', () => {
    expect(footprintRadius({ type: 'prop' })).toBe(MIN_FOOTPRINT_RADIUS)
  })

  test('the interaction circle counts', () => {
    expect(footprintRadius({ type: 'prop', interactionRadius: 2.5 })).toBe(2.5)
  })

  test('a collision box counts with its half-diagonal', () => {
    expect(
      footprintRadius({ type: 'prop', collisionSize: { width: 6, depth: 8 } })
    ).toBe(5)
  })

  test("the type's collider counts with its half-diagonal", () => {
    expect(footprintRadius({ type: STALL })).toBeCloseTo(Math.hypot(1.4, 1.3))
  })
})

describe('parseSpawnOptions', () => {
  test('clamps interaction values and keeps a full collision box', () => {
    expect(
      parseSpawnOptions({
        interactionRadius: 99,
        interactionDelay: -1,
        collisionSize: { width: 1, height: 2, depth: 3 },
      })
    ).toEqual({
      interactionRadius: 10,
      interactionDelay: 0,
      collisionSize: { width: 1, height: 2, depth: 3 },
    })
  })

  test('drops a partial collision box', () => {
    expect(parseSpawnOptions({ collisionSize: { width: 1 } })).toEqual({})
  })
})

describe('removeModObject + listModObjects', () => {
  test('a mod removes what it spawned', () => {
    const id = spawn()!
    expect([removeModObject(gameState, MOD_ID, id), objects]).toEqual([
      true,
      [],
    ])
  })

  test("a mod can't remove an object it didn't spawn", () => {
    objects.push({
      id: 'workpool-1' as GameObjectId,
      type: GameObjectType.WORKPOOL,
      position: AT,
    })
    expect(
      removeModObject(gameState, MOD_ID, 'workpool-1' as GameObjectId)
    ).toBe(false)
  })

  test("another mod can't remove it either", () => {
    const id = spawn()!
    expect(removeModObject(gameState, 'other-mod', id)).toBe(false)
  })

  test('lists the mod’s live spawns, filtered by type', () => {
    const id = spawn()!
    expect(listModObjects(gameState, MOD_ID, STALL)).toEqual([
      { id, type: STALL, position: AT, rotation: 0.5 },
    ])
  })

  test('a removed spawn is no longer listed', () => {
    removeModObject(gameState, MOD_ID, spawn()!)
    expect(listModObjects(gameState, MOD_ID)).toEqual([])
  })
})

describe('spawned objects and the savefile', () => {
  async function savedIds(): Promise<string[]> {
    const state = {
      objectsModified: true,
      gameObjects: objects,
      mods,
    }
    const blob = await objectPositionsPersistence.serialize({
      state,
    } as unknown as TickContext)
    const data = await deserializeObjectData(blob!)
    return Object.keys(data!.objects)
  }

  test("a mod's spawns are left out of objects.pb", async () => {
    objects.push({
      id: 'workpool-1' as GameObjectId,
      type: GameObjectType.WORKPOOL,
      position: AT,
    })
    spawn()
    expect(await savedIds()).toEqual(['workpool-1'])
  })
})

describe("the mod's runtime going away", () => {
  test('removes everything it spawned', async () => {
    const room = {
      id: 'default-room',
      gameState,
      markModStorageDirty: () => {},
    } as unknown as Room
    const runtime = await LuaRuntime.create(MOD_ID, 'default-room', room)
    spawn()
    runtime.dispose()
    expect(objects).toEqual([])
  })
})
