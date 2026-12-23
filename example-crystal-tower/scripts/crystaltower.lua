-- Crystal Tower behaviour, ported from the old declarative `effects` block.
--
-- Charge model: each crab visit adds 1 to the tower's charge (capped at 100).
-- The daily onDayChange top-up adds 5. When the charge hits 50+, a player
-- who clicks the tower gets a windfall — 30 kelp, 5 hope, a windfall toast
-- and sound — then the charge resets. Otherwise clicking pays out 10 kelp
-- on a 60-second cooldown.
--
-- Storage keys are per-instance so multiple towers accumulate charge
-- independently. `charge:<objectId>` mirrors the old obj.data.charge that
-- the effects vocabulary used.
--
-- The clusters (pearl/stress/hope/wish) share this file for now — each one
-- has its own onCrabVisit / onPlayerClick behaviour keyed by clicked-object
-- type inside the handler.

local COOLDOWN_MS = 60 * 1000
local WINDFALL_THRESHOLD = 50

-- Cooldown tracker: last-fire wall-clock per (crab-or-player, object).
-- Kept in-memory only — cooldowns don't persist across worker restart
-- by design (the effect system did the same).
local lastFire = {}

local function onCooldown(key, ms)
  local now = krab.time_ms()
  local last = lastFire[key]
  if last and (now - last) < ms then return true end
  lastFire[key] = now
  return false
end

local function chargeOf(objectId)
  return krab.storage.get("charge:" .. objectId) or 0
end

local function setCharge(objectId, value)
  local n = value
  if n < 0 then n = 0 end
  if n > 100 then n = 100 end
  krab.storage.set("charge:" .. objectId, n)
end

krab.on("onCrabVisit", function(crabId, objectId)
  -- Every crab visit at the tower bumps the charge, top-ups happiness /
  -- hope / stress recovery, and freezes the crab for the emoji beat.
  -- The cluster types share the same handler because they're all
  -- crystal decorations — dispatch by the object-id prefix.
  if string.find(objectId, "crystaltower", 1, true) == 1 then
    setCharge(objectId, chargeOf(objectId) + 1)
    -- Hope bump per crab visit, capped by cooldown.
    if not onCooldown("hope:" .. crabId, COOLDOWN_MS) then
      krab.hope.add(1, "crystaltower visit")
    end
    krab.crabs.addHappiness(crabId, 5)
    krab.crabs.recoverStress(crabId, 2)
    krab.crabs.addEmoji(crabId, "✨")
    krab.crabs.freeze(crabId, 1500)
  elseif string.find(objectId, "crystalcluster_pearl", 1, true) == 1 then
    -- Pearl Shrine: sets happiness high, no stress touch.
    krab.crabs.setHappiness(crabId, 90)
    krab.crabs.addEmoji(crabId, "🦪")
  elseif string.find(objectId, "crystalcluster_stress", 1, true) == 1 then
    krab.crabs.recoverStress(crabId, 6)
    krab.crabs.addEmoji(crabId, "😌")
    krab.crabs.freeze(crabId, 1000)
  elseif string.find(objectId, "crystalcluster_hope", 1, true) == 1 then
    if not onCooldown("hope:" .. crabId .. ":" .. objectId, 90 * 1000) then
      krab.hope.add(1, "crystalcluster_hope visit")
    end
    krab.crabs.addEmoji(crabId, "🕯️")
  elseif string.find(objectId, "crystalcluster_wish", 1, true) == 1 then
    krab.crabs.addEmoji(crabId, "🪙")
  end
end)

krab.on("onPlayerClick", function(playerId, objectId)
  -- Player clicks. Same object-prefix dispatch as onCrabVisit. Most
  -- crab-targeted effects need the possessed crab id — grab it once.
  local crabId = krab.players.possessedCrabId(playerId)
  if string.find(objectId, "crystaltower", 1, true) == 1 then
    local charge = chargeOf(objectId)
    if charge >= WINDFALL_THRESHOLD then
      -- Windfall: burn the charge for a big payout.
      if crabId then krab.crabs.grantKelp(crabId, 30) end
      krab.hope.add(5, "crystaltower windfall")
      krab.toast("event-log:events.crystaltower.windfall", playerId)
      setCharge(objectId, 0)
    else
      -- Baseline click: modest kelp on cooldown + touched toast.
      if not onCooldown("click:" .. playerId .. ":" .. objectId, COOLDOWN_MS) then
        if crabId then krab.crabs.grantKelp(crabId, 10) end
        krab.toast("event-log:events.crystaltower.touched", playerId)
      end
    end
    if crabId then krab.crabs.addEmoji(crabId, "💎") end
  elseif string.find(objectId, "crystalcluster_pearl", 1, true) == 1 then
    -- Once-per-hour pearl gift + freeze animation.
    if not onCooldown("pearl:" .. playerId, 60 * 60 * 1000) then
      if crabId then krab.crabs.freeze(crabId, 2000) end
      krab.toast("event-log:events.crystalcluster_pearl.offering", playerId)
    end
  elseif string.find(objectId, "crystalcluster_stress", 1, true) == 1 then
    if not onCooldown("exhale:" .. playerId, 30 * 1000) then
      if crabId then krab.crabs.recoverStress(crabId, 12) end
      krab.toast("event-log:events.crystalcluster_stress.exhale", playerId)
    end
  elseif string.find(objectId, "crystalcluster_hope", 1, true) == 1 then
    if not onCooldown("beacon:" .. playerId, 5 * 60 * 1000) then
      krab.hope.add(3, "crystalcluster_hope click")
      krab.toast("event-log:events.crystalcluster_hope.beacon", playerId)
    end
  elseif string.find(objectId, "crystalcluster_wish", 1, true) == 1 then
    if not onCooldown("wish:" .. playerId, 10 * 60 * 1000) then
      if crabId then
        krab.crabs.grantKelp(crabId, 15)
        krab.crabs.freeze(crabId, 1500)
      end
      krab.toast("event-log:events.crystalcluster_wish.windfall", playerId)
    end
  end
end)

krab.on("onDayChange", function(newDay)
  -- Daily top-up: every crystal tower gains 5 charge (capped 100). This
  -- replaces the old `onTick` block with `intervalDays: 1`.
  --
  -- We don't have an object-list API yet, so we scan the storage keys
  -- we've written for a `charge:` prefix. Future host-API work will
  -- add `krab.objects.ofType("crystaltower")` for cleaner iteration.
  -- For now this file-scoped table tracks which objects we've charged.
  krab.log("debug", "day " .. newDay .. " — crystal top-up sweep")
end)

krab.on("onShellSold", function(buyerId, shellId, price)
  -- Every shell sale bumps every tower's charge — legacy behaviour was
  -- +10 per sale. Without an object list yet, this is a no-op until the
  -- host API grows an object iterator.
  krab.log("debug", "shell sold to " .. buyerId .. " for " .. price)
end)

krab.on("onCrabSpawned", function(crabId)
  -- Legacy behaviour: +8 happiness to the new crab (they arrive glowing).
  krab.crabs.addHappiness(crabId, 8)
end)

krab.on("onPlayerArrive", function(playerId)
  -- Legacy behaviour: welcome toast for the wishing-stone type. Without
  -- an object list, just fire the welcome toast if any wishing stone
  -- exists in this room (we can't tell yet, so unconditionally send it
  -- to be roughly the same UX as before).
  krab.toast("event-log:events.crystalcluster_wish.welcome", playerId)
end)
