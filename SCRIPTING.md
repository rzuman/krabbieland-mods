# Mod scripting (Lua sandbox)

Mods ship Lua scripts that run event handlers on the server worker.
Scripts are sandboxed — no filesystem, no network, no ambient JS — and
interact with the game through a versioned host API named `krab.*`.

**Companion docs in this folder:**

- **Modding overview** — mod system overview (declarative
  effects + Lua, loader, manifest, distribution).
- **Rooms guide** — the room system that hosts these
  scripts. This doc covers the code layer; that doc covers the rooms
  it runs inside.

**Type declarations for `krab.*`** live in the mods scripting controller
(next to the Lua runtime). Copied into each mod folder on server boot — see
"Static analysis" below.

## Design

- **Runtime**: `wasmoon` — Lua 5.4 compiled to WASM. WASM is the
  isolation boundary. One VM per (mod, room-worker) pair — the main
  room worker and each mod-room worker each get their own VM instance
  for the same mod. Fresh VM per worker means one mod can't leak state
  between rooms except through host-mediated storage.
- **Execution model**: event-driven only. No per-tick access. Scripts
  register handlers via `krab.on(eventName, fn)`; the host dispatches
  each event with a bounded per-call time budget (10 ms soft / 100 ms
  hard, in `LUA_BUDGETS`).
- **State writes**: two paths, both host-mediated.
  1. **Host API** — typed `krab.*` functions that go through the same
     GameState mutation paths base code uses (validated, saved,
     migrated). Lua is stateless between invocations by default.
  2. **Mod-scoped key/value store** — `krab.storage.set(k, v)` /
     `.get(k)` persist to protobuf under the mod's data dir. Values
     are JSON-serialisable only.
- **Scope**: server-side only. Never runs on the client. Any effect
  clients see arrives via the existing socket layer, exactly as it
  would from server-side base game code.
- **Versioning**: `mod.json.compatVersion` declares the API level the
  mod was written against. Loader refuses mods outside the server's
  supported range.

### Rejected alternatives

- **`fengari`** (pure-JS Lua) — no WASM boundary; a mod that finds a
  way to reach `globalThis` breaks isolation.
- **QuickJS in WASM** — mods would write JS, not Lua. Larger footprint
  and it doesn't match the "sandboxed Lua" mental model.
- **V8 isolates / worker_threads per mod** — quadruples worker count,
  ruled out on cost.

## Directory layout

```
{modId}/
  scripts/
    (main)                        # mod-wide script (loaded on mod init)
    *.lua                         # additional files, imported via require()
  rooms/{roomId}/scripts/
    (main)                        # room-scoped script
    *.lua                         # room-scoped modules
```

Storage lives alongside the scripts:

```
{modId}/storage (mod-scoped store)
{modId}/storage/{room} (room-scoped store; `:`/`/` → `_`)
```

## Static analysis

Three artefacts describe the same `krab.*` surface, in three formats.
CI runs the first; the other two exist so authors get in-editor
feedback while writing scripts.

| File                                                                                                                         | Role                                                                                                                                                                                                                                                                                                  | Run by                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Mod lint script                                                                                                               | **Canonical** — walks the Lua AST via `luaparse`. Enforces (a) sandbox global allowlist and (b) positive `krab.*` field/method allowlist.                                                                                                                                                             | `bun run mod:lint` in CI (CI workflow) |
| `krab` declarations (canonical); copied into each mod folder on server boot | LuaCATS type annotations for `lua-language-server`. Powers VS Code autocomplete + type-checking — opening a mod folder in VS Code with the Lua extension picks up the copy automatically, no workspace config needed. The repo-root Lua language-server config points at the canonical for editing this repo directly. | Editor LSP if the author installs it                  |
| Luacheck config                                                                                                              | Optional editor-side companion for authors running `luacheck` locally.                                                                                                                                                                                                                                | Editor / local CLI                                    |

**Adding a host-API method requires editing all three.** Convention,
not enforcement — but the CI linter fails the moment an unallowlisted
call ships, so drift surfaces immediately.

The linter also has a self-test in the unit tests
covering positive cases (every allowed `krab.*` call) and negative
cases (`os.execute`, `_G` write, `require`, `debug.traceback`, typoed
`krab.crabs.grantKelps`, unknown `krab.wallet`, sub-access on
callables).

## Host API surface (v1)

Every function's TypeScript signature is in
the mods scripting types; the runtime bindings that expose them
to Lua live in the runtime's `bindHostTable`.

### Handler registration + logging

- `krab.on(event, fn)` — register a handler. Unknown event names emit
  a warning and are dropped.
- `krab.log(level, message)` — `level ∈ "debug" | "info" | "warn" |
"error"` (anything else coerces to `"info"`). Rate-limited to 100
  lines/sec per mod; excess is dropped with a summary line.
- `krab.toast(messageKey, playerId?)` — event-log toast. Without
  `playerId` it's room-wide; with it, targeted at one player's socket.
  Must be an i18n key — the mod's locale bundle resolves it.
- `krab.time_ms()` — wall-clock ms since epoch. Prefer over any
  private timing tricks (the sandbox strips `os.*`).
- `krab.text(key, params?)` — resolve an i18n key from the mod's own
  locale bundle (English) and fill `{{param}}` placeholders. `key` is
  `"ns:dotted.path"` or a bare path in `game`. For text the server shows
  verbatim (crab speech via `krab.crabs.say`); the server runs no i18n.

### Storage

Both scopes are backed by protobuf savefiles on disk (see
the savefile docs), autosaved by the same scheduler that runs
base savegames.

- `krab.storage.get(key) → LuaStorageValue?`
- `krab.storage.set(key, value)`
- `krab.storage.delete(key)`
- `krab.storage.roomGet(key) → LuaStorageValue?` &nbsp;— room-scoped
- `krab.storage.roomSet(key, value)`
- `krab.storage.roomDelete(key)`

Values must be JSON-round-trippable (`nil | boolean | number | string
| array | table<string, …>`). Missing keys return `nil`, not an error,
so `local n = krab.storage.get("k") or 0` is the idiomatic read.

The store is the mod's own savefile: it is loaded before the mod's scripts
run (so `onModLoad` sees last session's values), saved ~2 s after a write
and on shutdown, and only the scopes that changed are rewritten. Every
room worker running the mod loads the same mod-wide file; if several write
mod-wide keys, the last flush wins. See the savefile docs.

### Crabs

Every call no-ops silently if the crab id doesn't resolve. Numeric
amounts are clamped inside the runtime — out-of-range values become
the nearest legal value rather than throwing.

- `krab.crabs.addHappiness(crabId, amount)` — delta clamped `[-50,
+50]`, result clamped `[0, 100]`.
- `krab.crabs.setHappiness(crabId, amount)` — absolute, clamped `[0,
100]`.
- `krab.crabs.grantKelp(crabId, amount)` — delta clamped `[-100,
+100]`, savings never go below 0. Not a purchase: it takes no sales tax.
- `krab.crabs.charge(crabId, price) → boolean` — a purchase: takes `price`
  kelp plus the island's sales tax at the current rate (the tax goes to the
  treasury). Price clamped `[0, 10000]`. `false`, with nothing taken, when
  the crab doesn't resolve or can't cover price plus tax. Use this for any
  sale to a crab instead of `grantKelp(-price)` plus a deposit.
- `krab.crabs.recoverStress(crabId, amount)` — routes through
  `BurnoutController.recoverStressAtSpa`. Clamped `[0, 50]`.
- `krab.crabs.addEmoji(crabId, emoji)` — sets the floating emoji and
  broadcasts to all clients. Empty or >8-char strings are rejected.
- `krab.crabs.freeze(crabId, ms)` — locks the crab in its current
  interaction. Clamped `[0, 30_000]`.
- `krab.crabs.setHunger(crabId, value)` — absolute, clamped `[0, 100]`
  (0 = just ate). Lowering it stamps the crab's last-meal time.
- `krab.crabs.say(crabId, text)` — add a line to the crab's speech /
  message history. Trimmed; rejected if empty or over 200 characters.
- `krab.crabs.spawn(characterId, position) → CrabId?` — spawn a new
  crab from a character id. `characterId` is either a base id (e.g.
  `"young-crab"`) or a mod-declared id (`"mod:{modId}/{name}"`).
  `position` is either `{ x = …, y = …, z = … }` or the array
  `{ x, y, z }`. Fires `onCrabSpawned` the same way baby births do.
  Returns `nil` if the character id doesn't resolve or the position
  is malformed. See "Declaring characters" below for how a mod
  contributes new character ids.

- `krab.crabs.info(crabId)` — read-only `{ characterId, jobId?,
isEmployed, homeless, hunger, savings, ownsShell }`, or `nil`.
  `ownsShell`: wears a shell it owns (not homeless, not a tenant).
- `krab.crabs.list()` — ids of every crab in the room.
- `krab.crabs.census()` — `{ total, homeless, avgHungerRatePerSecond,
hungerThreshold }` for the room.
- `krab.crabs.setEmployed(crabId, employed) → boolean` — mark a crab as
  having a job (or not).
- `krab.crabs.pay(crabId, amount) → boolean` — wages: kelp, clamped
  `[0, 10000]`. The island's income tax (set by the treasury workers) is
  withheld into the community treasury, exactly like a job wage. `false`
  when the crab doesn't resolve (left the island).

`grantKelp` goes through the crab's own kelp helpers, so charges and
payouts count towards the possessing player's kelp earned/spent stats.

### Room, panels and sound

- `krab.room.isModRoom() → boolean` — this is a mod's own room rather
  than a base-game room.
- `krab.room.featureFlag(id) → boolean?` — the room's setting for a
  feature flag (`FeatureId` value): `true` / `false`, or `nil` when the
  room config doesn't set it.
- `krab.ui.setCatalogue(objectType, catalogue) → boolean` — publish the
  catalogue panel a click on `objectType` opens (a type this mod
  provides, `click: "open-panel"`, no built-in panel). Replaces the
  previous one; republish after every change. Buttons arrive as
  `onCatalogueAction`. See the modding guide's _Catalogue panels_ section.
- `krab.ui.setCatalogueOverlay(playerId, objectType, overlay) → boolean`
  — one player's own view of a panel this mod published: `{ noteKey?,
items = { [itemId] = { badgeKey?, ownedCount?, blockedKey? } } }`.
  `blockedKey` disables that player's buy button and says why. Sent to that
  player only (`mod:{modId}:catalogue:overlay`) and not kept by the room:
  send it from `onPlayerClick` (the click that opens the panel) and after
  each of their actions. See the modding guide's _Catalogue panels_ section.
- `krab.sound.play(sfxId, crabId, playerId?)` — play a base sound effect
  at a crab; `playerId` is the player whose own action caused it.

### Objects

Objects the script puts in the world while the room runs — a stall that
turns up once a week, a vendor beside it.

- `krab.objects.spawn(type, position, rotation?, opts?) → objectId?` — an
  object of a type this mod provides. `opts`: `snap = { minDistance,
maxDistance, clear?, margin?, ignore? }` (move it to the nearest walkable
  ground that far from `position`, in world units, up to 60 — e.g. a vendor
  next to its stall; with `clear` it keeps out of other objects' footprints
  — interaction circle, collision box or type collider, at least 1; the ids
  in `ignore` don't count — preferring a spot with `margin` more room free,
  else a clear one, else the least-overlapping one, so it always lands
  while walkable ground is in reach),
  `interactionRadius`
  (0.5–10), `interactionDelay` (0–60 s), `collisionSize = { width, height,
depth }`. At most 32 per mod at once. `nil` when refused.
- `krab.objects.remove(objectId) → boolean` — only objects this mod spawned.
- `krab.objects.list(type?)` — this mod's spawned objects: `{ id, type,
position, rotation }`.

Spawns are ordinary world objects (synced, rendered, clickable, crab
targets) but **not saved**: after a restart the room has forgotten them.
Keep your own record in `krab.storage` and spawn them again in `onModLoad`.
Disposing the runtime removes them.

### Shells

- `krab.shells.addDecoration(crabId, decorationId) → boolean` — put one of
  this mod's decorations (decorations list entries, plain or `mod:{modId}/…` id)
  on the shell the crab wears, if the crab owns it. Keeps the shell's other
  looks; saved straight away. `false` for a homeless crab, a tenant, an
  unknown decoration or one already on the shell — charge only after it
  returns `true`. See the modding guide's _Shell decorations_ section.
- `krab.shells.hasDecoration(crabId, decorationId) → boolean` — read-only:
  is that decoration already on the shell the crab wears. Same id forms;
  `false` for a homeless crab or another mod's decoration. Check it before
  charging, so a refused `addDecoration` never costs the crab anything.

### World + treasury

- `krab.world.gameDay()` — the room's current game day.
- `krab.world.clock()` — game minutes since day 0; unlike the minute of
  the day it keeps counting across midnight, so time timers on it.
- `krab.world.secondsPerGameDay()` — real seconds one game day lasts.
- `krab.world.isTypeLocked(type) → boolean` — the object type is still
  locked (story progress) in this room.
- `krab.world.jumpToDay(day) → boolean` — **admins only**: works inside an
  `onAdminAction` handler and is refused anywhere else. Sets the clock to
  the last tick before `day` starts (and unfreezes it), so the next tick
  runs the ordinary day change into `day` — daily systems and every mod's
  `onDayChange`. The days in between are skipped, not simulated. `false`
  for a day that isn't in the future.

### Admin buttons

- `krab.admin.setActions(actions)` — buttons on this mod's card in the
  KrabbieMatrix **Mods** tab, shown to admins in this room: `{ { id,
labelKey, params? } }` (`params` fills the label's `{{placeholders}}`).
  Replaces the previous ones; republish when a label changes. A press
  arrives as `onAdminAction(playerId, actionId)` — only for a button the
  mod published. The snail market's "jump to the next market" is the
  example.
- `krab.treasury.deposit(amount, reason)` — pay into the community
  treasury, clamped `[0, 10000]`. This mints kelp; a crab's payment should
  go through `krab.crabs.charge`.
- `krab.treasury.rates() → { sales, income, property }` — the island's
  current tax rates in percent, read-only. `nil` when the room has no
  treasury.

### Town-hall policy vote

The town-hall mod owns the vote's timer and tally from `onGameTick`. The
server keeps the ballots, the vote's state and what a passed policy does.

- `krab.policy.state()` — the open vote's tally: `policyId`, `votesFor`,
  `votesAgainst`, `totalVotes` (abstentions excluded), `endsAt` (game
  minute). Nil when no vote is open or policy voting is off in the room.
- `krab.policy.resolve(passed, nextVoteInDays)` — closes the open vote once
  `endsAt` has passed. `nextVoteInDays` is clamped `[0.01, 30]`. Returns false
  if nothing closed (no vote, or the window hasn't ended).

### Community hope

- `krab.hope.add(amount, reason)` — delta clamped `[-20, +20]`.
  `reason` is a short human string that shows up in the hope-log.

### Crab actions

- `krab.crabActions.register(def) → actionId?` — register (or replace) a
  crab AI action owned by this script. `def` is a data action as in
  the object definitions (`id`, `targetType`, `advertises`, `requires`,
  `durationSeconds`, `cooldownSeconds`, `gatingFlag`, `interrupts`,
  `minDurationSeconds`, `duty`, `perCrab`, `preferences`, `metric`,
  `onArrive`; see the modding guide's _Crab AI actions_ section); the target type must
  be one this mod provides. Returns `mod:{modId}/{id}`, or nil when the
  declaration is invalid. Crabs pick it like any action; when one commits,
  `onCrabActionPlan` plans it (or declines), and on arrival `onCrabAction`
  gets the plan's `details`. Offered only while the script handles
  `onCrabAction`; removed when the runtime is disposed.
- `krab.crabActions.setReady(actionId, crabId, at)` — for a `perCrab`
  action this script registered: `crabId` may take it from
  `krab.world.clock()` minute `at` on; `at` nil → no longer. Registering
  the action (again) starts with nobody ready.

### Game guide characters

`krab.guide.setCharacters(list)` adds characters to the game guide's
Characters page. Each entry has the same fields as `guide-characters.json`
(see `KrabGuideCharacter` in `krab.d.lua`). The list replaces this room's
entries for the mod, so send the whole list after each change. The entries
stay on the guide after the room closes until another room or the same room
sets a new list. A base character with the same id is never replaced.

A mod can also ship `guide-characters.json` (`{ "characters": [...] }`).
Those entries are on the guide whether or not a room is running. A mod that
is off in a room still shows its file entries; this is a known gap.

### Players

- `krab.players.possessedCrabId(playerId) → CrabId?` — the crab a
  player is currently driving in this room, or `nil`.
- `krab.players.error(playerId, message)` — show the player an error
  (e.g. a refused purchase). Truncated to 200 characters.

### Quests

- `krab.quests.track(crabId, objectiveType, result) → boolean` — credit one
  unit of a quest objective the script itself observed happening (for
  example the restaurant mod calls
  `krab.quests.track(crabId, "buy_food", { kind = "target", objectType = "restaurant", action = item.id })`
  when a meal is served to a possessed crab). `result` describes what
  happened and is saved on the objective when this credit completes it, so
  quest saves record the outcome, not just the tick. Accepted shapes:
  - `{ kind = "amount", amount = n }` — a number (finite), e.g. kelp earned.
  - `{ kind = "target", objectType = "...", objectId = "...", action = "..." }`
    — what the crab acted on; every field is optional and each string is
    kept up to 200 characters.

  A missing or malformed `result` is refused with a warning in the server
  log and the credit is not applied. Credit lands only when one of the
  crab's active quests is currently on an objective of that type, so a
  call for any other objective is a no-op. Returns `true` when credited.
  `objectiveType` must be in the host allow-list
  (`MOD_TRACKABLE_OBJECTIVE_TYPES`; today only `"buy_food"`); other types,
  unknown crab ids and calls outside a room return `false`. Quest
  objectives a mod can't credit this way are still driven by the base game.

### NOT exposed

The runtime clears these at VM boot (in addition to whatever wasmoon
strips by default):

```
io, os, debug, package, loadfile, dofile, loadstring, load, require
```

Also unavailable: `_G`, `_ENV`, `rawget`, `rawset`, `getfenv`,
`setfenv`, `collectgarbage`, `newproxy`, other mods' storage, direct
socket emit, writes to base savefiles.

`bun run mod:lint` fails any script that reaches for the stripped
names, so authors see the error at author-time rather than as a silent
nil at runtime.

## Event surface

Events are the `LuaEvent` enum in the mods scripting types.
Enum values are the exact wire strings passed to `krab.on(...)` in
Lua — Lua has no way to reference the TypeScript enum, so the wire
string is the source of truth. Renaming a value is a breaking mod-API
change.

| Wire name           | Fires when                                                                                                                                     | Handler signature                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `onModLoad`         | Once per VM when the mod is first loaded (or hot-reloaded).                                                                                    | `fun()`                                                                    |
| `onRoomLoad`        | Once per VM when the attached room boots.                                                                                                      | `fun()`                                                                    |
| `onPlayerEnterRoom` | A player joins this room via initial connect, reconnect, or room switch.                                                                       | `fun(playerId, { entryRoomId? })`                                          |
| `onPlayerLeaveRoom` | A player leaves this room (disconnect or room switch).                                                                                         | `fun(playerId, { exitRoomId? })`                                           |
| `onPlayerClick`     | A player clicked a mod-owned object in this room. Base objects don't fire this.                                                                | `fun(playerId, objectId)`                                                  |
| `onCrabVisit`       | A crab (not a player) finished its idle at a mod-owned object. Fires from `StructureInteractionController`.                                    | `fun(crabId, objectId)`                                                    |
| `onCrabSpawned`     | A crab was added to the room (migration arrival or baby birth).                                                                                | `fun(crabId)`                                                              |
| `onShellSold`       | A shell was sold. Only reachable in rooms where the housing market runs (i.e. not in mod rooms with the default system disabled).              | `fun(buyerCrabId, shellId, price)`                                         |
| `onPlayerArrive`    | Any player connect (initial or reconnect). Distinct from `onPlayerEnterRoom` — arrive fires on every connect.                                  | `fun(playerId)`                                                            |
| `onQuestComplete`   | A quest completed by a player in this room. Both base and mod-declared quests.                                                                 | `fun(playerId, questConfigId)`                                             |
| `onDayChange`       | Day rollover — fires after base controllers on the tick where the day advances.                                                                | `fun(newGameDay)`                                                          |
| `onGameTick`        | Once per game-clock update, after policy voting ran. Cheap: check your own timer and return. Handler receives the game time (minutes). | `fun(gameTime: number)` |
| `onCustomEvent`     | Mod-emitted custom event (scoped to the mod).                                                                                                  | `fun(name, payload)`                                                       |
| `onCrabAction`      | A crab finished a crab action this mod declared (`crabActions[]` hook or data action). Only the declaring mod receives it.                     | `fun(crabId, actionId, objectId, details)`                                 |
| `onCrabActionPlan`  | A crab is committing to a crab action this script registered (`krab.crabActions.register`), before it walks. The handler **returns** the plan. | `fun(crabId, actionId, objectId) → { duration?, details? } \| true \| nil` |
| `onCatalogueAction` | A player pressed a button in a catalogue panel this mod published: `buy`, or `edit` (owner controls). Only that mod receives it; it decides.   | `fun(playerId, objectType, itemId, action, { crabId?, enabled?, count? })` |
| `onCrabWorkDone`    | A crab finished a workpool shift.                                                                                                              | `fun(crabId)`                                                              |
| `onAdminAction`     | An admin pressed one of this mod's KrabbieMatrix buttons (`krab.admin.setActions`). Runs in an admin context (`krab.world.jumpToDay` allowed). | `fun(playerId, actionId)`                                                  |

Dispatch is synchronous per event, sequential across handlers within
an event.

`onCrabAction` is dispatched **synchronously into the declaring mod only**
(`LuaRuntime.dispatchSync` through the Room's bridge on GameState): the
handler's changes — kelp, hunger, stock — are applied before the crab
picks its next action. A handler that yields is reported and its work
after the yield is not awaited. The handler owns the action's outcome;
`details` is what the action's plan returned (`{ itemId }` for the
restaurant's `eat-at-restaurant`), empty otherwise. A hook or a
script-registered action only counts while its mod's runtime handles
`onCrabAction` in that room — a missing or kill-switched handler switches
it off rather than leaving crabs at a counter nothing serves. If a handler exceeds the hard budget the runtime disables
the mod for the worker's lifetime; other rooms keep running.

## Architecture

### Runtime (`LuaRuntime`)

The Lua runtime — one
`LuaRuntime` instance per (mod, room). Owns:

- The wasmoon `LuaEngine` (32 MB memory cap via `setMemoryMax` +
  `traceAllocations: true`; `functionTimeout: 100`).
- The `krab.*` binding table, injected as a global.
- The handler map (`event → [{info, fn}]`).
- The context stack — each dispatch pushes a `LuaHostContext` before
  invoking a handler so the same JS closures serve any mod's VM.
- Metrics (`LuaRuntimeMetrics`) — dispatch count, error count, total
  time, and the kill-switch flag.

Constructed via `LuaRuntime.create(modId, roomId, room)` (async because
wasmoon's `LuaFactory.createEngine()` is async). On boot the runtime
strips forbidden globals via a `doString` before any user script runs.

### Room integration

`Room` owns `luaRuntimes: Map<modId, LuaRuntime>` and calls
`dispatchLuaEvent(event, ...args)` at every event source:

| Event                     | Fired from                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `onModLoad`, `onRoomLoad` | `Room.initializeLuaRuntimes` (during Room boot)                                                                                              |
| `onPlayerArrive`          | `Room.addPlayer`                                                                                                                             |
| `onPlayerEnterRoom`       | `Room.importCrabFromRoomSwitch`                                                                                                              |
| `onPlayerLeaveRoom`       | `Room.exportCrabForRoomSwitch`                                                                                                               |
| `onPlayerClick`           | `InteractionClickHandler.handleInteractionClick`                                                                                             |
| `onDayChange`             | `GameState.updateDay`                                                                                                                        |
| `onCrabAction`            | `completeHookedCrabAction` (hooked actions' arrival) and mod data actions' `execute`, via `GameState.modLuaBridge`                           |
| `onCrabActionPlan`        | `CrabAIController` committing a crab to a script-registered action (the action's `commit` step), via `GameState.modLuaBridge.requestFromMod` |
| `onCatalogueAction`       | `handleModCatalogueAction` (socket event `mod:{modId}:catalogue:action`), via `GameState.modLuaBridge`                                       |
| `onCrabWorkDone`          | `CrabAIController` workpool completion, via `GameState.queueLuaEvent`                                                                        |
| `onAdminAction`           | `handleModAdminAction` (socket event `mod:{modId}:admin:action`, admins only), via `GameState.modLuaBridge.dispatchAdminAction`              |

Events fired from controllers that don't hold a Room reference
(`MigrationController`, `StructureInteractionController`,
`ShellLifecycleController`, `GameState.spawnBabyCrab`) use
`GameState.queueLuaEvent(LuaEvent.X, [...])`; Room drains the queue
each tick.

### Kill switch

`LuaRuntime.recordError()` bumps the error count. Reaching
`LUA_BUDGETS.errorRateMaxCount` (5) disables the runtime for the
worker's remaining lifetime. Dispatch also disables the runtime if
any handler exceeds `perDispatchHardMs` (100 ms). Disabled runtimes
no-op on dispatch until the worker restarts.

## Examples

The reference mod is `example-crystal-tower`. Its full
gameplay loop is authored in its crystal-tower script in ~110 lines
of Lua — visit + click behaviour for four cluster types plus the
main tower windfall meter, with cooldown tracking via
`krab.storage.*`.

```lua
-- main script
krab.on("onModLoad", function()
  krab.log("info", "Crystal Tower mod loaded")
end)

krab.on("onDayChange", function(newDay)
  krab.log("debug", "Day rolled over to " .. newDay)
end)
```

```lua
-- crystal-tower script (excerpt)
krab.on("onCrabVisit", function(crabId, objectId)
  if string.find(objectId, "crystaltower", 1, true) == 1 then
    local charge = (krab.storage.get("charge:" .. objectId) or 0) + 1
    krab.storage.set("charge:" .. objectId, math.min(charge, 100))
    krab.crabs.addHappiness(crabId, 5)
    krab.crabs.addEmoji(crabId, "✨")
    krab.crabs.freeze(crabId, 1500)
  end
end)
```

## Non-goals

- **Client-side Lua** — server-only. Cosmetic effects still call a
  host function that emits a socket message.
- **Cross-mod communication** — mods can't call each other's
  functions, share storage, or emit events into another mod's VM.
- **Custom protobuf schemas** — storage is `map<string, json-value>`.
- **Per-tick handlers** — event-driven + `onDayChange` only. Ambient
  behaviour uses object animations, not Lua.
- **Lua debugging protocol** — no attach-a-debugger workflow. Debug
  via `krab.log()` and the admin per-mod error viewer.
- **Migrations for mod storage** — mods manage their own storage
  shape for now. If it becomes a pattern we'll add `onMigrate` later.

## Test points

1. **Boot** — `bun run server:dev` boots with the demo mod; log shows
   `[Lua example-crystal-tower] Loaded N script(s) into runtime`.
2. **Sandbox is real** — `bun run mod:lint` rejects `io.open` /
   `os.getenv` / `require("fs")` / `debug.getinfo`. The runtime also
   strips them at VM boot as a second layer.
3. **Event dispatch** — enter the crystal cavern; toast appears with
   locale-resolved text; `onCrabVisit` fires each time a crab idles
   at a cluster.
4. **Storage round-trip** — accumulate charge; restart server; new
   click still fires the windfall path (charge persisted through
   the mod storage savefile).
5. **Time budget** — a `while true do end` handler is hard-killed at
   `perDispatchHardMs`, mod disabled for the worker lifetime, error
   logged.
6. **Memory cap** — a script allocating past 32 MB triggers a wasmoon
   error; disable path fires; other mods keep running.
7. **Hot-reload** — edit a script → admin hot-reload → new logic
   takes effect for new events. Existing mod storage preserved.
8. **compatVersion gating** — a mod with newer `compatVersion` than
   the server supports is refused at load with a clear error.

## Failure modes

- **Infinite loop at load** — top-level execution has a stricter
  budget (`LUA_BUDGETS.topLevelLoadHardMs`, 1000 ms). Exceeded → mod
  fails to load, admin UI shows the error.
- **Handler crashes repeatedly** — first crash logged; five crashes
  within the error window disables the mod for the worker's remaining
  lifetime. Other rooms unaffected.
- **wasmoon WASM missing** — deploy pipeline must include the wasm
  asset. Server startup fails closed with a clear error rather than
  silently "mods disabled".
- **Non-JSON `storage.set` value** — host API validates at the
  boundary; Lua sees a runtime error the script can pcall.
- **Log spam** — 100-line/sec per-mod cap; excess dropped with a
  one-line summary.
- **Two mods handle the same event** — both fire, in load order.
  Neither can suppress the other.
- **Mod removed mid-flight** — dispatch drains before VM disposal.
  In-flight handlers complete (or hit their budget).
