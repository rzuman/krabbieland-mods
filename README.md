# Modding Krabbieland

**Where things live.** Mod content (manifests, objects, locales, scripts, models,
docs) is in `server/mods/{modId}/`. Mod savefiles (state the game writes) are in
`data/mods/{modId}/`. Authors edit only the first; the game owns the second.

**Rules every mod follows:** [MOD_RULES.md](MOD_RULES.md). How other games do it: [PRIOR_ART.md](PRIOR_ART.md). AI and licensing policies elsewhere: [PRIOR_ART_POLICY.md](PRIOR_ART_POLICY.md).

Players extend the game with content packs. The server scans the mods folder,
validates manifests, ships the merged registry to clients, and runs both
declarative effects and (optional) sandboxed Lua scripts.

Server-authoritative throughout. Mods can change visuals, locales,
placements, and execute code — but only inside a sandboxed Lua 5.4 VM
(via wasmoon) with no filesystem, no network, no ambient JS, and a
bounded per-handler time + memory budget. Game rules and validation
still live in server-side code that Lua can only call through the
versioned `krab.*` host API.

**Companion docs in this folder:**

- **Scripting guide** — the Lua sandbox, `krab.*` host
  API, event surface, static-analysis toolchain (`bun run lint`).
- **Rooms guide** — mod-declared rooms (interior scenes
  reachable via portal objects, own worker + savefiles).

**Type declarations for `krab.*`** live in the mod scripting folder of the
controllers (the `krab` type declarations, next to the runtime that binds
the global). On server boot, `ensureModsLoaded()` copies the declarations into
every mod folder, so mod authors opening a mod folder
in VS Code get autocomplete + type-checking automatically. The copies
are `.gitignore`d — canonical is the source of truth. Allowlists are
also duplicated in the Lua lint config and the mod lint script —
keep the three in sync when adding a host-API method.

## Quick start

```
my-mod/
  mod.json         # { id, name, version, compatVersion: 2, thumbnail? }
  thumbnail.webp   # optional preview image (see "Thumbnail" below)
  objects.json     # object types + model definitions
  instances.json   # placements
  characters.json  # crab characters (optional)
  jobs.json        # crab jobs (optional; referenced by characters.json)
  decorations.json # exclusive shell decorations (optional; see "Shell decorations")
  quests.ts        # quests added to the catalogue, typed (optional; see "Quests")
  quests.json      # generated from quests.ts; the server reads this
  models/*.glb     # assets
  locales/{en,nl}/*.json   # mod.json → "{modId}": { name, description } (see below)
  scripts/         # optional Lua scripts (see the scripting guide)
```

`characters.json` + `jobs.json` extend the base character/job tables at
runtime (see the `#types/system/mods/mods` module for `ModCharacterDefinition` /
`ModJobDefinition`). Ids namespace to `mod:{modId}/{id}` and resolve
through `getCharacter()` / `getJobConfig()`. Mods can bring their
characters into a room via `krab.crabs.spawn(...)` in a Lua script
(see the scripting guide).

Drop the folder, restart the server. See the `example-crystal-tower` mod
for a worked example with two object types, five placements, and gameplay
effects, and the `snail-market` mod for a scripted feature that spawns
its own objects (_The snail market_ below).

### Name and description

A mod's public display copy lives in its own locale files, not in the
website's: `locales/{lang}/mod.json` (the `mod` namespace) with a
top-level entry keyed by the mod id:

```json
{
  "my-mod": {
    "name": "My Mod",
    "description": "One or two short B1 sentences."
  }
}
```

`GET /api/mods` returns it per language as `about`
(`{ en: { name, description }, nl: { … } }`, read by `extractModAbout`).
The website's island page shows it in the visitor's language, falling
back to English, then to `mod.json#name` and a generic "more info coming
soon". Keying by mod id keeps the entry from colliding with other mods
when the game client merges every mod's `mod` namespace into i18next.

### Quests

Quests are written in TypeScript and shipped as JSON.

- `server/mods/{modId}/quests.ts` is the file an author edits. It has a default
  export typed `ModQuestFile` (see `types/system/mods/mods.ts`), so the
  compiler checks enum values, required fields, unknown fields and locale-key
  format. `server/mods/*/quests.ts` is in the typecheck.
- `bun run quests` writes `quests.json` next to it. Commit both. The test
  suite fails when the JSON is out of date, and `bun run quests:check`
  checks it on its own.
- The server reads only the JSON. It re-checks every entry on load, because the
  JSON can be edited by hand. A bad entry is dropped with a warning; the other
  quests of the mod still load.

What the loader enforces (`server/src/game/controllers/mods/parsers/quest-validators.ts`):

- Every field is checked against its type. Unknown fields are errors, and so are
  negative kelp, out-of-range Maslow layers and non-slug ids.
- `id` is local to the mod and becomes `mod:{modId}/{id}`.
- Text (`title`, `description`, objective descriptions, dialog, dilemma text) must be
  a locale key `game:mod.{modId}/quests.…` that resolves in the mod's `locales/`.
  Hard-coded copy is rejected.
- `assigned`, `reward.unlock.crabs`, `damage[].characterId`, dilemma and social-edge
  characters must be base characters or characters the mod declares or places.
- `targetObjectType` and `reward.unlock.objects` must be base object types or
  objects the mod declares.
- `reward.unlock.quests` takes a base quest id (`brand_expansion`) or a full
  `mod:{modId}/{id}`. A mod quest id must name a quest in this mod's `quests.ts`.
- Each objective must meet the rules for its type in
  `types/community/quest-objective-schema.ts`, for example a `dilemma` objective
  must carry a `dilemma`.

A quest's `dialog` is re-translated on the client the same way base quest dialog is.
Disabling the mod removes its quests from the catalogue. A base quest that unlocks
one of them then stops at that link, so keep mod quests as additions to the base
chain, not as its only route.

### Game guide characters

`guide-characters.json` (`{ "characters": [...] }`) adds characters to the
game guide's Characters page. Each entry needs `id`, `name`, `section` (a
story section such as `storyNpc`) and `order`. It can also have `role`,
`body` (paragraphs), `modelId`, `profileImage` (a mod-relative `.webp`) and
`nickname`, `age`, `crabType`. A base character id is never replaced. Scripts
cannot add guide entries: the guide is fixed when the mod loads.

Every entry in the mod's `story-characters.json` is also added to the guide
automatically, so story crabs need no guide entry. The loader builds it from the
story sheet: `name`, `role`, `modelId` and `profileImage` carry over, and
`description` and `personality` become the body. The section is `storyNpc`, and
`order` follows the file order. A `guide-characters.json` entry with the same id
takes precedence. A story `profileImage` must be a mod-relative `.webp` to show
in the guide; an absolute path such as `/images/…` is dropped.

### Object picture and overlay

- **`imagePath`** on an object: a mod-relative `.webp` the map and minimap
  draw for the object (for example `"images/sandcastle.webp"`). Without it
  the map shows the object's `emoji`. A path outside the mod folder, a
  non-`.webp` file, or an absolute path is dropped with a warning. A missing
  file is not checked at load time, so it shows as a broken picture.
- **`overlay`** on an object: a flat textured quad laid over the model, for
  example a phone screen. Fields: `texture` (mod-relative `.webp`), `width`,
  `height`, `position`, `rotation`, all in the object's local frame.
- **`click: "open-instacrab-feed"`** opens the InstaCrab feed. Its posts come
  from the mod's `instacrab.json` (`{ "posts": [...] }`).

### Thumbnail

The `thumbnail` field in `mod.json` points at a mod-relative image (`.webp`, `.png`,
`.jpg`, `.jpeg`) shown on the mod's card in the KrabbieMatrix **Mods**
tab. The listing exposes it as `thumbnailUrl` (`/mods/{id}/{thumbnail}`);
the client loads it through `getCDNUrl`, and both upload paths
(the CDN upload script and the CI deploy) sync `.webp` mod files to
S3. A path that leaves the mod folder, has another extension, or points
at a missing file is dropped with a warning; the mod still loads.

Render one from the mod's main object (three-quarter view, trimmed,
256 px WebP) — the script also adds `"thumbnail": "thumbnail.webp"` to
`mod.json`:

```
bun run render-thumbnail <modId> <ModelId|path-to-glb>
render-thumbnail krusty-kelp-restaurant <path to the restaurant-exterior model>
render-thumbnail flat-island iridescent-siren
render-thumbnail example-crystal-tower <path to the crystal-tower model>
```

## Architecture

Layered split between server and client:

- **`#types/system/mods/mods`** — manifest schema (`ModManifest`,
  `ModObjectDefinition`, `ModObjectInstance`, `ModEffect`, …) and
  `MOD_SCHEMA_VERSION`.
- **Mods config** — runtime registry. `getObjectTypeDefinition(type)`
  and `getModelEntry(id)` are the lookup helpers; both fall back to the
  base registries.
- **Mods controller** (server) — single server-side entry point.
  See _Public surface_ below.
- **`SocketManager`** (client) — listens for `MODS_LOADED`,
  populates the runtime registry, merges locales into i18next.
- **`renderGameObject`** (client object registry utils) — `default:` branch
  in `renderGameObject()` renders mod objects via `MoveableObject`.

### Public surface (server)

| Function                                              | Purpose                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ensureModsLoaded()`                                  | Idempotent loader. Each worker thread calls it once.                                                                |
| `reloadMods()`                                        | Force re-scan from disk (hot-reload tooling).                                                                       |
| `buildModGameObjects(savedObjects)`                   | Builds runtime `GameObject[]` for GameState.                                                                        |
| `buildClientModsPayload()`                            | Builds the `MODS_LOADED` socket payload.                                                                            |
| `getModsListing()`                                    | Compact JSON for `/api/mods`.                                                                                       |
| `runCrabVisitEffects(crab, target, gameState)`        | Applies `onCrabVisit` effects.                                                                                      |
| `runPlayerClickEffects(room, playerId, crab, target)` | Applies `onPlayerClick` effects.                                                                                    |
| `runOnTickEffects(room)`                              | Walks every mod instance and fires `onTick` effects whose `intervalDays` has elapsed. Called once per day rollover. |
| `runOnShellSoldEffects(gameState, buyer, room?)`      | Fires `onShellSold` effects with the buyer as subject crab.                                                         |
| `runOnCrabSpawnedEffects(gameState, newCrab, room?)`  | Fires `onCrabSpawned` effects with the new crab as subject. Called from migration arrival + baby spawn.             |
| `runOnPlayerArriveEffects(room, playerId)`            | Fires `onPlayerArrive` effects. Toasts/sounds target the joining player only.                                       |
| `runOnDayChangeEffects(room)`                         | Fires `onDayChange` effects on the day rollover, before per-day controllers.                                        |

### Effect vocabulary

Closed set, server-validated, clamped on load:

| Kind            | Param                              | Range                               | Target                                                                 |
| --------------- | ---------------------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| `addHope`       | `amount`                           | ±20                                 | community hope meter                                                   |
| `addHappiness`  | `amount`                           | ±50                                 | visiting/clicking crab                                                 |
| `setHappiness`  | `amount`                           | 0–100                               | absolute set on visiting/clicking crab                                 |
| `grantKelp`     | `amount`                           | ±100                                | visiting/clicking crab (savings stay non-negative)                     |
| `recoverStress` | `amount`                           | 0–50                                | visiting/clicking crab                                                 |
| `addEmoji`      | `emoji`                            | 1–8 chars                           | visiting/clicking crab — broadcasts CRAB_EMOJI                         |
| `freezeCrab`    | `ms`                               | 0–30000                             | pauses the crab's AI via `interactionFreezeUntil`                      |
| `spawnPickup`   | `type`/`count`/`radius`            | base PickupType / 1–10 / 0.5–20     | drops pickups in a ring around the object                              |
| `unlockQuest`   | `questId`                          | existing quest id                   | flips quest from `LOCKED`/`AVAILABLE` to `ACTIVE`                      |
| `playSound`     | `soundId` (+ `volume`)             | built-in SfxId or `mod:path/to.wav` | broadcasts `SOUND_EFFECT`; click-only (visit hook has no Room ref yet) |
| `showToast`     | `messageKey`                       | i18n key                            | event log (per-player on click, room-wide on visit)                    |
| `adjustState`   | `key` / `amount` (+ `min` / `max`) | numeric delta                       | mutates `target.data[key]`; persists via the object savefile                  |
| `setState`      | `key` / `value`                    | number / string / boolean           | absolute write to `target.data[key]`                                   |

Every effect supports three optional fields:

- **`cooldownMs`** (clamped 0..3,600,000) gates re-firing for the same
  `(instanceId, effectIdx, crabId|playerId)` tuple. Default 0 = no cooldown.
  The tracker is in-memory and resets on server restart — anti-grind
  hygiene, not durable state.
- **`if: { state: { key, op, value } }`** is a predicate gate evaluated
  against the target's `data` dict. `op` is one of `==`, `!=`, `<`, `<=`,
  `>`, `>=`. Numeric ops treat a missing key as 0; equality ops treat
  it as `undefined`. Combine with `adjustState` / `setState` to build
  threshold-driven loops (charge meters, ritual streaks, …).
- **`intervalDays`** (clamped 1..365) is required for effects under the
  `onTick` hook and ignored elsewhere. Each effect tracks its own
  `__tick_{idx}_lastDay` field on the instance's `data` dict so cadence
  survives restarts. The schedule advances even when the `if` guard
  fails — a guard miss skips the firing but doesn't reset the timer.

State persists. `adjustState` and `setState` write through to
`gameObject.data` and flag `objectsModified` so the change hits
the object savefile on the next save tick. `buildModGameObjects` merges the
saved `data` dict on restart, so charge meters and ritual flags survive
across restarts. `setState`-set rotation gets the same treatment as
admin-moved object rotation — it just rides the same channel.

All effects route through existing controllers (`addHope`,
`recoverStressAtSpa`, etc.) so global caps and side-effects are honoured.
Adding a new kind requires a server code change in `applyEffect()` — by
design.

### Hooks

Each `objects[].effects` block can attach effects to any of the seven
hooks below. Multiple hooks may be set on a single object — they run
independently and don't share cooldowns.

| Hook             | When it fires                                        | Subject crab       | Notes                                                                                 |
| ---------------- | ---------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `onCrabVisit`    | A crab finishes its idle at the instance             | the visiting crab  | room-wide toasts / event logs                                                         |
| `onPlayerClick`  | A player clicks the instance while possessing a crab | the possessed crab | toasts/sounds target the clicker only                                                 |
| `onTick`         | Every `intervalDays` game-days, per instance         | none               | requires `intervalDays`; schedule persists across restarts via `__tick_{idx}_lastDay` |
| `onShellSold`    | `purchaseShell` succeeds                             | the buyer          | runs for every mod instance — use `if` guards to scope                                |
| `onCrabSpawned`  | A crab is added (migration or baby)                  | the new crab       | runs for every mod instance                                                           |
| `onPlayerArrive` | A player joins or reconnects                         | none               | toasts/sounds target the joining player only                                          |
| `onDayChange`    | Day rollover, before per-day controllers             | none               | cooldown bucket is the instance itself                                                |

Crab-targeting effects (`addHappiness`, `setHappiness`, `grantKelp`,
`recoverStress`, `addEmoji`, `freezeCrab`) are no-ops when the hook has
no subject crab.

### Model render flags

`models[]` entries accept, besides `id` / `path` / `baseScale` /
`doubleSided`:

| Field              | Effect                                                                      |
| ------------------ | --------------------------------------------------------------------------- |
| `castShadow`       | every mesh casts shadows                                                    |
| `receiveShadow`    | every mesh receives shadows                                                 |
| `materialOverride` | `{ metalness?, roughness? }` (each 0–1) forced onto every standard material |

Applied per instance in `GlbRegistryModel` (the Structures object module).

### Visuals for base types (`baseTypeVisuals`)

A mod can own how a **base** game object type looks and behaves on click,
while the type keeps its gameplay contract (enum id, i18n keys, category,
actions, AI weight) that quests, jobs and the server read. The base
definition must opt in by naming the mod — `providedByMod: '{modId}'` in
the objects config — otherwise the block is skipped with a warning.

```json
"baseTypeVisuals": [
  {
    "type": "restaurant",
    "modelId": "mod:krusty-kelp-restaurant/restaurant-exterior",
    "modelScale": 4.4,
    "modelPosition": [0, 1.4, 0],
    "modelOuterTilt": [0.18, 0, -0.12],
    "colliderSize": [1.75, 2.2, 1.3],
    "colliderOffset": [0, 2.2, 0],
    "collider": { "type": "convexHull", "modelId": "…", "scale": 4.4, "position": [0, 1.4, 0], "outerTilt": [0.18, 0, -0.12] },
    "render": { "toon": false },
    "click": "open-panel",
    "entersRoom": "mod:krusty-kelp-restaurant/dining-hall"
  }
]
```

- `modelOuterTilt` rotates a group around the scaled + offset model (applied after `modelPosition`), mirroring the collider's `outerTilt`.
- `render` toggles MoveableObject's NPR passes (`toon`, `outline`; both default on).
- `click: "open-panel"` opens the panel the game-object panel map links to the type, and takes precedence over the `entersRoom` portal click.

The mods config merges the block over the base definition; `getObjectTypeDefinition()` returns the merged result. With the mod absent the type has no model and isn't rendered. The restaurant (the `krusty-kelp-restaurant` mod) is the reference user.

### Panel layout (`baseTypeVisuals[].panel`)

A base type that opens a panel with `click: "open-panel"` can have its panel
laid out by the mod instead of hard-coded in the client. The engine owns the
frame (title, narrator, tab bar, columns) and the widgets; the mod chooses
which widgets sit in which tab and column, and every string and colour:

```json
"panel": {
  "widgetSet": "policy-voting",
  "titleKey": "policyVoting.header",
  "accentColor": "#8B5CF6",
  "narrator": { "characterId": "communityLeader", "messageKey": "narrators:communityLeader.greeting", "audioKey": "communityLeader" },
  "tabs": [
    {
      "id": "current",
      "labelKey": "policyVoting.tabs.voting",
      "columns": [
        [{ "widget": "vote", "headingKey": "policyVoting.proposals" }],
        [{ "widget": "council" }]
      ]
    },
    {
      "id": "active",
      "labelKey": "policyVoting.tabs.activePolicy",
      "countOf": "activePolicies",
      "columns": [[{ "widget": "activePolicies" }]]
    }
  ]
}
```

- `widgetSet` names the client's data source for the widgets. Today only
  `policy-voting` exists (the town hall). An unknown set drops the layout.
- `widget` is one of the engine's widget ids: `vote`, `propose`,
  `activePolicies`, `history`, `settings`, `council`, `logbook`,
  `communityStats`. A widget the set can't supply renders nothing.
- A tab with one column spans the full width; two or more columns share the
  row. `headingKey` adds an h2 above a widget.
- `countOf` names a count the widget set supplies for the tab label.
- A layout without a usable `widgetSet`, `titleKey`, `accentColor` or tab is
  dropped with a warning, and the click falls back to the catalogue panel.

Validated by `validateModPanelLayout`; the shape is `ModObjectPanelLayout`.

### Crab AI actions (`crabActions`)

`crabActions[]` in `objects.json` gives crabs a reason to visit the mod's
objects: each entry becomes an action in the crab decision engine, weighed
against every base action by need urgency, character preferences, novelty
and distance. `targetType` must be one of the mod's own object types or a
base type that names the mod in `providedByMod`. Installed by
`installModCrabActions` (the mods controller's crab-actions module)
on every mod (re)load; server-only, never shipped to clients.

**Data actions** — self-contained, registered as `mod:{modId}/{id}`:

```json
{
  "id": "meditate-at-cairn",
  "targetType": "crystalcluster_stress",
  "advertises": { "Stress": 35, "SelfActualization": 5 },
  "requires": { "need": "Stress", "minUrgency": 0.4 },
  "durationSeconds": 4,
  "cooldownSeconds": 300,
  "onArrive": [{ "kind": "recoverStress", "amount": 10 }]
}
```

| Field                | Meaning                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | lowercase alphanumeric/dashes, 1–64 chars                                                                                                                                               |
| `advertises`         | need → points (−100…100, ≥1 positive). Needs: `Hunger`, `Health`, `Housing`, `FinancialSafety`, `Stress`, `Belonging`, `Work`, `SelfActualization`, `SelfTranscendence`, `Rent`, `Duty` |
| `requires`           | optional gate: only eligible while urgency for `need` ≥ `minUrgency` (0–1)                                                                                                              |
| `durationSeconds`    | idle at the target before `onArrive` (0–120, default 3)                                                                                                                                 |
| `cooldownSeconds`    | per-crab cooldown after completion (0–86400, default 60)                                                                                                                                |
| `gatingFlag`         | optional: only offered in rooms with this feature flag on (a `FeatureId` value, e.g. `"hungerController"`)                                                                              |
| `interrupts`         | optional `true`: may cut into the crab's current action before its minimum duration (urgent needs)                                                                                      |
| `minDurationSeconds` | optional: how long a crab stays committed before a non-interrupting action may preempt it (0–60, default 3)                                                                             |
| `duty`               | optional `true`: scored on the advertised points alone, not × urgency — a duty the crab turns up for (a work shift), not an urge                                                        |
| `perCrab`            | optional `true`: only crabs the mod's script made ready (`krab.crabActions.setReady`) are eligible — script-registered actions only                                                     |
| `preferences`        | optional: character id → score multiplier (0–10) for characters especially drawn to it, like a character's own `actionPreferences`                                                      |
| `metric`             | optional `"work"` / `"shell"` / `"entertainment"`: the behaviour-metrics bucket a commitment counts towards (feeds the behaviour optimiser)                                             |
| `onArrive`           | effects from the vocabulary above, crab as subject; `cooldownMs` / `if` work as on hooks                                                                                                |

Score = best `points × urgency` over the positive needs × `1 / (1 + 0.01·d²)`
to the nearest unlocked instance. The crab walks there, idles, then the
effects run. `onCrabVisit` does not also fire for that arrival.

A hungry crab (hunger ≥ 70) commits to the best action that advertises
`Hunger` — base or mod — so a mod food stall competes with the restaurant
on equal terms.

**Script-registered actions** — the same declaration, registered from the
mod's Lua with `krab.crabActions.register(def)` (returns the namespaced id).
For actions whose outcome only a script can apply:

- when a crab commits (once, before it walks), the script's
  `onCrabActionPlan(crabId, actionId, objectId)` returns the plan —
  `{ duration?, details? }`, `true` for the declared defaults, or nil to
  decline (the crab decides again);
- on arrival `onCrabAction(crabId, actionId, objectId, details)` gets the
  plan's `details` and applies the outcome.

The action is only offered while the script handles `onCrabAction` in the
room, and is removed with the runtime. A `perCrab` action is open only to
the crabs the script makes ready with `krab.crabActions.setReady(actionId,
crabId, at)` — from `krab.world.clock()` minute `at` on; `nil` closes it
again.

**Hooks** — switch on a behaviour implemented in game code, for logic the
effect vocabulary can't express:

```json
{ "hook": "<name>", "targetType": "<type>" }
```

The crab-action-hooks catalogue names each hook,
the base action it gates and the one type it works on; the parser rejects
unknown names and mismatched target types. The game keeps the mechanics
(eligibility, scoring, walking); **the outcome is the mod's**: when the
crab finishes, the declaring mod's Lua `onCrabAction` handler runs
synchronously and applies it (see the scripting guide). A hooked action keeps
its base id but is only eligible while a loaded mod declares it _and_ that
mod's Lua handles `onCrabAction` in the room. The catalogue is empty
today — prefer a script-registered action. To add a hook: catalogue it,
register the action with `hookedCrabAction(name, action)`, and finish it
with `completeHookedCrabAction`
(in the mods controller's crab-action-hooks module).

Data actions also fire `onCrabAction` to their own mod after their
declared `onArrive` effects, so a script can add to them.

### Catalogue panels (`krab.ui.setCatalogue`)

A mod can give an object type it provides a shop-style panel: tabs of item
cards, each with a "buy" button for the crab the player drives and,
optionally, owner controls (on/off + stock count). The type declares
`"click": "open-panel"` (in `objects` or `baseTypeVisuals`) and has no
built-in panel; the script publishes the panel and republishes it after
every change:

```lua
krab.ui.setCatalogue("restaurant", {
  icon = "🍔",
  titleKey = "game:mod.my-mod/menu.title",
  subtitleKey = "game:mod.my-mod/menu.subtitle",
  color = "#FF6347",
  narrator = { characterId = "mrKrabs", messageKey = "narrators:mrKrabs.greeting", audioKey = "mrKrabs" },
  tabs = { { id = "food", emoji = "🍔", labelKey = "game:mod.my-mod/menu.categories.food" } },
  items = {
    { id = "kelpBurger", tab = "food", emoji = "🍔", price = 15,
      nameKey = "…", descriptionKey = "…", badgeKey = "…",
      soldOut = false, remaining = nil,
      stats = { { labelKey = "…", value = "+12", tone = "boost" } },
      stock = { enabled = true, count = 3 } },
  },
})

krab.on("onCatalogueAction", function(playerId, objectType, itemId, action, details)
  -- action "buy": details.crabId is the crab the player drives (nil if none)
  -- action "edit": details.enabled / details.count are the owner's request
end)
```

The room keeps the latest panel per type in the mod's own namespace
(`gameState.mods.get(modId).catalogues`) and syncs it to clients as
`worldState.mods[modId].catalogues`; the client's generic `ModCataloguePanel`
renders it. Every `*Key` is an i18n key, namespace included. Buttons come
back to the publishing mod only; it validates them (refusing with
`krab.players.error`) and applies them. Only types the mod provides are
accepted. The buttons travel as the mod's own socket event
`mod:{modId}:catalogue:action` (see _Socket events_ below).

A type of the mod's own opens its panel with `"click": "open-panel"` in its
`objects.json` entry, like `baseTypeVisuals` do for a base type.

**Narrator.** Either a base story character (`characterId`, `messageKey`,
`audioKey`) or the mod's own: `{ nameKey, roleKey?, color, emoji, modelId?,
messageKey }` — `modelId` (one of the mod's models) becomes the 3D portrait.

**Each player's own view.** The panel is the same for everyone in the room.
What differs per player — what their crab owns, why they can't buy
something — goes in an overlay sent to that player only:

```lua
krab.ui.setCatalogueOverlay(playerId, "market_stall", {
  noteKey = "game:mod.my-mod/market.note.left1",
  items = {
    charm = { ownedCount = 1, badgeKey = "game:mod.my-mod/market.yours" },
    crown = { blockedKey = "game:mod.my-mod/market.refusals.noShell" },
  },
})
```

`blockedKey` disables that card's buy button and shows the reason. The room
keeps no copy and the client drops it when the panel closes, so send it from
`onPlayerClick` (fired by the same click that opens the panel) and after
every action of that player. It travels as `mod:{modId}:catalogue:overlay`,
the first server → client mod event (`ModServerEventName`; clients may
never send one — `parseModSocketEvent` rejects it).

### Shell decorations

A mod can sell shell cosmetics no one else can: its own decorations,
rendered and scored (happiness, inequality) exactly like the base catalogue
in the shell-decorations config.

```json
{
  "decorations": [
    {
      "id": "coral-crown",
      "emoji": "👑",
      "tier": "premium",
      "category": "jewelry",
      "happinessBoost": 10,
      "inequalityEffect": 4,
      "visualEffect": {
        "color": "#ff7f6e",
        "glowIntensity": 0.2,
        "particleEffect": "royal"
      }
    }
  ]
}
```

Ids namespace to `mod:{modId}/{id}`; `particleEffect` is one of the
renderer's (`sparkle`, `rainbow`, `prismatic`, `royal`, `fairy`); name and
description come from `game:mod.{modId}/decorations.{id}.{name,description}`.
They are **exclusive**: the Dressing Room lists one only while the shell
wears it, so players can keep or remove it but never add it, and
`customizeShell` refuses to add one server-side. Only the mod's script puts
one on, with `krab.shells.addDecoration(crabId, id)` — on a shell the crab
owns.

### Socket events — always `mod:{modId}:{feature}:{verb}`

**Every socket event that belongs to a mod is namespaced by that mod's id:**

```
mod:{modId}:{feature}:{verb}        mod:krusty-kelp-restaurant:catalogue:action
```

This is mandatory for every mod-scoped event, in both directions, current
and future. Never add a shared, un-namespaced event (`mod-catalogue:action`)
that carries the mod id in its payload, and never a mod-specific one
(`restaurant:order`). Why:

- the receiver knows whose event it is from the name alone — there is no
  `modId` field to forget, spoof or validate separately (the catalogue
  handler drops an event whose mod didn't publish the panel it targets);
- each mod gets its own rate-limit bucket, and logs / devtools filter one
  mod's traffic with a prefix;
- the base game never names a mod: `{feature}:{verb}` is a generic mod
  feature (`catalogue:action`), the mod id is data.

How it's wired (`#types/system/network/mods`):

- Add the `{feature}:{verb}` to `ModSocketEventName` and its payload to
  `ModC2SEvents` (`[event: ModSocketEvent<…>]`). Never hand-write the
  string: build it with `modSocketEvent(modId, name)`, read it with
  `parseModSocketEvent(event)` (null for malformed ids and unknown names).
- The website worker forwards every well-formed `mod:` event through one
  `socket.onAny` — no per-event `socket.on`.
- The room worker routes the family by pattern:
  `router.onPattern(modSocketEventPattern(name), (event, ctx) => …)`; the
  handler takes the mod id from `parseModSocketEvent(event)`.
- Rate limits are keyed per feature as `mod:*:{feature}:{verb}` in
  `the rate-limiter config; buckets are per full event name, so per mod.
- Admin-only features go in `ADMIN_MOD_SOCKET_EVENTS`; the website worker
  forwards those only for sockets with the admin role (the room worker
  trusts that, like every `admin:*` event). Today: `admin:action`, the
  buttons a mod puts on its KrabbieMatrix card (`krab.admin.setActions`).

Lua event names (`onCatalogueAction`) are not socket events — they're
already scoped, since only the owning mod's runtime receives them.

### The snail market (reference mod)

`snail-market` is a weekly pop-up market, in the mod's main script. It ships no `instances.json`: everything in the world is
spawned by the script.

- **Schedule** — on game days where `day % 7 == 6` the script spawns the
  stall (`market_stall`) at the clear spot nearest the island's centre —
  walkable, overlapping no other object's interaction circle or collider,
  with 4 units kept free for Selma where the island has room (a crowded
  island gets the clear spot, or the least crowded one) — and Selma the sea
  snail (`snail_vendor`) 2.2–5 units from it, also clear, with
  `krab.objects.spawn`,
  and toasts room-wide. The next `onDayChange` removes both. Spawns aren't
  saved, so `onModLoad` on a market day puts them back with the week's
  lineup and stock from the room-scoped savefile.
- **Goods** — five of twelve each week (at least one treat, keepsake and
  finery), 1–5 units each. Treats apply on the spot (hunger, happiness,
  stress, an emote); keepsakes join the crab's collection (+2 happiness per
  keepsake per day); finery is an exclusive decoration from the
  decorations list, only for a crab that owns its shell. At most two per
  crab per market; 10 % of each sale to the treasury.
- **Players** — one catalogue on both objects with Selma as inline narrator;
  `onPlayerClick` and every purchase send the player's overlay (owned
  keepsakes, limit reached, no shell of your own). Refusals are toasted as
  i18n keys.
- **AI crabs** — a `perCrab` action `shop-at-snail-market` (SelfActualization
  30, Belonging 15) is opened to every crab that can still buy something;
  `onCrabActionPlan` picks a good (a treat when hungry) and `onCrabAction`
  buys it if a player didn't get there first. A crab shops again an hour
  later at the earliest.

### The restaurant (reference mod)

`krusty-kelp-restaurant` is the whole restaurant, in
the mod's main script, on nothing but the
generic hooks above. The game has no restaurant code.

- **State + savefile** — menu, rules, stock, staff and payroll books live in
  the script's Lua tables and its own `krab.storage` (stock mod-wide,
  staff and books room-scoped). Only a base room that runs the restaurant
  (`not krab.room.isModRoom()` and the `krustyKelpRestaurant` flag not
  off) saves, so the dining hall never overwrites the stock.
- **Menu panel** — published with `krab.ui.setCatalogue("restaurant", …)`
  after every change; its text lives in the mod's
  locale file under `mod.krusty-kelp-restaurant/menu`.
  `onCatalogueAction` serves a player's order on the spot (checks: a
  driven crab, item on the menu, in stock and switched on, affordable,
  restaurant unlocked; rings `cash-register`) and applies the owner's
  stock edits (clamped 0–999).
- **Eating** — `eat-at-restaurant`, registered in rooms that run the
  restaurant: `onCrabActionPlan` picks the order (which sets how long the
  crab eats), `onCrabAction` charges, feeds, adds happiness, takes the
  portion off the shelf and has the crab say the "yum" line.
- **Restock shifts** — `restock-restaurant`: a `duty` (Work 60 / Duty 40),
  `perCrab`, preferred 2.5× by the cook and chef, counted as `work`.
  Staff are made ready 15 game minutes after hiring or their last shift
  (`krab.crabActions.setReady`); a finished shift adds one of every
  enabled item.
- **Hiring** — `onCrabSpawned` hires arrivals whose character job is
  `restaurant-cook` / `chef-and-restaurant-owner`; `onCrabWorkDone` (a
  crab finished a workpool shift) hires jobless crabs. Both respect the
  capacity of 5, and only while the restaurant is open (runs here and
  `not krab.world.isTypeLocked("restaurant")`). Staff survive a restart;
  those who left the island meanwhile are dropped.
- **Payroll** — once per game day (`onDayChange`): every employee gets
  one shift's pay, the base 150 kelp scaled by the homeless share
  (`1.2 − homeless/total × 1.5`, clamped to 60–120 %), and 5 % of the
  payroll goes to the community treasury (`krab.treasury.deposit`). Pay
  goes through `krab.crabs.pay`; an employee who left is dropped instead.
- **Daily restock** — on load and on `onDayChange`: tops each enabled
  item up to its share of one day of demand (crabs × hunger gained per
  day ÷ the hunger threshold, from `krab.crabs.census` and
  `krab.world.secondsPerGameDay`). A menu with nothing enabled is opened
  entirely, since it would starve every crab. New menu items start
  switched on and empty.

Without the mod (or its script) nobody works or eats there, and the
restaurant's click opens an empty panel.

### Authoring

- [x] `bun run scaffold <id>` (from a mod folder) — generate a sibling starter mod
- [x] `bun run validate` (from a mod folder) — CI-friendly manifest validator
- [ ] Repo-level `bun run mod:validate` that scans the mods folder for CI use
- [ ] In-game placement tool — admin can place/move/delete mod instances and write back to the instances file
- [ ] `mod:dev` watch mode — hot-reload mods on file change without server restart
- [ ] Manifest type definitions exported as JSON Schema for editor autocomplete

### More effect kinds

- [x] `playSound { soundId, volume? }` — built-in SfxId or `mod:path/to.wav`
- [x] `spawnPickup { type, count, radius }` — drop base PickupTypes around the object
- [x] `setHappiness { amount }` — absolute set instead of additive
- [x] `addEmoji { emoji }` — make the visiting crab emote
- [x] `freezeCrab { ms }` — pause crab AI for N ms (ritual / cutscene use)
- [x] `unlockQuest { questId }` — gate quest activation behind a structure visit
- [x] Per-effect `cooldownMs` (per instance, per crab/player)
- [ ] Per-mod custom PickupType registration (currently restricted to base PickupType enum)
- [ ] Visit-hook `playSound` (currently click-only — visit hook has no Room ref; needs a queue similar to `pendingEventLogs`)

### More hooks

- [x] `onTick { intervalDays }` — periodic effect (e.g. spawn a pickup every game-day)
- [x] `onShellSold` — fire when any shell is sold (mod can react to economy changes)
- [x] `onCrabSpawned` — fire when a new crab arrives
- [x] `onPlayerArrive` — fire when a player joins the room
- [x] `onDayChange` — fire on day boundary

### Asset features

- [ ] Mod-shipped audio files (extend the static mount, add an audio registry)
- [ ] Mod-shipped textures for material override
- [ ] FBX support in the mod model registry (currently GLB-only)
- [ ] Animation declarations on mod models (currently filtered out)
- [ ] Per-mod asset budget: total MB cap + triangle cap surfaced in manifest

### Distribution

- [x] `disabled/` folder inside the mods folder — folders here are scanned for the listing but not registered. Move a mod under `disabled/{modId}/` to take it offline without deleting the files; move it back up to re-enable.
- [x] Per-room enable/disable toggle. `RoomConfig.disabledMods: string[]` in the room's config savefile skips a mod's instances in that room while leaving the registry entry intact (so saved object savefile rows still resolve). Admin endpoint: `POST /api/mods/:modId/room/:roomId` with `{ enabled: boolean }`. Effective on the next room boot — not hot-applied to live rooms (no cross-thread surgery).
- [x] Mod browser UI in-game (Krabbie Matrix → Mods tab). Pulls `GET /api/mods?roomId=…` so the listing reflects the room's `disabledMods` filter, plus mods that didn't load (incompat / unsigned / invalid-manifest) with status badges and the underlying error.
- [x] Mod registry / signing for the public deployment. Set `MOD_SIGNING_KEY=<secret>` on the server; mods must include a `signature` field that is the HMAC-SHA256 of the canonical manifest (keys sorted, `signature` stripped). Unsigned and mis-signed mods are listed with status `unsigned` / `invalidSignature` and excluded from the runtime registry. Self-hosted servers leave the env unset and accept everything. Canonical-encoder + verifier live in the mods controller's parsers module (`canonicalJsonStringify`, `verifySignature`).
- [x] Compat-version gate with a clear "this mod needs server X.Y" message. Mismatched mods come back as `incompatVersion` in the listing with `requiredCompatVersion` / `serverCompatVersion`; the UI shows "Needs server vX (server is vY)".
- [x] Mod-asset CDN routing. `getCDNUrl()` already wraps every model URL it issues, so `/mods/{modId}/...` URLs are routed to CloudFront automatically when `VITE_CDN_URL` is set. Run the CDN asset upload script with `INCLUDE_MODS=1` to sync the mods folder to S3 under the `mods/` prefix (`disabled/`, `scripts/`, `node_modules/`, `package.json` and markdown files are filtered out). Cache header is `public, max-age=3600` for `mods/*` so admins can swap a model and it propagates within the hour without a CloudFront invalidation. The deletion sweep skips `mods/*` keys when `INCLUDE_MODS` is unset, so a plain client redeploy never wipes the mod assets.

### Robustness

- [ ] ID-collision policy — currently last-loaded wins; prefer refuse-with-error
- [ ] Save-game compat: missing-mod placeholder for orphaned object savefile rows
- [ ] Per-mod load timing in logs (which mod is slow on startup)
- [ ] Dry-run validator that reports what would load without registering
- [ ] Schema-version migration: when `MOD_SCHEMA_VERSION` bumps, auto-shim old manifests where possible
- [ ] Watchdog: restart on N consecutive validation failures (currently logs and continues)

### Layer 2B — sandboxed client scripts (deferred)

Allow mods to ship a `script.js` that runs in a Web Worker with no DOM/network
access, narrow API: read object state, emit visual effect, play sound,
request a server action. Strictly cosmetic — gameplay-affecting calls go
through the existing socket channel and are validated server-side.

- [ ] Web Worker host with locked-down message API
- [ ] CSP review: no `eval`, no `Function()`, no `<script>` injection
- [ ] Per-mod CPU/memory budget enforcement
- [ ] API surface design: read scene state, emit particle, play sound
- [ ] Deferred until at least one mod genuinely needs it

### Layer 3 — server-side rule extensions (deferred)

Mods register handlers against typed extension points (`onTick`,
`onCrabInteract`, `onShellSold`) and run inside their room's worker thread.

- [ ] Extension-point catalog (which events, what payload, what return shape)
- [ ] Sandboxed module loader (Node `vm` or worker_threads with restricted globals)
- [ ] Resource budgets per handler invocation
- [ ] Signed-mod allowlist for the public deployment
- [ ] Self-hosted servers can opt into unsigned mods via config flag
- [ ] Deferred until there is a clear use case beyond "fork the repo"

### Risks to address before opening modding to the public

- [ ] **ID collisions** — currently silently skip; should warn/refuse loudly
- [ ] **Asset budget** — no enforcement yet; one bad mod can blow the cache
- [ ] **Multiplayer parity** — every client must download every mod's assets before the world makes sense
- [ ] **Save-game compat** — removing a mod orphans its instance ids in the object savefile
- [ ] **Versioning** — `compatVersion` is checked but no migration path

## CLI tools

Each mod folder ships its own `package.json` with `bun` scripts. Run them
from inside the mod:

```
cd example-crystal-tower
bun run validate                # validate this mod
bun run validate <other-mod>    # validate any sibling mod
bun run scaffold my-new-mod     # create a sibling mod in the mods folder
bun run scaffold my-new-mod --author "Name"
```

`validate` exits non-zero only on hard failures (manifest invalid, folder
mismatch, wrong `compatVersion`). Per-field warnings (one bad effect, missing
GLB) print but exit 0 — same policy the server uses, where one broken item
doesn't disqualify the rest of the mod.

The validate and scaffold CLIs import the same parsers module
the server uses on startup, so a clean validation here matches what the
server does at load time.

## References

- `#types/system/mods/mods` — manifest + effect type definitions
- Mods config — runtime registry and helpers
- Mods controller loader — loader orchestration + builders
- Mods controller parsers — pure, logger-agnostic validators (shared with mod CLIs)
- Mods controller effects — effect runner
- `renderGameObject` (client object registry utils) — render dispatch
- The `example-crystal-tower` mod's validate and scaffold CLIs — mod-local CLIs
- The `example-crystal-tower` mod — worked example
- The multi-threaded architecture doc — room isolation, relevant for Layer 3
