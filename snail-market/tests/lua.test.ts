/**
 * Selma's Snail Market: the shipped snail-market mod's main Lua script
 * in a real wasmoon VM against a minimal room. One game day a week the
 * script puts up a stall with Selma beside it (spawned objects), sells a
 * limited lineup to players (panel buttons) and AI crabs (a `perCrab` crab
 * action), and packs up at the next day change. Everything it does reaches
 * the game through generic hooks, so the checks read those: spawned
 * objects, the published panel, each player's overlay, crab readiness,
 * treasury deposits, the shell's decorations and the script's own savefile.
 *
 * The weekly lineup is random; tests that need a known one seed it in the
 * savefile for the current week, which the script keeps.
 */

import {
  afterAll,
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
import {
  installModCrabActions,
  isCrabActionReady,
} from '@server/game/controllers/mods/crab-actions'
import { setRegisteredMods } from '@config/game/mods'
import { getDecoration } from '@config/housing/shell-decorations'
import type { Room } from '@server/game/state/Room'
import type { GameObject } from '#types/system/network/game-object'
import { LuaEvent } from '#types/system/mods/mod-scripting'
import { GameObjectType } from '#types/world/game-objects'
import type { ResolvedMod } from '#types/system/mods/mods'
import type { CrabId, StoreItemId } from '#types/ids'
import type {
  ModCatalogue,
  ModCatalogueOverlay,
} from '#types/system/mods/mod-catalogue'

const MOD_ID = 'snail-market'
const ROOM_ID = 'default-room'
const CRAB_ID = 'crab-1'
const PLAYER_ID = 'player-1'
const SHOP_ID = `mod:${MOD_ID}/shop-at-snail-market`
/** Day 6 of week 0 — a market day (`day % 7 == 6`). */
const MARKET_DAY = 6

/** Just the Crab surface the host API touches. */
class FakeCrab {
  hunger = 20
  happiness = 50
  savings = 200
  lastAteTime = 0
  isEmployed = false
  currentShellId: string | null = 'shell-1'
  currentEmoji = ''
  interactionFreezeUntil = 0
  position = { x: 0, y: 0, z: 0 }
  messages: string[] = []
  constructor(
    readonly id: string = CRAB_ID,
    readonly characterId: string = 'tester'
  ) {}
  getHungerRatePerSecond(): number {
    return 0.5
  }
  addKelp(amount: number): void {
    this.savings += amount
  }
  removeKelp(amount: number): void {
    this.savings = Math.max(0, this.savings - amount)
  }
  addMessage(content: string): void {
    this.messages.unshift(content)
  }
}

interface FakeShell {
  id: string
  ownerId?: string
  customization?: { decorations: string[]; color?: string; name?: string }
}

let mod: ResolvedMod
let crab: FakeCrab
let crabs: Map<string, FakeCrab>
let shells: Map<string, FakeShell>
let mods: ModStates
let objects: GameObject[]
let runtime: LuaRuntime
let room: Room
let deposits: Array<{ amount: number; source: string }>
let salesRate = 0
/** Runs inside the fake charge, after the script's checks, before delivery. */
let beforeCharge: (() => void) | undefined
let toasts: Array<{ playerId?: string; messageKey: string }>
let overlays: Array<{ playerId: string; event: string; data: unknown }>
let state: {
  gameDay: number
  gameTime: number
  timeAccumulator: number
  timeFrozen: boolean
}

beforeAll(async () => {
  const outcome = await loadOneMod(
    MOD_ID,
    path.join(process.cwd(), 'server', 'mods', MOD_ID),
    () => {},
    { extraKnownTypes: new Set<string>(Object.values(GameObjectType)) }
  )
  mod = outcome.mod!
  setRegisteredMods([mod])
  installModCrabActions([mod])
})

afterAll(() => {
  setRegisteredMods([])
  installModCrabActions([])
})

/** A minimal room on `gameDay`: flat walkable terrain, one crab, its shell. */
function makeRoom(gameDay: number): Room {
  state = { gameDay, gameTime: 600, timeAccumulator: 0, timeFrozen: false }
  const gameState = {
    get gameDay() {
      return state.gameDay
    },
    set gameDay(day: number) {
      state.gameDay = day
    },
    get gameTime() {
      return state.gameTime
    },
    set gameTime(minutes: number) {
      state.gameTime = minutes
    },
    get timeAccumulator() {
      return state.timeAccumulator
    },
    set timeAccumulator(ms: number) {
      state.timeAccumulator = ms
    },
    get timeFrozen() {
      return state.timeFrozen
    },
    set timeFrozen(frozen: boolean) {
      state.timeFrozen = frozen
    },
    roomConfig: {
      minutesPerDay: 1440,
      minutesPerTick: 1,
      timeTickInterval: 1000,
      featureFlags: {},
    },
    terrainMetadata: { terrainSize: 100, width: 50, height: 50 },
    crabs,
    mods,
    economy: {
      shells,
      communityTreasureController: {
        depositFromSystem: (amount: number, source: string) =>
          deposits.push({ amount, source }),
        getTaxRates: () => ({ sales: salesRate, income: 0, property: 0 }),
        chargeSale: (buyer: FakeCrab, price: number): boolean => {
          beforeCharge?.()
          // Same rounding as the host's taxOn.
          const tax = Math.round(price * salesRate) / 100
          if (buyer.savings < price + tax) return false
          buyer.removeKelp(price + tax)
          if (tax > 0) deposits.push({ amount: tax, source: 'sales_tax' })
          return true
        },
      },
    },
    world: {
      get gameObjects() {
        return objects
      },
      getGameObjectById: (id: string) => objects.find((o) => o.id === id),
    },
    isObjectTypeLocked: () => false,
    getPossessedCrab: (playerId: string) =>
      playerId === PLAYER_ID ? crabs.get(CRAB_ID) : undefined,
    getPathfindingTerrain: () => ({
      width: 50,
      height: 50,
      terrainSize: 100,
      flatSquares: new Array<boolean>(2500).fill(true),
    }),
    addRuntimeObject: (obj: GameObject) => objects.push(obj),
    removeRuntimeObject: (id: string) => {
      objects = objects.filter((o) => o.id !== id)
    },
    queueEventLog: (messageKey: string) => toasts.push({ messageKey }),
  }
  return {
    id: ROOM_ID,
    gameState,
    broadcast: () => {},
    notifyPlayer: (playerId: string, event: string, data: unknown) => {
      const messageKey = (data as { messageKey?: string }).messageKey
      if (messageKey) toasts.push({ playerId, messageKey })
      else overlays.push({ playerId, event, data })
    },
    markModStorageDirty: () => {},
    saveGameController: {
      markAtomicDirty: () => {},
      saveAtomically: () => Promise.resolve(),
    },
  } as unknown as Room
}

beforeEach(async () => {
  crab = new FakeCrab()
  crabs = new Map([[CRAB_ID, crab]])
  shells = new Map([
    [
      'shell-1',
      {
        id: 'shell-1',
        ownerId: CRAB_ID,
        customization: { decorations: [], color: '#123456', name: 'Home' },
      },
    ],
  ])
  mods = new ModStates()
  objects = []
  deposits = []
  salesRate = 0
  beforeCharge = undefined
  toasts = []
  overlays = []
  room = makeRoom(MARKET_DAY)
  runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
  await runtime.loadScripts(mod.scripts)
})

afterEach(() => runtime.dispose())

const ctx = { modId: MOD_ID, roomId: ROOM_ID }

/** Seed this week's market (week 0) with a known lineup. */
function seedLineup(lineup: Array<{ id: string; stock: number }>): void {
  runtime.storage.set(MOD_ID, ROOM_ID, 'market', { week: 0, lineup, sales: {} })
}

function modLoad(): Promise<number> {
  return runtime.dispatch(ctx, LuaEvent.MOD_LOAD)
}

function dayChange(day: number): Promise<number> {
  state.gameDay = day
  return runtime.dispatch(ctx, LuaEvent.DAY_CHANGE, day)
}

function panel(): ModCatalogue {
  return mods.get(MOD_ID)!.catalogues.get('market_stall')!
}

function remaining(itemId: string): number | undefined {
  return panel().items.find((i) => i.id === itemId)?.remaining
}

function buy(itemId: string, crabId: string | null = CRAB_ID): number {
  return runtime.dispatchSync(
    ctx,
    LuaEvent.CATALOGUE_ACTION,
    PLAYER_ID,
    'market_stall',
    itemId,
    'buy',
    crabId ? { crabId } : {}
  )
}

function lastOverlay(): ModCatalogueOverlay {
  return overlays[overlays.length - 1]!.data as ModCatalogueOverlay
}

function objectIdOf(type: string): string {
  return objects.find((o): boolean => (o.type as string) === type)!.id
}

function shopReady(crabId: string = CRAB_ID): boolean {
  return isCrabActionReady(
    room.gameState as never,
    SHOP_ID as never,
    crabId as CrabId
  )
}

describe('snail market — the weekly schedule', () => {
  test('on market day the stall and Selma are up after load', async () => {
    await modLoad()
    expect(objects.map((o): string => o.type).sort()).toEqual([
      'market_stall',
      'snail_vendor',
    ])
  })

  test('Selma stands beside the stall, not on it', async () => {
    await modLoad()
    const stall = objects.find((o) => o.id.includes('market_stall'))!.position
    const selma = objects.find((o) => o.id.includes('snail_vendor'))!.position
    expect(
      Math.hypot(stall.x - selma.x, stall.z - selma.z)
    ).toBeGreaterThanOrEqual(2.2)
  })

  describe('with something already standing in the centre', () => {
    beforeEach(() => {
      objects.push({
        id: 'townhall-1' as never,
        type: 'townhall' as never,
        position: { x: 0, y: 0.5, z: 0 },
        interactionRadius: 5,
      })
    })

    function placed(type: string) {
      return objects.find((o) => o.id.includes(type))!.position
    }

    test('the stall keeps clear of it, with room for Selma', async () => {
      await modLoad()
      const stall = placed('market_stall')
      // Its own reach (interaction circle 2.5) + room for Selma (4) + the town hall's 5.
      expect(Math.hypot(stall.x, stall.z)).toBeGreaterThanOrEqual(2.5 + 4 + 5)
    })

    test('Selma keeps clear of it too', async () => {
      await modLoad()
      const selma = placed('snail_vendor')
      expect(Math.hypot(selma.x, selma.z)).toBeGreaterThanOrEqual(1.5 + 5)
    })
  })

  test('on any other day nothing is up', async () => {
    room = makeRoom(3)
    runtime.dispose()
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    await modLoad()
    expect(objects).toEqual([])
  })

  test('the day change into market day sets up and announces it', async () => {
    room = makeRoom(5)
    runtime.dispose()
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    await modLoad()
    await dayChange(13)
    expect(objects).toHaveLength(2)
    expect(toasts).toContainEqual({
      messageKey: 'event-log:mod.snail-market/market.arrived',
    })
  })

  test('the next day change packs it up', async () => {
    await modLoad()
    await dayChange(7)
    expect(objects).toEqual([])
    expect(toasts).toContainEqual({
      messageKey: 'event-log:mod.snail-market/market.packedUp',
    })
  })

  test('a random week has five goods, at least one of each kind', async () => {
    await modLoad()
    expect(panel().items).toHaveLength(5)
    expect(new Set(panel().items.map((i) => i.tab))).toEqual(
      new Set(['treat', 'keepsake', 'finery'])
    )
  })

  test('a restart on market day brings back the same goods and stock', async () => {
    seedLineup([
      { id: 'kelpTruffle', stock: 3 },
      { id: 'messageBottle', stock: 2 },
      { id: 'coralCrown', stock: 1 },
    ])
    await modLoad()
    buy('kelpTruffle')
    const saved = runtime.storage.get(MOD_ID, ROOM_ID, 'market')
    runtime.dispose()
    objects = []
    mods = new ModStates()
    room = makeRoom(MARKET_DAY)
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    runtime.storage.set(MOD_ID, ROOM_ID, 'market', saved)
    await modLoad()
    expect(panel().items.map((i) => [i.id, i.remaining])).toEqual([
      ['kelpTruffle', 2],
      ['messageBottle', 2],
      ['coralCrown', 1],
    ])
    expect(objects).toHaveLength(2)
  })

  test('a market saved on an earlier week is dropped on load', async () => {
    room = makeRoom(10)
    runtime.dispose()
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    runtime.storage.set(MOD_ID, ROOM_ID, 'market', {
      week: 0,
      lineup: [{ id: 'kelpTruffle', stock: 3 }],
      sales: {},
    })
    await modLoad()
    expect(runtime.storage.get(MOD_ID, ROOM_ID, 'market')).toBeNull()
  })

  test('Selma narrates the panel with her own 3D portrait', async () => {
    await modLoad()
    expect(panel().narrator).toMatchObject({
      nameKey: 'game:mod.snail-market/market.selma.name',
      modelId: 'mod:snail-market/sea-snail',
    })
  })
})

describe('snail market — players buying', () => {
  beforeEach(async () => {
    seedLineup([
      { id: 'kelpTruffle', stock: 3 },
      { id: 'tidepoolSorbet', stock: 1 },
      { id: 'messageBottle', stock: 2 },
      { id: 'coralCrown', stock: 2 },
    ])
    await modLoad()
  })

  test('a treat is charged and eaten on the spot', () => {
    crab.hunger = 80
    buy('kelpTruffle')
    expect([crab.savings, crab.hunger, crab.happiness]).toEqual([170, 0, 65])
  })

  test('a sale takes one off the stall', () => {
    buy('kelpTruffle')
    expect(remaining('kelpTruffle')).toBe(2)
  })

  test('a sale charges the price plus the island sales tax, tax to the treasury', () => {
    salesRate = 10
    buy('kelpTruffle')
    expect(crab.savings).toBe(200 - 30 - 3)
    expect(deposits).toEqual([{ amount: 3, source: 'sales_tax' }])
  })

  test('a sale the crab cannot cover with tax is refused, with nothing taken', () => {
    salesRate = 10
    crab.savings = 31
    buy('kelpTruffle')
    expect(crab.savings).toBe(31)
    expect(remaining('kelpTruffle')).toBe(3)
    expect(deposits).toEqual([])
  })

  test('a keepsake joins the crab’s collection and shows as owned', () => {
    buy('messageBottle')
    expect(lastOverlay().items.messageBottle).toMatchObject({
      ownedCount: 1,
      badgeKey: 'game:mod.snail-market/market.yours',
    })
  })

  test('a keepsake can’t be bought twice', () => {
    buy('messageBottle')
    buy('messageBottle')
    expect(remaining('messageBottle')).toBe(1)
  })

  test('finery goes on the shell the crab owns, keeping its look', () => {
    buy('coralCrown')
    expect(shells.get('shell-1')!.customization).toMatchObject({
      decorations: ['mod:snail-market/coral-crown'],
      color: '#123456',
      name: 'Home',
    })
  })

  test('finery is refused — and not charged — for a tenant', () => {
    shells.get('shell-1')!.ownerId = 'landlord'
    buy('coralCrown')
    expect([crab.savings, remaining('coralCrown')]).toEqual([200, 2])
  })

  test('finery already on the worn shell is refused before any charge', () => {
    shells.get('shell-1')!.customization = {
      decorations: ['mod:snail-market/coral-crown'],
    }
    buy('coralCrown')
    expect([crab.savings, remaining('coralCrown'), deposits]).toEqual([
      200,
      2,
      [],
    ])
    expect(toasts).toContainEqual({
      playerId: PLAYER_ID,
      messageKey: 'event-log:mod.snail-market/market.refusals.alreadyWorn',
    })
  })

  test('a failed delivery refunds exactly the charge, price plus tax', () => {
    salesRate = 10
    // The shell gets the decoration between the checks and the delivery.
    beforeCharge = () => {
      shells.get('shell-1')!.customization = {
        decorations: ['mod:snail-market/coral-crown'],
      }
    }
    buy('coralCrown')
    // Charged 75 + 7.5 tax, refunded 82.5: net zero for the crab.
    expect(crab.savings).toBe(200)
    expect(remaining('coralCrown')).toBe(2)
  })

  test('a refused purchase tells the player why', () => {
    shells.get('shell-1')!.ownerId = 'landlord'
    buy('coralCrown')
    expect(toasts).toContainEqual({
      playerId: PLAYER_ID,
      messageKey: 'event-log:mod.snail-market/market.refusals.noShell',
    })
  })

  test('a crab buys at most two goods per market', () => {
    buy('kelpTruffle')
    buy('messageBottle')
    buy('kelpTruffle')
    expect(crab.savings).toBe(200 - 30 - 35)
  })

  test('the overlay blocks everything once the limit is reached', () => {
    buy('kelpTruffle')
    buy('messageBottle')
    expect(lastOverlay().items.coralCrown!.blockedKey).toBe(
      'game:mod.snail-market/market.refusals.limit'
    )
  })

  test('sold-out goods can’t be bought', () => {
    buy('tidepoolSorbet')
    crabs.set('crab-2', new FakeCrab('crab-2'))
    buy('tidepoolSorbet', 'crab-2')
    expect(crabs.get('crab-2')!.savings).toBe(200)
  })

  test('not enough kelp → no sale', () => {
    crab.savings = 10
    buy('kelpTruffle')
    expect([crab.savings, remaining('kelpTruffle')]).toEqual([10, 3])
  })

  test('a player not driving a crab is told to become one', () => {
    buy('kelpTruffle', null)
    expect(toasts).toContainEqual({
      playerId: PLAYER_ID,
      messageKey: 'event-log:mod.snail-market/market.refusals.notPossessed',
    })
  })

  test('clicking the stall sends that player their own view', () => {
    runtime.dispatchSync(
      ctx,
      LuaEvent.PLAYER_CLICK,
      PLAYER_ID,
      objectIdOf('market_stall')
    )
    expect(overlays[0]).toMatchObject({
      playerId: PLAYER_ID,
      event: 'mod:snail-market:catalogue:overlay',
      data: {
        objectType: 'market_stall',
        noteKey: 'game:mod.snail-market/market.note.left2',
      },
    })
  })

  test('purchases are saved with the market', () => {
    buy('kelpTruffle')
    expect(runtime.storage.get(MOD_ID, ROOM_ID, 'market')).toMatchObject({
      sales: { [CRAB_ID]: 1 },
    })
  })
})

describe('snail market — AI shoppers', () => {
  beforeEach(async () => {
    seedLineup([
      { id: 'kelpTruffle', stock: 1 },
      { id: 'messageBottle', stock: 2 },
    ])
    await modLoad()
  })

  function plan(crabId: string = CRAB_ID): unknown {
    return runtime.callSync(
      ctx,
      LuaEvent.CRAB_ACTION_PLAN,
      crabId,
      SHOP_ID,
      objectIdOf('market_stall')
    )
  }

  function arrive(itemId: string, crabId: string = CRAB_ID): void {
    runtime.dispatchSync(
      ctx,
      LuaEvent.CRAB_ACTION,
      crabId,
      SHOP_ID,
      objectIdOf('market_stall'),
      { itemId }
    )
  }

  test('crabs that can afford something are ready to shop when it opens', () => {
    expect(shopReady()).toBe(true)
  })

  test('a broke crab is not', async () => {
    crab.savings = 5
    runtime.dispose()
    objects = []
    mods = new ModStates()
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    seedLineup([{ id: 'kelpTruffle', stock: 1 }])
    await modLoad()
    expect(shopReady()).toBe(false)
  })

  test('a hungry crab plans to buy a treat', () => {
    crab.hunger = 90
    expect(plan()).toEqual({ details: { itemId: 'kelpTruffle' } })
  })

  test('arriving buys the planned good', () => {
    arrive('messageBottle')
    expect(remaining('messageBottle')).toBe(1)
  })

  test('a crab that finds it sold out says so', () => {
    buy('kelpTruffle')
    crabs.set('crab-2', new FakeCrab('crab-2'))
    arrive('kelpTruffle', 'crab-2')
    expect(crabs.get('crab-2')!.messages[0]).toBe(
      "Oh no, sold out! Next week I'll be faster."
    )
  })

  test('after a purchase the crab waits an hour before shopping again', () => {
    arrive('messageBottle')
    expect(shopReady()).toBe(false)
  })

  test('nobody is ready once the market packs up', async () => {
    await dayChange(7)
    expect(shopReady()).toBe(false)
  })
})

describe('snail market — keepsakes', () => {
  test('each keepsake adds happiness every day', async () => {
    seedLineup([
      { id: 'messageBottle', stock: 2 },
      { id: 'snailShellCharm', stock: 2 },
    ])
    await modLoad()
    buy('messageBottle')
    buy('snailShellCharm')
    crab.happiness = 50
    await dayChange(7)
    expect(crab.happiness).toBe(54)
  })
})

describe('snail market — admin button', () => {
  function press(admin: boolean): number {
    return runtime.dispatchSync(
      admin
        ? { ...ctx, playerId: PLAYER_ID, admin: true }
        : { ...ctx, playerId: PLAYER_ID },
      LuaEvent.ADMIN_ACTION,
      PLAYER_ID,
      'jumpToNextMarket'
    )
  }

  test('offers a jump to the next market day', async () => {
    room = makeRoom(8)
    runtime.dispose()
    runtime = await LuaRuntime.create(MOD_ID, ROOM_ID, room)
    await runtime.loadScripts(mod.scripts)
    await modLoad()
    expect(mods.get(MOD_ID)!.adminActions).toEqual([
      {
        id: 'jumpToNextMarket',
        labelKey: 'game:mod.snail-market/market.admin.jump',
        params: { day: 13 },
      },
    ])
  })

  test('on market day the button points at next week', async () => {
    await modLoad()
    expect(mods.get(MOD_ID)!.adminActions[0]!.params).toEqual({ day: 13 })
  })

  test('the button follows the day change', async () => {
    await modLoad()
    await dayChange(13)
    expect(mods.get(MOD_ID)!.adminActions[0]!.params).toEqual({ day: 20 })
  })

  test("an admin's press puts the clock on the eve of the market", async () => {
    await modLoad()
    press(true)
    expect([state.gameDay, state.gameTime]).toEqual([12, 1439])
  })

  test('outside an admin press the clock is left alone', async () => {
    await modLoad()
    press(false)
    expect([state.gameDay, state.gameTime]).toEqual([MARKET_DAY, 600])
  })
})

describe('snail market — content', () => {
  test('every finery good names a decoration the mod declares', () => {
    const ids = [
      'moonpearl-glaze',
      'coral-crown',
      'aurora-varnish',
      'snail-silk-ribbon',
    ]
    expect(
      ids.map(
        (id) => getDecoration(`mod:${MOD_ID}/${id}` as StoreItemId)?.exclusive
      )
    ).toEqual([true, true, true, true])
  })

  test('both languages name every good', () => {
    const goods = [
      'kelpTruffle',
      'pearlTonic',
      'tidepoolSorbet',
      'glowJellyCandy',
      'snailShellCharm',
      'messageBottle',
      'tinyLighthouse',
      'starfishPostcard',
      'moonpearlGlaze',
      'coralCrown',
      'auroraVarnish',
      'snailSilkRibbon',
    ]
    const missing = ['en', 'nl'].flatMap((lang) => {
      const game = mod.locales[lang]!.game as {
        mod: Record<string, { goods: Record<string, { name?: string }> }>
      }
      const named = game.mod['snail-market/market']!.goods
      return goods.filter((id) => !named[id]?.name).map((id) => `${lang}:${id}`)
    })
    expect(missing).toEqual([])
  })
})
