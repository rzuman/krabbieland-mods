-- .luacheckrc — optional editor-side lint config for mod authors.
--
-- The *canonical* mod-scripting linter is `bun run lint` in this repo, which is
-- a JS-only checker (`scripts/lint-mods.ts`) that walks the Lua
-- AST via luaparse. That's what CI runs; no system Lua toolchain
-- required.
--
-- This file exists so authors who install `luacheck` locally get
-- editor-integrated feedback that matches the CI checker. The
-- allowlists here are duplicated across three files — keep in sync
-- when adding a host-API method:
--   1. scripts/lint-mods.ts        — canonical (source of truth)
--   2. .luacheckrc                      — this file (editor tools)
--   3. the game repo's server/src/game/controllers/mods/scripting/krab.d.lua — LuaCATS types (editor autocomplete)
--
-- Docs: https://luacheck.readthedocs.io/en/stable/config.html

std = "min" -- Start from a stripped stdlib. Add back only what mods need.

-- Forbid writing to any global. Mods that want state should use
-- krab.storage.* — a writable global is either a typo (missing `local`)
-- or a leak.
globals = {}

-- Read-only globals. Anything not listed here fails with "accessing
-- undefined variable". Includes:
--  1. Lua 5.4 stdlib subset we allow (math, string, table, tostring, …).
--  2. The `krab` host-API table with its full nested field allowlist.
--
-- Adding a new host-API method requires updating BOTH this file and
-- the game repo's server/src/game/controllers/mods/scripting/krab.d.lua so lint + type-check stay in
-- lockstep. Prefer that friction over silent drift.
read_globals = {
  -- ── Lua 5.4 stdlib subset ──────────────────────────────────────────
  -- Explicitly enumerated (not `std = "lua54"`) so we can drop unsafe
  -- modules (io, os, debug, package, require, load, loadfile, dofile,
  -- loadstring). The runtime strips these already but this keeps the
  -- author's editor honest.
  "assert",
  "error",
  "ipairs",
  "next",
  "pairs",
  "pcall",
  "print",
  "select",
  "tonumber",
  "tostring",
  "type",
  "xpcall",
  "math",
  "string",
  "table",
  "utf8",
  -- Note: no `os`, `io`, `debug`, `package`, `require`, `load`,
  -- `loadfile`, `dofile`, `loadstring`, `_G`, `_ENV`, `rawget`,
  -- `rawset`, `rawequal`, `rawlen`, `getmetatable`, `setmetatable`,
  -- `getfenv`, `setfenv`, `collectgarbage`, `newproxy`. Any use of
  -- these fails the lint.

  -- ── Host API: krab.* ───────────────────────────────────────────────
  -- Nested `fields` recursion is what enables *positive* allowlisting
  -- — accessing `krab.somethingElse` fails just as loudly as accessing
  -- `os.execute`. Keep sorted by top-level then alphabetical.
  krab = {
    fields = {
      -- Handler registration + logging + toast + time.
      on       = {},
      log      = {},
      toast    = {},
      time_ms  = {},
      text     = {},

      -- Per-mod key/value store (mod-scoped + room-scoped variants).
      storage = {
        fields = {
          get         = {},
          set         = {},
          delete      = {},
          roomGet     = {},
          roomSet     = {},
          roomDelete  = {},
        },
      },

      -- Crab mutations. See KrabCrabs in krab.d.lua for signatures.
      crabs = {
        fields = {
          addHappiness  = {},
          setHappiness  = {},
          grantKelp     = {},
          charge        = {},
          recoverStress = {},
          addEmoji         = {},
          freeze           = {},
          spawn            = {},
          countByCharacter = {},
          setHunger        = {},
          say              = {},
          info             = {},
          census           = {},
          setEmployed      = {},
          pay              = {},
          list             = {},
        },
      },

      -- The room's clock and what's unlocked.
      world = {
        fields = {
          gameDay           = {},
          clock             = {},
          secondsPerGameDay = {},
          isTypeLocked      = {},
          jumpToDay         = {},
        },
      },

      -- Facts about the room the runtime is attached to.
      room = {
        fields = {
          isModRoom   = {},
          featureFlag = {},
        },
      },

      -- Community treasury.
      treasury = {
        fields = {
          deposit = {},
          rates   = {},
        },
      },

      -- Panels the script fills.
      ui = {
        fields = {
          setCatalogue        = {},
          setCatalogueOverlay = {},
        },
      },

      -- Admin buttons on the mod's KrabbieMatrix card.
      admin = {
        fields = {
          setActions = {},
        },
      },

      -- Objects the script spawns while the room runs.
      objects = {
        fields = {
          spawn  = {},
          remove = {},
          list   = {},
        },
      },

      -- Shell cosmetics (the mod's own decorations).
      shells = {
        fields = {
          addDecoration = {},
          hasDecoration = {},
        },
      },

      -- Sound effects.
      sound = {
        fields = {
          play = {},
        },
      },

      -- Community hope meter.
      hope = {
        fields = {
          add = {},
        },
      },

      -- Town-hall policy vote (state + resolve).
      policy = {
        fields = {
          state = {},
          resolve = {},
        },
      },

      -- Crab AI actions owned by the script.
      crabActions = {
        fields = {
          register = {},
          setReady = {},
        },
      },

      -- Quest objectives a mod observed completing.
      quests = {
        fields = {
          track = {},
        },
      },

      -- Player-side helpers.
      players = {
        fields = {
          possessedCrabId = {},
          error           = {},
        },
      },
    },
  },
}

-- Don't fail on unused loop variables (`for _, v in ipairs(...) do ...`
-- is fine even when `v` is only conditionally used); everything else
-- unused stays a warning.
unused_args = false

-- Where to look for mod scripts. `luacheck` invoked without a path
-- picks these up automatically.
include_files = {
  "*/scripts/**/*.lua",
  "*/rooms/*/scripts/**/*.lua",
}

-- Skip vendored / generated Lua (there is none right now, but declare
-- it so we don't accidentally lint anything that lands here later).
exclude_files = {
  "*/krab.d.lua", -- per-mod copies auto-synced by the loader
  "**/vendor/**",
}
