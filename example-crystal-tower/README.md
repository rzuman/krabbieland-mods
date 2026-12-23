# Example: Crystal Tower

Reference mod demonstrating the Krabbieland modding system. See
`server/mods/README.md` for the full design,
`server/mods/SCRIPTING.md` for the Lua sandbox, and
`server/mods/ROOMS.md` for the mod-declared room.

## The shrine

A working gameplay loop scripted in Lua (`scripts/crystaltower.lua`).
One Crystal Tower at the centre, with four specialised cluster shrines
orbiting it. Each shrine is a different object type — same GLB, distinct
behaviour — so players have a real reason to visit each one.

```
              [Stress Cairn 😌]
                    |
[Pearl Shrine 🦪] — [Tower 💎] — [Hope Beacon 🕯️]
                    |
              [Wishing Stone 🪙]
```

### What crabs do

Crabs naturally pilgrimage to the tower (high `baseWeight: 1.4`). When
they arrive, the tower hums: each visit boosts the visiting crab's
happiness, recovers a little stress, plays a contemplation pause
(`freezeCrab`) with a sparkle ✨ emote, and once a minute lifts community
hope by 1 (per-crab cooldown stops the same crab from repeat-pumping).

The four clusters each pull crabs aside for a different reason:

| Cluster          | Crabs get                                 |
| ---------------- | ----------------------------------------- |
| 🦪 Pearl Shrine  | absolute happiness reset to 90 + 🦪 emote |
| 😌 Stress Cairn  | -6 stress + 😌 emote + 1s freeze          |
| 🕯️ Hope Beacon   | +1 hope (90s cooldown shared) + 🕯️ emote  |
| 🪙 Wishing Stone | 🪙 emote (greedy crabs eyeing it)         |

#### Seeking the cairn on purpose

The visits above happen when a crab wanders by. The Stress Cairn also
gives stressed crabs a _reason_ to go there: `crabActions[]` in
`objects.json` declares `meditate-at-cairn`, which the crab decision
engine weighs against everything else a crab could do. Once a crab's
Stress urgency is at least 0.4 it may walk to the nearest cairn, sit for
4 s, recover 10 stress and show 😌 — at most once per 5 minutes per crab.
See `server/mods/README.md` → _Crab AI actions_.

### What players do

Possess a crab and click a shrine. Each does something different and has
its own cooldown, so you can rotate through them:

| Shrine           | Click reward                                                     | Cooldown              |
| ---------------- | ---------------------------------------------------------------- | --------------------- |
| 💎 Crystal Tower | +10 kelp + chime + toast (always); **windfall** when full charge | 60s per player        |
| 🦪 Pearl Shrine  | spawn 1 `pearl_common` nearby + 2s reverence freeze + toast      | 1 hour per player     |
| 😌 Stress Cairn  | -12 stress on possessed crab + 🌬️ exhale + toast                 | 30s per player        |
| 🕯️ Hope Beacon   | +3 community hope + ceremonial sound + toast                     | 5 minutes per player  |
| 🪙 Wishing Stone | +15 kelp + cash sound + 1.5s freeze + toast                      | 10 minutes per player |

The point of the cooldowns isn't to nag — it's to make the cluster choice
matter. Need a pearl? Pearl Shrine, but not for another hour. Need
quick kelp? Tower (small but frequent) or Wishing Stone (big but rare).
Crab burning out? Stress Cairn. Community demoralised? Hope Beacon.

### The charge meter (per-instance state via krab.storage)

Every crab visit to the tower adds **+1 charge** (capped at 100). The
charge lives in the mod's Lua-side key/value store —
`krab.storage.set("charge:<objectId>", n)` — which persists to protobuf
under `server/mods/example-crystal-tower/storage.pb`. Restart-safe.

When a player clicks the tower with **charge ≥ 50**, the `onPlayerClick`
Lua handler fires the windfall chain before the regular click reward:

```lua
krab.on("onPlayerClick", function(playerId, objectId)
  local crabId = krab.players.possessedCrabId(playerId)
  if string.find(objectId, "crystaltower", 1, true) == 1 then
    local charge = chargeOf(objectId)
    if charge >= WINDFALL_THRESHOLD then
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
  end
end)
```

Result: charged tower → +30 kelp, +5 community hope, celebration toast,
meter resets. Empty tower → +10 kelp on cooldown, that's it. Players
who time their visit to a busy pilgrimage (more crabs → faster charge)
get the windfall; impatient players still get the small grant.

The full loop (all four cluster types + tower + day-tick + shell-sold +
crab-spawned + player-arrive) lives in ~110 lines of Lua and doesn't
touch server code. The runtime enforces the sandbox: no filesystem, no
network, no `os.*`, no `require`, bounded time budget per handler.
`bun run mod:lint` catches sandbox breaches at author-time.

## How it loads

1. The server scans `server/mods/*` on startup; the controller at
   `server/src/game/controllers/mods/` runs `ensureModsLoaded()` once per
   worker thread (idempotent across the worker).
2. Validation runs: manifest schema, object/model field shapes, asset path
   sanity, collider/scale clamping, instance type cross-checks.
3. The merged registry is broadcast to every connecting client via the
   `MODS_LOADED` socket event. The wire payload strips server-only fields
   (placements come through the regular world-state stream).
4. Each room worker calls `buildModGameObjects(savedObjects)` during world
   init and pushes the result into `gameObjects`. Per-instance `rotation`
   is encoded in `data.rotation` (the convention shared with all other
   moveable structures).
5. The client renders mod objects through the existing `MoveableObject`
   fallback in `renderGameObject()`.

## Where instances live

Mods own their placements. Each mod ships a single `instances.json` with
a flat list of placements that apply to every room the mod is enabled in.
This means:

- Removing the mod folder removes its objects from the world cleanly.
- Mods can ship default placements as part of their distribution.
- `data/{roomId}/objects.pb` stays untouched by mod content.

If an admin moves or rotates a mod-placed object in-game, the new state is
saved to the room's `objects.pb` (keyed by instance id) and overrides the
mod's default. Removing the mod still removes the object — `objects.pb`
only holds overrides, not standalone instances.

## Tooling

This folder is a self-contained mod package with its own `package.json`:

```
bun run validate                # validate this mod
bun run validate ../some-mod    # validate any sibling mod
bun run scaffold my-new-mod     # create a sibling mod
```

The scripts under `scripts/` reuse the same `parsers.ts` the server runs at
startup, so a clean validation here matches what the server will do.

External tooling:

- `GET /api/mods` → JSON listing of every loaded mod (id, name, version,
  counts, asset URL prefix). Useful for admin UIs and `curl`-driven sanity
  checks.
- The Krabbie Matrix panel has a Mods tab listing the same data with
  per-mod object/model breakdowns.

## Limits enforced by the loader

- `colliderSize` clamped to [0.05, 50]
- `modelScale` clamped to [0.01, 100]
- `baseWeight` clamped to [0, 5]
- `defaultIdleDuration` clamped to [0, 600] seconds
- `path` must be relative and inside the mod folder (no `..` escapes)
- Object IDs that collide with the base game or other mods are skipped
- Instances referencing types this mod did not register are skipped
