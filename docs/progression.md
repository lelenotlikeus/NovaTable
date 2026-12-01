# Commander league — Forge results

The league measures participation and Forge-verified results, not competitive skill.

- Select **Forge** in a new Commander lobby on a Forge-enabled server.
- Four real accounts, no development players; four seats at 40 life.
- The installed Forge build checks deck conformance and its Commander ban list. At least ten minutes from
  the first priority prompt, and five lands played or spells cast per player.
  Passing, cancelling, copying a spell, and automatic triggers do not count.
- Forge reports the winner or draw. No player submits a score or a winner.
- The result, placement counters, and rewards are saved together once.
- Every participant receives 100 XP and 10 league points; the winner receives an additional 250 XP and 20 points.
- Three verified games qualify for the leaderboard. Sort: points, wins, username.
- Ranked league badges: Bronze after qualification; Silver at 100 points,
  Gold at 250, Platinum at 500, and Diamond at 1,000. The League page and
  public profile use the server-derived badge, not editable profile data.
  The Forge result screen also shows your latest badge, points, and progress toward the next tier.
- Manual tabletop still supports agreed results for account XP (three matching
  votes, ten minutes, five qualifying actions each and four real players).
  It cannot earn new league points. Previously earned points and XP are preserved.
- Honor remains separate from league points.

These checks deter accidental rewards and trivial repeated submissions, but
cannot prevent collusion between four accounts. No competitive matchmaking or
skill rating is claimed.

Forge preview results are recorded separately from tabletop confirmations.
New Vintage Cube drafts on a Forge-enabled server use engine results to
advance their own bracket. Neither Forge preview nor Vintage Cube results
change Commander XP, league points, or rank.

Run `npm run test:server` for eligibility, disagreement, duplicate rewards, draws,
and API checks. With Forge enabled, the same suite verifies that a four-player
game records actual plays and a result without granting points for an early
concession, and grants the correct points after five plays per player and ten
minutes on a test-only accelerated clock.
