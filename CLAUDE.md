# Krabbieland mods

This folder is its own git repository (`rzuman/krabbieland-mods`). The game repository checks it out into `server/mods/` and ignores it. Work here is committed in this repo, not the game repo.

Mod content: one folder per mod (`king-donald-crab/`, `krusty-kelp-restaurant/`, `town-hall/`, …), each with a manifest, Lua scripts, optional `quests.ts` and `quests.json`, and assets. The tooling lives in `scripts/`.

## Commands

Run from this folder (`cd server/mods`, or `bun run --cwd server/mods <script>` from the game repo):

- `bun run lint`: static analysis of every mod's Lua. Exits 1 on any finding. This is what CI runs.
- `bun run lint:strict`: currently broken. `--strict` is read as a file name (tracked in the game repo's `TODO.md`). Don't rely on it until fixed.
- `bun run quests`: compile each `quests.ts` to `quests.json`.
- `bun run quests:check`: exit 1 if a committed `quests.json` is out of date.
- `bun run check`: `quests:check` then `lint`. Run before every commit.

Dependencies (`luaparse`) resolve from the game repo's `node_modules`. In a standalone clone, run `bun install` here first. Do not run `bun install` inside the game repo's lockfile workflow.

## Rules

- **Never commit, push, or rewrite history unless the user explicitly asks for that commit.** Leave changes in the working tree for review.
- **Quests are TypeScript, JSON is generated.** Edit `quests.ts`, then run `bun run quests`. Commit both files. Never hand-edit `quests.json`; the server re-validates it on load but it must match the source.
- **Lua sandbox.** Mods may use only the allowlisted globals and `krab.*` host methods. `lint` enforces this. If a script needs a new host method, that is a game-engine change, not a mod change. Stop and say so.
- **Keep the three allowlists in step** when a host method is added: `scripts/lint-mods.ts` (source of truth), `.luacheckrc`, and the LuaCATS `krab.d.lua` in the game repo.
- **Generated files stay out of git.** `*/krab.d.lua` copies are gitignored.
- **Assets:** follow the attribution rules in `MOD_RULES.md`. Don't add an asset without a licence and credit.
- **Player-facing text** needs both `en` and `nl` entries. Missing NL is a bug.
- **Savefiles are game-owned.** Never edit mod savefiles (`data/mods/{modId}/` in the game repo) by script. Use the maintenance API.

## Where to read more

- `README.md`: mod format, manifest, quests, what the loader enforces.
- `MOD_RULES.md`: the numbered mod rules and which are enforced today.
- `SCRIPTING.md`: the Lua API and sandbox.
- `PRIOR_ART.md`, `PRIOR_ART_POLICY.md`: reuse and licensing policy for borrowed content.
- `ROOMS.md`, `TOWN_HALL_VOTE_RISKS.md`: room layout and the town-hall vote design risks.
