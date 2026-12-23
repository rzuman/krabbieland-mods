# How other games do modding

A survey of how established game modding systems structure their mods, what
rules they enforce, and what we should copy or avoid. It feeds the rules in
`MOD_RULES.md`.

**Source quality.** This survey comes from web searches of official docs, wikis
and community posts. I did not read every linked page in full, so the details
below are summaries. Check a specific claim against the linked source before
building on it. Version numbers vary by game release and are not given here.

## Summary table

| Game | Mod unit | Content format | Identity | Conflict model | What we take |
| --- | --- | --- | --- | --- | --- |
| Factorio | Folder or zip with `info.json` | Lua files run in fixed stages | Prototype name, unique per type | Load error on duplicate | Staged load order; refuse duplicates loudly |
| Minecraft (datapacks) | Folder with `pack.mcmeta` | JSON per registry entry | `namespace:name` resource location | Later pack overrides files; tags merge | Namespaced ids; merge-by-default for tag-like lists |
| RimWorld | Folder with `About/About.xml` | XML `Def`s, optional XML patches | `defName` | Overwriting a def wins by load order; patch ops compose | Patch, do not overwrite; declare dependencies |
| Stardew Valley (Content Patcher) | Folder with `manifest.json` | `content.json` with `Changes` | Asset path (target) | Ordered patches on the same target | Declarative, ordered, composable edits |
| Skyrim (Creation Kit) | Plugin file (`.esp`/`.esm`) | Binary records | Form ID = master index + local id | Later plugin silently wins | Deterministic order; ids owned by their mod; avoid silent overrides |

## Factorio

- **Mod shape.** `info.json` is the only mandatory file. It declares the name,
  version and dependencies. Dependencies are strings with an optional version
  operator and an optional `?` prefix for soft dependencies
  ([Factorio mod structure](https://lua-api.factorio.com/latest/auxiliary/mod-structure.html),
  [Modding tutorial: mod structure](https://wiki.factorio.com/Tutorial:Mod_structure)).
- **Stages.** Loading runs in fixed stages: settings, then data (`data.lua`),
  then `data-updates.lua` for every mod, then `data-final-fixes.lua`. A mod can
  change another mod's data without depending on load order
  ([Data lifecycle](https://lua-api.factorio.com/latest/auxiliary/data-lifecycle.html)).
- **Paths.** Files are referenced with a `__modname__/path` prefix that the
  game resolves to the mod's folder. A mod cannot check whether a file exists
  from Lua, and file names are case-sensitive
  ([FileName type](https://lua-api.factorio.com/latest/types/FileName.html),
  [Modding FAQ](https://wiki.factorio.com/Tutorial:Modding_FAQ)).
- **Conflicts.** Two mods defining the same prototype name fail at load with a
  "registered twice" error. The community fix is to add a mod-specific prefix
  to the name.

**Take:** stages with a fixed order, so authors know when their code runs. A
loud error for duplicate ids instead of a silent win. The prefix convention
shows that the loader can own paths.

**Avoid:** the path prefix still exposes the mod's name to every reference, so
renaming a mod breaks its files. Our loader should scope ids in one place,
not in every file.

## Minecraft (datapacks)

- **Identity.** Every entry has a resource location `namespace:path`. The
  namespace is the pack's own name, and a missing namespace defaults to
  `minecraft` ([Forge resources](https://docs.minecraftforge.net/en/latest/concepts/resources/),
  [Slimeknights resource location](https://slimeknights.github.io/docs/json/resource-location)).
- **Layout.** Entries live under `data/<namespace>/<registry>/...` with a `.json`
  suffix ([NeoForge tags](https://docs.neoforged.net/docs/1.21.3/resources/server/tags)).
- **Overrides and tags.** Files from a higher pack override lower ones. Tags are
  the exception: they merge across packs and can reference other tags. A cycle
  in tags stops the pack from loading.
- **Convention.** Use your own namespace for anything new. Use another namespace
  only to override or to append to a tag.

**Take:** namespaced ids by default, so new content from two packs cannot clash.
A merge rule for list-like data, such as tags, so two mods can each add to a set.
Loud failure on circular references.

## RimWorld

- **Defs.** Content is XML `Def`s identified by `defName`. Defs can inherit from
  an abstract base through `ParentName`.
- **Patches.** Mods change other mods' defs with `PatchOperation`s written as
  XPath-targeted XML in a `Patches` folder. Patches can be conditional on another
  mod being loaded
  ([RimWorld Wiki: PatchOperations](https://mail.rimworldwiki.com/wiki/Modding_Tutorials/PatchOperations)).
- **Conflicts.** The most common cause of XML conflicts is overwriting a def or
  a base class wholesale. Players report errors for a field defined twice in one
  block. Community advice is to inherit from the vanilla base, not redefine it
  ([Compatibility guide](https://www.rimworldwiki.com/wiki/Modding_Tutorials/Compatibility)).

**Take:** patch, do not overwrite. Two mods that change different fields of one
def should both work. A declared optional dependency (conditional patch) is
better than assuming another mod is present.

**Avoid:** XPath patches are fragile. A rename in the base def breaks every
patch that targets it. Our typed ids should make that a compile error, not a
silent miss.

## Stardew Valley (Content Patcher)

- **Shape.** A pack is a folder with `manifest.json` (metadata) and
  `content.json` (instructions). The instructions are a `Changes` array of
  actions (`Load`, `EditData`, `EditImage`, `Include`), each with a `Target`
  asset path and a format version ([Stardew Valley wiki: Content Patcher](https://stardewvalleywiki.com/Template:Content_Patcher_example/doc),
  [SMAPI cp-migrate](https://smapi.io/cp-migrate)).
- **Format version.** Packs declare the format they target, and an old format
  can break after a game update. Migration is a tool, not a manual edit.
- **Splitting.** `Include` splits a large pack across files.

**Take:** an ordered list of small, declarative edits. Each edit names what it
changes. The format version is explicit, so a breaking game update is detectable.
Splitting content across files is a first-class action.

**Avoid:** asset paths as identity. Targets are paths, so moving a file breaks
every change that points at it. Our rule 12 (bare ids, loader resolves paths)
avoids this.

## Skyrim (Creation Kit)

- **Form IDs.** A record's id is its owning master's index plus a local id. The
  index depends on the load order of the user, so the same record can have
  different ids in different setups ([UESP: Mod file format](https://en.uesp.net/wiki/Skyrim_Mod:Mod_File_Format),
  [Skyrim wiki: ID](https://skyrim.fandom.com/wiki/ID)).
- **Load order.** When two plugins change the same form, the later one wins. The
  winner is silent. Players find conflicts with external tools
  ([TES5Edit appendix](https://tes5edit.github.io/docs/11-appendix.html)).
- **Masters.** A plugin can depend only on masters, and a forgotten master gives
  "form with a master file ID but no match" errors ([UESP: data file](https://ck.uesp.net/wiki/Data_file)).

**Take:** a deterministic load order, and a record owned by one mod. Ids that
depend on the user's load order are the thing to avoid.

**Avoid:** silent last-wins overrides. Our loader should report a collision and
refuse it, as rule 8 already says.

## What this means for Krabbieland

These patterns match the rules we already wrote, with three additions:

1. **Stages are explicit.** The loader runs mods in a fixed order: manifest and
   ids, then content, then patches that edit other mods' content. Authors get a
   list of stages in the docs, so they know when their code runs.
2. **Edits are patches, not replacements.** A mod that changes a base object or
   another mod's object writes a typed patch, the way Content Patcher and
   RimWorld do. Wholesale overwrites are refused.
3. **Merge rules are declared.** For list-like data (feed posts, tags, quest
   unlocks), the type says whether a mod appends or replaces. The default is
   append, so two mods can add posts without a conflict.

Rules 1 to 12 in `MOD_RULES.md` already cover identity, typed references,
bare ids and loader-owned paths. The stages, patch model and merge rules are
the open design questions for the next version of that document.
