-- Town hall policy vote: the timer and the tally.
--
-- The server still owns the vote's state, the crab and player ballots, and
-- what a passed policy does. This script decides when the window has closed
-- and whether the policy passed; krab.policy.resolve applies the outcome.

-- At least this many decisive votes before a policy can pass.
local MIN_VOTES_TO_PASS = 1
-- Game days until the next vote opens after one closes.
local DAYS_BETWEEN_VOTES = 0.5

krab.on("onGameTick", function(gameTime)
  local tally = krab.policy.state()
  if tally == nil then return end
  if gameTime < tally.endsAt then return end

  local passed = tally.votesFor > tally.votesAgainst
    and tally.totalVotes >= MIN_VOTES_TO_PASS
  krab.policy.resolve(passed, DAYS_BETWEEN_VOTES)
end)
