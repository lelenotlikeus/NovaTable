import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { basicLands, type CubeView as CubeSession, type CubeMatch } from "../../../shared/cube.mjs";
import vintageCube from "../../../shared/vintage-cube.json";
import { TABLE_CLOSED_MESSAGE, TableClosedError } from "../../../shared/table-idle.mjs";
import type { GameSetupPlayer, ManaColor } from "../../domain/commander/types";
import type { UserProfile } from "../../domain/platform/types";
import { actCube, enterCubeMatch, listCubes, newCube, readCube } from "../../infrastructure/cube";
import { getCardByName } from "../../infrastructure/cardDatabase";
import { parseDeckList } from "../../infrastructure/localPlatform";
import { remoteApiEnabled } from "../../infrastructure/remoteApi";
import { useCardArtworkMenu, useCardRecord } from "../cards/CardArtwork";
import { CommanderBoard } from "../game/CommanderBoard";
import { ForgeTable } from "../game/ForgeTable";
import "./cube.css";

export function CubeView({ user, onStandings }: { user: UserProfile; onStandings?: () => void }) {
  const { openArtworkMenu, artworkOverlay } = useCardArtworkMenu();
  const savedKey = `novatable.cube.active.${user.id}`;
  const [cube, setCube] = useState<CubeSession | null>(null);
  const [recent, setRecent] = useState<Array<{ id: string; name: string; phase: string }>>([]);
  const [name, setName] = useState("Vintage Cube Night"); const [size, setSize] = useState(8); const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [hover, setHover] = useState<string | null>(null);
  const [match, setMatch] = useState<{ players: GameSetupPlayer[]; gameId: string; seed: number; engine?: "forge" | "tabletop" } | null>(null);
  const lastEdit = useRef<{ id: string; at: number } | null>(null);
  function closeExpired(id: string | null) {
    if (id && localStorage.getItem(savedKey) !== id) return;
    if (id) localStorage.removeItem(savedKey);
    setCube(null); setMatch(null);
    setRecent((current) => current.filter((entry) => entry.id !== id));
    setError(TABLE_CLOSED_MESSAGE);
  }
  async function attempt(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); }
    catch (e) {
      if (e instanceof TableClosedError && cube) closeExpired(cube.id);
      else setError(e instanceof Error ? e.message : "Cube operation failed.");
    } finally { setBusy(false); }
  }
  function open(value: CubeSession) { setCube(value); localStorage.setItem(savedKey, value.id); }
  useEffect(() => {
    let active = true;
    void listCubes(user).then((v) => { if (active) setRecent(v); }).catch((e) => { if (active) setError(String(e)); });
    const id = localStorage.getItem(savedKey);
    if (id) void readCube(id, user).then((v) => { if (active) setCube(v); }).catch((e) => {
      if (!active) return;
      if (e instanceof TableClosedError) closeExpired(id); else setError(String(e));
    });
    return () => { active = false; };
  }, [user.id]);
  useEffect(() => {
    if (!cube) {
      let active = true;
      const timer = window.setInterval(() => void listCubes(user).then((next) => { if (active) setRecent(next); }).catch(() => {}), 4000);
      return () => { active = false; window.clearInterval(timer); };
    }
    let active = true, polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return; polling = true;
      try { const next = await readCube(cube.id, user); if (active) setCube((current) => current?.id === next.id && next.revision >= current.revision ? next : current); }
      catch (e) {
        if (!active) return;
        if (e instanceof TableClosedError) closeExpired(cube.id); else setError(e instanceof Error ? e.message : "Reconnecting to draft…");
      }
      finally { polling = false; }
    }, 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [cube?.id, user.id]);
  async function act(input: Record<string, unknown>) { if (cube) open(await actCube(cube.id, user, input)); }
  function deckEdited() {
    if (!cube || (lastEdit.current?.id === cube.id && Date.now() - lastEdit.current.at < 30_000)) return;
    const id = cube.id;
    lastEdit.current = { id, at: Date.now() };
    void actCube(id, user, { type: "edit-deck" }).catch((error) => {
      if (error instanceof TableClosedError) closeExpired(id);
      else lastEdit.current = null;
    });
  }
  async function play(m: CubeMatch) {
    if (!cube) return;
    if (cube.engine !== "forge" && !m.decks) throw new Error("Your match decks are unavailable.");
    const { gameId, engine } = await enterCubeMatch(cube.id, m.id);
    const players = await Promise.all(m.players.filter((id): id is string => Boolean(id)).map(async (id) => {
      const seat = cube.players.find((p) => p.id === id)!;
      const player = { id, name: seat.name, avatar: seat.avatar, commander: "", local: id === user.id };
      if (engine === "forge") return { ...player, cards: [] };
      const names = m.decks?.[id] ?? []; const records = await Promise.all(names.map(getCardByName));
      const colors = new Set(records.flatMap((r) => r?.colorIdentity ?? []));
      return { ...player,
        manaColors: [...colors].filter((c) => "WUBRG".includes(c)) as ManaColor[],
        cards: names.map((name, i) => ({ name, quantity: 1, manaCost: records[i]?.manaCost ?? "" })) };
    }));
    if (localStorage.getItem(savedKey) === cube.id) setMatch({ players, gameId, seed: m.seed, engine });
  }
  if (match) {
    const lobbyName = `${cube?.name} · Cube duel`;
    return createPortal(match.engine === "forge"
      ? <ForgeTable key={match.gameId} gameId={match.gameId} players={match.players} lobbyName={lobbyName} mode="cube" onBack={() => setMatch(null)} />
      : <CommanderBoard key={match.gameId} {...match} cubeId={cube?.id} startingLife={20} lobbyName={lobbyName} onLeave={() => setMatch(null)} />, document.body);
  }
  const drafting = cube?.phase === "drafting";
  const building = cube?.phase === "building";
  const seats = cube && <div className="cube-seats">{cube.players.map((p) => <span key={p.id}><b>{p.avatar}</b>{p.name}<small>{p.bot ? "DEV · automatic picks" : p.id === user.id ? "You" : "Player"} · {p.poolCount} drafted{p.ready ? " · deck ready" : ""}</small></span>)}</div>;

  return <section className={`cube-page${drafting || building ? " cube-workspace" : ""}`}>
    {!drafting && !building && <><header className="cube-heading"><div><span className="kicker">Draft → build → duel</span><h1>Vintage Cube</h1><p>Three packs. Forty-card decks. One champion.</p></div><a href={vintageCube.source} target="_blank" rel="noreferrer">MTGO · {vintageCube.cards.length} cards<br /><small>Effective {vintageCube.effectiveDate}</small></a></header>
    <p className="cube-disclaimer">{cube
      ? cube.engine === "forge" ? "Forge tournament · Only completed drafts with all real players count for Cube standings." : "Assisted tabletop · Players confirm match results. Unranked."
      : "New drafts use Forge on enabled servers. Otherwise, duels use the assisted tabletop."}</p></>}
    {error && <p className="cube-error" role="alert">{error}</p>}
    {!drafting && !building && onStandings && <button type="button" className="secondary-button" onClick={onStandings}>View Cube standings</button>}
    {!cube ? <div className="cube-entry">
      <form className="card-panel" onSubmit={(e) => { e.preventDefault(); void attempt(async () => open(await newCube(user, name, size))); }}><h2>Create a draft</h2><label>Lobby name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></label><label>Players<select value={size} onChange={(e) => setSize(Number(e.target.value))}>{[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n}>{n}</option>)}</select></label><button disabled={busy}>Create Vintage Cube lobby</button></form>
      <form className="card-panel" onSubmit={(e) => { e.preventDefault(); void attempt(async () => open(await actCube(code.trim().toUpperCase(), user, { type: "join" }))); }}><h2>Join by code</h2><label>Lobby code<input value={code} onChange={(e) => setCode(e.target.value)} required /></label><button disabled={busy}>Join draft</button><p>{remoteApiEnabled ? "Share the code with friends signed in to NovaTable." : "Local development: use dev players, or accounts in this browser. For friends, run the online backend."}</p></form>
      {recent.length > 0 && <section className="card-panel"><h2>Your drafts</h2>{recent.map((c) => <button className="cube-recent" disabled={busy} key={c.id} onClick={() => void attempt(async () => open(await readCube(c.id, user)))}>{c.name} <small>{c.phase} · {c.id}</small></button>)}</section>}
    </div> : <>
      <div className="cube-session-bar"><strong>{cube.name}</strong><span>Code <b>{cube.id}</b></span><span>{cube.players.length}/{cube.size} players</span><button disabled={busy} onClick={() => { localStorage.removeItem(savedKey); setCube(null); void listCubes(user).then(setRecent).catch((e) => setError(String(e))); }}>Draft menu</button></div>
      {drafting || building ? <details className="cube-roster"><summary>Draft seats</summary>{seats}</details> : seats}
      {cube.phase === "waiting" && <section className="cube-waiting card-panel"><h2>Gather your table</h2><p>Invite friends with code <strong>{cube.id}</strong>. Everyone receives three 15-card packs. Passing direction: left, right, left. Picks wait for every real player; no timer in this beta.</p>{cube.hostId === user.id && <div><button disabled={busy || cube.players.length === cube.size} onClick={() => void attempt(() => act({ type: "add-dev" }))}>Add dev player</button><button disabled={busy || cube.players.length !== cube.size} onClick={() => void attempt(() => act({ type: "start" }))}>Start draft</button></div>}</section>}
      {cube.phase === "drafting" && <section aria-label="Draft pack">
        <header className="cube-stage"><div><span className="kicker">Vintage Cube · Draft</span>
          <h2>Pack {cube.round + 1} / 3 <small>Pick {cube.pick + 1} / 15</small></h2></div>
          <span>{cube.locked ? "Pick locked" : `${cube.pack.length} in pack · Pass ${cube.round % 2 ? "right" : "left"}`}</span>
        </header>
        <div className="cube-draft-layout">
          {cube.locked ? <div className="card-panel cube-waiting" role="status">Pick locked. Waiting for {cube.waitingFor.join(", ") || "the table"}.</div>
            : <div className="cube-card-grid">{cube.pack.map((card) => <CubeCard key={card} name={card} disabled={busy} onHover={setHover} onArtwork={openArtworkMenu} onClick={() => void attempt(() => act({ type: "pick", card, round: cube.round, pick: cube.pick }))} label={`Draft ${card}`} />)}</div>}
          <CubePreview name={hover} />
          <details className="cube-pool" open><summary>Your pool · {cube.me.pool.length} cards</summary>
            <div>{cube.me.pool.map((card) => <button key={card} onClick={() => setHover(card)} onMouseEnter={() => setHover(card)} onFocus={() => setHover(card)} onContextMenu={(event) => openArtworkMenu(card, event)} onKeyDown={(event) => openArtworkMenu(card, event)}>{card}</button>)}</div>
          </details>
        </div>
      </section>}
      {cube.phase === "building" && <CubeDeckBuilder key={cube.id} pool={cube.me.pool} initialDeck={cube.me.deck} storageKey={`${savedKey}.deck.${cube.id}`} submitted={cube.me.ready} busy={busy} onEdit={deckEdited} onArtwork={openArtworkMenu} onSubmit={(cards) => void attempt(() => act({ type: "deck", cards }))} />}
      {(cube.phase === "playing" || cube.phase === "finished") && <section className="cube-bracket">
        <h2>{cube.championId ? `Champion · ${cube.players.find((p) => p.id === cube.championId)?.name}` : "Tournament bracket"}</h2>
        <p>{cube.engine === "forge" ? "Single elimination · 20 life · Forge records the winner. Draws are replayed." : "One game per match · 20 life · both players confirm the winner."}</p>
        <div className="cube-rounds">{[...new Set(cube.matches.map((m) => m.round))].map((round) => <section key={round}>
          <h3>Round {round}</h3>
          {cube.matches.filter((m) => m.round === round).map((m) => <article key={m.id} className="card-panel">
            {m.players.map((id, i) => <strong key={id ?? i} className={id && m.winnerId === id ? "cube-winner" : ""}>
              {id ? cube.players.find((p) => p.id === id)?.name : "BYE"}{id && m.winnerId === id ? " · winner" : ""}
            </strong>)}
            {!m.winnerId && m.players.includes(user.id) && <>
              {m.gameNumber && m.gameNumber > 1 && <small>Game {m.gameNumber}</small>}
              <button disabled={busy} onClick={() => void attempt(() => play(m))}>{cube.engine === "forge" ? "Enter Forge duel" : "Enter / resume duel"}</button>
              {cube.engine !== "forge" && <><small>Report winner — both players must agree</small>
                {m.players.map((id) => <button disabled={busy} key={id} onClick={() => void attempt(() => act({ type: "result", matchId: m.id, winnerId: id }))}>
                  Winner: {cube.players.find((p) => p.id === id)?.name}{m.votes[user.id] === id ? " · your vote" : ""}
                </button>)}
                {Object.keys(m.votes).length > 0 && <small role="status">{Object.keys(m.votes).length} confirmation(s); waiting for agreement.</small>}
              </>}
            </>}
            {!m.winnerId && cube.hostId === user.id && m.players.every((id) => cube.players.find((p) => p.id === id)?.bot) && <>
              <small>Development-only match</small>
              {m.players.map((id) => <button disabled={busy} key={id} onClick={() => void attempt(() => act({ type: "result-dev", matchId: m.id, winnerId: id }))}>
                Advance DEV: {cube.players.find((p) => p.id === id)?.name}
              </button>)}
            </>}
          </article>)}
        </section>)}</div>
      </section>}
    </>}
    {artworkOverlay}
  </section>;
}

type ArtworkHandler = ReturnType<typeof useCardArtworkMenu>["openArtworkMenu"];

function CubeCard({ name, onClick, onHover, onArtwork, disabled, label }: { name: string; onClick: () => void; onHover: (name: string) => void; onArtwork: ArtworkHandler; disabled?: boolean; label?: string }) {
  const record = useCardRecord(name);
  return <button className="cube-card" disabled={disabled} aria-label={label ?? name} onClick={onClick} onMouseEnter={() => onHover(name)} onFocus={() => onHover(name)}
    onContextMenu={(event) => onArtwork(name, event)} onKeyDown={(event) => onArtwork(name, event)}>
    {record?.imageUrl && <img key={record.imageUrl} loading="lazy" src={record.imageUrl} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />}
    <span className="cube-card-name">{name}</span>
  </button>;
}
function CubePreview({ name }: { name: string | null }) {
  const record = useCardRecord(name ?? "");
  return <aside className="cube-preview" aria-label="Card preview">{name ? <>{record?.imageUrl && <img src={record.imageUrl} alt={`${name} preview`} />}<h3>{name}</h3>{record?.typeLine && <small>{record.typeLine}</small>}<p>{record?.oracleText ?? "Card text unavailable."}</p></> : <p>Hover or focus a card to inspect it.</p>}</aside>;
}
function CubeDeckBuilder({ pool, initialDeck, storageKey, submitted, busy, onEdit, onArtwork, onSubmit }: { pool: string[]; initialDeck: string[]; storageKey: string; submitted: boolean; busy: boolean; onEdit: () => void; onArtwork: ArtworkHandler; onSubmit: (cards: string[]) => void }) {
  const [saved] = useState<string[]>(() => { try { const value = JSON.parse(localStorage.getItem(storageKey) || "null"); if (Array.isArray(value) && value.length <= 100 && value.every((name) => typeof name === "string" && (pool.includes(name) || basicLands.includes(name)))) return value; } catch { /* Use the last submitted deck if a local draft cannot be read. */ } return initialDeck; });
  const [main, setMain] = useState<string[]>(() => saved.filter((name) => !basicLands.includes(name))); const [basics, setBasics] = useState<Record<string, number>>(() => Object.fromEntries(basicLands.map((name) => [name, saved.filter((card) => card === name).length]))); const [hover, setHover] = useState<string | null>(null); const [text, setText] = useState(""); const [error, setError] = useState("");
  const cards = [...main, ...basicLands.flatMap((name) => Array.from({ length: basics[name] || 0 }, () => name))];
  useEffect(() => { try { localStorage.setItem(storageKey, JSON.stringify(cards)); } catch { setError("Local deck draft could not be saved. Submit before leaving this screen."); } }, [main, basics, storageKey]);
  function importText() {
    try {
      const parsed = parseDeckList(text); const next = parsed.flatMap((entry) => Array.from({ length: entry.quantity }, () => entry.name));
      if (next.length > 100) throw new Error("Maximum 100 cards.");
      const available = [...pool]; const lands: Record<string, number> = {};
      for (const name of next) { if (basicLands.includes(name)) { lands[name] = (lands[name] || 0) + 1; continue; } const index = available.indexOf(name); if (index < 0) throw new Error(`Not in your pool: ${name}`); available.splice(index, 1); }
      setMain(next.filter((name) => !basicLands.includes(name))); setBasics(lands); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Invalid deck list."); }
  }
  return <section className="cube-builder" onChangeCapture={onEdit}>
    <header className="cube-stage"><div><span className="kicker">Vintage Cube · Deck building</span>
      <h2>Build your deck <small>{cards.length} / 40 minimum</small></h2></div>
      <button className="cube-submit" disabled={busy || cards.length < 40 || cards.length > 100} onClick={() => onSubmit(cards)}>Submit {cards.length}-card deck</button>
    </header>
    {submitted && <p role="status">Deck submitted — waiting for the other drafters. You may resubmit while deck building is open.</p>}
    <fieldset className="cube-basics"><legend>Basic lands <small>· unlimited</small></legend>
      {basicLands.map((name) => <label key={name}>{name}<input type="number" min={0} max={60} value={basics[name] || 0} onChange={(e) => setBasics({ ...basics, [name]: Math.max(0, Math.min(60, Math.trunc(Number(e.target.value) || 0))) })} /></label>)}
    </fieldset>
    <div className="cube-build-layout">
      <section><h3>Drafted pool · click to add / remove</h3><div className="cube-card-grid">{pool.map((name) => <div key={name} className={main.includes(name) ? "cube-in-deck" : ""}><CubeCard name={name} disabled={busy} onHover={setHover} onArtwork={onArtwork} onClick={() => { onEdit(); setMain((old) => old.includes(name) ? old.filter((card) => card !== name) : [...old, name]); }} label={`${main.includes(name) ? "Remove" : "Add"} ${name}`} /></div>)}</div></section>
      <section className="cube-main-deck"><h3>Main deck · {cards.length}</h3>
        {main.map((name) => <button key={name} onClick={() => { onEdit(); setMain((old) => old.filter((card) => card !== name)); }} onMouseEnter={() => setHover(name)} onFocus={() => setHover(name)}>{name} <span>−</span></button>)}
        <details><summary>Import main deck as text</summary><textarea aria-label="Cube deck text" placeholder={'1 Black Lotus\n1 Sol Ring\n8 Island'} value={text} onChange={(e) => setText(e.target.value)} /><button onClick={importText}>Replace main deck from text</button></details>{error && <p className="cube-error" role="alert">{error}</p>}
      </section><CubePreview name={hover} />
    </div>
  </section>;
}
