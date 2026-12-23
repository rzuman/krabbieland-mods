-- Room-scoped script for the crystal cavern.
--
-- Fires when a player enters the cavern via the crystal tower portal
-- (see mod's `objects.json` — `crystaltower` has entersRoom set).

krab.on("onPlayerEnterRoom", function(playerId, ctx)
  krab.log(
    "info",
    "Welcome to the crystal cavern, " .. playerId
      .. " (from " .. (ctx.entryRoomId or "?") .. ")"
  )
end)
