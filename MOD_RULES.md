# Mod rules

The rules every mod follows. They apply to all mods, including the reference mods.

The goal: an author cannot make a real mistake without the build or the lint
catching it, and never has to guess what a field means.

Each rule has the same four parts:

- **Rule**: what must be true.
- **Why**: the reason, so the rule survives edge cases.
- **Enforced by**: the check that catches a violation today.
- **Status**: `enforced` when the check exists, `to build` when it does not.

Rule numbers are stable. Other documents refer to them.

## Glossary

- **Mod**: a folder with a `mod.json` manifest, owned by one author.
- **Base content**: the game's own objects, quests, characters and sounds.
- **Bare id**: a name without a scope or path, such as `sandcastle`.
- **Scope**: the loader's prefix that makes an id unique to one mod.
- **Loader**: the server code that reads mods, resolves ids, applies patches and
  refuses conflicts. Authors never call it directly.
- **Asset**: a model, image, sound or other file that the mod ships.
- **Provenance**: who made an asset, under what licence, from what source, and
  with which AI model, if any.
- **AI declaration**: the provider, model and local-or-cloud status of an AI
  model used in a mod (rule 22).

---

## Data and code

### 1. JSON holds text and plain metadata only

JSON is allowed for two things:

- **Manifest** `mod.json`: id, name, author, version, `compatVersion`,
  `license`, `aiUse`, `aiTraining`, optional `dependencies`, thumbnail.
- **Locales** `locales/{lang}/*.json`: player-facing strings.

Anything that names a game thing or drives a mechanic is typed TypeScript (rule 2)
or Lua (rule 3). That includes object types, placements, colliders, feed posts,
characters, jobs, quests, rewards and click actions.

**Why:** JSON cannot say "this must be a `GameObjectType`", so a wrong value
reaches the game without a compile error.

**Enforced by:** the manifest validator and the locale-key check.
**Status:** `to build`. Reject any other JSON in `mod:lint`.

### 2. Content is typed TypeScript, checked by the compiler

Each content file is a `.ts` file whose default export is typed against a type from
`#types/system/mods/mods` (for example `ModQuestFile`). Enum values come from the
shared enums (`GameObjectType`, `QuestCategory`, `QuestObjectiveType`,
`CharacterIdEnum`), never from string literals.

- The `.ts` file is the source the author edits.
- The loader reads a **generated JSON** artifact. Generated files are the build's
  wire format. Authors never edit them, so they are exempt from rule 1.
- The generated JSON is re-validated on load, so a stale or hand-edited file
  cannot break the game.

**Enforced by:** the TypeScript compiler (typecheck covers the mods folder), the
freshness check (`mods:quests:check`), and the loader's validator.
**Status:** `enforced` for quests. `to build` for every other content type.

### 3. Behaviour is Lua, and only Lua

Anything that happens when a player or crab acts is Lua, in a handler registered
with `krab.on`, using the typed `krab.*` host API. Declarative effects are allowed
only where the effect vocabulary already covers the case.

Data says what exists. Lua says what happens. TypeScript content never runs game
logic at load time.

**Enforced by:** the Lua static analysis (`mod:lint`) and the host-API allowlist.
**Status:** `enforced`.

### 4. Every reference is checked at build time

A reference is any value that points at something else: an asset id, a model id,
an object type, a quest id, a locale key, a sound id, a character id.

- A missing asset file, or a wrong file type, is a **build error**.
- A reference to a missing id is a **build error**.
- The loader still drops a bad item on load, so the game keeps running. The
  author's build fails first, so the bad item never ships.

**Enforced by:** `mod:lint --strict`.
**Status:** `to build` for asset and id checks. The strict mode must fail on any warning.

### 5. Player-facing text is a locale key, in every language

- No literal user-facing text in TypeScript, Lua or JSON outside locales.
- Every key a mod uses resolves in **every** supported language (`en`, `nl`).
- The author writes the key without its scope, such as `quests.premiumSandEmpire.title`.
  The loader adds the scope (rule 12).

**Why:** a missing translation is a visible bug for the player who speaks that language.

**Enforced by:** the locale-key check.
**Status:** `to build` for the two-language completeness check.

### 6. One fact, one place

A value is written once. A second value is derived from the first.

- A collider size is written once, not at the object level and again in the collider block.
- A model's scale, tilt and position belong to the model entry, referenced by id.
- A number is never copied from another file to keep two files in step.

**Enforced by:** review.
**Status:** `to build` for a lint that finds the same geometry value set twice on one object.

### 7. Every magic number has a name and a reason

Geometry and tuning numbers are named constants in TypeScript. Each has a comment
that says where it comes from: measured from the model, tuned by eye, or set by a
design rule. A bare `2.52495` is not allowed.

**Enforced by:** review.
**Status:** `to build` as a reviewer checklist item.

### 8. Ids are scoped, unique and never silently replaced

- The mod id is kebab-case and equals the folder name and the manifest `id`.
- Local ids (object types, quests, posts, characters) are unique within the mod.
  kebab-case or camelCase, as the type requires.
- A reference to base content uses the base id (`brand_expansion`).
- A reference to another mod's content is a typed cross-mod reference, never a string.
- A mod never replaces a base id or another mod's id. A collision is **refused
  with an error**, not overwritten and not silently skipped.

**Why:** Factorio refuses duplicate prototype names loudly. Skyrim's silent
last-wins override is the classic source of unexplained bugs.

**Enforced by:** the id validators.
**Status:** `to build` for collision refusal. Today a collision is silent, which is a known risk.

### 9. Third-party assets are credited, from one record

Every asset the mod did not make has a provenance record (rule 18). The credits
shown to players, and the README, are generated from that record. Nothing is
written twice.

A mod with an asset that has no provenance record does not ship.

**Enforced by:** the provenance check.
**Status:** `to build`.

### 10. Text is for players, not for the author's notes

- No TODO, debug or dev-only text in locale files.
- Dialogue and copy pass the persona review before a mod goes public.

**Enforced by:** review and the locale check.
**Status:** `to build` for the locale check. Review is manual.

### 11. A mod touches only its own folder

A mod reads its own files and the host API. It never writes outside its folder
and never edits a generated file. Generated files are regenerated by tooling, and
hand edits are overwritten.

Content and state live in different places, and the loader decides which is which:

- **Content** (code, manifests, locales, models, docs): `server/mods/{modId}/`.
- **State** (savefiles: `storage.pb`, `storage/`, `rooms/{roomId}/` savefiles,
  backups, migration logs): `data/mods/{modId}/`. Only this folder is committed
  to the private data repository.

Authors never write to `data/mods/`. The game does.

**Enforced by:** the Lua sandbox (no filesystem access) and the generated-file header check.
**Status:** `partly enforced`. The Lua sandbox is in place; the header check is `to build`.

### 12. Paths and prefixes belong to the loader

A mod never contains a file path, a URL, a scope prefix or a namespace. The loader
owns all of them, so each mod's code, files and state are uniquely scoped.

Forbidden in any mod file (TypeScript, Lua, JSON):

- Filesystem paths and folder names, such as `models/sandcastle.glb`.
- URLs, such as `/images/...` or `https://...`.
- Scope prefixes, such as `mod:{modId}/...`, `game:mod.{modId}/...` or `mod:{modId}:...`.
- The mod id typed into a string, including locale keys and storage keys.
- Hand-built socket event names. Use `modSocketEvent`.

Authors write bare ids. The loader resolves them:

| Author writes | Loader resolves to |
| --- | --- |
| `model: 'sandcastle'` | the mod's sandcastle model, scoped as `mod:{modId}/sandcastle` |
| `image: 'sandcastle'` | the mod's sandcastle image |
| `title: 'quests.premiumSandEmpire.title'` | `game:mod.{modId}/quests.premiumSandEmpire.title` |
| `id: 'premium-sand-empire'` | `mod:{modId}/premium-sand-empire` in the registry |
| `krab.storage.set('count', n)` | the mod's own storage namespace |
| `krab.on('...', fn)` | the mod's own Lua VM, one per mod and room worker |

A bare id that names nothing is a build error (rule 4). A hand-written scope is a
build error, so the scope is never ambiguous.

**Why:** Factorio's `__modname__/` prefix ties every reference to the mod's name,
and Stardew's asset-path targets break on any move. Owning this in the loader
avoids both.

**Enforced by:** the loader (scopes and resolves) and the build check that rejects
forbidden strings.
**Status:** `to build` for the forbidden-string check, and for making `modelId`,
locale keys and quest ids bare.

---

## Loading and changing content

### 13. Loading runs in fixed stages

The loader runs every mod in the same order, so an author always knows when their
code runs.

1. **Manifest**: validate `mod.json`, check `compatVersion`, check the license and AI fields.
2. **Dependencies**: resolve declared dependencies. A missing required dependency
   stops that mod. A missing optional dependency disables only its patches.
3. **Content**: load each mod's own content (objects, characters, quests, posts).
4. **Patches**: apply patches (rule 14) in dependency order, then by mod id.
5. **Final checks**: id collisions, dangling references and unresolved locale keys
   refuse the mod that caused them.

The order is deterministic. The same mods always load the same way.

**Why:** Factorio's data stages and Skyrim's load-order problems show that
implicit order causes unpredictable results.

**Enforced by:** the loader.
**Status:** `to build` as a documented contract; the loader has partial ordering today.

### 14. Change other content only through typed patches

A mod that changes base content or another mod's content writes a **patch**:
a typed entry that names the target id, the field and the new value. It never
replaces the whole target.

- A patch to a missing target is an error, not a silent no-op.
- A patch to an optional dependency is conditional on that dependency being present.
- Two patches that set the same scalar field conflict. The loader refuses the
  later one and reports both mods.

**Why:** RimWorld's most common conflicts come from overwriting whole definitions.
Content Patcher's ordered, named edits compose cleanly.

**Enforced by:** the patch validator.
**Status:** `to build`.

### 15. List fields merge by default, with a declared exception

- A list field (feed posts, tags, quest unlocks) **appends** by default. Two mods
  can each add posts.
- A list that must be replaced is marked as replace in its type, with a reason.
  No mod can replace another mod's list.

**Why:** Minecraft tags merge across packs for this reason. Replacing a shared list
is the most common way one mod silently deletes another's content.

**Enforced by:** the type definition and the merge step.
**Status:** `to build`.

### 16. Versions are explicit

- `compatVersion` in the manifest states the API level. The loader refuses a mod
  outside its supported range, with a message that names both versions.
- A change to a content format bumps the format version and ships a migration.
  A migration is code, not a manual edit.

**Enforced by:** the manifest validator and the migration registry.
**Status:** `enforced` for `compatVersion`. `to build` for format migrations.

---

## Provenance, AI and licensing

These rules are proposals. The policy choices in rules 17 and 19 need a decision
from the team before they are enforced. The disclosure, provenance and notice
mechanics are standard practice across mod platforms (see the prior-art notes).

### 17. Disclose AI use at upload

Each mod declares `aiUse` in its manifest, using one of three labels:

- `none`: no generative AI in the mod.
- `media`: generative AI made promotional art or text only (not shipped in the game).
- `assisted`: a human led the work and AI helped in a supporting role.
- `generated`: AI produced shipped content (code, assets or text in the game).

A mod that ships any AI-made asset cannot declare `none`. The label is shown to
players, and players can filter out `generated` and `assisted` mods.

**Proposed decision:** whether `generated` mods are allowed on the school platform
at all. Until the team decides, they require a human review before listing.

**Enforced by:** the manifest validator and the provenance check.
**Status:** `to build`.

### 18. Every asset has a provenance record

Each asset has one provenance record in typed TypeScript, containing:

- `author` and, for AI-made assets, the AI declaration (rule 22)
- `licence`, as an SPDX identifier (for example `CC-BY-4.0`)
- `source`, a URL to where the asset came from, or the author's own statement
- `aiUse` for that asset, using the labels in rule 17

Credits are generated from these records (rule 9). A missing record fails the
build.

**Enforced by:** the provenance check.
**Status:** `to build`. The reference mod has no provenance records yet.

### 19. AI training use is opt-in

The manifest field `aiTraining` is one of `no`, `ask` or `yes`. The default is
`no`. Nothing in the platform sends a mod's content to a training pipeline
unless the author chose `yes`.

**Proposed decision:** confirm the platform's own training policy before the field
is exposed to authors.

**Enforced by:** the manifest validator and the platform's export code.
**Status:** `to build`.

### 20. Copyright claims are handled by notice, hide and counter-notice

Copyright is the platform's process. Mod authors follow it, and so does the team.

1. A rights holder submits a notice that names the asset, the work it copies and
   the claimant.
2. The mod is **hidden, not deleted**, while the claim is checked.
3. The author is told which asset is claimed and can reply with a counter-notice.
4. A claim with no evidence does not hide a mod. A valid claim removes the asset,
   and the author can re-upload a replacement with provenance.

**Why:** Steam's 2025 false-claim problem showed that removal on an unchecked notice
harms creators. Hiding while a claim is checked keeps the balance fair.

**Proposed decision:** the time limits for a counter-notice and the review process.

**Enforced by:** the moderation process and the mod-hiding flag.
**Status:** `to build`.

### 21. The mod's own licence is declared

`mod.json` has a `license` field with an SPDX identifier. An undeclared licence
fails the manifest check. The default for the school platform is set by the team.

**Enforced by:** the manifest validator.
**Status:** `to build`.

---

### 22. Declare every AI model, and prefer local models

We want authors to use **local** AI (a model that runs on the author's or the
player's own machine) wherever it does the job, instead of cloud services.

- Every AI model used to make or run a mod is declared with three required fields:
  - `provider`: who makes the model or runs it, such as `Ollama`, `Anthropic` or the
    name of an in-house tool.
  - `model`: the exact model name and version, such as `llama3.1:8b` or `claude-sonnet-5-6`.
  - `isLocal`: `true` if the model runs on hardware the author or player controls,
    `false` if the request leaves the machine (a cloud API or hosted service).
- A declaration is required for AI used in **making** a mod (assets, code, text)
  and for AI **run by** a mod. A missing or incomplete declaration fails the build.
- Cloud models are allowed. They are declared, shown to players with the same
  label, and never hidden.
- A mod's Lua code cannot make network calls (rule 3 and the sandbox). Runtime AI
  therefore goes through a host API call, and the host records the declared model
  and `isLocal` for that call.

**Why:** cloud models send content and usage data to a third party, and local
models keep the work on the author's machine. Declaring the model makes both the
copyright and the privacy effect of a mod visible, and lets the platform favour local
tools.

**Proposed decision:** whether the platform shows a local-first badge or ranks local
mods higher, and whether a cloud model needs a stated reason. The rule above only
requires the declaration.

**Enforced by:** the manifest validator, the provenance check and the host API.
**Status:** `to build`.

## Author gate (before a mod is listed)

A mod is ready when all of these pass:

1. The repository's typecheck and lint pass with the mod in the tree.
2. The generated-file freshness checks pass.
3. `mod:lint --strict` passes with no warnings.
4. The mod's tests pass.
5. Every locale key resolves in `en` and `nl`.
6. Every asset has a provenance record (rule 18), and every AI model used has a declaration (rule 22).
7. `aiUse`, `aiTraining` and `license` are set in the manifest (rules 17, 19, 21).

---

## Status summary

| Rule | Topic | Status |
| --- | --- | --- |
| 1 | JSON is text and metadata only | to build |
| 2 | Content is typed TypeScript | partly enforced (quests) |
| 3 | Behaviour is Lua | enforced |
| 4 | References checked at build time | to build |
| 5 | Locale keys in every language | to build |
| 6 | One fact, one place | to build |
| 7 | Named magic numbers | to build (review) |
| 8 | Scoped, unique, never silently replaced ids | to build |
| 9 | Credits generated from provenance | to build |
| 10 | Player-facing text only | to build |
| 11 | Own folder only | partly enforced |
| 12 | Loader owns paths and prefixes | to build |
| 13 | Fixed loading stages | to build |
| 14 | Typed patches, never overwrite | to build |
| 15 | Lists merge by default | to build |
| 16 | Explicit versions | partly enforced |
| 17 | AI disclosure at upload | to build, policy decision open |
| 18 | Provenance per asset | to build |
| 22 | Declare AI provider, model and `isLocal`; prefer local | to build, ranking decision open |
| 19 | AI training opt-in | to build, policy decision open |
| 20 | Notice, hide, counter-notice | to build, process decision open |
| 21 | Declared licence | to build |

## Migration status

The reference mod `king-donald-crab` does not yet follow rules 1, 2, 4, 5, 6, 8,
9, 12, 13, 14, 17, 18, 19, 21 and 22. The file-by-file list is in the team's TODO list,
under the modding section.
