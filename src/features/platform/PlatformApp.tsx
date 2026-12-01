import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight, Camera, Check, ChevronDown, ChevronRight, Compass, Copy, Crown, DoorOpen, Gamepad2, Home,
  Library, LockKeyhole, LogOut, MessageCircle, Plus, Search, Send,
  Settings, Shield, Sparkles, Trash2, UserPlus, Users, X, Minus, Save, Moon, Sun,
  KeyRound, MailCheck, ShieldCheck, Trophy, Zap
} from "lucide-react";
import { CardArtworkPicker, CommanderArtwork } from "../cards/CardArtwork";
import { FullscreenButton } from "../shell/FullscreenButton";
import { leagueRankDetail, RankBadge } from "./RankBadge";
import { CubeView } from "../cube/CubeView";
import { TABLE_CLOSED_MESSAGE, TableClosedError } from "../../../shared/table-idle.mjs";
import type { GameSetupPlayer } from "../../domain/commander/types";
import { levelForXp, xpForLevel, type CubeStanding, type Deck, type DeckCardEntry, type FriendSnapshot, type Lobby, type LobbyFormat, type UserProfile } from "../../domain/platform/types";
import { getCardByName, searchCardDatabase, type CardRecord } from "../../infrastructure/cardDatabase";
import {
  decksFor, deleteDeck, friendSnapshot, invitationsFor,
  inviteFriendToLobby, parseDeckList, saveDeck,
  updateDeck, updateProfile, beginTwoFactorSetup, changeAccountEmail,
  changeAccountPassword, disableTwoFactor, enableTwoFactor
} from "../../infrastructure/localPlatform";
import { findFriend, readFriends, requestFriend, respondToFriend } from "../../infrastructure/friends";
import {
  onlineCreateLobby, onlineFindLobby, onlineJoinLobby, onlineLeaveLobby,
  onlineActiveGames, onlineLobby, onlineLobbyAction, onlinePublicLobbies, cubeStandings, leagueLeaderboard, publicProfile, remoteApiEnabled, forgeAvailable
} from "../../infrastructure/remoteLobby";

type View = "home" | "friends" | "lobbies" | "decks" | "profile" | "create" | "cube" | "league";
type LeagueFormat = "commander" | "cube";
const sectionNames: Record<View, string> = { home: "Play", friends: "Friends", lobbies: "Lobbies", decks: "Decks",
  profile: "Profile & Settings", create: "Create lobby", cube: "Vintage Cube", league: "League" };

const devCommanderColors: Record<string, string[]> = {
  "Muldrotha, the Gravetide": ["U", "B", "G"],
  "Isshin, Two Heavens as One": ["W", "B", "R"],
  "Lathril, Blade of the Elves": ["B", "G"]
};
const basicLand: Record<string, string> = { W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" };

function developmentDeck(commander: string): DeckCardEntry[] {
  const colors = devCommanderColors[commander] ?? ["C"];
  return colors.map((color, index) => ({ name: basicLand[color] ?? "Wastes", quantity: Math.floor(99 / colors.length) + (index < 99 % colors.length ? 1 : 0) }));
}

export function PlatformApp({
  user,
  onLogout,
  onUserUpdated,
  onStartGame
}: {
  user: UserProfile;
  onLogout: () => void;
  onUserUpdated: (user: UserProfile) => void;
  onStartGame: (players: GameSetupPlayer[], startingLife: number, lobbyName: string, gameId: string, seed: number, engine?: Lobby["engine"], leagueEligible?: boolean) => void;
}) {
  const [view, setView] = useState<View>("home");
  const [leagueFormat, setLeagueFormat] = useState<LeagueFormat>("commander");
  const [activeLobby, setActiveLobby] = useState<Lobby | null>(null);
  const [revision, setRevision] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const refresh = () => setRevision((value) => value + 1);
  const decks = useMemo(() => decksFor(user.id), [user.id, revision]);

  useEffect(() => {
    if (!activeLobby) return;
    let active = true; let busy = false;
    const closed = () => {
      if (!active) return;
      setActiveLobby(null); setView("home"); notify(TABLE_CLOSED_MESSAGE); refresh();
    };
    const refreshLobby = async () => {
      if (busy) return; busy = true;
      try { const lobby = await onlineLobby(activeLobby.id); if (!lobby) closed(); else if (active) setActiveLobby(lobby); }
      catch (error) { if (error instanceof TableClosedError) closed(); }
      finally { busy = false; }
    };
    const timer = window.setInterval(() => void refreshLobby(), 800);
    return () => { active = false; window.clearInterval(timer); };
  }, [activeLobby?.id]);

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(null), 2600);
  }

  function enterForge(lobby: Lobby) {
    const seats = lobby.players.map((seat) => ({ id: seat.userId, name: seat.displayName, avatar: seat.avatar,
      avatarImage: seat.avatarImage, commander: seat.commander ?? "", local: seat.userId === user.id, cards: [] }));
    onStartGame(seats, 40, lobby.name, lobby.id, 1, lobby.engine, lobby.leagueEligible);
  }

  if (activeLobby) {
    return (
      <>
        <LobbyRoom
          user={user}
          lobby={activeLobby}
          decks={decks}
          onLobby={setActiveLobby}
          onDeckChanged={refresh}
          onNotify={notify}
          onLeave={async () => {
            try { await onlineLeaveLobby(activeLobby.id, user.id); setActiveLobby(null); setView("home"); refresh(); }
            catch (error) { notify(error instanceof Error ? error.message : String(error)); }
          }}
          onStart={async (lobby) => {
            if (lobby.engine === "forge") {
              enterForge(lobby);
              return;
            }
            const localDeck = decks.find((deck) => deck.id === lobby.players.find((player) => player.userId === user.id)?.deckId) ?? decks[0];
            const cardsByPlayer = new Map(lobby.players.map((player) => [player.userId, player.cards?.length ? player.cards : player.bot ? developmentDeck(player.commander ?? "") : player.userId === user.id ? localDeck?.cards ?? [] : []]));
            const commanderByPlayer = new Map(lobby.players.map((player) => [player.userId, player.commander ?? (player.userId === user.id ? localDeck?.commander : null) ?? "Unknown Commander"]));
            const names = new Set(lobby.players.flatMap((player) => [commanderByPlayer.get(player.userId)!, ...cardsByPlayer.get(player.userId)!.map((card) => card.name)]).filter(Boolean));
            const records = new Map(await Promise.all([...names].map(async (name) => [name.toLowerCase(), await getCardByName(name)] as const)));
            const players: GameSetupPlayer[] = lobby.players.map((player) => ({
              id: player.userId,
              name: player.displayName,
              avatar: player.avatar,
              avatarImage: player.avatarImage,
              accentColor: player.accentColor,
              commander: commanderByPlayer.get(player.userId)!,
              commanderManaCost: records.get(commanderByPlayer.get(player.userId)!.toLowerCase())?.manaCost,
              manaColors: records.get(commanderByPlayer.get(player.userId)!.toLowerCase())?.colorIdentity?.filter((color) => "WUBRG".includes(color)) as GameSetupPlayer["manaColors"],
              cards: cardsByPlayer.get(player.userId)!.map((card) => ({ ...card, manaCost: records.get(card.name.toLowerCase())?.manaCost ?? "" })),
              local: player.userId === user.id
            }));
            onStartGame(players, lobby.startingLife, lobby.name, lobby.id, lobby.gameSeed ?? 1);
          }}
        />
        {toast && <div className="toast"><Check size={14} />{toast}</div>}
      </>
    );
  }

  return (
    <div className="platform-shell astral-shell" style={{ "--nt-green": user.accentColor ?? "#62e6bb" } as React.CSSProperties}>
      <aside className="app-sidebar">
        <div className="brand-lockup"><img src="/novatable-logo.svg" alt="" /><strong>NovaTable</strong></div>
        <nav aria-label="NovaTable navigation">
          <NavItem icon={<Home />} label="Home" active={view === "home"} onClick={() => setView("home")} />
          <NavItem icon={<Users />} label="Friends" active={view === "friends"} onClick={() => setView("friends")} />
          <NavItem icon={<DoorOpen />} label="Lobbies" active={view === "lobbies" || view === "create"} onClick={() => setView("lobbies")} />
          <NavItem icon={<Library />} label="Decks" active={view === "decks"} onClick={() => setView("decks")} />
          <NavItem icon={<Trophy />} label="Vintage Cube" active={view === "cube"} onClick={() => setView("cube")} />
          <NavItem icon={<Crown />} label="League" active={view === "league"} onClick={() => setView("league")} />
          <NavItem icon={<Settings />} label="Profile & Settings" active={view === "profile"} onClick={() => setView("profile")} />
        </nav>
        <button type="button" className="sidebar-account" aria-label="Open your profile" onClick={() => setView("profile")}>
          <Avatar user={user} /><div><strong>{user.displayName} <OfficialBadge badge={user.badge} /></strong><span>@{user.username} · Level {user.level ?? levelForXp(user.xp)}</span></div>
        </button>
      </aside>
      <main className="platform-main">
        <header className="platform-topbar">
          <div className="astral-crumb"><Compass size={17} aria-hidden="true" /><span>NovaTable</span><ChevronRight size={13} aria-hidden="true" /><strong>{sectionNames[view]}</strong></div>
          <div className="platform-window-actions"><span className="astral-mode">{remoteApiEnabled ? "Online play" : "Local play"}</span><FullscreenButton /></div>
        </header>
        {view === "home" && <HomeView key={user.id} user={user} decks={decks} revision={revision} onCreate={() => setView("create")} onJoin={setActiveLobby} onResume={enterForge} onBrowse={() => setView("lobbies")} onLeague={() => setView("league")} onCube={() => setView("cube")} onFriends={() => setView("friends")} onDecks={() => setView("decks")} onNotify={notify} />}
        {view === "cube" && <CubeView user={user} onStandings={() => { setLeagueFormat("cube"); setView("league"); }} />}
        {view === "league" && <div className="page-content league-page">
          <div className="league-formats" role="group" aria-label="Standings format">
            <button type="button" className="secondary-button" aria-pressed={leagueFormat === "commander"} onClick={() => setLeagueFormat("commander")}>Commander</button>
            <button type="button" className="secondary-button" aria-pressed={leagueFormat === "cube"} onClick={() => setLeagueFormat("cube")}>Vintage Cube standings</button>
          </div>
          {leagueFormat === "cube" ? <CubeLeague userId={user.id} /> : <LeagueView user={user} />}
        </div>}
        {view === "friends" && <FriendsView key={user.id} user={user} />}
        {view === "lobbies" && <LobbiesView user={user} onCreate={() => setView("create")} onJoin={setActiveLobby} onNotify={notify} />}
        {view === "decks" && <DecksView user={user} decks={decks} onSaved={() => { refresh(); notify("Commander deck imported"); }} />}
        {view === "profile" && <ProfileView user={user} onLogout={onLogout} onUpdated={onUserUpdated} />}
        {view === "create" && <CreateLobbyView user={user} onCancel={() => setView("lobbies")} onCreated={setActiveLobby} />}
      </main>
      {toast && <div className="toast"><Check size={14} />{toast}</div>}
    </div>
  );
}

function NavItem({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
  return <button aria-label={label} aria-current={active ? "page" : undefined} className={active ? "is-active" : ""} onClick={onClick}>{icon}<span>{label}</span></button>;
}

function Avatar({ user }: { user: Pick<UserProfile, "avatar" | "displayName" | "avatarImage" | "accentColor"> }) {
  return <span className={`avatar ${user.avatarImage ? "has-image" : ""}`} title={user.displayName} style={{ borderColor: user.accentColor }}>{user.avatarImage ? <img src={user.avatarImage} alt="" /> : user.avatar}</span>;
}

function HomeView({ user, decks, revision, onCreate, onJoin, onResume, onBrowse, onLeague, onCube, onFriends, onDecks, onNotify }: {
  user: UserProfile; decks: Deck[]; revision: number; onCreate: () => void;
  onJoin: (lobby: Lobby) => void; onResume: (lobby: Lobby) => void; onBrowse: () => void; onLeague: () => void;
  onCube: () => void; onFriends: () => void; onDecks: () => void; onNotify: (message: string) => void;
}) {
  const [code, setCode] = useState(""); const [password, setPassword] = useState("");
  const [lobbies, setLobbies] = useState<Lobby[]>([]);
  const [activeGames, setActiveGames] = useState<Lobby[]>([]);
  const [recovering, setRecovering] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState("");
  const [leaders, setLeaders] = useState<UserProfile[]>([]);
  const [friends, setFriends] = useState<UserProfile[]>([]);
  useEffect(() => {
    let active = true;
    void readFriends(user.id).then((value) => { if (active) setFriends(value.friends); }).catch(() => {});
    return () => { active = false; };
  }, [user.id, revision]);
  const invites = useMemo(() => invitationsFor(user.id), [user.id, revision]);
  useEffect(() => {
    let active = true;
    const load = () => void onlinePublicLobbies().then((value) => { if (active) setLobbies(value.slice(0, 3)); }).catch(() => {});
    load();
    const timer = window.setInterval(load, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [revision]);
  useEffect(() => {
    let live = true;
    let timer: number;
    async function readGames() {
      try {
        const next = await onlineActiveGames();
        if (live) setActiveGames(next);
      } catch { /* Keep the previous list if the relay is reconnecting. */ }
      if (live) timer = window.setTimeout(readGames, 3500);
    }
    void readGames();
    return () => { live = false; window.clearTimeout(timer); };
  }, [revision]);
  useEffect(() => { let active = true; void leagueLeaderboard().then((value) => { if (active) setLeaders(value.slice(0, 5)); }).catch(() => {}); return () => { active = false; }; }, [revision]);
  async function joinByCode(event: FormEvent) {
    event.preventDefault();
    try { const lobby = await onlineFindLobby(code); onJoin(await onlineJoinLobby(lobby.id, user, password)); }
    catch (error) { onNotify(error instanceof Error ? error.message : String(error)); }
  }
  async function recover(lobby: Lobby) {
    setRecovering(lobby.id);
    setRecoveryError("");
    try { onJoin(await onlineLobbyAction(lobby.id, "recover")); }
    catch (error) { setRecoveryError(error instanceof Error ? error.message : String(error)); }
    finally { setRecovering(null); }
  }
  return <div className="page-content home-page">
    {(activeGames.length > 0 || recoveryError) && <section className="card-panel section-card home-resume" aria-label="Your Forge tables">
      <SectionTitle title="Your Forge tables" action="Commander" />
      {recoveryError && <p className="inline-error" role="alert">{recoveryError}</p>}
      {activeGames.map((lobby) => {
        const waiting = lobby.status === "waiting";
        const blocked = lobby.interrupted && lobby.hostId !== user.id;
        const label = lobby.interrupted ? "Reopen lobby" : waiting ? "Rejoin lobby" : "Resume game";
        const row = <><span aria-hidden="true"><Gamepad2 size={15} /></span><div><strong>{lobby.name}</strong>
          <small>{lobby.interrupted ? "Interrupted · No result" : waiting ? "Lobby reopened · Ready up for a new game" : `Commander · ${lobby.leagueEligible ? "League" : "Unranked"}`}</small></div></>;
        return blocked ? <div className="lobby-row home-resume-waiting" key={lobby.id}>{row}<b>Waiting for host</b></div>
          : <button type="button" className="lobby-row" key={lobby.id} disabled={recovering !== null} aria-busy={recovering === lobby.id}
            aria-label={`${label}: ${lobby.name}`} onClick={() => lobby.interrupted ? void recover(lobby) : waiting ? onJoin(lobby) : onResume(lobby)}>
            {row}<b>{recovering === lobby.id ? "Reopening…" : label}</b><ChevronRight size={14} aria-hidden="true" />
          </button>;
      })}
    </section>}
    <section className="home-hero">
      <div className="home-hero__copy"><span className="kicker">The Astral Table</span><h1>Bring the pod<br /> together.</h1><p>Welcome, {user.displayName}. Set up a Commander table or draft a new deck in Vintage Cube.</p>
        <div className="hero-actions"><button className="primary-button" onClick={onCreate}><Plus size={17} />Create Lobby</button><button className="secondary-button" onClick={onBrowse}><DoorOpen size={17} />Join Lobby</button></div>
      </div>
      <span className="hero-caption" aria-hidden="true"><Compass size={14} /> NovaTable / The Observatory</span>
    </section>
    <div className="home-destinations" aria-label="Game formats">
      <button type="button" onClick={onBrowse}><span className="destination-icon"><Crown size={22} aria-hidden="true" /></span><span><small>Multiplayer · 40 life</small><strong>Commander</strong><span>Bring a deck and find your pod.</span></span><ArrowUpRight size={18} aria-hidden="true" /></button>
      <button type="button" onClick={onCube}><span className="destination-icon"><Trophy size={22} aria-hidden="true" /></span><span><small>Draft · 1v1</small><strong>Vintage Cube</strong><span>Pick your pack. Build. Duel.</span></span><ArrowUpRight size={18} aria-hidden="true" /></button>
    </div>
    <section className="quick-join card-panel"><div><span className="panel-icon"><LockKeyhole size={16} aria-hidden="true" /></span><div><strong>Have a private lobby code?</strong><p>Jump directly into your friend's room.</p></div></div><form onSubmit={joinByCode}><input aria-label="Private lobby code" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="Lobby code" maxLength={6} required /><input aria-label="Lobby password (optional)" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password (optional)" /><button>Join <ChevronRight size={14} aria-hidden="true" /></button></form></section>
    <div className="home-grid">
      <section className="card-panel section-card home-tables"><SectionTitle title="Public lobbies" action="Browse all" onAction={onBrowse} /><div className="compact-lobbies">{lobbies.length ? lobbies.map((lobby) => <LobbyRow key={lobby.id} lobby={lobby} onJoin={() => void onlineJoinLobby(lobby.id, user).then(onJoin).catch((error) => onNotify(error instanceof Error ? error.message : String(error)))} />) : <EmptyMini text="No public lobbies to show." />}</div></section>
      <section className="card-panel section-card home-friends"><SectionTitle title="Your friends" action="View all" onAction={onFriends} /><div className="people-list">
        {friends.length ? friends.slice(0, 5).map((friend) => <PersonRow key={friend.id} user={friend} showPresence={false} />) : <EmptyMini text="Add a friend by their NovaTable username." />}
      </div></section>
      <section className="card-panel section-card home-decks"><SectionTitle title="Recent decks" action="Deck library" onAction={onDecks} />{decks.length ? decks.slice(-3).reverse().map((deck) => <div className="deck-mini" key={deck.id}><CommanderArtwork name={deck.commander} compact /><div><strong>{deck.name}</strong><small>{deck.commander}</small></div></div>) : <EmptyMini text="Import a deck to see it here." />}</section>
      <section className="card-panel section-card home-invites"><SectionTitle title="Invites" action={`${invites.length} pending`} />{invites.length ? invites.map(({ invite, lobby, from }) => <button className="invite-row" key={invite.id} onClick={() => void onlineJoinLobby(lobby.id, user).then(onJoin).catch((error) => onNotify(error instanceof Error ? error.message : String(error)))}><Avatar user={from} /><div><strong>{from.displayName} invited you</strong><span>{lobby.name} · {lobby.format}</span></div><ChevronRight size={15} /></button>) : <EmptyMini text="Lobby invites will appear here." />}</section>
      <section className="card-panel section-card league-panel"><SectionTitle title="Commander league" action="Forge results" /><p className="league-explanation">See separate standings for Commander and Vintage Cube.</p><LeagueRows leaders={leaders} localId={user.id} /><button className="secondary-button league-open" onClick={onLeague}>Open standings <ChevronRight size={16} aria-hidden="true" /></button></section>
    </div>
  </div>;
}

function LeagueRows({ leaders, localId }: { leaders: UserProfile[]; localId: string }) {
  if (!leaders.length) return <EmptyMini text="No qualified players yet." />;
  return <ol className="league-rows" aria-label="Commander league standings">{leaders.map((leader, index) => <li className={`league-row ${leader.id === localId ? "league-row--you" : ""}`} key={leader.id}>
    <span className="league-position">#{leader.leaguePosition ?? index + 1}</span>
    <PersonRow user={leader} />
    <RankBadge rank={leader.leagueRank} />
    <div className="league-score"><strong>{leader.leaguePoints ?? 0} pts</strong><small>{leader.verifiedWins ?? 0} wins / {leader.verifiedGames ?? 0} games</small></div>
  </li>)}</ol>;
}

function LeagueView({ user }: { user: UserProfile }) {
  const [leaders, setLeaders] = useState<UserProfile[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    void leagueLeaderboard().then((rows) => { if (live) setLeaders(rows); }).catch((cause) => {
      if (live) setError(cause instanceof Error ? cause.message : "Standings are unavailable.");
    });
    return () => { live = false; };
  }, [attempt]);
  const current = leaders?.find((leader) => leader.id === user.id) ?? user;
  const rank = current.leagueRank;
  return <>
    <PageHeading kicker="League" title="Commander standings" subtitle="Progress from eligible four-player Forge games. Tabletop confirmations and previews do not earn league points." />
    <section className="card-panel league-summary" aria-label="Your league rank">
      <div><span className="kicker">Your rank</span><RankBadge rank={rank} /></div>
      <div><strong>{current.leaguePoints ?? 0} points</strong><small>{current.verifiedWins ?? 0} wins · {current.verifiedGames ?? 0} verified games</small></div>
      <p>{leagueRankDetail(rank)}</p>
    </section>
    <section className="card-panel league-standings">
      <SectionTitle title="Leaderboard" action="Top 20 · points, then wins" />
      {!remoteApiEnabled ? <EmptyMini text="Standings are available when connected to NovaTable online services." /> : error ? <div className="league-load-error" role="alert"><p>{error}</p><button className="secondary-button" onClick={() => { setError(""); retry((value) => value + 1); }}>Retry</button></div> : leaders ? <LeagueRows leaders={leaders} localId={user.id} /> : <p role="status">Loading standings…</p>}
      <details className="league-rules"><summary>Points and eligibility</summary><p>+10 points per eligible game and +20 for a win. Forge must record the result from a pod of four real players, with at least ten minutes of play and five lands played or spells cast per player. Three verified games qualify you for Bronze. Points measure progress, not matchmaking skill or Honor.</p></details>
    </section>
  </>;
}

function CubeLeague({ userId }: { userId: string }) {
  const [standings, setStandings] = useState<Awaited<ReturnType<typeof cubeStandings>> | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    void cubeStandings().then((rows) => { if (live) setStandings(rows); }).catch((cause) => {
      if (live) setError(cause instanceof Error ? cause.message : "Standings are unavailable.");
    });
    return () => { live = false; };
  }, [attempt, userId]);
  const current = standings?.self;
  const titles = (row: CubeStanding) => `${row.titles} ${row.titles === 1 ? "title" : "titles"}`;
  const record = (row: CubeStanding) => `${row.wins} W · ${row.losses} L`;
  return <>
    <PageHeading kicker="League" title="Vintage Cube standings" subtitle="Tournament results from completed Forge drafts. Separate from Commander league points." />
    {standings && remoteApiEnabled && <section className="card-panel league-summary" aria-label="Your Vintage Cube record">
      <div><span className="kicker">Your place</span><strong>{current ? `#${current.position}` : "Unranked"}</strong></div>
      <div><strong>{current ? titles(current) : "0 titles"}</strong><small>{current ? record(current) : "No verified results yet"}</small></div>
    </section>}
    <section className="card-panel league-standings">
      <SectionTitle title="Leaderboard" action="Top 20 · titles, then wins" />
      {!remoteApiEnabled ? <EmptyMini text="Standings are available when connected to NovaTable online services." />
        : error ? <div className="league-load-error" role="alert"><p>{error}</p><button className="secondary-button" onClick={() => { setError(""); retry((value) => value + 1); }}>Retry</button></div>
        : !standings ? <p role="status">Loading standings…</p>
        : !standings.leaders.length ? <EmptyMini text="No eligible Forge drafts have finished yet." />
        : <ol className="league-rows" aria-label="Vintage Cube leaderboard">{standings.leaders.map((row) =>
          <li key={row.player.id} className={`league-row cube-standing ${row.player.id === userId ? "league-row--you" : ""}`}>
            <span className="league-position">#{row.position}</span>
            <PersonRow user={row.player} />
            <div className="league-score"><strong>{titles(row)}</strong><small>{record(row)}</small></div>
          </li>)}</ol>}
      <details className="league-rules"><summary>Eligibility and ranking</summary><p>Only completed Forge drafts with real accounts at every seat count. Byes, draws and tabletop results do not count as duel wins or losses. Ties are sorted by fewer losses, then username.</p></details>
    </section>
  </>;
}

function FriendsView({ user }: { user: UserProfile }) {
  const [query, setQuery] = useState("");
  const [social, setSocial] = useState<FriendSnapshot | null>(null);
  const [candidate, setCandidate] = useState<UserProfile | null>(null);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void readFriends(user.id).then((value) => { if (active) setSocial(value); })
      .catch(() => { if (active) setError("Could not load your friends. Try Refresh."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.id]);

  const username = query.trim().replace(/^@/, "").toLowerCase();
  const alreadyFriends = social?.friends.some((friend) => friend.id === candidate?.id);
  const alreadySent = social?.sent.some((friend) => friend.id === candidate?.id);
  const received = social?.requests.some(({ user: sender }) => sender.id === candidate?.id);
  async function run(action: string, operation: () => Promise<void>) {
    if (pending) return;
    setPending(action); setError(""); setNotice("");
    try { await operation(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The request could not be completed."); }
    finally { setPending(""); }
  }
  function search(event: FormEvent) {
    event.preventDefault();
    if (!username) return;
    void run("search", async () => {
      setCandidate(null);
      if (username === user.username.toLowerCase()) throw new Error("Enter another player's username.");
      const match = await findFriend(username, user.id);
      if (!match) throw new Error(`No player found with the username @${username}.`);
      setCandidate(match);
    });
  }
  function send() {
    if (!candidate || !social || alreadyFriends || alreadySent || received) return;
    void run("send", async () => {
      const next = await requestFriend(user.id, candidate.id);
      setSocial(next);
      if (next.sent.some((player) => player.id === candidate.id)) setNotice(`Request sent to @${candidate.username}.`);
    });
  }
  return <div className="page-content friends-page"><PageHeading kicker="Social" title="Friends" subtitle="Find your playgroup and manage who’s on your friends list." />
    <section className="card-panel friend-find" aria-labelledby="add-a-friend">
      <header><span className="friend-find-icon"><UserPlus size={21} aria-hidden="true" /></span><div><h2 id="add-a-friend">Add a friend</h2><p>Enter their exact NovaTable username, then send a request from their profile.</p></div><span className="friend-own-handle">Your username <strong>@{user.username}</strong></span></header>
      <form className="friend-search-form" onSubmit={search}>
        <label htmlFor="friend-username">NovaTable username</label>
        <div><input id="friend-username" value={query} autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={128}
          placeholder="@username" disabled={pending === "search" || pending === "send"} onChange={(event) => { setQuery(event.target.value); setCandidate(null); setNotice(""); setError(""); }} />
          <button type="submit" className="secondary-button" disabled={!username || Boolean(pending)}><Search size={16} aria-hidden="true" />{pending === "search" ? "Searching…" : "Find player"}</button></div>
      </form>
      {candidate && <div className="friend-result"><PersonRow user={candidate} showPresence={false} />{alreadyFriends || alreadySent || received
        ? <span className="friend-state" role={notice ? "status" : undefined}>{alreadyFriends ? "Already friends" : alreadySent ? notice || "Request sent" : "See incoming requests"}</span>
        : <button type="button" className="primary-button" disabled={!social || Boolean(pending)} onClick={send}><UserPlus size={16} aria-hidden="true" />{pending === "send" ? "Sending…" : "Send friend request"}</button>}</div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </section>
    <div className="friends-list-toolbar"><button type="button" className="secondary-button" disabled={loading || Boolean(pending)} onClick={() => void run("refresh", async () => setSocial(await readFriends(user.id)))}>{pending === "refresh" ? "Refreshing…" : "Refresh lists"}</button></div>
    {loading && <p role="status">Loading friends…</p>}
    {social && <div className="social-layout">
      <section className="card-panel friends-list" aria-labelledby="friends-list-title"><header><h2 id="friends-list-title">Your friends</h2><span>{social.friends.length}</span></header>
        {social.friends.length ? social.friends.map((friend) => <PersonRow key={friend.id} user={friend} showPresence={false} />) : <EmptyMini text="Accepted requests will appear here." />}</section>
      <section className="card-panel friends-list" aria-labelledby="friends-incoming-title"><header><h2 id="friends-incoming-title">Incoming requests</h2><span>{social.requests.length}</span></header>
        {social.requests.length ? social.requests.map(({ friendship, user: sender }) => <div className="request-row" key={friendship.id}><PersonRow user={sender} showPresence={false} /><div>
          <button type="button" className="secondary-button" disabled={Boolean(pending)} aria-label={`Accept request from @${sender.username}`} onClick={() => void run("accept", async () => setSocial(await respondToFriend(user.id, friendship.id, true)))}>Accept</button>
          <button type="button" className="secondary-button" disabled={Boolean(pending)} aria-label={`Decline request from @${sender.username}`} onClick={() => void run("decline", async () => setSocial(await respondToFriend(user.id, friendship.id, false)))}>Decline</button>
        </div></div>) : <EmptyMini text="No incoming requests." />}</section>
      <section className="card-panel friends-list" aria-labelledby="friends-sent-title"><header><h2 id="friends-sent-title">Sent requests</h2><span>{social.sent.length}</span></header>
        {social.sent.length ? social.sent.map((friend) => <div className="request-row" key={friend.id}><PersonRow user={friend} showPresence={false} /><span className="friend-state">Awaiting response</span></div>) : <EmptyMini text="Requests you send will appear here." />}</section>
    </div>}
  </div>;
}

function LobbiesView({ user, onCreate, onJoin, onNotify }: { user: UserProfile; onCreate: () => void; onJoin: (lobby: Lobby) => void; onNotify: (message: string) => void }) {
  const [code, setCode] = useState(""); const [password, setPassword] = useState(""); const [lobbies, setLobbies] = useState<Lobby[]>([]);
  useEffect(() => { let active = true; const load = () => void onlinePublicLobbies().then((value) => { if (active) setLobbies(value); }).catch(() => {}); load(); const timer = window.setInterval(load, 2000); return () => { active = false; window.clearInterval(timer); }; }, []);
  async function submit(event: FormEvent) { event.preventDefault(); try { const lobby = await onlineFindLobby(code); onJoin(await onlineJoinLobby(lobby.id, user, password)); } catch (error) { onNotify(error instanceof Error ? error.message : String(error)); } }
  return <div className="page-content"><div className="heading-actions"><PageHeading kicker="Multiplayer" title="Lobby browser" subtitle="Public tables and direct private-code entry." /><button className="primary-button" onClick={onCreate}><Plus size={16} />Create Lobby</button></div>
    <form className="lobby-code-bar card-panel" onSubmit={submit}><LockKeyhole size={16} /><input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="Enter private lobby code" maxLength={6} /><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password (optional)" /><button>Join by code</button></form>
    <div className="lobby-browser">{lobbies.map((lobby) => <LobbyCard key={lobby.id} lobby={lobby} onJoin={() => void onlineJoinLobby(lobby.id, user).then(onJoin).catch((error) => onNotify(error instanceof Error ? error.message : String(error)))} />)}</div>
  </div>;
}

function CreateLobbyView({ user, onCancel, onCreated }: { user: UserProfile; onCancel: () => void; onCreated: (lobby: Lobby) => void }) {
  const [name, setName] = useState("Commander Night"); const [format, setFormat] = useState<LobbyFormat>("Commander");
  const [privacy, setPrivacy] = useState<"public" | "private">("private"); const [maxPlayers, setMaxPlayers] = useState(4);
  const [spectators, setSpectators] = useState(true); const [startingLife, setStartingLife] = useState(40);
  const [bracket, setBracket] = useState<1 | 2 | 3 | 4 | 5>(3);
  const [password, setPassword] = useState(""); const [description, setDescription] = useState("Casual Commander with friends");
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState<boolean | null>(remoteApiEnabled ? null : false);
  const [engine, setEngine] = useState<"forge" | "tabletop">("forge");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    void forgeAvailable().then((value) => { if (live) setAvailable(value); }).catch(() => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, []);
  const usesForge = available && format === "Commander" && engine === "forge";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || available === null) return;
    setError(null); setSaving(true);
    try { onCreated(await onlineCreateLobby(user, { name, format, privacy, maxPlayers: usesForge ? 4 : maxPlayers,
      spectatorsAllowed: usesForge ? false : spectators, startingLife: usesForge ? 40 : startingLife, password, description, bracket, engine: usesForge ? "forge" : "tabletop" })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  }
  return <div className="page-content create-page"><button className="text-button" onClick={onCancel}>← Back to lobbies</button><PageHeading kicker="New multiplayer room" title="Create a lobby" subtitle="Choose which rules to use before players join." />
    <form className="create-lobby card-panel" onSubmit={submit}><div className="form-grid">
      <label className="wide">Lobby name<input value={name} onChange={(event) => setName(event.target.value)} required /></label>
      <label>Format<select value={format} onChange={(event) => { const next = event.target.value as LobbyFormat; setFormat(next); if (next === "Commander") { setMaxPlayers(4); setStartingLife(40); } }}><option>Commander</option><option>Standard</option><option>Modern</option><option>Legacy</option><option>Vintage</option><option>Pauper</option><option>Custom</option></select></label>
      <label>Commander bracket<select value={bracket} onChange={(event) => setBracket(Number(event.target.value) as 1 | 2 | 3 | 4 | 5)}><option value={1}>1 · Exhibition</option><option value={2}>2 · Core</option><option value={3}>3 · Upgraded</option><option value={4}>4 · Optimized</option><option value={5}>5 · cEDH</option></select></label>
      {available && format === "Commander" && <div className="wide"><label>Rules engine<select value={engine} aria-describedby="lobby-engine-help" onChange={(event) => setEngine(event.target.value === "forge" ? "forge" : "tabletop")}><option value="forge">Forge</option><option value="tabletop">Manual tabletop · Unranked</option></select></label><small id="lobby-engine-help">{usesForge ? "Start with two or four ready players at 40 life. Only qualifying games with four real players earn league points." : "Resolve effects manually. Confirmed results can still award account XP."}</small></div>}
      <label>Privacy<select value={privacy} onChange={(event) => setPrivacy(event.target.value as "public" | "private")}><option value="private">Private</option><option value="public">Public</option></select></label>
      <label>Max players<select disabled={Boolean(usesForge)} value={usesForge ? 4 : maxPlayers} onChange={(event) => setMaxPlayers(Number(event.target.value))}><option value={2}>2</option><option value={3}>3</option><option value={4}>4</option></select></label>
      <label>Starting life<input disabled={Boolean(usesForge)} type="number" min={1} value={usesForge ? 40 : startingLife} onChange={(event) => setStartingLife(Number(event.target.value))} /></label>
      <label>Password <small>optional</small><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      {!usesForge && <label className="toggle-label">Spectators allowed<input type="checkbox" checked={spectators} onChange={(event) => setSpectators(event.target.checked)} /></label>}
      <label className="wide">Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} /></label>
    </div>{error && <div role="alert" className="inline-error">{error}</div>}<footer><button type="button" className="secondary-button" onClick={onCancel}>Cancel</button><button className="primary-button" disabled={saving || available === null}><Sparkles size={16} aria-hidden="true" />{saving ? "Creating…" : available === null ? "Checking server…" : "Create Lobby"}</button></footer></form>
  </div>;
}

function DecksView({ user, decks, onSaved }: { user: UserProfile; decks: Deck[]; onSaved: () => void }) {
  const [name, setName] = useState("My Commander Deck"); const [commander, setCommander] = useState("");
  const [list, setList] = useState("1 Sol Ring\n1 Arcane Signet\n1 Command Tower\n1 Swords to Plowshares"); const [error, setError] = useState<string | null>(null);
  const [artworkName, setArtworkName] = useState<string | null>(null);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const selectedDeck = decks.find((deck) => deck.id === selectedDeckId);
  function submit(event: FormEvent) { event.preventDefault(); try { saveDeck({ ownerId: user.id, name, commander, list }); setError(null); onSaved(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } }
  if (selectedDeck) return <DeckEditor key={selectedDeck.id} deck={selectedDeck} userId={user.id} onBack={() => setSelectedDeckId(null)} onArtwork={setArtworkName} onChanged={onSaved} onDeleted={() => { setSelectedDeckId(null); onSaved(); }} artworkName={artworkName} onCloseArtwork={() => setArtworkName(null)} />;
  return <div className="page-content"><PageHeading kicker="Collection" title="Commander decks" subtitle="Open a deck to inspect and edit every card." /><div className="decks-layout"><section className="deck-library">{decks.map((deck) => <article className="deck-card card-panel" key={deck.id} role="button" tabIndex={0} onClick={() => setSelectedDeckId(deck.id)} onKeyDown={(event) => { if (event.key === "Enter") setSelectedDeckId(deck.id); }}><button className="deck-art" onClick={(event) => { event.stopPropagation(); setArtworkName(deck.commander); }} title="Choose commander artwork"><CommanderArtwork name={deck.commander} /><span className="deck-art-action">Change artwork</span></button><div><span>{deck.format}</span><h3>{deck.name}</h3><p>{deck.commander}</p><small>{deck.cards.reduce((sum, card) => sum + card.quantity, 0) + 1} cards</small><b>Open deck →</b></div></article>)}</section><form className="deck-import card-panel" onSubmit={submit}><SectionTitle title="Import deck list" action="Text / Moxfield export" /><label>Deck name<input value={name} onChange={(event) => setName(event.target.value)} /></label><label>Commander<input value={commander} onChange={(event) => setCommander(event.target.value)} placeholder="Atraxa, Praetors' Voice" /></label><label>Card list<textarea value={list} onChange={(event) => setList(event.target.value)} rows={12} /></label>{error && <div className="inline-error">{error}</div>}<button className="primary-button"><Plus size={15} />Import Commander deck</button></form></div>{artworkName && <CardArtworkPicker cardName={artworkName} onClose={() => setArtworkName(null)} />}</div>;
}

function DeckEditor({ deck, userId, onBack, backLabel = "Back to decks", onArtwork, onChanged, onDeleted, artworkName, onCloseArtwork }: { deck: Deck; userId: string; onBack: () => void; backLabel?: string; onArtwork: (name: string) => void; onChanged: (saved: Deck) => void | Promise<void>; onDeleted: () => void; artworkName: string | null; onCloseArtwork: () => void }) {
  const [name, setName] = useState(deck.name); const [commander, setCommander] = useState(deck.commander);
  const [cards, setCards] = useState<DeckCardEntry[]>(deck.cards.map((card) => ({ ...card })));
  const [newCard, setNewCard] = useState(""); const [newQuantity, setNewQuantity] = useState(1); const [bulk, setBulk] = useState("");
  const [searchResults, setSearchResults] = useState<CardRecord[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(() => void searchCardDatabase(newCard).then((results) => { if (active) setSearchResults(results); }), 160);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [newCard]);
  function adjust(index: number, delta: number) { setCards((current) => current.flatMap((card, cardIndex) => cardIndex === index ? card.quantity + delta > 0 ? [{ ...card, quantity: card.quantity + delta }] : [] : [card])); }
  function addCard(event: FormEvent) { event.preventDefault(); if (!newCard.trim()) return; setCards((current) => mergeDeckEntries([...current, { name: newCard, quantity: newQuantity }])); setNewCard(""); setNewQuantity(1); }
  function addBulk() { try { setCards((current) => mergeDeckEntries([...current, ...parseDeckList(bulk)])); setBulk(""); setMessage("Cards added"); } catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); } }
  async function save() {
    setSaving(true);
    try { await onChanged(updateDeck(deck.id, userId, { name, commander, cards })); setMessage("Deck saved"); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  }
  function removeDeck() { try { deleteDeck(deck.id, userId); onDeleted(); } catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); } }
  const total = cards.reduce((sum, card) => sum + card.quantity, 0) + 1;
  const saved = message === "Deck saved" || message === "Cards added";
  return <div className="page-content deck-editor-page"><button className="text-button" disabled={saving} onClick={onBack}>← {backLabel}</button><div className="deck-editor-heading"><button className="deck-editor-cover" onClick={() => onArtwork(commander)}><CommanderArtwork name={commander} /><span>Choose artwork</span></button><div><span className="kicker">Commander deck · {total} cards</span><input aria-label="Deck name" value={name} onChange={(event) => setName(event.target.value)} /><label>Commander<input aria-label="Commander" value={commander} onChange={(event) => setCommander(event.target.value)} /></label></div><div><button className="secondary-button delete-deck" disabled={saving} onClick={() => setConfirmDelete(true)}><Trash2 size={15} />Delete deck</button><button className="primary-button" disabled={saving} onClick={() => void save()}><Save size={15} />{saving ? "Saving…" : "Save changes"}</button></div></div>
    <div className="deck-editor-layout"><section className="deck-card-list card-panel"><header><div><strong>Deck cards</strong><span>{cards.length} unique · {total - 1} main deck</span></div></header><div>{cards.map((card, index) => <article className="deck-entry" key={`${card.name}-${index}`}><button className="deck-entry-art" onClick={() => onArtwork(card.name)} title={`Choose artwork for ${card.name}`} aria-label={`Choose artwork for ${card.name}`}><CommanderArtwork name={card.name} compact /></button><div><strong>{card.name}</strong><small>{card.quantity} copies</small></div><div className="deck-quantity"><button aria-label={`Remove one ${card.name}`} onClick={() => adjust(index, -1)}><Minus size={14} /></button><b>{card.quantity}</b><button aria-label={`Add one ${card.name}`} onClick={() => adjust(index, 1)}><Plus size={14} /></button></div><button className="remove-card" aria-label={`Remove ${card.name}`} onClick={() => setCards((current) => current.filter((_, cardIndex) => cardIndex !== index))}><Trash2 size={14} /></button></article>)}</div></section>
      <aside className="deck-edit-tools"><form className="card-panel deck-database-search" onSubmit={addCard}><SectionTitle title="Card database" action="Search & add" /><label>Card name<input value={newCard} onChange={(event) => setNewCard(event.target.value)} placeholder="Start typing, e.g. Sol Ring" /></label>{searchResults.length > 0 && <div className="deck-search-results">{searchResults.map((card) => <button type="button" key={card.nameLower} onClick={() => { setCards((current) => mergeDeckEntries([...current, { name: card.name, quantity: newQuantity }])); setNewCard(""); }}><CommanderArtwork name={card.name} compact /><span><strong>{card.name}</strong><small>{card.typeLine}</small></span><Plus size={14} /></button>)}</div>}<label>Quantity<input type="number" min={1} max={99} value={newQuantity} onChange={(event) => setNewQuantity(Number(event.target.value))} /></label><button className="primary-button"><Plus size={14} />Add exact name</button></form><section className="card-panel"><SectionTitle title="Add from text" action="Moxfield / Archidekt" /><textarea aria-label="Cards to add" value={bulk} onChange={(event) => setBulk(event.target.value)} rows={9} placeholder={"1 Arcane Signet\n1 Command Tower"} /><button className="secondary-button" onClick={addBulk}><Plus size={14} />Add list to deck</button></section>{message && <div role={saved ? "status" : "alert"} className={saved ? "profile-saved" : "inline-error"}>{message}</div>}</aside>
    </div>{artworkName && <CardArtworkPicker cardName={artworkName} onClose={onCloseArtwork} />}{confirmDelete && <div className="game-prompt-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) setConfirmDelete(false); }}><section className="game-prompt" role="dialog" aria-modal="true" aria-label="Delete deck"><header><div><span className="kicker">Confirm action</span><strong>Delete {deck.name}?</strong><p>This cannot be undone.</p></div><button onClick={() => setConfirmDelete(false)} aria-label="Close dialog"><X size={17} /></button></header><footer><button className="secondary-button" onClick={() => setConfirmDelete(false)}>Cancel</button><button className="primary-button delete-deck" onClick={removeDeck}>Delete deck</button></footer></section></div>}</div>;
}

function ProfileView({ user, onLogout, onUpdated }: { user: UserProfile; onLogout: () => void; onUpdated: (user: UserProfile) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [avatarImage, setAvatarImage] = useState(user.avatarImage);
  const [accentColor, setAccentColor] = useState(user.accentColor ?? "#62e6bb");
  const [bio, setBio] = useState(user.bio ?? "");
  const [theme, setTheme] = useState<"dark" | "light">(user.theme ?? "dark");
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    return () => { document.documentElement.dataset.theme = user.theme ?? "dark"; };
  }, [theme, user.theme]);
  async function chooseAvatar(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; if (!file) return;
    try { setAvatarImage(await resizeAvatar(file)); setMessage(null); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    try { onUpdated(updateProfile(user.id, { displayName, avatarImage, accentColor, bio, theme })); setMessage("Profile saved"); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); }
  }
  const preview = { ...user, displayName, avatar: displayName.slice(0, 2).toUpperCase(), avatarImage, accentColor };
  const level = user.level ?? levelForXp(user.xp); const xp = user.xp ?? 0;
  const levelStart = xpForLevel(level); const levelEnd = xpForLevel(level + 1);
  return <div className="page-content astral-profile">
    <header className="profile-banner" style={{ "--profile-accent": accentColor } as React.CSSProperties}>
      <div className="profile-banner__top"><span className="kicker">Player profile</span><button className="secondary-button" type="button" onClick={onLogout}><LogOut size={15} aria-hidden="true" />Logout</button></div>
      <div className="profile-banner__identity"><Avatar user={preview} /><div><h1>{displayName || user.displayName}</h1><p>@{user.username} <OfficialBadge badge={user.badge} /></p></div></div>
      <div className="profile-banner__level">
        <div className="profile-level-medal"><small>LEVEL</small><strong>{level}</strong></div>
        <div><label htmlFor="nova-profile-xp">{xp} XP <span>{Math.max(0, levelEnd - xp)} to level {level + 1}</span></label>
          <progress id="nova-profile-xp" max={Math.max(1, levelEnd - levelStart)} value={Math.max(0, xp - levelStart)} /></div>
      </div>
    </header>
    <dl className="profile-record" aria-label="Player statistics">
      <div><dt><Gamepad2 size={16} aria-hidden="true" /> Games played</dt><dd>{user.gamesPlayed ?? 0}</dd></div>
      <div><dt><Trophy size={16} aria-hidden="true" /> Wins</dt><dd>{user.gamesWon ?? 0}</dd></div>
      <div><dt><Shield size={16} aria-hidden="true" /> Honor</dt><dd>{user.honor ?? 0}</dd></div>
      <div><dt><Crown size={16} aria-hidden="true" /> Commander league</dt><dd><RankBadge rank={user.leagueRank} /><small>{user.leaguePoints ?? 0} points</small></dd></div>
    </dl>
    <form className="profile-customization card-panel" onSubmit={save}>
      <header><div><span className="kicker">Personalization</span><h2>Make it yours</h2><p>Preview your player card above, then save your changes.</p></div></header>
      <div className="profile-settings-grid">
        <div className="profile-fields">
          <h3>Public identity</h3>
          <label>Display name<input value={displayName} maxLength={40} onChange={(event) => setDisplayName(event.target.value)} /></label>
          <label>Bio<textarea value={bio} maxLength={240} rows={3} onChange={(event) => setBio(event.target.value)} placeholder="Tell your pod something about you…" /></label>
          <div className="profile-photo"><label className="secondary-button"><Camera size={15} aria-hidden="true" />Upload photo<input aria-label="Profile photo" type="file" accept="image/*" onChange={chooseAvatar} /></label>{avatarImage && <button className="secondary-button" type="button" onClick={() => setAvatarImage(undefined)}><Trash2 size={14} aria-hidden="true" />Remove photo</button>}</div>
        </div>
        <div className="profile-fields profile-appearance">
          <h3>Appearance</h3>
          <fieldset className="theme-picker"><legend>Interface theme</legend>
            <button type="button" aria-pressed={theme === "dark"} className={theme === "dark" ? "is-selected" : ""} onClick={() => setTheme("dark")}><Moon size={17} aria-hidden="true" /><span><strong>Dark</strong>{" "}<small>Obsidian</small></span></button>
            <button type="button" aria-pressed={theme === "light"} className={theme === "light" ? "is-selected" : ""} onClick={() => setTheme("light")}><Sun size={17} aria-hidden="true" /><span><strong>Light</strong>{" "}<small>Parchment</small></span></button>
          </fieldset>
          <label className="accent-picker">Interface accent<input aria-label="Interface accent" type="color" value={accentColor} onChange={(event) => setAccentColor(event.target.value)} /><span>{accentColor}</span></label>
        </div>
      </div>
      <footer>{message && <div role={message === "Profile saved" ? "status" : "alert"} className={message === "Profile saved" ? "profile-saved" : "inline-error"}>{message}</div>}<button className="primary-button"><Save size={15} aria-hidden="true" />Save profile</button></footer>
    </form>
    <SecuritySettings user={user} onUpdated={onUpdated} />
    <small className="fan-content-notice">NovaTable is unofficial Fan Content permitted under the Wizards Fan Content Policy. Not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. © Wizards of the Coast LLC.</small>
  </div>;
}

function SecuritySettings({ user, onUpdated }: { user: UserProfile; onUpdated: (user: UserProfile) => void }) {
  const [email, setEmail] = useState(user.email ?? ""); const [emailPassword, setEmailPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState(""); const [newPassword, setNewPassword] = useState(""); const [confirmation, setConfirmation] = useState("");
  const [twoFactorPassword, setTwoFactorPassword] = useState(""); const [code, setCode] = useState(""); const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (operation: () => Promise<void>, success: string) => {
    setBusy(true); setMessage(null);
    try { await operation(); setMessage({ text: success }); }
    catch (cause) { setMessage({ text: cause instanceof Error ? cause.message : String(cause), error: true }); }
    finally { setBusy(false); }
  };
  return <section className="account-security card-panel" aria-label="Account security">
    <header><div><span className="kicker">Private settings</span><h2>Account security</h2><p>Manage the credentials you use to sign in.</p></div><ShieldCheck size={24} aria-hidden="true" /></header>
    <div className="security-list">
      <SecurityPanel icon={<MailCheck size={19} />} title="Sign-in email" description="Change the address used to access your account.">
        <form className="security-row" onSubmit={(event) => { event.preventDefault(); void run(async () => { onUpdated(await changeAccountEmail(user.id, email, emailPassword)); setEmailPassword(""); }, "Email updated"); }}>
          <div className="security-row__fields"><label>New email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label><label>Current password<input type="password" value={emailPassword} onChange={(event) => setEmailPassword(event.target.value)} autoComplete="current-password" required /></label></div>
          <button className="secondary-button" disabled={busy}>Update email</button>
        </form>
      </SecurityPanel>
      <SecurityPanel icon={<KeyRound size={19} />} title="Password" description="Use at least 8 characters and keep it unique.">
        <form className="security-row" onSubmit={(event) => { event.preventDefault(); if (newPassword !== confirmation) return setMessage({ text: "The new passwords do not match.", error: true }); void run(async () => { await changeAccountPassword(user.id, currentPassword, newPassword); setCurrentPassword(""); setNewPassword(""); setConfirmation(""); }, "Password updated"); }}>
          <div className="security-row__fields security-row__fields--three"><label>Current password<input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label><label>New password<input type="password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" required /></label><label>Confirm password<input type="password" minLength={8} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" required /></label></div>
          <button className="secondary-button" disabled={busy}>Update password</button>
        </form>
      </SecurityPanel>
      <SecurityPanel icon={<ShieldCheck size={19} />} title="Two-factor authentication" description={user.twoFactorEnabled ? "Enabled · Authenticator codes protect new logins." : "Not enabled · Add an extra layer to new logins."}>
        <form className="security-row" onSubmit={(event) => { event.preventDefault(); if (user.twoFactorEnabled) void run(async () => { onUpdated(await disableTwoFactor(twoFactorPassword, code)); setCode(""); setTwoFactorPassword(""); }, "Two-factor authentication disabled"); else if (setup) void run(async () => { onUpdated(await enableTwoFactor(twoFactorPassword, setup.secret, code)); setSetup(null); setCode(""); setTwoFactorPassword(""); }, "Two-factor authentication enabled"); else void run(async () => setSetup(await beginTwoFactorSetup(twoFactorPassword)), "Add the key to your authenticator, then enter its code"); }}>
          <div className="security-row__fields"><label>Current password<input type="password" value={twoFactorPassword} onChange={(event) => setTwoFactorPassword(event.target.value)} autoComplete="current-password" required /></label>{setup && <label>Setup key<code className="two-factor-secret">{setup.secret}</code></label>}{(setup || user.twoFactorEnabled) && <label>6-digit code<input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required /></label>}</div>
          <button className="secondary-button" disabled={busy}>{user.twoFactorEnabled ? "Disable 2FA" : setup ? "Enable 2FA" : "Set up 2FA"}</button>
          {setup && <small className="security-row__hint">Add this key manually to any TOTP authenticator app, then enter the generated code.</small>}
        </form>
      </SecurityPanel>
    </div>
    {message && <div role={message.error ? "alert" : "status"} className={message.error ? "inline-error" : "profile-saved"}>{message.text}</div>}
    <small className="security-id">User ID · {user.id}</small>
  </section>;
}

function SecurityPanel({ icon, title, description, children }: { icon: React.ReactNode; title: string; description: string; children: React.ReactNode }) {
  return <details className="security-disclosure">
    <summary><span className="security-row__icon" aria-hidden="true">{icon}</span><span><strong>{title}</strong><small>{description}</small></span><ChevronDown size={18} aria-hidden="true" /></summary>
    {children}
  </details>;
}

function LobbyRoom({ user, lobby, decks, onLobby, onDeckChanged, onNotify, onLeave, onStart }: { user: UserProfile; lobby: Lobby; decks: Deck[]; onLobby: (lobby: Lobby) => void; onDeckChanged: () => void; onNotify: (message: string) => void; onLeave: () => void; onStart: (lobby: Lobby) => void | Promise<void> }) {
  const [message, setMessage] = useState(""); const [settingsOpen, setSettingsOpen] = useState(false); const [enteredGame, setEnteredGame] = useState(false);
  const [starting, setStarting] = useState(false);
  const [editingDeckId, setEditingDeckId] = useState<string | null>(null);
  const [artworkName, setArtworkName] = useState<string | null>(null);
  const local = lobby.players.find((player) => player.userId === user.id)!; const host = lobby.hostId === user.id;
  const social = friendSnapshot(user.id);
  const forgeCommander = lobby.engine === "forge" && lobby.format === "Commander";
  const startsAsDuel = forgeCommander && lobby.players.length === 2;
  const canStart = lobby.format === "Commander" && (startsAsDuel || lobby.maxPlayers === 4 && lobby.players.length === 4) &&
    lobby.players.every((player) => player.ready);
  const slots = Array.from({ length: lobby.maxPlayers }, (_, index) => lobby.players[index] ?? null);
  useEffect(() => { if (lobby.status === "in-game" && !enteredGame) { setEnteredGame(true); void onStart(lobby); } }, [enteredGame, lobby, onStart]);
  async function attempt(action: () => Promise<Lobby>) { try { onLobby(await action()); } catch (error) { onNotify(error instanceof Error ? error.message : String(error)); } }
  async function startGame() {
    setStarting(true);
    try {
      await attempt(async () => {
        const started = await onlineLobbyAction(lobby.id, "start", { hostId: user.id });
        setEnteredGame(true);
        void onStart(started);
        return started;
      });
    } finally { setStarting(false); }
  }
  function chat(event: FormEvent) { event.preventDefault(); if (!message.trim()) return; void attempt(() => onlineLobbyAction(lobby.id, "message", { author: user.displayName, text: message })); setMessage(""); }
  const rejectedDeck = local.deckIssue ? decks.find((deck) => deck.id === local.deckId) : undefined;
  const editingDeck = decks.find((deck) => deck.id === editingDeckId);
  function closeEditor() { setEditingDeckId(null); setArtworkName(null); }
  if (editingDeck && lobby.status === "waiting") return <main className="lobby-room-screen" aria-label="Edit deck in lobby">
    {local.deckIssue && <p className="page-content inline-error" role="alert">{local.deckIssue}</p>}
    <DeckEditor key={editingDeck.id} deck={editingDeck} userId={user.id} backLabel="Back to lobby" onBack={closeEditor}
      onArtwork={setArtworkName} artworkName={artworkName} onCloseArtwork={() => setArtworkName(null)}
      onDeleted={() => { onDeckChanged(); closeEditor(); }} onChanged={async (deck) => {
        onDeckChanged();
        try { onLobby(await onlineLobbyAction(lobby.id, "deck", { userId: user.id, deck })); }
        catch (cause) { throw new Error(`Saved locally, but could not update the lobby. ${cause instanceof Error ? cause.message : String(cause)}`); }
        closeEditor();
        onNotify("Deck updated. Set Ready to try again.");
      }} />
  </main>;
  return <main className="lobby-room-screen"><header className="lobby-room-top"><div className="brand-lockup"><img src="/novatable-logo.svg" alt="" /><strong>NovaTable</strong></div><div><span className="kicker">{lobby.engine === "forge" ? lobby.players.some((seat) => seat.bot) ? "Forge · Unranked with development players" : lobby.leagueEligible ? "Forge · League eligible" : "Forge · Four real players required for league" : "Tabletop · Unranked"}</span><h1>{lobby.name}</h1></div><div className="lobby-window-actions"><FullscreenButton /><button className="secondary-button" onClick={onLeave}><LogOut size={15} />Leave Lobby</button></div></header>
      <div className="lobby-room-body"><section className="lobby-stage"><div className="lobby-summary card-panel"><div><span className="privacy-badge"><LockKeyhole size={12} />{lobby.privacy}</span><strong>{lobby.format}</strong><span>Bracket {lobby.bracket ?? 3} · {lobby.players.length} / {lobby.maxPlayers} players</span></div><div className="lobby-code"><span>Lobby code</span><strong>{lobby.code}</strong><button onClick={() => { void navigator.clipboard?.writeText(lobby.code); onNotify("Lobby code copied"); }} aria-label="Copy lobby code"><Copy size={14} /></button></div></div>
      <div className="player-slots">{slots.map((player, index) => player ? <article className={`player-slot card-panel ${player.ready ? "is-ready" : ""}`} key={player.id}><Avatar user={player} /><div><div className="seat-name"><strong>{player.displayName} <OfficialBadge badge={player.badge} /></strong>{player.host && <span><Crown size={11} />Host</span>}{player.bot && <small>DEV</small>}</div><div className="seat-profile">{player.bot ? `@${player.username}` : <ProfileLink user={{ ...player, id: player.userId, presence: "online" }} />} · Level {player.level ?? levelForXp(player.xp)}</div><div className="seat-deck"><Library size={14} /><span>{player.deckName ?? "No deck selected"}</span></div><div className="seat-commander">{player.commander ?? "Choose a Commander deck"}</div></div><span className="ready-state">{player.ready ? <><Check size={13} />Ready</> : "Not ready"}</span>{host && !player.host && <button className="seat-kick" aria-label={`Kick ${player.displayName}`} onClick={() => void attempt(() => onlineLobbyAction(lobby.id, "kick", { hostId: user.id, playerId: player.id }))}><X size={13} /></button>}</article> : <article className="player-slot player-slot--empty card-panel" key={index}><span>{index + 1}</span><div><strong>Open player slot</strong><p>Invite a friend or add a development player.</p></div>{host && <button onClick={() => void attempt(() => onlineLobbyAction(lobby.id, "add-bot"))}><Plus size={14} />Add dev player</button>}</article>)}</div>
      <section className="lobby-controls card-panel">
        <div><label>Your deck<select value={local.deckId ?? ""} onChange={(event) => { const deck = decks.find((candidate) => candidate.id === event.target.value); if (deck) void attempt(() => onlineLobbyAction(lobby.id, "deck", { userId: user.id, deck })); }}><option value="">Choose a deck…</option>{decks.map((deck) => <option key={deck.id} value={deck.id}>{deck.name} — {deck.commander}</option>)}</select></label><button className={local.ready ? "ready-button is-ready" : "ready-button"} onClick={() => void attempt(() => onlineLobbyAction(lobby.id, "ready", { userId: user.id, ready: !local.ready }))}>{local.ready ? <><Check size={15} />Ready</> : "Set Ready"}</button></div>
        {local.deckIssue && <p className="inline-error" role="alert">{local.deckIssue} {rejectedDeck ? "Edit this deck or select a different one." : "Select a corrected deck."}</p>}
        {rejectedDeck && <button className="secondary-button" onClick={() => setEditingDeckId(rejectedDeck.id)}>Edit rejected deck</button>}
        <div><button className="secondary-button" onClick={() => { const friend = social.friends[0]; if (!friend) return onNotify("Accept a friend request first, or use dev players"); inviteFriendToLobby(lobby.id, user.id, friend.id); onNotify(`Invite sent to ${friend.displayName}`); }}><UserPlus size={15} />Invite Friends</button>{host && <button className="secondary-button" onClick={() => setSettingsOpen(!settingsOpen)}><Settings size={15} />Lobby Settings</button>}
          <button className="start-game-button" disabled={starting || !canStart || !host} aria-busy={starting} onClick={() => void startGame()}><Gamepad2 size={17} aria-hidden="true" />{starting ? lobby.engine === "forge" ? "Checking decks…" : "Starting…" : "Start Game"}</button>
        </div>{startsAsDuel && canStart ? <small>Start now for an unranked 1v1, or wait for two more players.</small>
          : !canStart && <small>{forgeCommander ? "Two or four players can start when everyone is Ready." : "Commander start requires four occupied seats and every player Ready."}</small>}
      </section>
      {settingsOpen && host && <section className="lobby-settings card-panel"><label>Lobby name<input value={lobby.name} onChange={(event) => void attempt(() => onlineLobbyAction(lobby.id, "settings", { hostId: user.id, patch: { name: event.target.value } }))} /></label><label>Starting life<input type="number" value={lobby.startingLife} onChange={(event) => void attempt(() => onlineLobbyAction(lobby.id, "settings", { hostId: user.id, patch: { startingLife: Number(event.target.value) } }))} /></label><label>Bracket<select value={lobby.bracket ?? 3} onChange={(event) => void attempt(() => onlineLobbyAction(lobby.id, "settings", { hostId: user.id, patch: { bracket: Number(event.target.value) } }))}><option value={1}>1 · Exhibition</option><option value={2}>2 · Core</option><option value={3}>3 · Upgraded</option><option value={4}>4 · Optimized</option><option value={5}>5 · cEDH</option></select></label><label>Privacy<select value={lobby.privacy} onChange={(event) => void attempt(() => onlineLobbyAction(lobby.id, "settings", { hostId: user.id, patch: { privacy: event.target.value as "public" | "private" } }))}><option value="private">Private</option><option value="public">Public</option></select></label></section>}
      </section><aside className="lobby-chat card-panel"><div><MessageCircle size={16} /><strong>Lobby chat</strong></div><section>{lobby.messages.map((entry) => <article key={entry.id}><strong>{entry.author}</strong><p>{entry.text}</p></article>)}</section><form onSubmit={chat}><input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Message the lobby" /><button aria-label="Send lobby message"><Send size={14} /></button></form></aside></div>
  </main>;
}

function LobbyCard({ lobby, onJoin }: { lobby: Lobby; onJoin: () => void }) { return <article className="lobby-card card-panel"><div className="lobby-card__art"><Gamepad2 size={23} /></div><div><span>{lobby.status === "waiting" ? "Open" : "In game"}</span><h3>{lobby.name}</h3><p>{lobby.description}</p><div>{lobby.tags.map((tag) => <i key={tag}>{tag}</i>)}</div></div><aside><strong>{lobby.format} · Bracket {lobby.bracket ?? 3}</strong><span>{lobby.players.length} / {lobby.maxPlayers} players</span><button onClick={onJoin}>Join Lobby</button></aside></article>; }
function LobbyRow({ lobby, onJoin }: { lobby: Lobby; onJoin: () => void }) { return <button className="lobby-row" onClick={onJoin}><span><Gamepad2 size={15} /></span><div><strong>{lobby.name}</strong><small>{lobby.format} · Bracket {lobby.bracket ?? 3} · {lobby.tags.filter((tag) => !tag.startsWith("Bracket ")).join(" · ")}</small></div><b>{lobby.players.length}/{lobby.maxPlayers}</b><ChevronRight size={14} /></button>; }
function OfficialBadge({ badge }: { badge?: UserProfile["badge"] }) { return badge ? <em className={`official-badge official-badge--${badge.toLowerCase()}`}>[{badge}]</em> : null; }
function ProfilePeek({ user }: { user: UserProfile }) { const level = user.level ?? levelForXp(user.xp); return <aside className="profile-peek"><header><Avatar user={user} /><div><strong>{user.displayName}</strong><span>@{user.username} <OfficialBadge badge={user.badge} /></span></div></header><section className="profile-league"><RankBadge rank={user.leagueRank} /><span>{user.leaguePoints ?? 0} pts</span></section><div className="profile-peek__level"><Zap size={14} />Level {level}<small>{user.xp ?? 0} XP</small></div><div><span>{user.gamesPlayed ?? 0}<small>Games</small></span><span>{user.gamesWon ?? 0}<small>Wins</small></span><span>{user.honor ?? 0}<small>Honor</small></span></div>{user.bio && <p>{user.bio}</p>}</aside>; }
function ProfileLink({ user }: { user: UserProfile }) {
  const [open, setOpen] = useState(false); const [profile, setProfile] = useState<UserProfile | null>(null); const shown = profile ?? user;
  function toggle() { const next = !open; setOpen(next); if (next && !profile) void publicProfile(user.username).then((value) => value && setProfile(value)).catch(() => {}); }
  return <span className="profile-trigger"><button type="button" aria-expanded={open} onClick={toggle} onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>@{shown.username}</button>{open && <ProfilePeek user={shown} />}</span>;
}
function PersonRow({ user, showPresence = true }: { user: UserProfile; showPresence?: boolean }) {
  return <div className="person-row"><Avatar user={user} /><div><strong>{user.displayName} <OfficialBadge badge={user.badge} /></strong><ProfileLink user={user} /></div>{showPresence && <i className={`presence presence--${user.presence}`} />}</div>;
}
function PageHeading({ kicker, title, subtitle }: { kicker: string; title: string; subtitle: string }) { return <div className="page-heading"><span className="kicker">{kicker}</span><h1>{title}</h1><p>{subtitle}</p></div>; }
function SectionTitle({ title, action, onAction }: { title: string; action: string; onAction?: () => void }) {
  return <header className="section-title"><strong>{title}</strong>{onAction
    ? <button type="button" className="astral-section-link" onClick={onAction}>{action}<ChevronRight size={14} aria-hidden="true" /></button> : <span>{action}</span>}</header>;
}
function EmptyMini({ text }: { text: string }) { return <div className="empty-mini">{text}</div>; }

function mergeDeckEntries(entries: DeckCardEntry[]) {
  const merged = new Map<string, DeckCardEntry>();
  for (const entry of entries) {
    const name = entry.name.trim(); if (!name || entry.quantity <= 0) continue;
    const key = name.toLocaleLowerCase(); const current = merged.get(key);
    merged.set(key, { name: current?.name ?? name, quantity: (current?.quantity ?? 0) + Math.floor(entry.quantity) });
  }
  return [...merged.values()];
}

function resizeAvatar(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) return Promise.reject(new Error("Choose an image file."));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("This image format is not supported."));
      image.onload = () => {
        const canvas = document.createElement("canvas"); canvas.width = 256; canvas.height = 256;
        const size = Math.min(image.width, image.height); const x = (image.width - size) / 2; const y = (image.height - size) / 2;
        canvas.getContext("2d")!.drawImage(image, x, y, size, size, 0, 0, 256, 256);
        resolve(canvas.toDataURL("image/jpeg", .86));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
