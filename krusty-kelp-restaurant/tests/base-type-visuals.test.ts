/**
 * `baseTypeVisuals` — a mod supplying model, transform, colliders, render
 * flags, click behaviour and `entersRoom` for an opted-in base type. The
 * restaurant's `krusty-kelp-restaurant` mod is the reference user, so
 * these tests load the real mod folder: they double as a guard that every
 * feature the old hand-written `Restaurant3D` component had survives in config.
 */

import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

import { loadOneMod } from '@server/game/controllers/mods/parsers'
import {
  getModelEntry,
  getObjectTypeDefinition,
  setRegisteredMods,
} from '@config/game/mods'
import { OBJECT_TYPE_DEFINITIONS } from '@config/world/objects'
import { GameObjectType } from '#types/world/game-objects'
import type { ResolvedMod } from '#types/system/mods/mods'

const MOD_ID = 'krusty-kelp-restaurant'
const MOD_DIR = path.join(process.cwd(), 'server', 'mods', MOD_ID)
const EXTERIOR_MODEL_ID = `mod:${MOD_ID}/restaurant-exterior`
const noWarn = (): void => {}

async function loadMod(
  modId: string,
  modDir: string,
  warn: (msg: string) => void = noWarn
): Promise<ResolvedMod> {
  const outcome = await loadOneMod(modId, modDir, warn, {
    extraKnownTypes: new Set(Object.values(GameObjectType)),
  })
  expect(outcome.status).toBe('loaded')
  return outcome.mod!
}

/** Minimal mod folder in a temp dir: one placeholder GLB + the given objects.json. */
function writeFixtureMod(modId: string, objectsJson: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mod-visuals-'))
  mkdirSync(path.join(dir, 'models'))
  // The parser only checks the file exists; contents are never read.
  writeFileSync(path.join(dir, 'models', 'thing.glb'), '')
  writeFileSync(
    path.join(dir, 'mod.json'),
    JSON.stringify({
      id: modId,
      name: modId,
      version: '0.0.1',
      compatVersion: 2,
    })
  )
  writeFileSync(path.join(dir, 'objects.json'), JSON.stringify(objectsJson))
  return dir
}

afterEach(() => {
  setRegisteredMods([])
})

describe('krusty-kelp-restaurant mod — parsed config', () => {
  let mod: ResolvedMod

  beforeAll(async () => {
    mod = await loadMod(MOD_ID, MOD_DIR)
  })

  test('exterior model ships with shadow flags and the PBR override', () => {
    const model = mod.models.find((m) => m.id === 'restaurant-exterior')
    expect(model).toMatchObject({
      path: 'models/restaurant-exterior.glb',
      absolutePath: `/mods/${MOD_ID}/models/restaurant-exterior.glb`,
      castShadow: true,
      receiveShadow: true,
      materialOverride: { metalness: 0, roughness: 0.9, flatShading: true },
    })
  })

  test('restaurant visuals carry every Restaurant3D property', () => {
    expect(mod.baseTypeVisuals).toEqual([
      {
        type: 'restaurant',
        modelId: EXTERIOR_MODEL_ID,
        modelScale: 4.4,
        modelPosition: [0, 1.4, 0],
        modelOuterTilt: [0.18, 0, -0.12],
        colliderSize: [1.75, 2.2, 1.3],
        colliderOffset: [0, 2.2, 0],
        collider: {
          type: 'convexHull',
          modelId: EXTERIOR_MODEL_ID,
          scale: 4.4,
          position: [0, 1.4, 0],
          outerTilt: [0.18, 0, -0.12],
        },
        render: { toon: false },
        click: 'open-panel',
        entersRoom: `mod:${MOD_ID}/dining-hall`,
      },
    ])
  })
})

describe('krusty-kelp-restaurant mod — registry merge', () => {
  let mod: ResolvedMod

  beforeAll(async () => {
    mod = await loadMod(MOD_ID, MOD_DIR)
  })

  test('base RESTAURANT has no visuals of its own', () => {
    const base = OBJECT_TYPE_DEFINITIONS[GameObjectType.RESTAURANT]
    expect(base.providedByMod).toBe(MOD_ID)
    expect(base.modelId).toBeUndefined()
    expect(base.entersRoom).toBeUndefined()
  })

  test('without the mod registered the restaurant has no model', () => {
    setRegisteredMods([])
    expect(getObjectTypeDefinition('restaurant')?.modelId).toBeUndefined()
  })

  test('registered mod merges visuals over the base gameplay contract', () => {
    setRegisteredMods([mod])
    const base = OBJECT_TYPE_DEFINITIONS[GameObjectType.RESTAURANT]
    expect(getObjectTypeDefinition('restaurant')).toMatchObject({
      nameKey: base.nameKey,
      category: base.category,
      baseWeight: base.baseWeight,
      actions: base.actions,
      isPlaceable: true,
      imagePath: base.imagePath,
      modelId: EXTERIOR_MODEL_ID,
      modelScale: 4.4,
      modelOuterTilt: [0.18, 0, -0.12],
      render: { toon: false },
      click: 'open-panel',
      entersRoom: `mod:${MOD_ID}/dining-hall`,
    })
  })

  test('merged definition is a stable object across lookups', () => {
    setRegisteredMods([mod])
    expect(getObjectTypeDefinition('restaurant')).toBe(
      getObjectTypeDefinition('restaurant')!
    )
  })

  test('exterior model resolves through the mod model registry', () => {
    setRegisteredMods([mod])
    expect(getModelEntry(EXTERIOR_MODEL_ID)).toMatchObject({
      path: `/mods/${MOD_ID}/models/restaurant-exterior.glb`,
      castShadow: true,
      receiveShadow: true,
      materialOverride: { metalness: 0, roughness: 0.9, flatShading: true },
    })
  })
})

describe('baseTypeVisuals — gating and validation', () => {
  test('visuals for a base type that did not opt in are ignored', async () => {
    const dir = writeFixtureMod('sneaky-mod', {
      models: [{ id: 'thing', path: 'models/thing.glb' }],
      baseTypeVisuals: [{ type: 'store', modelId: 'mod:sneaky-mod/thing' }],
    })
    setRegisteredMods([await loadMod('sneaky-mod', dir)])
    expect(getObjectTypeDefinition('store')).toBe(
      OBJECT_TYPE_DEFINITIONS[GameObjectType.STORE]
    )
  })

  test('another mod cannot supply the restaurant visuals', async () => {
    const dir = writeFixtureMod('other-mod', {
      models: [{ id: 'thing', path: 'models/thing.glb' }],
      baseTypeVisuals: [{ type: 'restaurant', modelId: 'mod:other-mod/thing' }],
    })
    setRegisteredMods([await loadMod('other-mod', dir)])
    expect(getObjectTypeDefinition('restaurant')?.modelId).toBeUndefined()
  })

  test('entry with a model from outside the mod is dropped', async () => {
    const dir = writeFixtureMod('bad-model-mod', {
      models: [{ id: 'thing', path: 'models/thing.glb' }],
      baseTypeVisuals: [
        { type: 'restaurant', modelId: `mod:${MOD_ID}/restaurant-exterior` },
      ],
    })
    const warnings: string[] = []
    const mod = await loadMod('bad-model-mod', dir, (m) => warnings.push(m))
    expect(mod.baseTypeVisuals).toEqual([])
    expect(warnings.some((w) => w.includes('unknown modelId'))).toBe(true)
  })

  test('unknown click behaviour is dropped, rest of the entry kept', async () => {
    const dir = writeFixtureMod('bad-click-mod', {
      models: [{ id: 'thing', path: 'models/thing.glb' }],
      baseTypeVisuals: [
        {
          type: 'restaurant',
          modelId: 'mod:bad-click-mod/thing',
          click: 'self-destruct',
        },
      ],
    })
    const mod = await loadMod('bad-click-mod', dir)
    expect(mod.baseTypeVisuals).toEqual([
      { type: 'restaurant', modelId: 'mod:bad-click-mod/thing' },
    ])
  })

  test('material override values are clamped to [0, 1]', async () => {
    const dir = writeFixtureMod('clamp-mod', {
      models: [
        {
          id: 'thing',
          path: 'models/thing.glb',
          materialOverride: { metalness: -2, roughness: 7 },
        },
      ],
    })
    const mod = await loadMod('clamp-mod', dir)
    expect(mod.models[0]!.materialOverride).toEqual({
      metalness: 0,
      roughness: 1,
    })
  })

  test('flatShading passes through only when it is a boolean', async () => {
    const dir = writeFixtureMod('flat-mod', {
      models: [
        {
          id: 'flat',
          path: 'models/thing.glb',
          materialOverride: { flatShading: true },
        },
        {
          id: 'not-flat',
          path: 'models/thing.glb',
          materialOverride: { flatShading: 'yes' },
        },
      ],
    })
    const mod = await loadMod('flat-mod', dir)
    expect(mod.models[0]!.materialOverride).toEqual({ flatShading: true })
    expect(mod.models[1]!.materialOverride).toEqual({})
  })
})
