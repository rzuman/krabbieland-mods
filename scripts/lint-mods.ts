/**
 * lint-mods.ts — Static analysis for mod Lua scripts.
 *
 * Parses every `.lua` file under `server/mods/{mod}/scripts/**` and
 * `server/mods/{mod}/rooms/{room}/scripts/**` with `luaparse`, then walks
 * the AST enforcing two rules:
 *
 *   1. **Forbidden global read.** Any reference to an identifier not on
 *      the allowlist below (e.g. `os`, `io`, `debug`, `_G`, `require`,
 *      `getfenv`, `rawset`, …) fails. This mirrors the sandbox that
 *      `LuaRuntime.create()` applies at VM boot — catching it here means
 *      the author sees the error at lint time rather than a silent nil.
 *
 *   2. **Host-API field allowlist.** Any `krab.<x>` or `krab.<x>.<y>`
 *      that isn't one of the declared host-API methods fails. Keeps
 *      typos (`krab.crabs.grantKelps`) from getting past load-time and
 *      no-op'ing at runtime.
 *
 * The allowlists are the *single source of truth* — the same set is
 * described in `server/src/game/controllers/mods/scripting/krab.d.lua` (LuaCATS types
 * for editor autocomplete) and `.luacheckrc` (for anyone running
 * luacheck locally). Keep the three in lockstep when adding a
 * host-API method.
 *
 * Usage:
 *   bun run lint                  # lint every mod, exit 1 on any finding
 *   bun run lint:strict           # same, and warnings fail too
 *   bun scripts/lint-mods.ts king-donald-crab/scripts/bar.lua  # one file
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse, type ast } from 'luaparse'

// ────────────────────────────────────────────────────────────────────────
// Allowlists — keep in sync with .luacheckrc and krab.d.lua.
// ────────────────────────────────────────────────────────────────────────

/**
 * Lua stdlib symbols the sandbox exposes plus the host-API global. Any
 * *read* of an identifier outside this set is a lint failure.
 *
 * Notable omissions (these are stripped at VM boot in runtime.ts):
 *   io, os, debug, package, require, load, loadfile, dofile, loadstring,
 *   _G, _ENV, rawget, rawset, rawequal, rawlen, getmetatable,
 *   setmetatable, getfenv, setfenv, collectgarbage, newproxy.
 */
const ALLOWED_GLOBALS = new Set([
  // Sandbox host API.
  'krab',
  // Lua 5.4 base library subset (safe, pure functions).
  'assert',
  'error',
  'ipairs',
  'next',
  'pairs',
  'pcall',
  'print',
  'select',
  'tonumber',
  'tostring',
  'type',
  'xpcall',
  'math',
  'string',
  'table',
  'utf8',
])

/**
 * Positive allowlist for the `krab.*` table. Keys are the top-level
 * fields; the value is either a nested Set (for sub-tables like
 * `krab.crabs.*`) or null (for direct callables like `krab.log`).
 *
 * Mirror of the JS binding in `runtime.ts#bindHostTable`. Adding a new
 * method requires updating this file + `.luacheckrc` + `krab.d.lua`.
 */
type KrabField = Set<string> | null
const KRAB_FIELDS: Record<string, KrabField> = {
  on: null,
  log: null,
  toast: null,
  time_ms: null,
  text: null,
  storage: new Set([
    'get',
    'set',
    'delete',
    'roomGet',
    'roomSet',
    'roomDelete',
  ]),
  crabs: new Set([
    'addHappiness',
    'setHappiness',
    'grantKelp',
    'charge',
    'recoverStress',
    'addEmoji',
    'freeze',
    'spawn',
    'countByCharacter',
    'setHunger',
    'say',
    'info',
    'census',
    'setEmployed',
    'pay',
    'list',
  ]),
  world: new Set([
    'gameDay',
    'clock',
    'secondsPerGameDay',
    'isTypeLocked',
    'jumpToDay',
  ]),
  room: new Set(['isModRoom', 'featureFlag']),
  treasury: new Set(['deposit', 'rates']),
  ui: new Set(['setCatalogue', 'setCatalogueOverlay']),
  objects: new Set(['spawn', 'remove', 'list']),
  shells: new Set(['addDecoration', 'hasDecoration']),
  admin: new Set(['setActions']),
  sound: new Set(['play']),
  hope: new Set(['add']),
  policy: new Set(['state', 'resolve']),
  players: new Set(['possessedCrabId', 'error']),
  quests: new Set(['track']),
  crabActions: new Set(['register', 'setReady']),
}

// ────────────────────────────────────────────────────────────────────────
// Finding aggregator + AST walker.
// ────────────────────────────────────────────────────────────────────────

interface Finding {
  file: string
  line: number
  code: string
  message: string
}

/**
 * Walk any AST node with a visitor. luaparse's `ast.Node` union covers
 * ~40 node types; a discriminated switch would be huge and would rot
 * every time luaparse adds a node. Reflecting over own keys catches
 * every child regardless of node kind — the visitor only needs to
 * recognise the handful of shapes it cares about.
 */
function walk(node: unknown, visit: (n: ast.Node) => void): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  const asNode = node as { type?: string } & Record<string, unknown>
  if (typeof asNode.type === 'string') {
    visit(asNode as ast.Node)
  }
  for (const key of Object.keys(asNode)) {
    if (key === 'type' || key === 'range' || key === 'loc') continue
    walk(asNode[key], visit)
  }
}

/**
 * Collect every local-binding name declared in this chunk. Used to
 * distinguish `foo` (local, fine) from `foo` (undeclared global read,
 * bad). Lua's scoping rules make this approximate but good-enough: any
 * name that ever appears as the LHS of a `local` in this file, or as a
 * function parameter, or as a for-loop variable, is treated as local
 * anywhere in the file.
 *
 * The imprecision biases toward false-negatives (we might miss a
 * genuine forbidden global read that shadows a local in a different
 * scope). Given the sandbox also strips forbidden globals at runtime,
 * that's fine — this is a static hint, not the only line of defence.
 */
function collectLocals(chunk: ast.Chunk): Set<string> {
  const locals = new Set<string>()
  walk(chunk, (n) => {
    if (n.type === 'LocalStatement') {
      for (const v of n.variables) locals.add(v.name)
    } else if (n.type === 'FunctionDeclaration') {
      // `local function foo(...)` binds `foo` as a local in the
      // enclosing scope; `function foo.bar(...)` binds no new name.
      // luaparse marks the local case with `isLocal: true` and puts the
      // name in `identifier.name`.
      if (n.isLocal && n.identifier?.type === 'Identifier') {
        locals.add(n.identifier.name)
      }
      for (const p of n.parameters) {
        // luaparse's function parameter can be an identifier or a
        // vararg literal; we only care about named identifiers.
        if (p.type === 'Identifier') locals.add(p.name)
      }
    } else if (n.type === 'ForNumericStatement') {
      locals.add(n.variable.name)
    } else if (n.type === 'ForGenericStatement') {
      for (const v of n.variables) locals.add(v.name)
    }
  })
  return locals
}

/**
 * Report a finding on any node whose ancestor chain is a chain of
 * `krab.a.b.c` MemberExpressions, unless the chain is fully allowlisted.
 * We walk MemberExpressions from the innermost identifier out.
 */
function checkKrabAccess(
  root: ast.MemberExpression,
  file: string,
  findings: Finding[]
): void {
  // Flatten the chain: krab.a.b.c → ["krab", "a", "b", "c"].
  const chain: string[] = []
  let cursor: ast.Expression = root
  while (cursor.type === 'MemberExpression') {
    // `indexer` is "." (dot access) or ":" (method-call syntax); both
    // resolve the field the same way, so we treat them identically.
    chain.unshift(cursor.identifier.name)
    cursor = cursor.base
  }
  if (cursor.type !== 'Identifier' || cursor.name !== 'krab') return
  chain.unshift('krab')
  // chain = ["krab", "field1", "field2?", ...]
  const field1 = chain[1]
  if (field1 === undefined) return
  if (!(field1 in KRAB_FIELDS)) {
    findings.push({
      file,
      line:
        (root as ast.MemberExpression & { loc?: { start: { line: number } } })
          .loc?.start.line ?? 0,
      code: 'krab/unknown-field',
      message: `krab.${field1} — not a host-API field. Allowed: ${Object.keys(
        KRAB_FIELDS
      )
        .sort()
        .join(', ')}`,
    })
    return
  }
  const sub = KRAB_FIELDS[field1]
  const field2 = chain[2]
  if (sub === null) {
    // Top-level callable like `krab.log`. Deeper access (`krab.log.x`)
    // is a mistake — flag it.
    if (field2 !== undefined) {
      findings.push({
        file,
        line:
          (root as ast.MemberExpression & { loc?: { start: { line: number } } })
            .loc?.start.line ?? 0,
        code: 'krab/no-subfield',
        message: `krab.${field1}.${field2} — krab.${field1} is a function, not a table`,
      })
    }
    return
  }
  // sub is a Set — `krab.foo.bar` must have `bar` in the set.
  if (field2 === undefined) {
    // `krab.foo` alone (without a call) — allow, might be intended for
    // e.g. `local c = krab.crabs; c.addHappiness(...)`. Nothing to check.
    return
  }
  if (!sub.has(field2)) {
    findings.push({
      file,
      line:
        (root as ast.MemberExpression & { loc?: { start: { line: number } } })
          .loc?.start.line ?? 0,
      code: 'krab/unknown-method',
      message: `krab.${field1}.${field2} — not a host-API method. Allowed on krab.${field1}: ${[
        ...sub,
      ]
        .sort()
        .join(', ')}`,
    })
  }
}

function lintFile(file: string): Finding[] {
  const findings: Finding[] = []
  let src: string
  try {
    src = readFileSync(file, 'utf8')
  } catch (err) {
    findings.push({
      file,
      line: 0,
      code: 'io',
      message: `Could not read: ${(err as Error).message}`,
    })
    return findings
  }
  let chunk: ast.Chunk
  try {
    // luaparse maxes at 5.3 — Lua 5.4-only syntax (like `<close>`
    // attributes or integer division under certain flags) is not
    // representable. Mods that stick to 5.3-compatible syntax lint
    // fine; the runtime is 5.4 and accepts a superset. If we ever
    // need 5.4-only syntax in a mod we'll swap to a 5.4-aware parser.
    chunk = parse(src, {
      comments: false,
      locations: true,
      luaVersion: '5.3',
    })
  } catch (err) {
    findings.push({
      file,
      line: (err as { line?: number }).line ?? 0,
      code: 'parse',
      message: `Parse error: ${(err as Error).message}`,
    })
    return findings
  }
  const locals = collectLocals(chunk)
  // Track member-expression roots we've already reported on so we don't
  // fire twice for `krab.foo.bar` (once at `bar` and once at `foo`).
  const reportedMemberRoots = new WeakSet<object>()

  walk(chunk, (node) => {
    // Rule 1: forbidden global read. An Identifier is a global read
    // only when it isn't a local and isn't the identifier half of a
    // MemberExpression — the walker visits identifiers everywhere,
    // including as field names, so we filter by parent context.
    if (node.type === 'Identifier') {
      const name = node.name
      if (locals.has(name)) return
      if (ALLOWED_GLOBALS.has(name)) return
      // luaparse doesn't record parent pointers, so we can't cheaply
      // tell "is this identifier the .field part of a MemberExpression".
      // The safe filter: MemberExpression's identifier field is only
      // reached via the parent's `identifier` slot; but we already
      // detect that below when we visit the MemberExpression itself.
      // To avoid double-reporting we rely on the truth that Lua's
      // globals appear as *bare* Identifiers in specific positions
      // (assignment LHS, call base, condition, etc.) — luaparse
      // exposes the field identifier as the `identifier` property, not
      // as a walked child. In practice: identifiers reached by our
      // recursive `walk` include field identifiers too, so we need to
      // filter them out. We can't easily; instead we scan the parent
      // node's structure at MemberExpression time and skip the field
      // identifier via a side-set.
      // → See fieldIdentifiers set below.
      if (fieldIdentifiers.has(node)) return
      findings.push({
        file,
        line: node.loc?.start.line ?? 0,
        code: 'sandbox/global',
        message: `${name} — not on the sandbox allowlist. Use krab.* host API.`,
      })
    }

    // Track field identifiers to filter out in the global-read check
    // above. luaparse's MemberExpression has an `identifier` property
    // that's an Identifier node; we register it here so the global
    // check knows to skip it.
    if (node.type === 'MemberExpression') {
      fieldIdentifiers.add(node.identifier)
    }

    // Same problem, different node: a table-constructor key such as the
    // `x`/`y`/`z` in `{ x = -6, y = 1.0, z = -6 }` parses as a
    // TableKeyString whose `.key` is an Identifier. It is a field name, not
    // a global read, but it never passed through the MemberExpression
    // branch above — so every table literal with named keys produced a
    // bogus `sandbox/global` finding. That alone accounted for 6 of the 8
    // findings that kept the CI `quality` job red.
    if (node.type === 'TableKeyString') {
      fieldIdentifiers.add(node.key)
    }

    // Rule 2: krab.* field allowlist. Only fire once per member chain,
    // at the outermost MemberExpression (the one whose parent is NOT a
    // MemberExpression). We approximate that by only reporting when the
    // base isn't itself a MemberExpression, OR when the base's base
    // isn't `krab` — either way, the outermost has the full chain.
    if (node.type === 'MemberExpression') {
      // Find the outermost MemberExpression in this chain.
      let outer: ast.MemberExpression = node
      // (Nothing to do — luaparse walks children before parents, so by
      // the time the outer is visited we've already visited inners.
      // We'll dedupe using `reportedMemberRoots`.)
      // Walk down: only proceed if this is a `krab.*` chain — cheap check.
      let cursor: ast.Expression = outer
      while (cursor.type === 'MemberExpression') cursor = cursor.base
      if (cursor.type !== 'Identifier' || cursor.name !== 'krab') return
      // Find the outermost enclosing MemberExpression by trusting the
      // walk order: since we visit every node, the shallowest one to be
      // visited that leads to `krab` root and hasn't been reported yet
      // is our target. We use reportedMemberRoots to dedupe descendants.
      if (reportedMemberRoots.has(outer)) return
      // Mark every inner MemberExpression as reported so we don't
      // double-fire when the walker gets to them.
      let mark: ast.Expression = outer
      while (mark.type === 'MemberExpression') {
        reportedMemberRoots.add(mark)
        mark = mark.base
      }
      checkKrabAccess(outer, file, findings)
    }
  })

  return findings
}

// Side-set used by the walker to avoid flagging the `.field` half of
// `foo.field` as a forbidden global. Populated in the same pass.
const fieldIdentifiers = new WeakSet<object>()

// ────────────────────────────────────────────────────────────────────────
// File discovery + entry point.
// ────────────────────────────────────────────────────────────────────────

function walkLuaFiles(dir: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    const full = join(dir, name)
    const s = statSync(full)
    if (s.isDirectory()) walkLuaFiles(full, out)
    else if (s.isFile() && name.endsWith('.lua')) out.push(full)
  }
}

function discoverFiles(): string[] {
  const args = process.argv.slice(2)
  if (args.length > 0) return args
  const modsRoot = process.cwd()
  const out: string[] = []
  try {
    for (const mod of readdirSync(modsRoot)) {
      const modDir = join(modsRoot, mod)
      if (!statSync(modDir).isDirectory()) continue
      walkLuaFiles(join(modDir, 'scripts'), out)
      const roomsDir = join(modDir, 'rooms')
      try {
        for (const room of readdirSync(roomsDir)) {
          walkLuaFiles(join(roomsDir, room, 'scripts'), out)
        }
      } catch {
        // no rooms/ — fine.
      }
    }
  } catch {
    // no server/mods/ — fine, means no mods yet.
  }
  return out
}

const files = discoverFiles()
if (files.length === 0) {
  console.log('mod-lint: no .lua files found under server/mods/**/scripts/')
  process.exit(0)
}

let totalFindings = 0
for (const file of files) {
  const findings = lintFile(file)
  if (findings.length === 0) continue
  totalFindings += findings.length
  const rel = file.startsWith(process.cwd())
    ? file.slice(process.cwd().length + 1)
    : file
  for (const f of findings) {
    console.log(`${rel}:${f.line}  ${f.code}  ${f.message}`)
  }
}

const filesWord = files.length === 1 ? 'file' : 'files'
if (totalFindings === 0) {
  console.log(`✅ mod-lint: ${files.length} ${filesWord} clean`)
  process.exit(0)
} else {
  const findingWord = totalFindings === 1 ? 'finding' : 'findings'
  console.log(
    `❌ mod-lint: ${totalFindings} ${findingWord} across ${files.length} ${filesWord}`
  )
  process.exit(1)
}
