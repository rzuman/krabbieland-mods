# Mod-declared rooms

Mods can ship their own 3D scenes — "interiors" like a crystal cavern, or
maze-shaped mini-worlds — reachable from the main beach by clicking an
entry portal object. Each mod room runs in its own worker thread, has its
own savefiles, and gets full physics + interaction from the base
game.

**Companion docs in this folder:**

- **Modding overview** — mod system overview.
- **Scripting guide** — Lua sandbox for mod-side
  logic. This doc covers the room lifecycle + switch protocol; that
  one covers the scripts running inside.

## Concepts

**A mod room is a room owned by a mod.** Namespaced id: `mod:{modId}/{roomId}`.
Data path: `rooms/{roomId}/` inside the mod folder. Runs in its own worker
alongside `default-room` — one worker per room per mod, spawned warm at
server startup.

**Room-switch is "duplicate, don't move".** When a player clicks an entry
portal:

- The **original** crab stays in the source room, un-possessed. AI resumes
  wandering.
- A **puppet** crab appears in the target room, possessed by the player.
  Same character id, same appearance, same shell — everything visual
  round-trips.
- On exit, the puppet is **destroyed**. The original crab is re-possessed
  by the player wherever the AI walked it.

This model is much simpler than moving crabs across workers: no state
integrity headaches, no "which crab am I possessing right now" ambiguity,
and — critically — the bot validator and quest system continue to see
the source room's crabs the whole time you're inside a mod room.

**Portal wiring is declarative.** Any object type with `entersRoom`
in its type definition becomes a clickable-to-enter portal. Mods set this
in their `objects.json`; the base game has `EXIT_PORTAL` for the return
trip. No custom click handlers per mod.

## Puppets

A **puppet** is what makes the "duplicate, don't move" model work. It's
not really a distinct entity type — it's a short-lived clone of a real
crab, living in a different room while the original stays put.

### Why not just move the crab

Each room runs in its own worker thread with its own physics world,
savefile, and socket connections. Actually _moving_ a crab across
workers would mean serialising every field, sending it across IPC,
deserialising, re-instantiating physics colliders, updating the
source room's crab count / ownership records / quest state / hope
calculations, and hoping nothing else was mid-flight referencing that
crab. The quest validator walking the source room would just… lose
sight of an in-flight crab. If the target worker crashed mid-transfer,
the crab would be gone.

Puppets sidestep all of that.

### Lifecycle

1. **Enter.** Player clicks a portal (e.g. the crystal-tower gateway).
   - **Source room** (`default-room`): original crab **stays where it
     is**, gets un-possessed. AI resumes. Nothing else about the
     source room changes.
   - **Target room** (`mod:example-crystal-tower/crystal-cavern`): a
     **puppet** crab appears at the room's declared spawn, possessed
     by the player. Same character id, same appearance, same shell,
     inventory snapshotted from the original.
   - Puppet id: `${originalId}__puppet__${playerId}` (e.g.
     `crab-3__puppet__player-abc`). The `__puppet__` substring is
     kept as a debugging aid; the source of truth for filtering is
     the `isPuppet: true` flag on the Crab entity.

2. **Play.** The puppet is a real Crab in the target room's
   `GameState` — the target worker's physics, click handlers, mod
   effects, Lua scripts all see it as an ordinary crab. It just has
   that funny id and the `isPuppet` flag set.

3. **Exit.** Player clicks `EXIT_PORTAL`.
   - **Target room**: puppet is **destroyed**. Any transient state on
     it (position, interaction-freeze timer, Rapier collider) is
     thrown away.
   - **Source room**: player is re-possessed by the original crab,
     wherever the AI walked it in the meantime.

### What state travels

Two categories:

- **Ephemeral to the puppet** — position inside the mod room, its
  interaction-freeze timer, its Rapier collider. Destroyed with the
  puppet, nobody cares.
- **Belongs to the player/character** — kelp balance, inventory,
  quest progress, dressing-room shell customisation. This is
  _character-level_ state, not _crab-instance_ state. The puppet is
  created carrying a snapshot of it on entry; changes flow back to
  the original on exit. Full state carry-over was a locked-in design
  decision — "inventory should be preserved here."

### The `isPuppet` flag

`Crab.isPuppet: boolean` (default `false`). Set to `true` in
`Room.importCrabFromRoomSwitch` on the newly-created puppet. Two
runtime consumers:

1. **Persistence filter.** `crabsPersistence.serialize` skips any
   crab with `isPuppet: true` before writing the crabs savefile. If a puppet
   somehow survives cleanup (worker crash, disconnect timing), the
   next server boot won't resurrect it as a phantom.
2. **Same-player purge on import.** When a player enters a mod room,
   the target worker walks existing crabs and deletes any with
   `isPuppet: true` matching the same `playerId` first. Handles
   double-entry races and orphan puppets left by prior sessions.

### Puppets are not

- **Not a shared entity.** Two players entering the same mod room get
  _their own_ puppets, keyed by playerId. Puppets don't see each
  other as their-own-original.
- **Not a save-persisted crab.** Filtered on serialize.
- **Not AI-controlled.** The puppet exists to be possessed; if the
  player disconnects mid-visit, the puppet gets destroyed too.
- **Not a way for a mod to spawn extra crabs.** Mods don't create
  puppets; the engine does, as part of `ENTER_ROOM` plumbing.
  `Room.importCrabFromRoomSwitch` is the single mint site.

### Bot + quest-validator interaction

Because the original never leaves the source room, the quest
validator walking `default-room` still sees every crab it needs to
see. A player disappearing into the crystal cavern doesn't confuse
the bot — it just sees "that crab is unpossessed now." This was a
specific requirement: the bot validator and quest system continue to
see the source room's crabs the whole time you're inside a mod room.

## Directory layout

```
{modId}/
  mod.json                              # manifest, incl. rooms[]
  objects.json                          # mod-wide type definitions
  models/*.glb                          # mod-shipped 3D models
  locales/{en,nl}/*.json                # mod-wide locale namespaces
  rooms/{roomId}/
    terrain                             # optional flat terrain
    objects.json                        # room-scoped placements
    locales/{en,nl}/*.json              # room-scoped locale namespaces
    crabs savefile                      # empty at rest (puppets don't persist)
    players savefile                    # any players currently inside
```

Both the terrain file and `objects.json` are optional. Missing terrain
→ synthesized flat plane. Missing objects.json → empty room with just
walls (from `ModRoomInterior`).

## Manifest

```json
{
  "id": "example-crystal-tower",
  "compatVersion": 2,
  "rooms": [
    {
      "id": "crystal-cavern",
      "nameLocaleKey": "mod:example-crystal-tower/crystal-cavern:name",
      "size": 10,
      "spawn": { "x": -8, "y": 0.5, "z": -8 },
      "lighting": { "preset": "interior_warm", "ambientIntensity": 0.8 }
    }
  ]
}
```

`size` is the **half-side** of the room in world units (so the room
extends from `-size` to `+size` on both x/z). `spawn` is the crab's
world position on ENTER_ROOM — used only as a fallback when the source
room doesn't specify `targetSpawn`. The full-side length ends up as
`terrainSize` in the synthesized `RoomConfig` (`size * 2`), and
`playAreaBorder = size * 2` (see the mods config
`registerModRoomConfigs`).

## Server-side flow

### Boot

1. `MainThreadCoordinator.start()` spawns the
   website worker + `default-room` worker.
2. Then `spawnModRoomWorkers()` calls `ensureModsLoaded()`, iterates
   `getLoadedMods()`, and spawns one warm worker per `mod.rooms[]` entry
   via `startRoomWorker(roomId, roomName, { modOrigin })`.
3. Each mod-room worker's `Room` boots — mod-room-ness is derived from
   the namespaced `roomId` via `isModRoomId()`, exposed as
   `room.isModRoom` / `gameState.isModRoom` getters. Tick systems check
   `RoomConfig.featureFlags[FeatureId.*]` (set false for the
   heavyweight ones by `registerModRoomConfigs`); physics, chat,
   quests, pickups, and interaction clicks are kept.

### Room-switch protocol (ENTER_ROOM)

```
Client ─ENTER_ROOM─> Website ─CLIENT_EVENT─> Source room worker
Source ─ROOM_SWITCH_REQUEST─> Main thread
Main ─ROOM_SWITCH_EXPORT─> Source
Source ─ROOM_SWITCH_EXPORT_REPLY (crab snapshot + inventory)─> Main
Main updates socketToRoom map
Main ─ROOM_SWITCH_IMPORT─> Target
Target creates puppet + applies inventory + builds worldState snapshot
Target ─ROOM_SWITCH_IMPORT_REPLY (SWITCH_ROOM payload)─> Main
Main ─SOCKET_EMIT (SWITCH_ROOM)─> Website ─> Client
```

The **source worker** on EXPORT:

- Serializes the possessed crab via `crab.getState()` (cycle-free snapshot)
- Serializes the carried shell (if any) and player inventory
- **Un-possesses** the original crab in place (`isPossessed=false`,
  `player=null`, `clearTarget()`). AI resumes wandering on the next tick.
- Drops the socket from `room.sockets`; clears `player.socketId`.

The **target worker** on IMPORT:

- Registers/upserts the player in `gameState.players`; sets `awayContext`
  with the original crab id so EXIT_ROOM can find it.
- Mints a puppet id: `${originalId}__puppet__${playerId}`.
- Purges any pre-existing puppet(s) for this player (double-entry
  safety) by walking `gameState.crabs` and deleting entries with
  `isPuppet: true` whose id or player matches the incoming
  request. See [Puppets](#puppets) for the flag design.
- `rehydrateCrab(snapshot, spawnPosition, spawnRotation, puppetId)`:
  constructs a real `Crab` instance via the class constructor, then
  overlays every scalar/array field from the snapshot (savings, size,
  custom texture, owned houses, work history, etc.).
- Sets `puppet.isPuppet=true, puppet.isPossessed=true,
puppet.player=<you>`.
- Rehydrates shells + inventory onto the room-side records.
- Installs a `WorkerSocketAdapter` in `room.sockets` so subsequent
  broadcasts and per-socket emits route through this worker's IPC.
- Builds the SWITCH_ROOM payload: `{ roomId, spawnPosition, spawnRotation,
roomConfig, worldState }` where `worldState` is a full-state snapshot.

### Room-switch protocol (EXIT_ROOM)

The mirror of ENTER, with two behavioural differences:

- **Source (mod room) on EXPORT** _destroys the puppet_ rather than
  un-possessing it — puppets don't persist, and inventory-diff already
  flowed through the snapshot.
- **Target (base room) on IMPORT** _re-possesses the original_ by
  `originalCrabId` (from `awayContext`) instead of spawning a new crab.
  The original is still there where AI walked it while you were inside;
  we just set `isPossessed=true` and `clearTarget()` so it stops.

### Persistence

`crabsPersistence.serialize` skips any crab with `isPuppet: true`. So
mod-room crabs savefile stays empty at rest — a server restart wipes any
in-flight puppets cleanly. The `__puppet__` substring in the crab id
is kept as a debugging aid (grep-ability in logs, obvious in the admin
UI) but the flag is the source of truth at runtime.

## Client-side flow

### Scene rebuild

The game index mounts `<Scene key={currentRoomId ?? 'no-room'}>`.
When SWITCH_ROOM lands and `MultiplayerContext` updates `currentRoomId`,
React unmounts the old Scene subtree entirely and mounts a fresh one.
Physics disposal, deferred model cancellations, camera state, per-frame
subscriptions — all fresh. Global UI (chat, HUD, KrabbieMatrix) lives
outside `<Scene>` and survives the switch.

### Delta-sync reset

`onSwitchRoom` handler in the multiplayer socket callbacks:

- Calls `manager.deltaSyncDecoder.reset()` — the target worker's delta
  encoder is fresh, so the client decoder must reset too or subsequent
  deltas apply to a stale baseline.
- `setRoomConfig(data.roomConfig)` — swap the room config in the isomorphic
  config store first, so downstream consumers see the new terrain size /
  physics / features when the world-state replacement lands.
- Update `roomSession.roomId` (via functional updater — preserves username
  - playerId).
- `setWorldStateGlobal(data.worldState)` — full-state replacement.

### Possession sync

The game index has a `useEffect` that watches `currentRoomId` +
`crabs` and calls `possessCrab(newId)` when the server-side possessed
crab (found by `player.playerId === me && isPossessed`) has a different
id than the client's local `possessedCrabId`. This is what makes movement
work after a switch — without it the third-person camera's
`crabs.find(c => c.id === possessedCrabId)` would return null.

### Interior chrome

`ModRoomInterior` renders when `isModRoom` is
true. Provides:

- Flat sand-colored floor at y=0 (with `CuboidCollider`)
- 4 vertical walls at the room boundary (physics + visible mesh, 6u tall)
- Warm ambient + hemisphere lights

`Scene` handles the outdoor / indoor distinction via **one**
structural swap (`isModRoom ? <ModRoomInterior /> : <TerrainGround /> +
<BoundaryWalls />`) plus DetailLevel flags. Every other beach-y
component (`Skybox`, `Sun3D`, `UnderwaterEffect`, `Starfish3D`,
`Snail3D`, `Seagull3D`, `SocialEventFlags`) is gated on
`outdoorEnabled` — no room-id awareness in Scene.

### Detail overrides (mod-declared, client-locked)

Mod rooms declare which DetailLevel flags to override in
`rooms[].detailOverrides` in the mod manifest. The client applies them on entry,
locks the KrabbieMatrix toggle for the duration, and restores the
user's prior value on exit.

```jsonc
// mod.json
"rooms": [{
  "id": "crystal-cavern",
  "size": 10,
  "spawn": { "x": -8, "y": 0.5, "z": -8 },
  "lighting": { "preset": "interior_warm" },
  "detailOverrides": {
    "outdoorEnabled": false   // no beachy stuff inside the cavern
  }
}]
```

**Lockable flags** (the closed set —
`ModRoomDetailOverrides` in the mods types):

| Flag                 | What it gates                                               |
| -------------------- | ----------------------------------------------------------- |
| `outdoorEnabled`     | Skybox, Sun3D, UnderwaterEffect, wildlife, SocialEventFlags |
| `npcsEnabled`        | Ambient wildlife + crab rendering                           |
| `pickupsEnabled`     | Pickup items in the world                                   |
| `gameObjectsEnabled` | Static structures / decor                                   |

Anything omitted from `detailOverrides` stays under user control via
the Krabbie Matrix panel. Setting a flag to `true` (not just `false`)
is legal and locks it _on_ — e.g. a chill-out room that always wants
NPC crabs even though the player normally has them off.

Implementation:

- Parser gate: `validateDetailOverrides` in the mods parsers
  (closed key allowlist, drops non-boolean values).
- Client bridge:
  `ModRoomPolicy` — reads
  the current room's overrides via `getLoadedMods()`, applies each
  flag, caches priors, restores on room switch. Publishes the locked
  set to the mod-room lock store.
- UI lock: `SettingToggleButton` in
  `SettingToggles`
  reads `useDetailFlagLocked(flag)` and renders a padlock 🔒 + disables
  the click.

### Wall-aware camera

`ThirdPersonCamera` casts a Rapier ray from the crab head to the desired
camera position each frame. If a static collider is in the way, pulls
the camera in to just before the hit (0.3u safety margin, 0.5u minimum).
Works everywhere; the maze in `crystal-cavern` is where you'll see it
most.

Mod rooms also get a tighter default zoom (2.5u) since maze corridors
are 4u wide.

## Object types inside mod rooms

Two paths for a mod to put something in its room: (1) reference the
one engine-provided primitive (`EXIT_PORTAL`), or (2) declare its own
type in `objects.json` (either GLB-backed via `modelId`, or
procedural-geometry-backed via `primitive`).

- **`EXIT_PORTAL`** — the only base `GameObjectType` mods can place
  inside their rooms. Declared in the game-object types,
  defined in the objects config, whitelisted in `seededTypes` +
  `baseTypesAllowedInRooms`. Click fires `EXIT_ROOM`. Rendered via
  `PortalObject` with `isExit=true`.

Mod-added entry portals: any mod type with `entersRoom` set to a
namespaced room id. `renderGameObject`'s `default:` branch checks the
type-def's `entersRoom` and routes to `PortalObject` with `isExit=false`.

### Procedural primitives (`primitive` field)

A **primitive** is a lightweight, engine-provided way for mods to
declare a piece of world geometry using pure data — no GLB file, no
custom renderer, no per-mod client code.

#### The problem it solves

A mod-authored object needs _something_ on the screen. Two ways to
get it there:

1. **GLB-backed** (`modelId`) — mod ships a `.glb` file, the engine
   loads it via `MoveableObject`. Great for a crystal tower or a
   hermit-crab statue. Overkill for a wall.
2. **Primitive-backed** (`primitive`) — mod says "just draw me a
   colored box this size" in `objects.json`. Engine reads the
   description, generates the mesh + physics at runtime.

Before primitives existed, the crystal cavern's maze needed a wall
type but nobody wanted to model 20 wall GLBs, so the base game
shipped a hardcoded `MAZE_WALL` object type + the `MazeWall3D` component
renderer. That was leaky: base game shipping content that only mods
use. Primitives replaced that with data ownership on the mod side.

#### What a primitive is, precisely

A discriminated union type describing procedural geometry (see
`PrimitiveShape` in the mods types):

```ts
export type PrimitiveShape = PrimitiveBox
// (future: | PrimitiveCylinder | PrimitiveSphere | …)

export interface PrimitiveBox {
  kind: 'box'
  color?: string // "#5c4a35" hex; default neutral grey
  roughness?: number // 0..1; default 0.85
  size?: { width: number; height: number; depth: number }
}
```

A mod puts one on a type declaration in its `objects.json`:

```jsonc
// example-crystal-tower mod, object definitions
{
  "id": "maze_wall",
  "name": "Cavern Wall",
  "emoji": "🧱",
  "description": "Rough stone wall panel dividing the cavern interior.",
  "category": "structure",
  "primitive": {
    "kind": "box",
    "color": "#5c4a35",
    "roughness": 0.85,
    "size": { "width": 2, "height": 3, "depth": 0.3 },
  },
}
```

The parser rejects a type that has _both_ `modelId` and `primitive`,
or _neither_ — you're picking one.

#### What the engine gives you in return

**Server** (mods parsers):

- `validatePrimitive` gates the shape (closed `kind` allowlist).
- Clamps out-of-range sizes to the same `[0.05, 50]` bounds as
  `colliderSize` so a runaway manifest can't blow physics budget.
- Silently drops unknown `kind` values so a mod targeting a future
  engine version doesn't crash — it just doesn't render.

**Client** (`PrimitiveObject3D`):

- One renderer for all primitive kinds; switches on `primitive.kind`
  and mounts a mesh + Rapier `CuboidCollider`.
- `renderGameObject`'s default branch checks `def.primitive` and
  dispatches to `PrimitiveObject3D` _before_ the
  `modelId → MoveableObject` fallback.
- Per-instance overrides via `data.size` on the individual instance:

  ```jsonc
  // crystal-cavern room, object placements
  {
    "id": "maze_wall-1",
    "type": "maze_wall",
    "position": { "x": -2, "y": 0, "z": -4 },
    "data": {
      "size": { "width": 0.3, "height": 3, "depth": 4.3 },
    },
  }
  ```

  One primitive type expresses every wall in a maze without needing a
  separate type per size.

#### Why this shape

- **Mods own their content.** A mod that wants procedural walls
  doesn't ask the base game to add an enum member — it declares its
  own type. `maze_wall` is the crystal-tower mod's business, not the
  base engine's.
- **Engine stays small.** One `PrimitiveObject3D` covers `box` today;
  adding `cylinder` or `sphere` later is a new case in one switch, not
  a whole new registered type.
- **No client-code-shipping problem.** Mods can't ship `.tsx` to a
  statically-built client, but they can ship JSON that describes
  shape parameters. Primitive is the JSON side of that bargain.
- **Sandbox stays honest.** A mod can't declare a _primitive with
  click side-effects_ or _primitive that spawns entities_ — the
  vocabulary is pure geometry. Behaviour still goes through the Lua
  sandbox (see the scripting guide) or declarative
  effects. Different concerns, different layers.

#### The trade-off

Primitives are deliberately dumb. They can't:

- Load textures.
- Have animated materials.
- Carry per-vertex data.
- Be interactive beyond "click swallows the event."

If a mod wants anything richer, it ships a GLB. Primitives are for
the boring 90% of interior obstacles — walls, pillars, floor tiles,
water surfaces — where a colored box + collider is exactly enough.

#### Adding a new primitive kind

Four places in lockstep:

1. Extend the `PrimitiveShape` union in the mods types with
   a new `PrimitiveX` interface (`kind: 'cylinder'`, etc.).
2. Add a branch in `validatePrimitive` in the mods parsers that recognises the
   new `kind` and clamps its parameters.
3. Add a case in `PrimitiveObject3D`'s `switch` that mounts the
   matching Three.js geometry + Rapier collider.
4. Document it in this section.

## Terrain

Two options:

1. **Ship a terrain file** — a Float32Array of vertex heights, column-major.
   Sized N×N where N = `terrainSegments + 1`. `loadTerrainBinary` accepts a
   `configOverride` so mod-room size derivation uses the mod's declared
   bounds instead of the default room's 201×201/75-unit scale.
2. **Synthesized flat plane** — automatic if no terrain file is present.

Generator: `bun run generate-flat-terrain --out {path}
--segments 40` writes an all-zeros terrain of the given resolution.

## Maze generator

`bun run generate-maze --mod {modId} --room {roomId}
--size {full-side} --grid {N} --seed {int}` writes
the room's `objects.json` with:

- N×N cells over `size × size` world units
- DFS-carve walls (deterministic if seeded)
- Exit portal at NE corner cell

Mod authors update `rooms[].spawn` in the mod manifest to the SW corner if they want
the crab at the entrance. Regenerate any time with a different `--seed`
for a different layout.

## What runs where (feature-flag gated)

Two categories of behaviour are per-room flag-gated:

1. **Tick systems** — each gates one `this.systems.register(...)` call
   in `GameState`.
2. **Seed-time inits** — each gates one initialization step in
   `GameState.initializeEntities` / `initializeGameObjects` (starfish,
   seagulls, snails, palm trees, kelp, story crabs).

Base rooms have every flag set true (via `fillTickSystemFlagDefaults`
in the room config loader — despite the name it also covers the
seed-time flags now); `registerModRoomConfigs` in
the mods controller's `registerModRoomConfigs` explicitly sets the
heavyweight ones to false when synthesizing a mod-room config. That
single flag map is the source of truth — no `if (!isModRoom)`
switches sprinkled through the tick loop or seed path.

**Off by default in mod rooms** (flipped false during config synth):

_Tick systems:_

| Flag (`FeatureId`)            | System                                                 | What it drives                 |
| ----------------------------- | ------------------------------------------------------ | ------------------------------ |
| `CrabAiController`            | `crabAISystem`                                         | Wandering crab AI              |
| `CommunityEventController`    | `communityEventSystem`                                 | Community-wide event chatter   |
| `EventController`             | `eventSystem`                                          | Per-event lifecycle            |
| `SocialEventSystem`           | `socialEventSpawnSystem`, `socialEventLifecycleSystem` | Emoji-driven social clusters   |
| `TrashCleanupSystem`          | `trashSystem`                                          | Trash spawns + cleanup rewards |
| `EconomicDataSystem`          | `economicDataSystem`                                   | Economy dashboard rollups      |
| `HopeController`              | `hopeSystem`                                           | Community hope decay           |
| `SolidarityCooperative`       | `solidarityCooperativeSystem`                          | Solidarity coop mechanics      |
| `KrabbieSchool`               | `schoolSystem`                                         | School curriculum ticks        |
| `InflationSystem`             | `inflationSystem`                                      | Price inflation                |
| `ChaosVsOrderEvents`          | `chaosOrderSystem`                                     | Chaos/order events             |
| `ShellVault`                  | `shellVaultSystem`                                     | Shell vault mechanics          |
| `AcademicDebateSystem`        | `academicDebatesSystem`                                | Academic debate scheduling     |
| `RepairWorkshop`              | `repairOrdersSystem`                                   | Repair-order queue             |
| `NewspaperSystem`             | `newspaperSystem`                                      | Newspaper publishing           |
| `InstaCrabFeedSystem`         | `instaCrabFeedSystem`                                  | InstaCrab social feed          |
| `CommunityPolicySystem`       | `communityPolicyDecisionSystem` + `communityPolicyApplySystem` | Community Leader policy decisions |
| `CrabBehaviorOptimizerSystem` | `crabBehaviorOptimizerSystem`                          | Adaptive AI weights            |

_Seed-time inits_ (beach ecology — flora + fauna + narrative NPCs):

| Flag               | Init step                                | What it seeds                                       |
| ------------------ | ---------------------------------------- | --------------------------------------------------- |
| `Starfish`         | `initializeStarfish()`                   | Seafloor starfish                                   |
| `SeagullPredators` | `initializeSeagulls()`                   | Predator seagulls                                   |
| `SnailPopulation`  | `initializeSnails()`                     | Snail colony (shells over time)                     |
| `PalmTrees`        | `restorePalmTrees` / `generatePalmTrees` | Palm-tree cluster along the shore                   |
| `Kelp`             | `restoreKelp` / `generateKelp`           | Underwater kelp forests                             |
| `StoryCrabs`       | `getAllStoryCharacters()` seed loop      | Base-game narrative NPCs (Old Granny, Mr. Krabs, …) |

**On by default in mod rooms** (base + interior scenes both want these):

| Flag                     | Kind        | What it drives              |
| ------------------------ | ----------- | --------------------------- |
| `CrabMessagesController` | Tick system | Dialog bubbles above crabs  |
| `QuestsSystem`           | Tick system | Quest state ticks + credits |

Physics, interaction clicks, chat, and pickups are not gated by these
flags — they run in every room mode by construction.

### Overriding from a mod

A mod can flip these back on for its own room by hand-editing the
synthesized room config via the maintenance API (see the maintenance API doc in the savefile docs). A structured mod.json field for this is
possible but hasn't been added yet — the current path is deliberate:
turning on the economy inside a lighthouse is a rare enough choice
that it should require explicit admin intervention, not a manifest
line a mod author sets casually.

## Failure modes + defenses

- **Puppet leak** — pre-fix data had puppets persisting into the crabs savefile,
  accumulating across sessions. Fixed by (a) filtering puppets in
  `crabsPersistence.serialize`, (b) purging same-player puppets on IMPORT.
- **Stale possession** — `PossessionController.handleCrabPossess` now
  auto-releases any prior crab held by the same player before setting a
  new one. Prevents ambiguous `isPossessed=true` for multiple crabs.
- **JSON cycles in crab** — `Crab.gameStateRef` back-ref made
  `JSON.stringify(crab)` throw. Fixed by using `crab.getState()` which
  produces an explicit cycle-free snapshot.
- **Website-worker forwarding** — a per-event allowlist in
  the website worker must include ENTER_ROOM + EXIT_ROOM for the events
  to reach the room worker. Adding a new client-to-server event requires
  a `socket.on(...) → forwardClientEvent(...)` pair.
- **Client bundle stale** — the client's Vite bundle needs a hard reload
  after mod-room changes. `MODS_LOADED` broadcasts the new registry, but
  code changes need a fresh JS load.

## Non-goals for the current pass

- **Nested rooms** — a mod room can't declare an entry portal to another
  mod room. Portal type field only honored in base rooms; the
  `handleEnterRoom` early-return enforces this.
- **Per-player instancing** — one worker per mod room, shared. Everyone
  who enters the crystal cavern sees each other's puppets.
- **Terrain editing in mod rooms** — flat + shipped only, no brush.
- **Weather / day-night propagation** — mod rooms are timeless.
- **Cross-room chat routing** — chat stays global.
- **Non-mod-declared rooms** — base rooms remain hardcoded in
  the rooms config. This system is for mod-authored rooms only.

## Related files

**Server**

- the main thread entry — main-thread orchestrator, `spawnModRoomWorkers`,
  room-switch protocol handlers
- `Room` — `handleEnterRoom`, `handleExitRoom`,
  `exportCrabForRoomSwitch`, `importCrabFromRoomSwitch`, `rehydrateCrab`,
  `getDeclaredModRoomSpawn`
- `GameState` — mode-based system gating,
  `EXIT_PORTAL` in `seededTypes`, mod-room initialization skip paths
- the room worker entry — worker-side IPC handlers
- the mods controller — `registerModRoomConfigs`,
  `buildModRoomGameObjects`, base-type allowlist
- the mods parsers — room-manifest parsing,
  per-instance data pass-through
- the crabs state persistence module — puppet filter
- `Player` — `awayContext` field
- the file-persistence utils — `getRoomDataDir`
  (mod-room path routing)
- the savegame loader — mod-room terrain
  path with synth fallback

**Client**

- `Scene` — `isModRoom` drives the one structural
  swap (interior vs beach); everything else keys off `outdoorEnabled`
- `ModRoomPolicy` — room-id →
  `outdoorEnabled` translation (mounted in the app root)
- `ModRoomInterior` — interior chrome
- `PortalObject` — entry/exit portal wrapper
- `PrimitiveObject3D` — generic renderer
  for mod-declared `primitive` object types (box today)
- `renderGameObject` (object registry utils) — `EXIT_PORTAL` case,
  entry-portal detection, primitive-type dispatch
- `ThirdPersonCamera` —
  wall-aware camera, mod-room zoom default
- the socket manager's outgoing and incoming event modules —
  ENTER_ROOM, EXIT_ROOM, SWITCH_ROOM wire events
- the multiplayer socket callbacks — SWITCH_ROOM
  handler + delta-sync reset
- the game index — Scene `key` remount, possession sync effect

**Types**

- the mods types — `ModRoomDefinition`, `ModRoomBundle`,
  `entersRoom` + `primitive` on `ModObjectDefinition`, `PrimitiveShape`,
  `data` on `ModObjectInstance`
- the rooms types — `RoomMode`, `RoomOrigin`, `buildModRoomId`,
  `parseModRoomId`, `isModRoomId`
- the game-object types — `EXIT_PORTAL` enum member
- the room network types — `ENTER_ROOM`, `EXIT_ROOM`,
  `SWITCH_ROOM` events
- the worker platform types — `WorkerInitMessage.mode`,
  `ROOM_SWITCH_*` IPC messages, `CrabExportPayload`
- the mods types — `MOD_SCHEMA_VERSION = 2`,
  `MOD_SCHEMA_MIN_SUPPORTED = 1`

**Scripts**

- the flat-terrain generator script
- the maze generator script
