# NovaTable

NovaTable is a modern multiplayer tabletop built specifically for playing
Magic: The Gathering with friends. Players have one permanent identity and
move through Home → Friends → Lobby → Game without seeing servers, endpoints,
or transport configuration.

![NovaTable game client during a four-player Forge match](site/gameplay-preview.webp)

[Download NovaTable for Windows](https://getnovatable.com/) — install the current version once; later releases are downloaded and installed automatically.

The current beta is an end-to-end multiplayer vertical slice: global account,
modern home, public/private lobbies, text deck import, a four-seat Commander
pre-game room, development players, Ready/Start, and a synchronized playable
four-player board. The board supports draw, drag-to-play, tap/untap, life,
poison, commander damage/tax, counters, tokens, zone movement, shuffle, mill,
scry, mulligan, phases and turns through structured actions. Battlefield cards
store free X/Y positions and can be dragged again after entering play.

On first launch NovaTable offers to install Scryfall's Oracle Cards bulk
catalog into IndexedDB. Card metadata stays local; artwork is loaded from the
catalog URL and cached by the desktop webview when displayed.

## Run it

The development build also includes **Vintage Cube**: 2–8-seat drafts, the
current 540-card MTGO snapshot, 40-card deck building and single-elimination
1v1 matches at 20 life. See [the beta walkthrough and resolver limitations](docs/vintage-cube.md).

Requirements:

- Node.js 22 or newer
- Rust stable
- The native prerequisites required by Tauri 2

```powershell
npm install
npm run dev
```

To start the desktop shell:

```powershell
npm run desktop:dev
```

Development mode uses the local fallback unless `VITE_API_URL` is set. Create
an account, import a Commander deck, create **Commander Night**, use
**Add dev player** for the other three seats, select your deck, become Ready,
and Start Game.

Verification:

```powershell
npm test
npm run test:server
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

### Forge engine bridge (development)

The Node-to-Java bridge runs a real Forge match, separately from the
tabletop reducer. It is disabled by default. When enabled, new Vintage Cube
drafts use Forge to run matches and advance the bracket, and new Commander
lobbies can select Forge for [league progression](docs/progression.md).
Extract [Forge 2.0.16](https://github.com/Card-Forge/forge/releases/tag/forge-2.0.16)
and install a JDK (tested with 21; a JRE alone cannot launch the Java source).

```powershell
$env:NOVATABLE_FORGE_HOME = 'C:\path\to\forge-2.0.16'
$env:NOVATABLE_FORGE_JAVA = 'C:\path\to\jdk-21\bin\java.exe'
npm run test:forge
```

For a local playtest, run `npm run playtest` and open
[NovaTable](http://127.0.0.1:4750/). On Windows the command also detects Forge
and Java installed under `%LOCALAPPDATA%\NovaTable`. It builds the client and
serves it with the Forge API, using separate accounts and standings in
`.playtest-data`. Use a different browser profile for each local account (tabs
in the same profile share a session). Press Ctrl+C to stop. This is a local
preview, not a deployment or a desktop installer.

To build a Windows client for the same local playtest, run
`npm run desktop:playtest` in a second terminal. Open the printed portable EXE
under `.playtest-desktop/` or use the **NovaTable Playtest** installer under
`src-tauri/target/release/bundle/nsis`. Do not launch the staging EXE directly:
Windows would lock it for the next build. The playtest has a separate app
identity, has no automatic updater, and only connects to the local preview.
Keep `npm run playtest` running while using the desktop client.

For client development with hot reload instead, start the local API:

```powershell
$env:NOVATABLE_FORGE_PREVIEW = '1'
$env:PORT = '4748'
node server/server.mjs
```

In a second terminal, point the app at that API and open
[NovaTable locally](http://127.0.0.1:1421/):

```powershell
$env:VITE_API_URL = 'http://127.0.0.1:4748/api'
npm run dev -- --host 127.0.0.1 --port 1421 --strictPort
```

Enter a new Vintage Cube draft match from the bracket or start a Commander
lobby with the Forge rules engine. The same Commander lobby can start when two
or four players are Ready. Two-player games use 40 life and are unranked.
From a legacy/manual table, **Forge preview → Start Forge** opens
a separate unranked game; the other players can open the same preview from
their board. The server projects each seat's own hand and current actions.
For live Forge Commander matches, **Home → Your Forge tables → Resume game**
returns to the same table after a fresh login, leaving the board, or restarting
the server. If Forge cannot verify the saved match, the host can **Reopen lobby**
from Home. The other seats can **Rejoin lobby** with the same code and deck
choices. Everyone sets Ready again; the interrupted attempt has no result or points.
Commander waits for Forge to accept the decks before opening the match. If a
deck is rejected, the lobby stays open, that player loses Ready, and only they
see the deck-specific error. Edit the rejected deck in the same lobby (if saved on this client), or select a different one. Set Ready to retry.
On desktop, decisions, stack and inspection sit on the left, fields and hand
fill the center, and the full turn timeline sits on the right. A duel stacks
its fields vertically; a Commander pod uses a four-field grid. Press **Space**
to pass priority when offered. On narrow screens, **Your hand** jumps to the hand.
`npm run playtest` allows four simultaneous tables on machines with at least
8 GiB of RAM, enough for an eight-player Cube's first round. A directly launched
API defaults to one worker; set `NOVATABLE_FORGE_MAX_ACTIVE=4` to run that round
in parallel (allowed range 1–8; reserve up to 1 GB of heap plus JVM overhead per worker).
On boot the API checks that the configured Forge installation can actually
open a match. Wait for `NovaTable listening` before connecting. If startup fails,
ordinary tabletop remains available, but new Cube drafts are blocked until
Forge is fixed and the service is restarted; they do not switch engines silently.

The Linux service template reads optional `/etc/novatable/forge.env`. Install
Forge and a JDK readable by the `novatable` service user, outside its protected
home. Set `NOVATABLE_FORGE_PREVIEW=1`, `NOVATABLE_FORGE_HOME` to the extracted
Forge directory, `NOVATABLE_FORGE_JAVA` to the JDK's `bin/java`, and optionally
`NOVATABLE_FORGE_MAX_ACTIVE=4` if the host has enough RAM. Deploy `server/` and
`shared/` together. After starting the service, `/api/health` must return
`{"status":"ok","forge":true}` before inviting Forge playtesters.
The Windows publisher checks the public endpoint for that response before
uploading. It builds the client with the public API URL, irrespective of the
local development environment. Run `scripts/publish-windows.ps1 -LocalOnly`
to stage the signed release, or use `-SshTarget` and `-IdentityFile` for
the configured deployment. The public download host is set in Tauri's updater
configuration. The Caddy example publishes the site over HTTPS and proxies
the loopback API. Keep `/var/lib/novatable` across releases: it is separate
from the code, installer and public files.

To enable **Forgot password?** for online accounts, install the mail transport
with `npm ci --prefix /opt/novatable/server --omit=dev` and put the following
settings in `/etc/novatable/mail.env` (owned by root, mode `0600`). Use an SMTP
provider that authorizes the sender address, and reload the service definition
and restart NovaTable after installing the updated service.

```ini
NOVATABLE_SMTP_HOST=smtp.example.com
NOVATABLE_SMTP_PORT=587
NOVATABLE_SMTP_USER=your-provider-user
NOVATABLE_SMTP_PASSWORD=your-provider-app-password
NOVATABLE_SMTP_FROM=your-verified-sender@example.com
```

Port 587 requires STARTTLS; port 465 uses TLS from connection start. Without
the SMTP settings, account recovery is disabled; login and registration still
work. Codes expire after 15 minutes and a successful reset revokes earlier
sessions without disabling an account's two-factor authentication.

Forge stops idle workers after ten minutes without a decision. When a seat
returns, the server replays saved decisions (including after an API restart)
and verifies each prompt and a server-only digest of hidden zones before showing
the board. Recovery requires the same Forge adapter and a valid journal; older
matches without a journal use the lobby fallback. Run `npm run test:server`
with Forge enabled to test this against the live API.

Use `npm run test:forge:flow` for the core gameplay check. It plays a four-seat
Commander sequence with Forge: player-ordered simultaneous triggers, active
and nonactive player stack order, responses during another player's turn, and
priority for each seat before resolution. Forge owns the card rules; NovaTable
checks that decisions reach the right player and everyone sees the same stack.

The smoke test uses a disposable Forge profile, drives opening-hand, priority,
land play and spell resolution in a 20-life duel, and checks initialization of
a 40-life, four-seat Commander table. Select attackers or blockers directly on
the battlefield, and choose their destination there when more than one is legal.
The side panel shows the staged assignments, confirmation and a list alternative.
After Forge confirms a declaration, everyone sees numbered combat markers and
the matching attacker, defender, and blockers in the Combat panel.
The table also supports the London mulligan. Supported costs include mana,
fixed payments of life, and tapping, sacrificing, or changing fixed counters on the source.
Players can choose cards for supported hand-exile or return costs (e.g. Force
of Will and Daze), cancel before paying, and answer optional mana payments
when an effect resolves.
Spells such as Crop Rotation, Natural Order and Tinker also offer their legal
sacrifice choices before payment. If the intended sacrifice can be consumed by
a mana ability, float the mana from other sources first to preserve that card.
The table shows floating mana directly from Forge. Activating Mana Confluence,
Lotus Petal, Black Lotus or a similar one-color source manually lets you choose
its color or back out before paying. Casting still supports automatic mana
payment. For supported variable costs
in mana or life (such as Toxic Deluge), players choose an affordable X before casting.
For ordinary mana Kicker and Buyback costs, players select a legal, affordable
version of the spell before choosing targets. A kicked spell can offer different
targets, as with Bloodchief's Thirst. Cancelling does not pay any costs.
Open a public graveyard or exile pile to see the play actions Forge authorizes
there, including Flashback and the creature half of a resolved Adventure.
Supported Escape costs let the player select the other cards to exile from
their own graveyard; no cards or mana are spent before confirmation.
Delve offers the legal number of cards to exile and lets the caster undo or
cancel before paying. Forge pays any unfulfilled generic and colored mana;
Treasure Cruise is covered by a real duel test.
Free, optional casts from public cards let the player decline or choose how to
cast the offered spell and announce its targets. Cascade and Etali are covered
by real Forge duels; a free cast does not spend mana from the player's pool.
Target groups can contain multiple public targets;
click a marked card, player life total, or stack item, or open the sidebar list.
The player can undo targets and cancel before casting. For effects such as
Electrolyze or Rolling Thunder, pick targets first, then divide the total with
at least one per target. Forge fills in the final remainder. Standard modal spells
such as Kolaghan's Command and Mystic Confluence also let players pick their
modes, then choose their targets separately before the spell is cast. For
mana-only Spree and Escalate costs, Forge checks the combined cost as modes are added.
Collective Brutality and other plain Escalate discard costs let the player choose
what to discard before committing. Players also choose
cards for supported searches, sacrifices, and discards. Search choices stay
private to the deciding player and do not show the order of the library.
Scry and surveil show only the cards Forge lets you see and allow top order or
bottom/graveyard placement. For Brainstorm, choose two cards to put back, then
pick the next draw first. Ponder and Sensei's Divining Top let you privately
order the cards Forge shows; Ponder then offers **Keep order** or **Shuffle**
before drawing. Effects such as Stock Up and Impulse let you choose what to
keep and order the rest on the bottom of your library. Players can order their
simultaneous triggers; the stack shows their public sources and which trigger
resolves next. For replacement and prevention effects with public sources, Forge
asks the affected player which eligible effect to apply first, then recalculates
what still applies. Optional replacements with public sources give the assigned
player a choice to use the effect or keep the original event. Jinnie Fay, for
example, lets you keep the original tokens or choose between Cats and Dogs.
For supported triggers, players choose public targets before the trigger
enters the stack and decide whether to use a free optional ability on resolution.
Fury lets the player divide damage among its legal targets or choose zero; the
announced amounts are visible to the table on the stack. Triggers that need two
targets, such as Ulamog's cast trigger or Spellweaver Helix, only offer a first
choice if a legal second target exists. Copies that
allow retargeting, including Brain Freeze, let players keep or replace each
single-target group before putting the copy on the stack. Modal triggers
such as Aether Channeler and Titan of Industry let the player choose legal modes
and their targets before they go on the stack, in printed order. When an effect
asks for a visible card or player during resolution, selectable cards and seats
are marked separately from targets. The battlefield displays public counters,
including shield and loyalty counters. Color choices such as Painter's Servant's
are made by the player, and the chosen color is visible on the permanent.
Mother of Runes and Giver of Runes ask the controller to choose protection
during resolution. Active protection appears on the battlefield card until it expires.
Proliferate lets you select any eligible players and permanents directly on the
board or from the decision list, or choose none. Public player counters such as
poison and energy appear beside the player's name and life total.
For public votes, the decision panel shows earlier ballots. Secret Council
ballots are revealed together under **Last secret vote**. Eligible extra ballots
and abstaining (if the card permits it) are decided by the player; Forge applies
the outcome.
The card preview can show either face of a double-faced card without playing it.
When Forge allows a modal card to be played as a land, the action names that
face; when both faces are lands the player can choose either. The controller
decides whether to pay a fixed optional life cost.
When Forge reveals a hand during resolution, **Last hand reveal** shows the
cards the viewer was allowed to see, independently of which cards they can select.
Forge lets the coin-toss winner choose the
starting player before opening hands. Auto-pass can stop at the end step, your
next turn, or the first action on the stack. It only passes priority; required
decisions stop it. Hold priority disables auto-pass. Commander owners choose
whether to move their commander to the command zone when Forge offers it.
The sidebar tracks damage to each player from each commander separately;
open a command pile to see its tax for the next command-zone cast. Players assign
combat damage across multiple creatures, including trample only after lethal
assignment to blockers. Divisions decided during resolution and other card-selection costs,
modal options with other non-mana costs, triggers with more complex choices,
and uncommon combat assignments still need integration. Forge
is a separately installed GPLv3 dependency and is not bundled with NovaTable.

## Direction

The rewrite uses:

- React + TypeScript for the interface and interaction layer
- a pure reducer/domain core for deterministic game behavior and replay
- a small Node service for global accounts, shared lobbies and an ordered game-action relay
- a local fallback for UI tests and offline development
- Tauri + Rust for the desktop shell

See [docs/product-vision.md](docs/product-vision.md),
[docs/architecture.md](docs/architecture.md). Cockatrice research remains in
the repository as a reference for useful tabletop behavior only; it is not
part of the product UX.

## Attribution and license

Cockatrice was studied as one reference for manual tabletop interactions.
NovaTable is a separate product and does not reproduce Cockatrice's UX or
server model. Cockatrice is Copyright its respective contributors and
licensed under GPL v2.

NovaTable is distributed under the GNU General Public License, version 2.
See [LICENSE](LICENSE).

NovaTable is unofficial Fan Content permitted under the Wizards of the Coast
Fan Content Policy. Not approved or endorsed by Wizards. Portions of the
materials used are property of Wizards of the Coast. © Wizards of the Coast LLC.

Magic: The Gathering and related marks, card artwork and the original card-back
image in `public/magic-card-back.png` belong to Wizards of the Coast. That asset
is not distributed under NovaTable's GPL license.
