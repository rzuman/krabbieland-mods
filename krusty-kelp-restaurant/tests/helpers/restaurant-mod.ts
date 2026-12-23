/**
 * Register the shipped restaurant mod (`krusty-kelp-restaurant`) in the
 * runtime mod registry and install its crab actions, so `providedByMod`
 * visuals, hooks, script-registered actions, its scripts and its locale
 * bundles (crab speech via `resolveModText`) behave as they do in a running
 * server.
 *
 * Pair with `unregisterMods()` in `afterAll`: the registry is module state
 * shared by every test file in the process.
 */

import path from 'path'
import { loadOneMod } from '@server/game/controllers/mods/parsers'
import { setRegisteredMods } from '@config/game/mods'
import { installModCrabActions } from '@server/game/controllers/mods/crab-actions'
import { GameObjectType } from '#types/world/game-objects'
import type { ResolvedMod } from '#types/system/mods/mods'

export const RESTAURANT_MOD_ID = 'krusty-kelp-restaurant'

export async function registerRestaurantMod(): Promise<ResolvedMod> {
  const outcome = await loadOneMod(
    RESTAURANT_MOD_ID,
    path.join(process.cwd(), 'server', 'mods', RESTAURANT_MOD_ID),
    () => {},
    { extraKnownTypes: new Set<string>(Object.values(GameObjectType)) }
  )
  if (!outcome.mod) {
    throw new Error(`restaurant mod failed to load: ${outcome.status}`)
  }
  setRegisteredMods([outcome.mod])
  installModCrabActions([outcome.mod])
  return outcome.mod
}

export function unregisterMods(): void {
  setRegisteredMods([])
  installModCrabActions([])
}
