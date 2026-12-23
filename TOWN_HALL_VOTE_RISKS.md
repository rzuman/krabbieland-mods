# Town-hall policy vote: risks in the Lua split

The town-hall mod's script now decides when an open policy vote closes and
whether it passed (`onGameTick` → `krab.policy.state()` → `krab.policy.resolve()`).
The server still owns the ballots, the vote state and the outcome effects. This
note records what that split risks and what to do about each risk.

## Summary

| #   | Risk                                                        | Severity | Status  |
| --- | ----------------------------------------------------------- | -------- | ------- |
| R1  | A vote never closes when no mod handler runs (silent stall) | High     | Open    |
| R2  | Per-tick Lua dispatch is unbounded and fire-and-forget      | Medium   | Open    |
| R3  | The pass rule lives only in Lua, with no server-side check  | Medium   | Open    |
| R4  | Tally read and resolve can see different ballots            | Medium   | To verify |
| R5  | Handler errors are swallowed, so a broken script stalls     | High     | Open    |
| R6  | Editing the script changes the rule for votes already open  | Low      | Open    |

## R1 — A vote never closes when no mod handler runs

**Evidence.** `PolicyVotingController.update` no longer closes votes; only
`resolveOpenVote` does, and only a mod calls it. `dispatchLuaEvent` returns
immediately when a room has no runtimes. `initializeLuaRuntimes` skips
ephemeral rooms ("Ephemeral rooms run no mod scripts"). So a room with the
policy flag on, but no town-hall runtime, opens votes that nothing closes.

**Impact.** A proposed policy stays in `currentVotingPolicy` forever. Nothing
else can be proposed (`proposePolicy` refuses while a vote is open), and the
voting UI shows a vote that never ends. Triggers: the mod is disabled or fails
to load, the room is ephemeral, or the script's handler is not registered.

**Recommended.**
1. Refuse to open a vote unless the room has a handler for `onGameTick`
   (`modLuaBridge.handles`). Then the stall can't start. Show the reason in the
   UI ("the town hall's vote counter is offline") rather than failing silently.
2. Add a stall watchdog in the server: if a vote is open more than a grace
   period past `votingEndTime` (say two game days), log a warning with the room
   and policy id, and surface it in the admin panel. This catches a handler that
   loads but stops firing.
3. Do **not** add a silent server-side fallback tally. It would bring back the
   duplicated rule R3 warns about. If a fallback is wanted later, it should be an
   explicit admin action ("close stalled vote as rejected"), not automatic.

## R2 — Per-tick Lua dispatch is unbounded

**Evidence.** `queueLuaEvent(GAME_TICK)` runs on every clock update, in every
room. `dispatchLuaEvent` calls `void runtime.dispatch(...)` for each runtime,
with no await and no limit on how many are in flight. Rooms with no vote open
still cross into wasmoon on every tick.

**Impact.** A slow handler (or a busy VM) lets pending dispatches pile up. The
per-tick cost is paid even when nothing is due, which is most of the time.

**Recommended.**
1. Queue `GAME_TICK` only when a vote is open. The check is one `openVoteTally()`
   call on the server, and it keeps the timer in Lua. Cost drops to zero for
   rooms without a vote.
2. Coalesce: queue at most once per game minute, not once per clock update.
   Votes last 30 game minutes, so a minute's resolution is plenty.
3. Measure first. Add a per-runtime counter of in-flight dispatches and the
   average handler time to the existing Lua metrics, then choose between 1 and 2
   from the numbers.

## R3 — The pass rule lives only in Lua

**Evidence.** The rule `votesFor > votesAgainst && totalVotes >= MIN_VOTES_TO_PASS`
is in `main.lua`. The server's `resolveOpenVote` accepts `passed` as given and
trusts it. The old TypeScript rule is gone, so no server test checks the
outcome. Only the Lua tests do.

**Impact.** Changing the rule now means changing Lua, and nothing on the server
flags a wrong `passed` value. A script bug can pass a policy that the vote did
not pass.

**Recommended.**
1. Keep the rule in Lua (the goal of the split), but have `resolveOpenVote`
   recompute the counts and reject a `passed = true` that the current counts
   don't support. Log and refuse the resolve. The server's counts are the
   authority, and the check costs one tally.
2. Add a contract test that pins `openVoteTally()` field meanings
   (`totalVotes` excludes abstentions, `endsAt` is a game-minute value). The
   Lua side depends on those meanings.

## R4 — The tally and the resolve can see different ballots

**Evidence.** The Lua handler reads `krab.policy.state()`, then calls
`krab.policy.resolve(passed, days)`. Both run on the same room but as separate
host calls. Crab ballots are cast by `processCrabVotes` during the same clock
update, and the handler is dispatched asynchronously. `submitPlayerVote` rejects
votes after `votingEndTime`. Whether crab ballots are cut off at the same point
is not yet verified (see R4.2).

**Impact.** The outcome could be computed from a tally that a later crab ballot
changes. The effect is small (one ballot) but it breaks the "decided at the
window's close" promise.

**Recommended.**
1. Make the check in R3 do the work here: `resolveOpenVote` compares the
   counts it sees with the counts the handler saw, and refuses if they differ.
   Pass the tally back in (`krab.policy.resolve(passed, days, tally.totalVotes)`),
   or hand the server a snapshot id.
2. Confirm first. Write a test that runs `processCrabVotes` after `endsAt` and
   checks whether it adds ballots. If it can't, this risk drops to nothing.

## R5 — Handler errors are swallowed

**Evidence.** The runtime catches errors per handler so one bad script doesn't
taint the tick. A broken `onGameTick` handler therefore fails silently every
tick, and the vote never closes (R1 without any warning).

**Impact.** The worst failure mode in this design: the vote stalls and the logs
show only a per-tick error that is easy to miss.

**Recommended.**
1. Count handler failures per event and per mod. After N consecutive failures,
   log at warn level and surface them in the admin panel.
2. Pair with the R1 watchdog so a stalled vote is visible whatever the cause.
3. Add a test that throws inside the handler and checks that the failure is
   reported.

## R6 — A script edit changes the rule for an open vote

**Evidence.** `MIN_VOTES_TO_PASS` and `DAYS_BETWEEN_VOTES` are read from the
script on every call. A hot reload or a new deploy changes them immediately,
including for a vote already open.

**Impact.** Low. The worst case is a vote resolved under a rule that was
changed mid-vote.

**Recommended.** Record the rule version in the tally (`openVoteTally()` returns
`ruleVersion`, set when the vote opens), and have the script refuse to resolve a
vote whose rule version it does not know. Or accept the change and document it.

## Suggested order

1. **R1 + R5** together: refuse to open votes with no handler, and surface
   handler failures. This removes the silent stall, which is the only
   high-severity risk the change adds.
2. **R3 + R4**: the server re-checks the counts in `resolveOpenVote`. Confirm R4
   with the test in its recommendation first.
3. **R2**: gate and coalesce the per-tick event once there is a metric to
   justify it.
4. **R6**: decide between a rule version and documenting the change.

## Open questions

- Are ephemeral rooms ever given the policy flag? If not, R1's ephemeral case
  cannot happen and the refusal in R1.1 only needs to cover a missing handler.
- Should admins be able to force-close a stalled vote? It needs an admin action
  and an audit entry, so it is a product decision, not just a code change.
