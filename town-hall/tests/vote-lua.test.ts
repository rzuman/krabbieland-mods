/**
 * The town-hall mod's Lua owns the policy vote's timer and tally. Runs the
 * shipped town-hall script in a real wasmoon VM against a stand-in policy
 * controller, and checks it closes the vote only once its window has ended,
 * passes a policy on a clear majority with enough votes, and schedules the
 * next vote half a day out. Applying the outcome stays on the server.
 */

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import path from 'path'
import { LuaRuntime } from '@server/game/controllers/mods/scripting/runtime'
import { ModStates } from '@server/game/controllers/mods/mod-state'
import { loadOneMod } from '@server/game/controllers/mods/parsers'
import type { Room } from '@server/game/state/Room'
import { LuaEvent } from '#types/system/mods/mod-scripting'
import { GameObjectType } from '#types/world/game-objects'
import type { ResolvedMod } from '#types/system/mods/mods'

const MOD_ID = 'town-hall'
const ROOM_ID = 'default-room'
const ENDS_AT = 500

interface Tally {
  policyId: string
  votesFor: number
  votesAgainst: number
  totalVotes: number
  endsAt: number
}

let mod: ResolvedMod
let tally: Tally | null
let resolveCalls: Array<{ passed: boolean; nextVoteInDays: number }>
let runtime: LuaRuntime

beforeAll(async () => {
  const outcome = await loadOneMod(
    MOD_ID,
    path.join(process.cwd(), 'server', 'mods', MOD_ID),
    () => {},
    { extraKnownTypes: new Set<string>(Object.values(GameObjectType)) }
  )
  if (!outcome.mod)
    throw new Error(`town-hall mod failed to load: ${outcome.status}`)
  mod = outcome.mod
})

beforeEach(async () => {
  tally = null
  resolveCalls = []
  const controller = {
    openVoteTally: () => tally,
    resolveOpenVote: (passed: boolean, nextVoteInDays: number) => {
      resolveCalls.push({ passed, nextVoteInDays })
      return true
    },
  }
  const room = {
    id: ROOM_ID,
    gameState: {
      gameTime: 0,
      roomConfig: { featureFlags: {} },
      community: { policyVotingController: controller },
      mods: new ModStates(),
    },
    broadcast: () => {},
    notifyPlayer: () => {},
    markModStorageDirty: () => {},
  } as unknown as Room
  runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
  await runtime.loadScripts(mod.scripts)
})

afterEach(() => runtime.dispose())

/** Fire the clock tick the server sends after each game-time update. */
async function tick(gameTime: number): Promise<void> {
  await runtime.dispatch(
    { modId: MOD_ID, roomId: ROOM_ID },
    LuaEvent.GAME_TICK,
    gameTime
  )
}

function openVote(
  votesFor: number,
  votesAgainst: number,
  totalVotes: number
): void {
  tally = {
    policyId: 'policy-1',
    votesFor,
    votesAgainst,
    totalVotes,
    endsAt: ENDS_AT,
  }
}

describe('town-hall vote timer', () => {
  test('does nothing while no vote is open', async () => {
    tally = null
    await tick(ENDS_AT + 10)
    expect(resolveCalls).toEqual([])
  })

  test('leaves the vote open until its window has ended', async () => {
    openVote(3, 0, 3)
    await tick(ENDS_AT - 1)
    expect(resolveCalls).toEqual([])
  })

  test('closes the vote on the tick its window ends', async () => {
    openVote(3, 0, 3)
    await tick(ENDS_AT)
    expect(resolveCalls).toEqual([{ passed: true, nextVoteInDays: 0.5 }])
  })
})

describe('town-hall vote tally', () => {
  test('passes on a clear majority', async () => {
    openVote(4, 2, 6)
    await tick(ENDS_AT)
    expect(resolveCalls[0]?.passed).toBe(true)
  })

  test('rejects a tie', async () => {
    openVote(2, 2, 4)
    await tick(ENDS_AT)
    expect(resolveCalls[0]?.passed).toBe(false)
  })

  test('rejects a majority against', async () => {
    openVote(1, 3, 4)
    await tick(ENDS_AT)
    expect(resolveCalls[0]?.passed).toBe(false)
  })

  test('rejects a vote with no decisive ballots', async () => {
    openVote(0, 0, 0)
    await tick(ENDS_AT)
    expect(resolveCalls[0]?.passed).toBe(false)
  })
})
