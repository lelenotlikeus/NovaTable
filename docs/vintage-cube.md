# Vintage Cube beta

Open **Vintage Cube** in the sidebar. Create a named lobby with 2–8 seats;
share its code with other signed-in users, or explicitly add development players.
The host starts when all seats are filled. No pre-existing deck is required.

The bundled list is the 540-card [official MTGO list](https://www.mtgo.com/vintage-cube-cardlist),
effective October 7, 2026, checked November 15, 2026. A draft uses a shuffled,
non-repeating subset: three 15-card packs per seat, passing left/right/left.
Each real player locks one pick; packs advance only when everyone has picked.
The backend does not expose another player's packs/pool or the shuffle seed.
Development drafters pick the first remaining card; they are not drafting/gameplay AI.

All 45 picks start in the main deck. Drag or click unused cards into the
sideboard and use the +/− controls to add basic lands, or import a main deck
as text. Decks must contain 40–100 cards and cannot contain undrafted nonbasics.
Draft state is persisted server-side online, or
in browser storage locally. Unsubmitted deck edits are saved in browser storage.

Once everyone submits, a seeded single-elimination bracket is generated.
Each match is best of three against the same opponent. A 2–0 ends the
match; a 1–1 opens Game 3. Each game starts at 20 life with the submitted
draft deck; sideboarding is not available yet. Byes support odd/non-power-of-two
player counts. On a Forge-enabled server, **Enter Game 1** starts or resumes
the current game. Forge keeps the decks private and updates the score
automatically. Re-entering after a restart resumes the saved game when Forge
can verify it. A draw or interrupted game can be replayed without changing the score.
The host can explicitly advance development-only
matches. Open **League → Vintage Cube standings** for a separate leaderboard of
completed, engine-verified drafts with real accounts in every seat. Players are
ordered by titles, match wins, fewer match losses, then username. Byes, draws,
abandoned drafts and manually confirmed tabletop results do not count.
Cube results do not award Commander league points.
An eight-player bracket can host four Forge tables in its first round; the API
must allow four active workers to let all four matches run at once.

In tabletop drafts (local, legacy, or servers without Forge), both real
participants must agree on the winner of each individual game. A development opponent agrees to
the real player's report. Enter/resume a match to open the two-seat board.
Select **Draw opening hand** to draw seven cards. Return to the bracket to report
the result. Online match events are replayed on re-entry; local development
tables save their board in browser storage. Refreshing the app requires opening
the Vintage Cube sidebar entry again, then entering the unfinished match.

## Tabletop assistance test cases

In the current cube, reviewed assisted effects include:

- **Night's Whisper**: put on the stack; after both players pass, draw two,
  lose two life, move the spell to the graveyard.
- **Treasure Cruise**: draw three after priority passes; delve/costs are manual.
- **Dark Ritual**: add three black mana after priority passes.
- **Baleful Strix**: resolve the permanent onto the battlefield, then its draw
  trigger is a separate stack item that both players can respond to/pass.

Double-click or drag a supported card from your hand to put the spell on the
stack. For other spells use right-click → **Move to stack**. When the stack is
occupied, **Pass priority** replaces **Next phase** in the turn bar. Last-added
items resolve first. Unsupported abilities can be recorded using **Add triggered
ability to stack…**, with their effects explicitly manual. Disable assistance
under **Table tools** for replacement effects or complex interactions. This is
not a complete rules engine: combat damage, choices, targets, tutors, most card text, special costs
and replacement effects remain tabletop actions. Neither bots nor the resolver
play a game for you. Do not use this beta as a rules arbiter.

## Verification and deployment

`npm test`, `npm run test:server`, `npm run build`. There is no lint script.
Tests cover complete drafts, privacy projections, forged picks/decks, brackets
for 2–8 players, result agreement, backend match/event creation and the UI flow
from lobby through all 45 picks to a resumable duel and winner.
With `NOVATABLE_FORGE_PREVIEW=1` and the Forge/JDK paths set, `npm run test:server`
also completes an eight-account draft and drives all seven Forge matches to a
result, starting the four quarterfinal workers together before advancing the bracket.

Backend deployment must include **server/** and **shared/** with their relative
paths preserved. Old servers do not support `/api/cubes`. The installed Windows
client does not receive these changes until a new installer/update is published.

## Idle tables

Commander and Vintage Cube tables close after five continuous minutes without
player activity, whether or not there are development players. Leaving a table
open, background refreshes, and Forge auto-pass do not extend the deadline.
For Cube, draft picks, deck edits, and actions in a duel renew the draft's
shared deadline. Expiry closes the table without an automatic win or points;
confirmed server results and existing progression are retained.
