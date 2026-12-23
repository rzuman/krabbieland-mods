/**
 * The restaurant mod's Lua owns the whole restaurant. Runs the shipped
 * the restaurant mod's main Lua script in a real wasmoon VM against a minimal room and checks
 * it matches what the game used to hard-code: the price is charged (never
 * below 0 kelp), hunger resets, happiness rises by the item's boost, one
 * portion leaves the shelf, the crab says the "yum" line, a restock shift
 * adds one of every enabled item — plus the menu panel, players' orders and
 * the owner's edits, who gets hired, when staff are due to restock, the
 * daily payroll and restock, and its own savefile. The game only sees the
 * generic hooks the script uses (the catalogue panel, crab actions and
 * their readiness), so stock checks read the published panel and staff
 * checks the script's own savefile.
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
import { LuaRuntime } from '@server/game/controllers/mods/scripting/runtime'
import { ModStates } from '@server/game/controllers/mods/mod-state'
import { worldClockMinutes } from '@server/game/controllers/mods/world-clock'
import type { Room } from '@server/game/state/Room'
import { LuaEvent } from '#types/system/mods/mod-scripting'
import { Need } from '#types/crabs/decision'
import { actionRegistry } from '@server/game/state/action-registry'
import {
  isCrabActionReady,
  modCrabActionMetric,
  unregisterLuaCrabActions,
} from '@server/game/controllers/mods/crab-actions'
import type { ResolvedMod } from '#types/system/mods/mods'
import type { CrabId } from '#types/ids'
import type {
  ModCatalogue,
  ModCatalogueItem,
} from '#types/system/mods/mod-catalogue'
import { FeatureId } from '#types/system/platform/features'
import {
  RESTAURANT_MOD_ID,
  registerRestaurantMod,
  unregisterMods,
} from './helpers/restaurant-mod'

const CRAB_ID = 'crab-1'
const EAT_ID = `mod:${RESTAURANT_MOD_ID}/eat-at-restaurant`
const RESTOCK_ID = `mod:${RESTAURANT_MOD_ID}/restock-restaurant` as const
const PLAYER_ID = 'player-1'
const ROOM_ID = 'default-room'
const GAME_TIME = 4242

/**
 * Room clock chosen so the daily-demand arithmetic is exact:
 * 1400 game minutes / 1 per tick × 1 s per tick = 1400 real s per game day;
 * a crab gaining 0.5 hunger/s gains 700 a day = 10 meals (one meal resets
 * the 70 hunger at which crabs go eat).
 */
const ROOM_CONFIG = {
  minutesPerDay: 1400,
  minutesPerTick: 1,
  timeTickInterval: 1000,
}

/** Just the Crab surface the host API touches. */
class FakeCrab {
  hunger = 90
  happiness = 50
  savings = 100
  lastAteTime = 0
  isEmployed = false
  currentShellId: string | null = 'shell-1'
  position = { x: 0, y: 0, z: 0 }
  hungerRate = 0.5
  messages: string[] = []
  constructor(
    readonly id: string = CRAB_ID,
    readonly characterId: string = 'tester'
  ) {}
  getHungerRatePerSecond(): number {
    return this.hungerRate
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

let mod: ResolvedMod
let crab: FakeCrab
let mods: ModStates
let runtime: LuaRuntime
let crabs: Map<string, FakeCrab>
let locked: boolean
let deposits: Array<{ amount: number; source: string }>
let gameState: Room['gameState']
let featureFlags: Partial<Record<FeatureId, boolean>>
let errors: Array<{ playerId: string; messageKey: string }>
let sounds: unknown[]

beforeAll(async () => {
  mod = await registerRestaurantMod()
})

/** The mod's `game` locale bundle for `lang`. */
function locales(lang: string): { mod?: Record<string, unknown> } {
  return mod.locales[lang]!.game as { mod?: Record<string, unknown> }
}
afterAll(unregisterMods)

beforeEach(async () => {
  crab = new FakeCrab()
  crabs = new Map([[CRAB_ID, crab]])
  mods = new ModStates()
  locked = false
  deposits = []
  featureFlags = {}
  errors = []
  sounds = []
  const room = {
    id: ROOM_ID,
    gameState: {
      gameTime: GAME_TIME,
      gameDay: 3,
      roomConfig: { ...ROOM_CONFIG, featureFlags },
      crabs,
      mods,
      community: { quests: new Map() },
      economy: {
        shells: new Map(),
        communityTreasureController: {
          depositFromSystem: (amount: number, source: string) =>
            deposits.push({ amount, source }),
          // A 0 % income-tax island: wages arrive in full.
          levyTax: () => 0,
        },
      },
      isObjectTypeLocked: () => locked,
    },
    broadcast: (_event: string, data: unknown) => sounds.push(data),
    notifyPlayer: (playerId: string, _event: string, data: unknown) =>
      errors.push({
        playerId,
        messageKey: (data as { messageKey: string }).messageKey,
      }),
    markModStorageDirty: () => {},
  } as unknown as Room
  gameState = room.gameState
  runtime = await LuaRuntime.create(RESTAURANT_MOD_ID, ROOM_ID, room)
  await runtime.loadScripts(mod.scripts)
  // The script publishes its menu panel on load, as it does at room boot.
  await modLoad()
  stockAll(true, 3)
})

afterEach(() => runtime.dispose())

function modLoad(): Promise<number> {
  return runtime.dispatch(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.MOD_LOAD
  )
}

/** The menu panel the script published for the restaurant, in its namespace. */
function panel(): ModCatalogue {
  return mods.get(RESTAURANT_MOD_ID)!.catalogues.get('restaurant')!
}

function item(itemId: string): ModCatalogueItem | undefined {
  return panel().items.find((i) => i.id === itemId)
}

/** An item's stock, as the owner's controls in the panel show it. */
function stockOf(itemId: string) {
  return item(itemId)?.stock
}

/** The owner's menu-panel control — the way the game changes stock. */
function menuEdit(itemId: string, enabled: boolean, count: number): void {
  runtime.dispatchSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.CATALOGUE_ACTION,
    PLAYER_ID,
    'restaurant',
    itemId,
    'edit',
    { enabled, count }
  )
}

/** The plan the script makes when the crab commits to eating there. */
function plan(): unknown {
  return runtime.callSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.CRAB_ACTION_PLAN,
    CRAB_ID,
    EAT_ID,
    'restaurant-1'
  )
}

/** What a crab with this much kelp orders (the planned item id). */
function order(savings: number): unknown {
  crab.savings = savings
  const planned = plan() as { details?: { itemId?: string } } | undefined
  return planned?.details?.itemId
}

/**
 * A player pressing "buy" in the menu panel, driving `crabId` (none →
 * not driving a crab).
 */
function menuOrder(itemId: string, crabId: string | null = CRAB_ID) {
  return runtime.dispatchSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.CATALOGUE_ACTION,
    PLAYER_ID,
    'restaurant',
    itemId,
    'buy',
    crabId ? { crabId } : {}
  )
}

function stockAll(enabled: boolean, count: number): void {
  for (const i of panel().items) {
    menuEdit(i.id, enabled, count)
  }
}

interface SavedEmployee {
  hireTime: number
  totalEarnings: number
  lastRestockTime: number
}

/** The staff and books in the script's room-scoped savefile. */
function payroll(): {
  staff: Record<string, SavedEmployee>
  totalRevenue: number
  lastPayoutTime: number
} {
  const saved = runtime.storage.get(RESTAURANT_MOD_ID, ROOM_ID, 'payroll') as {
    staff?: Record<string, SavedEmployee>
    totalRevenue: number
    lastPayoutTime: number
  } | null
  return {
    totalRevenue: saved?.totalRevenue ?? 0,
    lastPayoutTime: saved?.lastPayoutTime ?? 0,
    staff: saved?.staff ?? {},
  }
}

function staffIds(): string[] {
  return Object.keys(payroll().staff)
}

/** Is `crabId` due for a restock shift now? */
function dueToRestock(crabId: string = CRAB_ID): boolean {
  return isCrabActionReady(gameState as never, RESTOCK_ID, crabId as CrabId)
}

/** Fire a crab event at the script, as the game queues it. */
function crabEvent(
  event: LuaEvent.CRAB_WORK_DONE | LuaEvent.CRAB_SPAWNED,
  crabId: string
): void {
  runtime.dispatchSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    event,
    crabId
  )
}

function dayChange(): void {
  runtime.dispatchSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.DAY_CHANGE,
    4
  )
}

/** Hire jobless crabs the way the game does: after a workpool shift. */
function hire(...ids: string[]): void {
  for (const id of ids) crabEvent(LuaEvent.CRAB_WORK_DONE, id)
}

/** Add crabs to the room; returns them. */
function addCrabs(count: number, characterId = 'tester'): FakeCrab[] {
  const added: FakeCrab[] = []
  for (let i = 0; i < count; i++) {
    const extra = new FakeCrab(`crab-extra-${crabs.size}`, characterId)
    crabs.set(extra.id, extra)
    added.push(extra)
  }
  return added
}

/** The first `count` menu items, in menu order. */
function menuIds(count: number): string[] {
  return panel()
    .items.slice(0, count)
    .map((i) => i.id)
}

/** Switch the menu to exactly these items, all empty. */
function enableOnly(ids: string[]): void {
  for (const i of panel().items) {
    menuEdit(i.id, ids.includes(i.id), 0)
  }
}

function counts(ids: string[]): number[] {
  return ids.map((id) => stockOf(id)!.count)
}

function allStock() {
  return panel().items.map((i) => i.stock!)
}

function crabAction(actionId: string, details: Record<string, string> = {}) {
  return runtime.dispatchSync(
    { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
    LuaEvent.CRAB_ACTION,
    CRAB_ID,
    actionId,
    'restaurant-1',
    details
  )
}

describe('restaurant mod Lua — the menu panel', () => {
  test('publishes 17 items in 4 tabs on load', () => {
    expect(panel().items).toHaveLength(17)
    expect(panel().tabs.map((c) => c.id)).toEqual([
      'food',
      'drinks',
      'desserts',
      'specials',
    ])
  })

  test('keeps the numbers the old hard-coded menu had', () => {
    expect(item('kelpBurger')).toMatchObject({
      price: 15,
      tab: 'food',
      badgeKey: 'game:mod.krusty-kelp-restaurant/menu.popular',
      soldOut: false,
      stats: [
        {
          labelKey: 'game:mod.krusty-kelp-restaurant/menu.happinessBoost',
          value: '+12',
          tone: 'boost',
        },
        {
          labelKey: 'game:mod.krusty-kelp-restaurant/menu.duration',
          value: '60 min',
          tone: 'info',
        },
      ],
    })
  })

  test('limited items show 3 left, as the old panel did', () => {
    expect(item('pearlPie')!.remaining).toBe(3)
  })

  test('items in plentiful supply show no count left', () => {
    expect(item('kelpBurger')!.remaining).toBeUndefined()
  })

  test("is the restaurant's: Mr. Krabs narrates it", () => {
    expect(panel()).toMatchObject({
      modId: RESTAURANT_MOD_ID,
      objectType: 'restaurant',
      icon: '🍔',
      color: '#FF6347',
      titleKey: 'game:mod.krusty-kelp-restaurant/menu.title',
      narrator: {
        characterId: 'mrKrabs',
        messageKey: 'narrators:mrKrabs.greeting',
        audioKey: 'mrKrabs',
      },
    })
  })

  test('every panel text key resolves in English and Dutch', () => {
    const menuText = (lang: string) =>
      (locales(lang).mod![`${RESTAURANT_MOD_ID}/menu`] ?? {}) as Record<
        string,
        unknown
      >
    for (const lang of ['en', 'nl']) {
      expect(
        ['title', 'subtitle', 'popular', 'happinessBoost', 'duration'].filter(
          (k) => typeof menuText(lang)[k] !== 'string'
        )
      ).toEqual([])
    }
  })

  test('every item has an English and a Dutch name and description', () => {
    const menuText = (lang: string) =>
      (
        locales(lang).mod![`${RESTAURANT_MOD_ID}/menu`] as {
          items: Record<string, { name?: string; description?: string }>
        }
      ).items
    const ids = panel().items.map((i) => i.id)
    for (const lang of ['en', 'nl']) {
      expect(
        ids.filter(
          (id) => !menuText(lang)[id]?.name || !menuText(lang)[id]?.description
        )
      ).toEqual([])
    }
  })
})

describe('restaurant mod Lua — its own savefile', () => {
  test('saved stock is shown in the panel on load', async () => {
    runtime.storage.set(RESTAURANT_MOD_ID, '', 'stock', {
      kelpBurger: { enabled: false, count: 11 },
    })
    await modLoad()
    expect(stockOf('kelpBurger')).toEqual({
      enabled: false,
      count: 11,
    })
  })

  test('every stock change is saved to the mod-wide storage', () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(
      (
        runtime.storage.get(RESTAURANT_MOD_ID, '', 'stock') as Record<
          string,
          unknown
        >
      ).kelpBurger
    ).toEqual({ enabled: true, count: 2 })
  })

  test('staff are saved to the room-scoped storage', () => {
    hire(CRAB_ID)
    expect(payroll().staff[CRAB_ID]!.totalEarnings).toBe(0)
  })

  test('saved staff are back on staff after a reboot', async () => {
    runtime.storage.set(RESTAURANT_MOD_ID, ROOM_ID, 'payroll', {
      staff: {
        [CRAB_ID]: { hireTime: 0, totalEarnings: 300, lastRestockTime: 0 },
      },
      totalRevenue: 300,
      lastPayoutTime: 0,
    })
    await modLoad()
    expect(crab.isEmployed).toBe(true)
  })

  test('saved staff are due for their next restock shift as saved', async () => {
    runtime.storage.set(RESTAURANT_MOD_ID, ROOM_ID, 'payroll', {
      staff: {
        [CRAB_ID]: { hireTime: 0, totalEarnings: 300, lastRestockTime: 0 },
      },
    })
    await modLoad()
    expect(dueToRestock()).toBe(true)
  })

  test('saved staff who left the island are dropped on load', async () => {
    runtime.storage.set(RESTAURANT_MOD_ID, ROOM_ID, 'payroll', {
      staff: { 'gone-crab': { hireTime: 0 } },
    })
    await modLoad()
    expect(staffIds()).toEqual([])
  })

  test('a room that does not run the restaurant never saves', () => {
    featureFlags[FeatureId.KrustyKelpRestaurant] = false
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(
      (
        runtime.storage.get(RESTAURANT_MOD_ID, '', 'stock') as Record<
          string,
          unknown
        >
      ).kelpBurger
    ).toEqual({ enabled: true, count: 3 })
  })
})

describe("restaurant mod Lua — the owner's menu edits", () => {
  test('an edit is shown in the panel', () => {
    menuEdit('kelpBurger', false, 7)
    expect(stockOf('kelpBurger')).toEqual({
      enabled: false,
      count: 7,
    })
  })

  test('an edited count is clamped to 0–999 whole portions', () => {
    menuEdit('kelpBurger', true, 5000.5)
    expect(stockOf('kelpBurger')!.count).toBe(999)
  })

  test('an item that is not on the menu is ignored', () => {
    menuEdit('notOnTheMenu', true, 5)
    expect(item('notOnTheMenu')).toBeUndefined()
  })
})

describe('restaurant mod Lua — ordering', () => {
  test('the order sets how long the crab eats at the counter', () => {
    stockAll(true, 0)
    menuEdit('kelpBurger', true, 1)
    expect(plan()).toEqual({
      duration: 4,
      details: { itemId: 'kelpBurger' },
    })
  })

  test('orders something that is on the menu', () => {
    expect(panel().items.map((i) => i.id)).toContain(order(1000) as string)
  })

  test('orders the only item left in stock', () => {
    stockAll(true, 0)
    menuEdit('seaweedSalad', true, 1)
    expect(order(1000)).toBe('seaweedSalad')
  })

  test('still orders when every item is out of stock', () => {
    // Anti-deadlock: no answer here would leave hunger unsatisfiable.
    stockAll(true, 0)
    expect(typeof order(1000)).toBe('string')
  })

  test('a broke crab gets the free item', () => {
    expect(order(0)).toBe('oceanWater')
  })

  test('a broke crab with nothing free gets the cheapest item', () => {
    menuEdit('oceanWater', false, 3)
    const cheapest = panel()
      .items.filter((i) => i.id !== 'oceanWater')
      .reduce((a, b) => (b.price < a.price ? b : a))
    expect(order(0)).toBe(cheapest.id)
  })

  test('the crab declines to go when the whole menu is switched off', () => {
    stockAll(false, 5)
    expect(plan()).toBeUndefined()
  })
})

describe('restaurant mod Lua — its eat action', () => {
  test('is registered with the decision engine on load', () => {
    expect(actionRegistry.get(EAT_ID)).toMatchObject({
      advertises: { [Need.Hunger]: 80, [Need.FinancialSafety]: -20 },
      cooldownSeconds: 300,
      gatingFlag: FeatureId.HungerController,
      interrupts: true,
    })
  })

  test('a room that does not run the restaurant offers no eating', async () => {
    unregisterLuaCrabActions(RESTAURANT_MOD_ID)
    featureFlags[FeatureId.KrustyKelpRestaurant] = false
    await modLoad()
    expect(actionRegistry.get(EAT_ID)).toBeUndefined()
  })
})

describe('restaurant mod Lua — its restock action', () => {
  test('is registered with the numbers the game used to hard-code', () => {
    expect(actionRegistry.get(RESTOCK_ID)).toMatchObject({
      advertises: { [Need.Work]: 60, [Need.Duty]: 40 },
      cooldownSeconds: 0,
      minDurationMs: 5000,
      gatingFlag: FeatureId.KrustyKelpRestaurant,
    })
  })

  test('counts as a work decision in the behaviour metrics', () => {
    expect(modCrabActionMetric(RESTOCK_ID)).toBe('work')
  })

  test('committing to a shift announces it and keeps the defaults', () => {
    const planned = runtime.callSync(
      { modId: RESTAURANT_MOD_ID, roomId: ROOM_ID },
      LuaEvent.CRAB_ACTION_PLAN,
      CRAB_ID,
      RESTOCK_ID,
      'restaurant-1'
    )
    expect(planned).toBe(true)
    expect(crab.messages[0]).toBe('Heading to restaurant for restock shift...')
  })
})

describe("restaurant mod Lua — a player's menu order", () => {
  test('is served on the spot', () => {
    expect(menuOrder('kelpBurger')).toBe(1)
    expect(crab.hunger).toBe(0)
    expect(crab.savings).toBe(85)
  })

  test('takes the portion off the shelf', () => {
    menuOrder('kelpBurger')
    expect(stockOf('kelpBurger')!.count).toBe(2)
  })

  test('rings the till for everyone but the ordering player', () => {
    menuOrder('kelpBurger')
    expect(sounds).toContainEqual(
      expect.objectContaining({ sfxId: 'cash-register', playerId: PLAYER_ID })
    )
  })

  test('needs a crab to order for', () => {
    menuOrder('kelpBurger', null)
    expect(errors).toEqual([
      {
        playerId: PLAYER_ID,
        messageKey: 'game:mod.krusty-kelp-restaurant/menu.errors.noCrab',
      },
    ])
  })

  test('an item that is not on the menu is refused', () => {
    menuOrder('notOnTheMenu')
    expect(errors[0]!.messageKey).toBe(
      'game:mod.krusty-kelp-restaurant/menu.errors.notOnMenu'
    )
  })

  test('an empty shelf is refused', () => {
    menuEdit('kelpBurger', true, 0)
    menuOrder('kelpBurger')
    expect(errors[0]!.messageKey).toBe(
      'game:mod.krusty-kelp-restaurant/menu.errors.outOfStock'
    )
  })

  test('a switched-off item is refused', () => {
    menuEdit('kelpBurger', false, 5)
    menuOrder('kelpBurger')
    expect(errors[0]!.messageKey).toBe(
      'game:mod.krusty-kelp-restaurant/menu.errors.outOfStock'
    )
  })

  test("an order the crab can't afford is refused, uncharged", () => {
    crab.savings = 10
    menuOrder('kelpBurger')
    expect(errors[0]!.messageKey).toBe(
      'game:mod.krusty-kelp-restaurant/menu.errors.notEnoughKelp'
    )
    expect(crab.savings).toBe(10)
  })

  test('a locked restaurant serves nobody', () => {
    locked = true
    menuOrder('kelpBurger')
    expect(errors[0]!.messageKey).toBe(
      'game:mod.krusty-kelp-restaurant/menu.errors.closed'
    )
    expect(crab.hunger).toBe(90)
  })
})

describe('restaurant mod Lua — eating', () => {
  test('the mod handles onCrabAction in this room', () => {
    expect(runtime.handlesEvent(LuaEvent.CRAB_ACTION, ROOM_ID)).toBe(true)
  })

  test('serving a meal runs the handler synchronously', () => {
    expect(crabAction(EAT_ID, { itemId: 'kelpBurger' })).toBe(1)
  })

  test('the meal is charged at the menu price', () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(crab.savings).toBe(85)
  })

  test('a crab that can not afford it ends at 0 kelp, not in debt', () => {
    crab.savings = 5
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(crab.savings).toBe(0)
  })

  test('hunger resets and the meal time is stamped', () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(crab.hunger).toBe(0)
    expect(crab.lastAteTime).toBe(GAME_TIME)
  })

  test("happiness rises by the item's boost", () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(crab.happiness).toBe(62)
  })

  test('one portion leaves the shelf', () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(stockOf('kelpBurger')!.count).toBe(2)
  })

  test('an empty shelf stays at zero', () => {
    menuEdit('kelpBurger', true, 0)
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(stockOf('kelpBurger')!.count).toBe(0)
  })

  test('the crab says the yum line with the item name', () => {
    crabAction(EAT_ID, { itemId: 'kelpBurger' })
    expect(crab.messages[0]).toBe('🍔 Krusty Kelp Burger — yum!')
  })

  test('an item no longer on the menu still feeds the crab, for free', () => {
    crabAction(EAT_ID, { itemId: 'gone' })
    expect(crab.hunger).toBe(0)
    expect(crab.savings).toBe(100)
  })
})

describe('restaurant mod Lua — restock shift', () => {
  test('every enabled item gains one portion', () => {
    crabAction(RESTOCK_ID)
    expect(allStock().map((s) => s.count)).toEqual(allStock().map(() => 4))
  })

  test('disabled items are left alone', () => {
    menuEdit('coralCola', false, 3)
    crabAction(RESTOCK_ID)
    expect(stockOf('coralCola')!.count).toBe(3)
  })

  test('the employee announces it', () => {
    crabAction(RESTOCK_ID)
    expect(crab.messages[0]).toBe('Restocked the kitchen!')
  })

  test("the employee's next shift is timed from now", () => {
    hire(CRAB_ID)
    gameState.gameTime = GAME_TIME + 30
    crabAction(RESTOCK_ID)
    expect(payroll().staff[CRAB_ID]!.lastRestockTime).toBe(
      worldClockMinutes(gameState)
    )
  })
})

describe('restaurant mod Lua — when staff restock', () => {
  test('a new employee is not due straight away', () => {
    hire(CRAB_ID)
    expect(dueToRestock()).toBe(false)
  })

  test('a new employee is due 15 game minutes after being hired', () => {
    hire(CRAB_ID)
    gameState.gameTime = GAME_TIME + 15
    expect(dueToRestock()).toBe(true)
  })

  test('a finished shift makes the next one due 15 minutes later', () => {
    hire(CRAB_ID)
    gameState.gameTime = GAME_TIME + 15
    crabAction(RESTOCK_ID)
    gameState.gameTime = GAME_TIME + 29
    expect(dueToRestock()).toBe(false)
  })

  test('crabs that are not on the staff are never due', () => {
    gameState.gameTime = GAME_TIME + 1000
    expect(dueToRestock()).toBe(false)
  })

  test('an employee dropped from the books is no longer due', () => {
    const [leaver] = addCrabs(1)
    hire(leaver!.id)
    // Pay fails for a crab that left; it stays resolvable for the check.
    crabs.delete(leaver!.id)
    dayChange()
    crabs.set(leaver!.id, leaver!)
    gameState.gameTime = GAME_TIME + 1000
    expect(dueToRestock(leaver!.id)).toBe(false)
  })
})

describe('restaurant mod Lua — hiring', () => {
  test('a jobless crab that finished a workpool shift is hired', () => {
    crabEvent(LuaEvent.CRAB_WORK_DONE, CRAB_ID)
    expect(staffIds()).toEqual([CRAB_ID])
    expect(crab.isEmployed).toBe(true)
  })

  test('the new employee says so', () => {
    crabEvent(LuaEvent.CRAB_WORK_DONE, CRAB_ID)
    expect(crab.messages[0]).toBe('Got a job at Krusty Kelp Restaurant!')
  })

  test('a crab that already has a job is not hired', () => {
    crab.isEmployed = true
    crabEvent(LuaEvent.CRAB_WORK_DONE, CRAB_ID)
    expect(staffIds()).toEqual([])
  })

  test('nobody is hired past capacity', () => {
    for (const extra of addCrabs(6)) {
      crabEvent(LuaEvent.CRAB_WORK_DONE, extra.id)
    }
    expect(staffIds()).toHaveLength(5)
  })

  test('nobody is hired while the restaurant is locked', () => {
    locked = true
    crabEvent(LuaEvent.CRAB_WORK_DONE, CRAB_ID)
    expect(staffIds()).toEqual([])
  })

  test('a cook is hired on arrival', () => {
    const [cook] = addCrabs(1, 'cook')
    crabEvent(LuaEvent.CRAB_SPAWNED, cook!.id)
    expect(staffIds()).toContain(cook!.id)
  })

  test('the chef is hired on arrival', () => {
    const [chef] = addCrabs(1, 'chef')
    crabEvent(LuaEvent.CRAB_SPAWNED, chef!.id)
    expect(staffIds()).toContain(chef!.id)
  })

  test('an arrival without a restaurant job is not hired', () => {
    const [youngster] = addCrabs(1, 'youngCrab')
    crabEvent(LuaEvent.CRAB_SPAWNED, youngster!.id)
    expect(staffIds()).toEqual([])
  })

  test('a cook arriving at a full restaurant is not hired', () => {
    hire(...addCrabs(5).map((c) => c.id))
    const [cook] = addCrabs(1, 'cook')
    crabEvent(LuaEvent.CRAB_SPAWNED, cook!.id)
    expect(staffIds()).not.toContain(cook!.id)
  })
})

describe('restaurant mod Lua — daily payroll', () => {
  test('with nobody homeless every employee earns 120 % of the base rate', () => {
    const staff = addCrabs(2)
    hire(...staff.map((s) => s.id))
    dayChange()
    expect(staff.map((s) => s.savings)).toEqual([280, 280])
  })

  test('with most crabs homeless pay floors at 60 % of the base rate', () => {
    const [employee] = addCrabs(1)
    hire(employee!.id)
    for (const c of crabs.values()) c.currentShellId = null
    dayChange()
    expect(employee!.savings).toBe(190)
  })

  test('pay scales with the homeless share in between', () => {
    // 1 of 4 homeless: 1.2 − 0.25 × 1.5 = 0.825 → 150 × 0.825 = 123.75 → 124.
    const [employee] = addCrabs(3)
    hire(employee!.id)
    crab.currentShellId = null
    dayChange()
    expect(employee!.savings).toBe(224)
  })

  test("the employee's earnings are recorded", () => {
    hire(CRAB_ID)
    dayChange()
    expect(payroll().staff[CRAB_ID]!.totalEarnings).toBe(180)
  })

  test('payroll mints no extra tax: wages are withheld by the crab pay path', () => {
    hire(...addCrabs(2).map((s) => s.id))
    dayChange()
    expect(deposits).toEqual([])
  })

  test('no staff, no payroll and no tax', () => {
    dayChange()
    expect(deposits).toEqual([])
  })

  test('a locked restaurant pays nobody', () => {
    hire(CRAB_ID)
    locked = true
    dayChange()
    expect(crab.savings).toBe(100)
  })

  test('the payout goes into the books', () => {
    hire(CRAB_ID)
    dayChange()
    expect(payroll().totalRevenue).toBe(180)
    expect(payroll().lastPayoutTime).toBe(worldClockMinutes(gameState))
  })

  test('an employee who left the island is dropped, not paid', () => {
    const [leaver] = addCrabs(1)
    hire(leaver!.id)
    crabs.delete(leaver!.id)
    dayChange()
    expect(deposits).toEqual([])
  })
})

describe('restaurant mod Lua — daily restock', () => {
  test('each enabled item gets an even share of one day of demand', () => {
    // 1 crab × 10 meals = 10 over 2 items.
    const ids = menuIds(2)
    enableOnly(ids)
    dayChange()
    expect(counts(ids)).toEqual([5, 5])
  })

  test('demand scales with the crab count', () => {
    const ids = menuIds(2)
    enableOnly(ids)
    addCrabs(1)
    dayChange()
    expect(counts(ids)).toEqual([10, 10])
  })

  test('averages unequal metabolisms rather than taking one', () => {
    // (0.5 + 1.5) / 2 = 1.0 hunger/s → 20 meals each × 2 crabs = 40.
    const ids = menuIds(2)
    enableOnly(ids)
    addCrabs(1)[0]!.hungerRate = 1.5
    dayChange()
    expect(counts(ids)).toEqual([20, 20])
  })

  test('the remainder goes to the earliest items rather than being dropped', () => {
    const ids = menuIds(3)
    enableOnly(ids)
    dayChange()
    expect(counts(ids)).toEqual([4, 3, 3])
  })

  test('tops up rather than accumulating when run again', () => {
    const ids = menuIds(2)
    enableOnly(ids)
    dayChange()
    dayChange()
    expect(counts(ids)).toEqual([5, 5])
  })

  test("refills only the gap left by yesterday's leftovers", () => {
    const ids = menuIds(2)
    enableOnly(ids)
    menuEdit(ids[0]!, true, 3)
    dayChange()
    expect(counts(ids)).toEqual([5, 5])
  })

  test('never reduces stock that already exceeds the target', () => {
    const ids = menuIds(2)
    enableOnly(ids)
    menuEdit(ids[0]!, true, 50)
    dayChange()
    expect(counts(ids)).toEqual([50, 5])
  })

  test('a disabled item is left unstocked and switched off', () => {
    const ids = menuIds(3)
    enableOnly(ids.slice(0, 2))
    dayChange()
    expect(stockOf(ids[2]!)).toEqual({
      enabled: false,
      count: 0,
    })
  })

  test('a fully closed menu is opened, since it would starve every crab', () => {
    stockAll(false, 0)
    dayChange()
    expect(allStock().every((s) => s.enabled)).toBe(true)
  })

  test('the menu it just opened is stocked', () => {
    stockAll(false, 0)
    dayChange()
    const total = allStock().reduce((sum, s) => sum + s.count, 0)
    expect(total).toBe(10)
  })

  test('with no crabs nothing is stocked', () => {
    crabs.clear()
    const ids = menuIds(2)
    enableOnly(ids)
    dayChange()
    expect(counts(ids)).toEqual([0, 0])
  })

  test('stock left over from an older menu is kept, not restocked', async () => {
    runtime.storage.set(RESTAURANT_MOD_ID, '', 'stock', {
      discontinued: { enabled: true, count: 0 },
    })
    await modLoad()
    dayChange()
    expect(
      (
        runtime.storage.get(RESTAURANT_MOD_ID, '', 'stock') as Record<
          string,
          { count: number }
        >
      ).discontinued!.count
    ).toBe(0)
  })

  test('a locked restaurant is not restocked', () => {
    const ids = menuIds(2)
    enableOnly(ids)
    locked = true
    dayChange()
    expect(counts(ids)).toEqual([0, 0])
  })

  test('the restaurant stocks up for the day on load', async () => {
    const ids = menuIds(2)
    enableOnly(ids)
    await modLoad()
    expect(counts(ids)).toEqual([5, 5])
  })
})

describe('catalogue panels are limited to the providing mod', () => {
  test("another mod can't publish the restaurant's panel", async () => {
    const room = {
      id: ROOM_ID,
      gameState: {
        gameTime: GAME_TIME,
        crabs: new Map([[CRAB_ID, crab]]),
        mods,
      },
    } as unknown as Room
    const other = await LuaRuntime.create('some-other-mod', ROOM_ID, room)
    await other.loadScripts([
      {
        path: 'scripts/main.lua',
        source: `krab.on("onCrabAction", function() krab.ui.setCatalogue("restaurant", { icon = "x", titleKey = "t", subtitleKey = "s", tabs = { { id = "a", emoji = "x", labelKey = "l" } }, items = { { id = "i", tab = "a", emoji = "x", nameKey = "n", descriptionKey = "d", price = 1 } } }) end)`,
      },
    ])
    other.dispatchSync(
      { modId: 'some-other-mod', roomId: ROOM_ID },
      LuaEvent.CRAB_ACTION,
      CRAB_ID,
      'anything',
      'restaurant-1',
      {}
    )
    expect(panel().modId).toBe(RESTAURANT_MOD_ID)
    other.dispose()
  })
})
