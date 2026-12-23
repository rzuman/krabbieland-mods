-- Selma's Snail Market — a pop-up market that turns up on the island one
-- game day a week. Selma the sea snail sets up her stall, sells a handful
-- of rare goods in limited numbers, and packs up again at the end of the
-- day. Players buy for the crab they drive; AI crabs walk over and shop on
-- their own.
--
-- Three kinds of goods:
--   * treats     — used on the spot: a full meal, calm, a happy moment;
--   * keepsakes  — kept in the crab's collection; each one is good for a
--                  little happiness every day;
--   * finery     — an exclusive shell decoration (decorations.json), put on
--                  the shell the crab owns. The Dressing Room can't add it,
--                  only keep or remove it.
--
-- The game only sees what this script hands it through generic hooks:
--   * the stall and Selma are objects it spawns and removes
--     (`krab.objects`); they aren't saved, so the script spawns them again
--     after a restart from its own savefile;
--   * the market panel (`krab.ui.setCatalogue`) on both, and each player's
--     own view of it (`krab.ui.setCatalogueOverlay`): what they own, why
--     they can't buy something;
--   * a crab action (`krab.crabActions.register`), open only to crabs the
--     script makes ready (`krab.crabActions.setReady`), for AI shoppers.
--
-- Text lives in locales/{en,nl}/game.json under `mod.snail-market/…` and
-- the toasts in event-log.json.

local TEXT = "game:mod.snail-market/market."
local LOG_TEXT = "event-log:mod.snail-market/market."

local STALL = "market_stall"
local VENDOR = "snail_vendor"

-- ── Rules ───────────────────────────────────────────────────────────────

local MARKET_WEEKDAY = 6       -- market on game days where day % 7 == this
local LINEUP_SIZE = 5          -- items on sale each week
local PURCHASE_LIMIT = 2       -- per crab per market day
local KEEPSAKE_DAILY_JOY = 2   -- happiness per keepsake per game day
local SHOP_AGAIN_AFTER = 60    -- game minutes before an AI crab shops again

-- The stall goes up as close to the island's centre as it can while
-- keeping clear of every other object (and their interaction circles),
-- with room left beside it for Selma — or, on a crowded island, wherever
-- it's least in the way (see `snap.clear`).
local ISLAND_CENTRE = { x = 0, y = 0.5, z = 0 }
local STALL_ROTATION = 0.6
local SELMA_ROOM = 4          -- world units kept free around the stall for Selma
local SELMA_DISTANCE = { 2.2, 5 }

-- ── Goods ───────────────────────────────────────────────────────────────

-- kind, price (kelp), stock = { min, max } units per week, and what it does.
local GOODS = {
  -- Treats
  { id = "kelpTruffle", kind = "treat", emoji = "🍄", price = 30, stock = { 2, 4 },
    hunger = 0, happiness = 15 },
  { id = "pearlTonic", kind = "treat", emoji = "🧪", price = 25, stock = { 2, 4 },
    stress = 30, happiness = 5 },
  { id = "tidepoolSorbet", kind = "treat", emoji = "🍧", price = 18, stock = { 3, 5 },
    happiness = 20, emote = "😋", savour = 2000 },
  { id = "glowJellyCandy", kind = "treat", emoji = "🍬", price = 22, stock = { 3, 5 },
    happiness = 12, stress = 10, emote = "✨" },
  -- Keepsakes
  { id = "snailShellCharm", kind = "keepsake", emoji = "🐚", price = 40, stock = { 2, 3 } },
  { id = "messageBottle", kind = "keepsake", emoji = "🍾", price = 35, stock = { 2, 3 } },
  { id = "tinyLighthouse", kind = "keepsake", emoji = "🗼", price = 55, stock = { 1, 2 } },
  { id = "starfishPostcard", kind = "keepsake", emoji = "🌟", price = 20, stock = { 3, 4 } },
  -- Shell finery (decoration ids from decorations.json)
  { id = "moonpearlGlaze", kind = "finery", emoji = "🌙", price = 60, stock = { 1, 2 },
    decoration = "moonpearl-glaze" },
  { id = "coralCrown", kind = "finery", emoji = "👑", price = 75, stock = { 1, 2 },
    decoration = "coral-crown" },
  { id = "auroraVarnish", kind = "finery", emoji = "🌈", price = 70, stock = { 1, 2 },
    decoration = "aurora-varnish" },
  { id = "snailSilkRibbon", kind = "finery", emoji = "🎀", price = 45, stock = { 2, 3 },
    decoration = "snail-silk-ribbon" },
}

local KINDS = {
  { id = "treat", emoji = "🍬" },
  { id = "keepsake", emoji = "🐚" },
  { id = "finery", emoji = "✨" },
}

local GOODS_BY_ID = {}
for _, good in ipairs(GOODS) do GOODS_BY_ID[good.id] = good end

-- ── State + savefile (room-scoped: crab ids are per room) ──────────────

local MARKET_KEY = "market"       -- { week, lineup = { { id, stock } }, sales = { [crabId] = n } }
local KEEPSAKES_KEY = "keepsakes" -- { [crabId] = { [itemId] = true } }

local market = nil    -- this week's market while it's open, else nil
local keepsakes = {}  -- [crabId] = { [itemId] = true }
local stallId = nil   -- spawned objects while open
local vendorId = nil

local SHOP_ACTION     -- namespaced id of the AI shopping action

-- Only base rooms hold the market; a mod's own rooms don't.
local function runsHere()
  return not krab.room.isModRoom()
end

local function isMarketDay(day)
  return day % 7 == MARKET_WEEKDAY
end

local function weekOf(day)
  return day // 7
end

-- The first market day after `day`.
local function nextMarketDay(day)
  return day + 1 + (MARKET_WEEKDAY - (day + 1) % 7) % 7
end

local function save()
  if market then
    krab.storage.roomSet(MARKET_KEY, market)
  else
    krab.storage.roomDelete(MARKET_KEY)
  end
  krab.storage.roomSet(KEEPSAKES_KEY, keepsakes)
end

local function load()
  for crabId, owned in pairs(krab.storage.roomGet(KEEPSAKES_KEY) or {}) do
    -- Crabs that left the island while the room was down are forgotten.
    if type(owned) == "table" and krab.crabs.info(crabId) then
      keepsakes[crabId] = {}
      for itemId, has in pairs(owned) do
        if has == true and GOODS_BY_ID[itemId] then keepsakes[crabId][itemId] = true end
      end
    end
  end
  local saved = krab.storage.roomGet(MARKET_KEY)
  if type(saved) == "table" and type(saved.lineup) == "table" then
    local lineup = {}
    for _, entry in ipairs(saved.lineup) do
      if type(entry) == "table" and GOODS_BY_ID[entry.id] then
        lineup[#lineup + 1] = { id = entry.id, stock = math.max(0, math.floor(tonumber(entry.stock) or 0)) }
      end
    end
    local sales = {}
    for crabId, n in pairs(saved.sales or {}) do
      if type(n) == "number" then sales[crabId] = n end
    end
    market = { week = tonumber(saved.week) or -1, lineup = lineup, sales = sales }
  end
end

-- ── Lineup ──────────────────────────────────────────────────────────────

local function shuffled(list)
  local out = {}
  for i, v in ipairs(list) do out[i] = v end
  for i = #out, 2, -1 do
    local j = math.random(i)
    out[i], out[j] = out[j], out[i]
  end
  return out
end

-- One good of every kind, the rest at random, each with its weekly stock.
local function rollLineup()
  local picked, taken = {}, {}
  for _, kind in ipairs(KINDS) do
    for _, good in ipairs(shuffled(GOODS)) do
      if good.kind == kind.id then
        picked[#picked + 1] = good
        taken[good.id] = true
        break
      end
    end
  end
  for _, good in ipairs(shuffled(GOODS)) do
    if #picked >= LINEUP_SIZE then break end
    if not taken[good.id] then
      picked[#picked + 1] = good
      taken[good.id] = true
    end
  end
  local lineup = {}
  for _, good in ipairs(picked) do
    lineup[#lineup + 1] = { id = good.id, stock = math.random(good.stock[1], good.stock[2]) }
  end
  return lineup
end

local function lineupEntry(itemId)
  if not market then return nil end
  for _, entry in ipairs(market.lineup) do
    if entry.id == itemId then return entry end
  end
  return nil
end

-- ── Who may buy what ────────────────────────────────────────────────────

-- Why `crabId` can't buy `good` right now (a locale key suffix), or nil.
-- `crab` is `krab.crabs.info(crabId)`.
-- What a purchase costs the crab: the price plus the island's sales tax.
-- Mirrors the host's `chargeSale`: the tax is `Math.round(price * rate) / 100`.
-- `rates` is `krab.treasury.rates()`, passed in by loops that check many
-- goods so the host is asked once per crab rather than once per good.
local function salesCost(price, rates)
  rates = rates or krab.treasury.rates()
  local percent = rates and rates.sales or 0
  return price + math.floor(price * percent + 0.5) / 100
end

local function refusal(crabId, crab, good, rates)
  if not market then return "closed" end
  local entry = lineupEntry(good.id)
  if not entry or entry.stock <= 0 then return "soldOut" end
  if (market.sales[crabId] or 0) >= PURCHASE_LIMIT then return "limit" end
  if good.kind == "keepsake" and keepsakes[crabId] and keepsakes[crabId][good.id] then
    return "alreadyOwned"
  end
  if good.kind == "finery" and not crab.ownsShell then return "noShell" end
  if good.kind == "finery" and krab.shells.hasDecoration(crabId, good.decoration) then
    return "alreadyWorn"
  end
  if crab.savings < salesCost(good.price, rates) then return "noKelp" end
  return nil
end

-- Can `crabId` still buy anything at all today?
local function canShop(crabId)
  local crab = krab.crabs.info(crabId)
  if not crab or not market then return false end
  local rates = krab.treasury.rates()
  for _, entry in ipairs(market.lineup) do
    if not refusal(crabId, crab, GOODS_BY_ID[entry.id], rates) then return true end
  end
  return false
end

-- Make an AI crab eligible to walk over and shop (or not any more).
local function scheduleShopping(crabId, delay)
  if not SHOP_ACTION then return end
  if canShop(crabId) then
    krab.crabActions.setReady(SHOP_ACTION, crabId, krab.world.clock() + (delay or 0))
  else
    krab.crabActions.setReady(SHOP_ACTION, crabId, nil)
  end
end

-- ── Panel ───────────────────────────────────────────────────────────────

local function goodStats(good)
  if good.kind == "treat" then
    local stats = {}
    if good.happiness then
      stats[#stats + 1] = { labelKey = TEXT .. "stats.happiness", value = "+" .. good.happiness, tone = "boost" }
    end
    if good.stress then
      stats[#stats + 1] = { labelKey = TEXT .. "stats.calm", value = "-" .. good.stress, tone = "boost" }
    end
    if good.hunger then
      stats[#stats + 1] = { labelKey = TEXT .. "stats.meal", value = "100%", tone = "boost" }
    end
    return stats
  elseif good.kind == "keepsake" then
    return { { labelKey = TEXT .. "stats.daily", value = "+" .. KEEPSAKE_DAILY_JOY, tone = "boost" } }
  end
  return { { labelKey = TEXT .. "stats.exclusive", value = "1×", tone = "info" } }
end

local function panel()
  local tabs, items = {}, {}
  for _, kind in ipairs(KINDS) do
    tabs[#tabs + 1] = { id = kind.id, emoji = kind.emoji, labelKey = TEXT .. "tabs." .. kind.id }
  end
  for _, entry in ipairs(market.lineup) do
    local good = GOODS_BY_ID[entry.id]
    items[#items + 1] = {
      id = good.id,
      tab = good.kind,
      emoji = good.emoji,
      nameKey = TEXT .. "goods." .. good.id .. ".name",
      descriptionKey = TEXT .. "goods." .. good.id .. ".description",
      price = good.price,
      badgeKey = TEXT .. "limited",
      soldOut = entry.stock <= 0,
      remaining = entry.stock,
      stats = goodStats(good),
    }
  end
  return {
    icon = "🐌",
    titleKey = TEXT .. "title",
    subtitleKey = TEXT .. "subtitle",
    color = "#8FBF6A",
    narrator = {
      nameKey = TEXT .. "selma.name",
      roleKey = TEXT .. "selma.role",
      color = "#8FBF6A",
      emoji = "🐌",
      modelId = "mod:snail-market/sea-snail",
      messageKey = TEXT .. "selma.greeting",
    },
    tabs = tabs,
    items = items,
  }
end

local function publish()
  if not market then return end
  krab.ui.setCatalogue(STALL, panel())
  krab.ui.setCatalogue(VENDOR, panel())
end

-- The panel as one player sees it: what their crab owns, what it can't buy.
local function sendOverlay(playerId, objectType)
  if not market then return end
  local crabId = krab.players.possessedCrabId(playerId)
  local crab = crabId and krab.crabs.info(crabId)
  local items = {}
  for _, entry in ipairs(market.lineup) do
    local good = GOODS_BY_ID[entry.id]
    local view = {}
    if crab then
      local why = refusal(crabId, crab, good)
      -- Sold out and "not enough kelp" the panel shows by itself.
      if why and why ~= "soldOut" and why ~= "noKelp" then
        view.blockedKey = TEXT .. "refusals." .. why
      end
      if good.kind == "keepsake" and keepsakes[crabId] and keepsakes[crabId][good.id] then
        view.ownedCount = 1
        view.badgeKey = TEXT .. "yours"
      end
    end
    items[good.id] = view
  end
  local left = crab and math.floor(math.max(0, PURCHASE_LIMIT - (market.sales[crabId] or 0))) or nil
  krab.ui.setCatalogueOverlay(playerId, objectType, {
    noteKey = left and (TEXT .. "note.left" .. left) or nil,
    items = items,
  })
end

-- ── Opening + closing ───────────────────────────────────────────────────

local function spawnStall()
  stallId = krab.objects.spawn(STALL, ISLAND_CENTRE, STALL_ROTATION, {
    snap = { minDistance = 0, maxDistance = 40, clear = true, margin = SELMA_ROOM },
    interactionRadius = 2.5,
    interactionDelay = 4,
  })
  if not stallId then
    krab.log("error", "Couldn't put the stall up — no market this week")
    return false
  end
  local stall = krab.objects.list(STALL)[1]
  vendorId = krab.objects.spawn(VENDOR, stall.position, STALL_ROTATION, {
    snap = { minDistance = SELMA_DISTANCE[1], maxDistance = SELMA_DISTANCE[2],
             clear = true, ignore = { stallId } },
    interactionRadius = 1.5,
  })
  if not vendorId then
    krab.log("warn", "No ground beside the stall for Selma — market opens without her")
  end
  return true
end

local function open(day, announce)
  if market == nil or market.week ~= weekOf(day) then
    market = { week = weekOf(day), lineup = rollLineup(), sales = {} }
  end
  if not spawnStall() then
    market = nil
    return
  end
  publish()
  save()
  for _, crabId in ipairs(krab.crabs.list()) do scheduleShopping(crabId) end
  if announce then krab.toast(LOG_TEXT .. "arrived") end
  krab.log("info", string.format("🐌 Market open for week %d with %d goods", market.week, #market.lineup))
end

local function close()
  if stallId then krab.objects.remove(stallId) end
  if vendorId then krab.objects.remove(vendorId) end
  stallId, vendorId = nil, nil
  if SHOP_ACTION then
    for _, crabId in ipairs(krab.crabs.list()) do
      krab.crabActions.setReady(SHOP_ACTION, crabId, nil)
    end
  end
  market = nil
  save()
  krab.toast(LOG_TEXT .. "packedUp")
  krab.log("info", "🐌 Market packed up")
end

-- ── Selling ─────────────────────────────────────────────────────────────

local function goodName(good)
  return krab.text(TEXT .. "goods." .. good.id .. ".name")
end

-- What a bought good does for the crab.
local function deliver(crabId, good)
  if good.kind == "treat" then
    if good.hunger then krab.crabs.setHunger(crabId, good.hunger) end
    if good.happiness then krab.crabs.addHappiness(crabId, good.happiness) end
    if good.stress then krab.crabs.recoverStress(crabId, good.stress) end
    if good.emote then krab.crabs.addEmoji(crabId, good.emote) end
    if good.savour then krab.crabs.freeze(crabId, good.savour) end
    return true
  elseif good.kind == "keepsake" then
    keepsakes[crabId] = keepsakes[crabId] or {}
    keepsakes[crabId][good.id] = true
    krab.crabs.addEmoji(crabId, good.emoji)
    return true
  end
  -- Finery: only if it actually went on the shell.
  if krab.shells.addDecoration(crabId, good.decoration) then
    krab.crabs.addEmoji(crabId, good.emoji)
    return true
  end
  return false
end

-- Sell `itemId` to `crabId`. Returns nil on success, else the refusal key
-- suffix. The crab is charged the price plus sales tax (`salesCost`) before
-- delivery. Delivery only fails for a reason `refusal` already checks, so the
-- refund below is defensive. It refunds the full charge, but no treasury
-- refund exists, so the sales tax is minted back: it is logged as a warning.
local function sell(crabId, itemId)
  local good = GOODS_BY_ID[itemId]
  local crab = krab.crabs.info(crabId)
  if not good or not crab then return "soldOut" end
  local why = refusal(crabId, crab, good)
  if why then return why end
  local cost = salesCost(good.price)
  -- Charge first: `charge` takes the price plus sales tax or nothing at all.
  if not krab.crabs.charge(crabId, good.price) then return "noKelp" end
  if not deliver(crabId, good) then
    krab.crabs.grantKelp(crabId, cost)
    krab.log("warn", string.format(
      "%s: delivery of %s failed after charge; refunded %.2f kelp (sales tax not returned by the treasury)",
      crab.characterId, good.id, cost))
    return "alreadyWorn"
  end

  local entry = lineupEntry(itemId)
  entry.stock = entry.stock - 1
  market.sales[crabId] = (market.sales[crabId] or 0) + 1
  krab.crabs.say(crabId, krab.text(TEXT .. "bought", { emoji = good.emoji, name = goodName(good) }))
  publish()
  save()
  krab.log("info", string.format("%s bought %s for %d kelp (%d left)",
    crab.characterId, good.id, good.price, entry.stock))
  return nil
end

-- ── AI shoppers ─────────────────────────────────────────────────────────

-- Crabs with something to spend wander over once the market is up: a
-- treat, a keepsake or a bit of finery is a small luxury, so it speaks to
-- self-actualization and feeling part of island life.
local SHOP = {
  id = "shop-at-snail-market",
  targetType = STALL,
  advertises = { SelfActualization = 30, Belonging = 15 },
  durationSeconds = 4,
  cooldownSeconds = 0, -- readiness (scheduleShopping) paces it
  perCrab = true,
  metric = "entertainment",
}

-- What an AI crab picks: something it may buy, a treat first when hungry.
local function chooseFor(crabId)
  local crab = krab.crabs.info(crabId)
  if not crab or not market then return nil end
  local options, treats = {}, {}
  local rates = krab.treasury.rates()
  for _, entry in ipairs(market.lineup) do
    local good = GOODS_BY_ID[entry.id]
    if not refusal(crabId, crab, good, rates) then
      options[#options + 1] = good
      if good.kind == "treat" then treats[#treats + 1] = good end
    end
  end
  if crab.hunger >= 60 and #treats > 0 then return treats[math.random(#treats)] end
  if #options == 0 then return nil end
  return options[math.random(#options)]
end

krab.on("onCrabActionPlan", function(crabId, actionId, _objectId)
  if actionId ~= SHOP_ACTION then return nil end
  local good = chooseFor(crabId)
  if not good then
    scheduleShopping(crabId)
    return nil
  end
  return { details = { itemId = good.id } }
end)

krab.on("onCrabAction", function(crabId, actionId, _objectId, details)
  if actionId ~= SHOP_ACTION then return end
  local why = sell(crabId, (details or {}).itemId)
  if why == "soldOut" then
    krab.crabs.say(crabId, krab.text(TEXT .. "missedIt"))
  end
  scheduleShopping(crabId, SHOP_AGAIN_AFTER)
end)

-- Arrivals on market day can shop too.
krab.on("onCrabSpawned", function(crabId)
  if market then scheduleShopping(crabId) end
end)

-- ── Players ─────────────────────────────────────────────────────────────

krab.on("onPlayerClick", function(playerId, objectId)
  if objectId == stallId then
    sendOverlay(playerId, STALL)
  elseif objectId == vendorId then
    sendOverlay(playerId, VENDOR)
  end
end)

krab.on("onCatalogueAction", function(playerId, objectType, itemId, action, details)
  if (objectType ~= STALL and objectType ~= VENDOR) or action ~= "buy" then return end
  if not details.crabId then
    krab.toast(LOG_TEXT .. "refusals.notPossessed", playerId)
    return
  end
  local why = sell(details.crabId, itemId)
  if why then
    krab.toast(LOG_TEXT .. "refusals." .. why, playerId)
  else
    krab.sound.play("cash-register", details.crabId, playerId)
    scheduleShopping(details.crabId)
  end
  sendOverlay(playerId, objectType)
end)

-- ── Admin button ────────────────────────────────────────────────────────

-- On the mod's KrabbieMatrix card: jump the clock to the moment the next
-- market sets up (the start of the next market day).
local JUMP_ACTION = "jumpToNextMarket"

local function publishAdminActions()
  krab.admin.setActions({
    { id = JUMP_ACTION, labelKey = TEXT .. "admin.jump",
      params = { day = nextMarketDay(krab.world.gameDay()) } },
  })
end

krab.on("onAdminAction", function(_playerId, actionId)
  if actionId ~= JUMP_ACTION then return end
  local day = nextMarketDay(krab.world.gameDay())
  if krab.world.jumpToDay(day) then
    krab.log("info", "⏩ Admin jumped to the next market day: " .. day)
  end
end)

-- ── Load + day change ───────────────────────────────────────────────────

-- Every keepsake a crab owns makes it a little happier each day. Owners
-- that left the island are forgotten.
local function enjoyKeepsakes()
  for crabId, owned in pairs(keepsakes) do
    if krab.crabs.info(crabId) then
      local n = 0
      for _ in pairs(owned) do n = n + 1 end
      if n > 0 then krab.crabs.addHappiness(crabId, n * KEEPSAKE_DAILY_JOY) end
    else
      keepsakes[crabId] = nil
    end
  end
end

-- On load: read the savefile and, on market day, put the stall back up
-- with this week's goods (spawned objects aren't saved).
krab.on("onModLoad", function()
  if not runsHere() then return end
  SHOP_ACTION = krab.crabActions.register(SHOP)
  publishAdminActions()
  load()
  local today = krab.world.gameDay()
  if isMarketDay(today) then
    open(today, false)
  elseif market then
    -- The market day ended while the room was down.
    market = nil
    save()
  end
end)

krab.on("onDayChange", function(newDay)
  if not runsHere() then return end
  if market and not isMarketDay(newDay) then close() end
  enjoyKeepsakes()
  if isMarketDay(newDay) and not market then open(newDay, true) end
  publishAdminActions()
  save()
end)
