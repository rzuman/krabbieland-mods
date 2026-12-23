-- Room-scoped: spawn the crystal-cavern's resident mage crabs on first
-- boot. Gated on the actual live crab count (via `countByCharacter`)
-- rather than mod storage — the count persists through `crabs.pb`
-- across restarts, while `krab.storage.*` is currently in-memory only.

local MAGE_ID = "mod:example-crystal-tower/mage-crab"
local DESIRED = 2

local SPAWN_POSITIONS = {
  { x = -6, y = 1.0, z = -6 },
  { x = -10, y = 1.0, z = -10 },
}

krab.on("onRoomLoad", function()
  local existing = krab.crabs.countByCharacter(MAGE_ID)
  if existing >= DESIRED then
    krab.log(
      "info",
      "Crystal cavern already has " .. existing .. " mage(s); skipping spawn."
    )
    return
  end

  for i = existing + 1, DESIRED do
    local position = SPAWN_POSITIONS[i]
    if position == nil then break end
    local crabId = krab.crabs.spawn(MAGE_ID, position)
    if crabId ~= nil then
      krab.log("info", "Spawned mage crab " .. crabId)
      krab.crabs.addEmoji(crabId, "🔮")
    else
      krab.log("warn", "Failed to spawn mage crab — check character registration.")
    end
  end
end)
