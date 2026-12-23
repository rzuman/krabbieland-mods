-- Krusty Kelp Restaurant — the whole restaurant: its numbers, menu, stock,
-- staff and payroll, the daily restock, the menu panel, what crabs and
-- players order, and what eating and restocking produce.
--
-- This script owns the restaurant's state (the tables below) and keeps it
-- in its own savefile (krab.storage). The game only sees what the script
-- hands it through generic hooks:
--   * the menu panel players open on the restaurant — a catalogue panel,
--     republished after every change (`krab.ui.setCatalogue`); its buy and
--     owner-edit buttons come back as `onCatalogueAction`;
--   * two crab actions (`krab.crabActions.register`): eating (`EAT`) —
--     hungry crabs pick it like any other, the script says what they order
--     (`onCrabActionPlan`) and serves it (`onCrabAction`) — and restock
--     shifts (`RESTOCK`), open only to staff whose next shift is due
--     (`krab.crabActions.setReady`).
--
-- Item and category names live in locales/{en,nl}/game.json under
-- `mod.krusty-kelp-restaurant/menu`.

local MENU = {
  categories = {
    { id = "food", emoji = "🍔" },
    { id = "drinks", emoji = "🥤" },
    { id = "desserts", emoji = "🍰" },
    { id = "specials", emoji = "✨" },
  },
  -- price (kelp), happinessBoost, duration (menu minutes), eatingDuration (seconds at the counter)
  items = {
    { id = "kelpBurger", emoji = "🍔", category = "food", price = 15, happinessBoost = 12, duration = 60, eatingDuration = 4, availability = "available", popular = true },
    { id = "coralFries", emoji = "🍟", category = "food", price = 6, happinessBoost = 8, duration = 45, eatingDuration = 3, availability = "available" },
    { id = "seaweedSalad", emoji = "🥗", category = "food", price = 9, happinessBoost = 6, duration = 40, eatingDuration = 3, availability = "available" },
    { id = "krustyCombo", emoji = "🍱", category = "food", price = 22, happinessBoost = 18, duration = 90, eatingDuration = 5, availability = "available", popular = true },
    { id = "planktonSliders", emoji = "🍔", category = "food", price = 12, happinessBoost = 10, duration = 50, eatingDuration = 3, availability = "available" },
    { id = "barnacleNuggets", emoji = "🍗", category = "food", price = 13, happinessBoost = 11, duration = 55, eatingDuration = 4, availability = "available" },
    { id = "kelpShake", emoji = "🥤", category = "drinks", price = 5, happinessBoost = 7, duration = 30, eatingDuration = 2, availability = "available", popular = true },
    { id = "coralCola", emoji = "🥤", category = "drinks", price = 3, happinessBoost = 5, duration = 25, eatingDuration = 2, availability = "available" },
    { id = "seaweedTea", emoji = "🍵", category = "drinks", price = 4, happinessBoost = 6, duration = 35, eatingDuration = 2, availability = "available" },
    { id = "bubbleJuice", emoji = "🧃", category = "drinks", price = 5, happinessBoost = 8, duration = 40, eatingDuration = 2, availability = "available" },
    { id = "oceanWater", emoji = "💧", category = "drinks", price = 0, happinessBoost = 2, duration = 15, eatingDuration = 1, availability = "available" },
    { id = "kelpIceCream", emoji = "🍦", category = "desserts", price = 4, happinessBoost = 10, duration = 45, eatingDuration = 3, availability = "available" },
    { id = "coralCake", emoji = "🍰", category = "desserts", price = 5, happinessBoost = 11, duration = 50, eatingDuration = 3, availability = "available" },
    { id = "seashellCookie", emoji = "🍪", category = "desserts", price = 3, happinessBoost = 7, duration = 35, eatingDuration = 2, availability = "available" },
    { id = "pearlPie", emoji = "🥧", category = "desserts", price = 7, happinessBoost = 13, duration = 60, eatingDuration = 4, availability = "limited" },
    { id = "goldenKelpBurger", emoji = "✨", category = "specials", price = 28, happinessBoost = 25, duration = 120, eatingDuration = 6, availability = "limited", popular = true },
    { id = "treasureChest", emoji = "🎁", category = "specials", price = 35, happinessBoost = 20, duration = 100, eatingDuration = 5, availability = "available" },
  },
}

local MENU_TEXT = "game:mod.krusty-kelp-restaurant/menu."
local STAFF_TEXT = "game:mod.krusty-kelp-restaurant/staff."

local MENU_BY_ID = {}
for _, item in ipairs(MENU.items) do MENU_BY_ID[item.id] = item end

-- The object type the restaurant is (provided by this mod).
local RESTAURANT = "restaurant"

-- The restaurant's numbers.
local RULES = {
  capacity = 5,         -- staff at once
  payRate = 150,        -- base kelp per paid shift
  shiftLength = 1440,   -- game minutes per paid shift: staff are paid once a day
  restockInterval = 15, -- game minutes between an employee's restock shifts
}

-- Crabs whose job is the restaurant start working here as soon as they arrive.
local RESTAURANT_JOBS = {
  ["restaurant-cook"] = true,
  ["chef-and-restaurant-owner"] = true,
}

-- The room setting that switches the restaurant on (backfilled true).
local RESTAURANT_FLAG = "krustyKelpRestaurant"

local OWNER_SHARE = 0.10 -- of each payroll, Mr. Krabs' profit (logged only)
local MAX_STOCK = 999    -- per item, for the owner's menu edits

-- ── Where it runs ───────────────────────────────────────────────────────

-- Does this room run the restaurant (a base room with it switched on)?
-- Only such a room owns the stock and offers eating. The dining hall runs
-- this script too, but its copy must never overwrite the real stock.
local function runsHere()
  return not krab.room.isModRoom() and krab.room.featureFlag(RESTAURANT_FLAG) ~= false
end

-- Runs here and is unlocked. Staffing, payroll and restocking need it.
local function isOpen()
  return runsHere() and not krab.world.isTypeLocked(RESTAURANT)
end

-- ── State + savefile ────────────────────────────────────────────────────

-- Shelf stock, shared by every room the restaurant runs in (mod-wide).
local STOCK_KEY = "stock"     -- { [itemId] = { enabled, count } }
-- Staff and books; crab ids are per room, so these are room-scoped.
local PAYROLL_KEY = "payroll" -- { staff, totalRevenue, lastPayoutTime }

local stock = {} -- [itemId] = { enabled = bool, count = int }
local staff = {} -- [crabId] = { hireTime, totalEarnings, lastRestockTime } (krab.world.clock minutes)
local books = { totalRevenue = 0, lastPayoutTime = 0 }

local EAT_ACTION     -- namespaced ids of the crab actions, once registered
local RESTOCK_ACTION

local function staffCount()
  local n = 0
  for _ in pairs(staff) do n = n + 1 end
  return n
end

-- An employee's next restock shift is due a restock interval after the
-- last one; nil `employee` → off the staff, no more shifts.
local function scheduleRestock(crabId, employee)
  local due = employee and (employee.lastRestockTime + RULES.restockInterval) or nil
  krab.crabActions.setReady(RESTOCK_ACTION, crabId, due)
end

-- ── Menu panel ──────────────────────────────────────────────────────────

-- The panel players open on the restaurant: one tab per category, one
-- card per item with its stock (the owner's controls). Limited items show
-- "only 3 left".
local function menuPanel()
  local tabs, items = {}, {}
  for _, category in ipairs(MENU.categories) do
    tabs[#tabs + 1] = {
      id = category.id,
      emoji = category.emoji,
      labelKey = MENU_TEXT .. "categories." .. category.id,
    }
  end
  for _, item in ipairs(MENU.items) do
    items[#items + 1] = {
      id = item.id,
      tab = item.category,
      emoji = item.emoji,
      nameKey = MENU_TEXT .. "items." .. item.id .. ".name",
      descriptionKey = MENU_TEXT .. "items." .. item.id .. ".description",
      price = item.price,
      badgeKey = item.popular and (MENU_TEXT .. "popular") or nil,
      soldOut = item.availability == "sold_out",
      remaining = item.availability == "limited" and 3 or nil,
      stats = {
        { labelKey = MENU_TEXT .. "happinessBoost", value = "+" .. item.happinessBoost, tone = "boost" },
        { labelKey = MENU_TEXT .. "duration", value = item.duration .. " min", tone = "info" },
      },
      stock = stock[item.id],
    }
  end
  return {
    icon = "🍔",
    titleKey = MENU_TEXT .. "title",
    subtitleKey = MENU_TEXT .. "subtitle",
    color = "#FF6347",
    narrator = {
      characterId = "mrKrabs",
      messageKey = "narrators:mrKrabs.greeting",
      audioKey = "mrKrabs",
    },
    tabs = tabs,
    items = items,
  }
end

-- Show players the change, and keep it for the next boot. Only a room that
-- runs the restaurant saves (see runsHere).
local function changed()
  krab.ui.setCatalogue(RESTAURANT, menuPanel())
  if runsHere() then
    krab.storage.set(STOCK_KEY, stock)
    krab.storage.roomSet(PAYROLL_KEY, {
      staff = staff,
      totalRevenue = books.totalRevenue,
      lastPayoutTime = books.lastPayoutTime,
    })
  end
end

local function load()
  for itemId, s in pairs(krab.storage.get(STOCK_KEY) or {}) do
    if type(s) == "table" and type(s.enabled) == "boolean" and type(s.count) == "number" then
      stock[itemId] = { enabled = s.enabled, count = math.max(0, math.floor(s.count)) }
    end
  end
  -- Items new to the menu start switched on and empty; the daily restock
  -- fills them. On, on purpose: a menu that opens with everything off
  -- feeds nobody, hunger pins at 100 and the population stops deciding.
  for _, item in ipairs(MENU.items) do
    if not stock[item.id] then stock[item.id] = { enabled = true, count = 0 } end
  end

  local saved = krab.storage.roomGet(PAYROLL_KEY) or {}
  books.totalRevenue = tonumber(saved.totalRevenue) or 0
  books.lastPayoutTime = tonumber(saved.lastPayoutTime) or 0
  -- Staff who left the island while the room was down are off the books.
  for crabId, e in pairs(saved.staff or {}) do
    if type(e) == "table" and krab.crabs.info(crabId) then
      staff[crabId] = {
        hireTime = tonumber(e.hireTime) or 0,
        totalEarnings = tonumber(e.totalEarnings) or 0,
        lastRestockTime = tonumber(e.lastRestockTime) or 0,
      }
      krab.crabs.setEmployed(crabId, true)
      scheduleRestock(crabId, staff[crabId])
    end
  end
end

-- ── Daily restock ───────────────────────────────────────────────────────

local function round(x) return math.floor(x + 0.5) end

-- Tops the menu up to one game day of demand: crabs × meals each eats per
-- day (hunger gained per day ÷ the hunger at which a crab goes to eat — one
-- meal resets it, so that's exactly what one meal covers). With no crabs,
-- a reference crab's metabolism keeps the forecast meaningful.
--
-- Top-up, not accumulate: each item is raised to its share and never above,
-- so an unvisited restaurant doesn't pile up thousands of burgers, and
-- yesterday's leftovers reduce today's order. Self-heal: a menu with
-- nothing enabled feeds nobody (hunger pins at 100 and the population
-- stops deciding), so then the whole menu is opened — loudly. A partial
-- selection is respected: switched-off items stay off and aren't stocked.
-- Only items on the current menu count; stock an older menu left behind
-- is kept but never restocked.
-- Returns true when the stock changed; the caller saves and publishes once.
local function restockForTheDay()
  if not isOpen() then return false end
  local census = krab.crabs.census()
  local hungerPerSecond = census.total > 0 and census.avgHungerRatePerSecond or 0.5
  local mealsPerCrab = hungerPerSecond * krab.world.secondsPerGameDay() / census.hungerThreshold
  local demand = math.ceil(census.total * mealsPerCrab)

  local enabled = {}
  for _, item in ipairs(MENU.items) do
    if stock[item.id].enabled then enabled[#enabled + 1] = item.id end
  end
  if #enabled == 0 then
    for _, item in ipairs(MENU.items) do
      stock[item.id].enabled = true
      enabled[#enabled + 1] = item.id
    end
    krab.log("warn", "Menu had 0 enabled items — opening all " .. #enabled
      .. ". A fully closed menu starves every crab.")
  end

  -- Spread the demand evenly; the remainder goes to the first items.
  local base = demand // #enabled
  local remainder = demand % #enabled
  local added = 0
  for _, itemId in ipairs(enabled) do
    local target = base
    if remainder > 0 then target = target + 1; remainder = remainder - 1 end
    local s = stock[itemId]
    if s.count < target then
      added = added + (target - s.count)
      s.count = target
    end
  end
  krab.log("info", string.format(
    "Daily restock: +%d items across %d menu entries (day demand %d = %d crabs × %.2f meals/day)",
    added, #enabled, demand, census.total, mealsPerCrab))
  return true
end

-- ── Staff + payroll ─────────────────────────────────────────────────────

local function hire(crabId)
  if staff[crabId] or not isOpen() or staffCount() >= RULES.capacity then
    return false
  end
  local now = krab.world.clock()
  staff[crabId] = { hireTime = now, totalEarnings = 0, lastRestockTime = now }
  krab.crabs.setEmployed(crabId, true)
  scheduleRestock(crabId, staff[crabId])
  changed()
  krab.log("info", string.format("🍔 %s hired (%d/%d staff)",
    krab.crabs.info(crabId).characterId, staffCount(), RULES.capacity))
  return true
end

-- Arrivals with a restaurant job start working right away.
krab.on("onCrabSpawned", function(crabId)
  local info = krab.crabs.info(crabId)
  if info and RESTAURANT_JOBS[info.jobId] then hire(crabId) end
end)

-- A jobless crab that just put in a workpool shift gets a restaurant job if
-- there's room.
krab.on("onCrabWorkDone", function(crabId)
  local info = krab.crabs.info(crabId)
  if not info or info.isEmployed then return end
  if hire(crabId) then
    krab.crabs.say(crabId, krab.text(STAFF_TEXT .. "hired"))
  end
end)

-- One paid shift per game day. Wages follow the labour market: high
-- homelessness means more crabs looking for work, so lower pay — from 60 %
-- of the base rate (homelessness over 40 %) up to 120 % (under 10 %).
-- Staff whose crab has left the island are dropped instead of paid.
-- Returns true when wages were paid; the caller saves and publishes once.
local function payroll()
  if not isOpen() or staffCount() == 0 then return false end
  local census = krab.crabs.census()
  local rate = RULES.payRate
  if census.total > 0 then
    local multiplier = 1.2 - (census.homeless / census.total) * 1.5
    rate = round(RULES.payRate * math.max(0.6, math.min(1.2, multiplier)))
  end
  local total, paid = 0, 0
  for crabId, employee in pairs(staff) do
    if krab.crabs.pay(crabId, rate) then
      employee.totalEarnings = employee.totalEarnings + rate
      total = total + rate
      paid = paid + 1
    else
      staff[crabId] = nil
      scheduleRestock(crabId, nil)
    end
  end
  books.totalRevenue = books.totalRevenue + total
  books.lastPayoutTime = krab.world.clock()
  krab.log("info", string.format(
    "Payday: %d kelp to %d employee(s); Mr. Krabs keeps %d",
    total, paid, round(total * OWNER_SHARE)))
  return true
end

-- ── Eating: the crab action ─────────────────────────────────────────────

-- Hungry crabs walk to the restaurant, order, and eat at the counter. The
-- game scores it like any action (hunger urgency × distance, the needs it
-- advertises) and walks the crab there; this script plans the order and
-- serves it.
local EAT = {
  id = "eat-at-restaurant",
  targetType = "restaurant",
  advertises = { Hunger = 80, FinancialSafety = -20 }, -- a full meal; costs kelp
  requires = { need = "Hunger", minUrgency = 0.81 },    -- ≈ hunger 70: hungry crabs only
  durationSeconds = 3,                                   -- the order's eatingDuration replaces it
  cooldownSeconds = 300,                                 -- not hungry again for a while
  gatingFlag = "hungerController",
  interrupts = true,                                     -- hunger cuts into whatever the crab was doing
}

-- ── Restocking: the crab action ─────────────────────────────────────────

-- Staff walk in for a restock shift whenever their next one is due
-- (`scheduleRestock`): a duty, scored on its own points rather than on how
-- urgent the crab's needs are. Cooks and chefs are especially keen.
local RESTOCK = {
  id = "restock-restaurant",
  targetType = "restaurant",
  advertises = { Work = 60, Duty = 40 },
  durationSeconds = 4,      -- the restaurant's interactionDelay (instances.json)
  cooldownSeconds = 0,      -- the restock interval is the cooldown (scheduleRestock)
  minDurationSeconds = 5,
  gatingFlag = RESTAURANT_FLAG,
  duty = true,
  perCrab = true,           -- staff only, once their shift is due
  preferences = { cook = 2.5, chef = 2.5 },
  metric = "work",
}

-- ── Load + day change ───────────────────────────────────────────────────

-- First thing on load: offer the crab actions (staff are scheduled for
-- restocking as the savefile is read), read the savefile, show players the
-- menu, then stock up for the day. Only a room that runs the restaurant
-- offers eating; the dining hall doesn't.
krab.on("onModLoad", function()
  RESTOCK_ACTION = krab.crabActions.register(RESTOCK)
  if runsHere() then
    EAT_ACTION = krab.crabActions.register(EAT)
  end
  load()
  changed()
  if restockForTheDay() then changed() end
end)

-- Payroll and restock change the same panel and savefile: save them once.
krab.on("onDayChange", function()
  local paid = payroll()
  local restocked = restockForTheDay()
  if paid or restocked then changed() end
end)

-- The owner switched an item on/off or set its stock in the menu panel.
local function editStock(itemId, edit)
  if not MENU_BY_ID[itemId] then return end
  stock[itemId] = {
    enabled = edit.enabled == true,
    count = math.max(0, math.min(MAX_STOCK, math.floor(tonumber(edit.count) or 0))),
  }
  changed()
end

-- ── Ordering ────────────────────────────────────────────────────────────

local stockOutWarned = false

-- What's on offer: on the menu, not sold out, switched on by the owner.
-- Prefers what's in stock; if nothing is, serves from the whole menu anyway.
-- Running out must mean "the kitchen is behind", never "the island stops":
-- with no answer here a hungry crab can't eat, hunger pins at 100, and
-- because only the top need is scored the crab stops deciding anything.
local function onOffer()
  local offered, inStock = {}, {}
  for _, item in ipairs(MENU.items) do
    local s = stock[item.id]
    if s and s.enabled and item.availability ~= "sold_out" then
      offered[#offered + 1] = item
      if s.count > 0 then inStock[#inStock + 1] = item end
    end
  end
  if #inStock > 0 then
    stockOutWarned = false
    return inStock
  end
  if #offered > 0 and not stockOutWarned then
    stockOutWarned = true
    krab.log("warn", "Every menu item is out of stock — serving anyway so hunger stays "
      .. "satisfiable. The daily restock is undersized for the population.")
  end
  return offered
end

local function pickAtRandom(items)
  return items[math.random(#items)]
end

-- Hungrier crabs lean towards bigger (pricier) meals; popular items get a
-- small boost.
local function pickWeighted(items, hunger)
  local hungerFactor = hunger / 100
  local total, weights = 0, {}
  for i, item in ipairs(items) do
    local w = (1 + (item.price / 50) * hungerFactor) * (item.popular and 1.3 or 1)
    weights[i] = w
    total = total + w
  end
  local roll = math.random() * total
  for i, item in ipairs(items) do
    roll = roll - weights[i]
    if roll <= 0 then return item end
  end
  return items[#items]
end

-- What a crab with this much hunger and kelp orders (nil = nothing).
local function chooseOrder(hunger, savings)
  local offered = onOffer()
  if #offered == 0 then return nil end

  local affordable = {}
  for _, item in ipairs(offered) do
    if item.price <= savings then affordable[#affordable + 1] = item end
  end
  if #affordable > 0 then return pickWeighted(affordable, hunger) end

  -- Broke: something free if there is anything, else the cheapest item
  -- (they pay what they have — savings never go below 0).
  local free, cheapest = {}, offered[1]
  for _, item in ipairs(offered) do
    if item.price == 0 then free[#free + 1] = item end
    if item.price < cheapest.price then cheapest = item end
  end
  if #free > 0 then return pickAtRandom(free) end
  return cheapest
end

-- A hungry crab is about to walk over: it decides what it'll order, and
-- the order sets how long it eats at the counter. Nothing to order (the
-- whole menu switched off) declines — the crab decides again later.
krab.on("onCrabActionPlan", function(crabId, actionId, _objectId)
  if actionId == RESTOCK_ACTION then
    krab.crabs.say(crabId, krab.text(STAFF_TEXT .. "headingToRestock"))
    return true
  end
  if actionId ~= EAT_ACTION then return nil end
  local crab = krab.crabs.info(crabId)
  if not crab then return nil end
  local item = chooseOrder(crab.hunger, crab.savings)
  if not item then return nil end
  return { duration = item.eatingDuration, details = { itemId = item.id } }
end)

-- ── Outcomes ────────────────────────────────────────────────────────────

local function itemName(item)
  return krab.text(MENU_TEXT .. "items." .. item.id .. ".name")
end

-- A crab finished eating at the counter (on its own, or because a player
-- ordered for it from the menu — then `details.playerId` is set).
local function serveMeal(crabId, details)
  local item = details.itemId and MENU_BY_ID[details.itemId]
  if not item then
    -- Order vanished from the menu (mod updated mid-walk): still fed, free.
    krab.crabs.setHunger(crabId, 0)
    return
  end
  krab.crabs.grantKelp(crabId, -item.price) -- savings never go below 0
  -- Served even from an empty shelf (see onOffer); stock floors at 0.
  local s = stock[item.id]
  if s.count > 0 then
    s.count = s.count - 1
    changed()
  end
  krab.crabs.setHunger(crabId, 0)
  krab.crabs.addHappiness(crabId, item.happinessBoost)
  -- Only a player driving the crab can be credited for a buy-food objective.
  if details.playerId then
    krab.quests.track(crabId, "buy_food", {
      kind = "target",
      objectType = "restaurant",
      action = item.id,
    })
    krab.quests.track(crabId, "eat_food", {
      kind = "target",
      objectType = "restaurant",
      action = item.id,
    })
  end
  local name = itemName(item)
  krab.crabs.say(crabId, krab.text(MENU_TEXT .. "yum", { emoji = item.emoji, name = name }))
  krab.log("info", crabId .. " ate " .. name .. " (-" .. item.price
    .. " kelp, +" .. item.happinessBoost .. " happiness)")
end

-- An employee finished a restock shift: one more of every enabled item, and
-- the next shift is due a restock interval from now.
local function restockShift(crabId)
  local restocked = 0
  for _, item in ipairs(MENU.items) do
    local s = stock[item.id]
    if s.enabled then
      s.count = s.count + 1
      restocked = restocked + 1
    end
  end
  if staff[crabId] then
    staff[crabId].lastRestockTime = krab.world.clock()
    scheduleRestock(crabId, staff[crabId])
  end
  changed()
  krab.crabs.say(crabId, krab.text(MENU_TEXT .. "restocked"))
  krab.log("info", crabId .. " restocked " .. restocked .. " menu items (+1 each)")
end

krab.on("onCrabAction", function(crabId, actionId, _objectId, details)
  if actionId == EAT_ACTION then
    serveMeal(crabId, details or {})
  elseif actionId == RESTOCK_ACTION then
    restockShift(crabId)
  end
end)

-- A player ordered from the menu panel for the crab they're driving:
-- checked here, then served on the spot.
local function order(playerId, itemId, crabId)
  if not crabId then
    krab.toast(MENU_TEXT .. "errors.noCrab", playerId)
    return
  end
  local item = MENU_BY_ID[itemId]
  if not item then
    krab.toast(MENU_TEXT .. "errors.notOnMenu", playerId)
    return
  end
  local s = stock[item.id]
  if not s or s.count <= 0 or not s.enabled then
    krab.toast(MENU_TEXT .. "errors.outOfStock", playerId)
    return
  end
  local crab = krab.crabs.info(crabId)
  if not crab or crab.savings < item.price then
    krab.toast(MENU_TEXT .. "errors.notEnoughKelp", playerId)
    return
  end
  if krab.world.isTypeLocked(RESTAURANT) then
    krab.toast(MENU_TEXT .. "errors.closed", playerId)
    return
  end
  serveMeal(crabId, { itemId = itemId, playerId = playerId })
  krab.sound.play("cash-register", crabId, playerId)
  krab.log("info", "Crab " .. crab.characterId .. " ordered " .. itemName(item))
end

-- The menu panel's buttons.
krab.on("onCatalogueAction", function(playerId, objectType, itemId, action, details)
  if objectType ~= RESTAURANT then return end
  if action == "buy" then
    order(playerId, itemId, details.crabId)
  elseif action == "edit" then
    editStock(itemId, details)
  end
end)
