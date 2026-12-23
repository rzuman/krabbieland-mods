-- Mod-wide entry script for the Crystal Tower example.
--
-- Runs once per VM (once per worker per mod) when the mod loads. The
-- runtime binds `krab.*` host functions before invoking this file — see
-- server/mods/SCRIPTING.md for the full host API surface.

krab.on("onModLoad", function()
  krab.log("info", "Crystal Tower mod loaded")
end)

krab.on("onDayChange", function(newDay)
  krab.log("debug", "Day rolled over to " .. newDay)
end)
