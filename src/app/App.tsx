import { useEffect, useState } from "react";
import type { GameSetupPlayer } from "../domain/commander/types";
import type { UserProfile } from "../domain/platform/types";
import { AuthScreen } from "../features/auth/AuthScreen";
import { CommanderBoard } from "../features/game/CommanderBoard";
import { ForgeTable } from "../features/game/ForgeTable";
import { CardDatabaseSetup } from "../features/platform/CardDatabaseSetup";
import { PlatformApp } from "../features/platform/PlatformApp";
import { isCardDatabaseInstalled, refreshStockCardCatalog } from "../infrastructure/cardDatabase";
import { currentUser, logoutAccount, refreshCurrentProfile } from "../infrastructure/localPlatform";
import { remoteApiEnabled, REMOTE_SESSION_EXPIRED } from "../infrastructure/remoteApi";

interface ActiveGame {
  players: GameSetupPlayer[];
  startingLife: number;
  lobbyName: string;
  gameId: string;
  seed: number;
  engine?: "forge" | "tabletop";
  leagueEligible?: boolean;
}

function restoreGame(): ActiveGame | null {
  if (!remoteApiEnabled) return null;
  try {
    const user = currentUser();
    const saved = JSON.parse(localStorage.getItem(`novatable.active-game.${user?.id}`) || "null") as ActiveGame | null;
    const seats = saved?.players?.length;
    return saved?.gameId && (seats === 4 || (seats === 2 && saved.engine === "forge")) &&
      saved.players.some((player) => player.id === user?.id && player.local) ? saved : null;
  } catch { return null; }
}

export function App() {
  const [user, setUser] = useState<UserProfile | null>(() => currentUser());
  const [game, setGame] = useState<ActiveGame | null>(restoreGame);
  const [cardSetupOpen, setCardSetupOpen] = useState(() => !isCardDatabaseInstalled());
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    function expireSession() {
      logoutAccount();
      setSessionExpired(true);
      setUser(null);
      setGame(null);
    }
    window.addEventListener(REMOTE_SESSION_EXPIRED, expireSession);
    return () => window.removeEventListener(REMOTE_SESSION_EXPIRED, expireSession);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = user?.theme ?? "dark";
  }, [user?.theme]);

  useEffect(() => {
    if (user) void refreshStockCardCatalog().catch(() => { /* Keep the previous local catalog if the refresh fails. */ });
  }, [user?.id]);

  useEffect(() => {
    if (!remoteApiEnabled || !user) return;
    const key = `novatable.active-game.${user.id}`;
    try { if (game) localStorage.setItem(key, JSON.stringify(game)); else localStorage.removeItem(key); }
    catch { /* A full browser store must not interrupt the current game. */ }
  }, [game, user?.id]);

  useEffect(() => {
    let active = true;
    if (user && !game) void refreshCurrentProfile().then((fresh) => { if (active && fresh) setUser(fresh); }).catch(() => {});
    return () => { active = false; };
  }, [user?.id, game?.gameId]);

  const content = !user
    ? <AuthScreen sessionExpired={sessionExpired} onAuthenticated={(profile) => {
        setSessionExpired(false);
        setUser(profile);
        setGame(restoreGame());
      }} />
    : game
      ? game.engine === "forge"
        ? <ForgeTable gameId={game.gameId} players={game.players} lobbyName={game.lobbyName} mode="commander" leagueEligible={game.leagueEligible} onBack={() => setGame(null)} />
        : <CommanderBoard {...game} onLeave={(updatedUser) => { if (updatedUser) setUser(updatedUser); setGame(null); }} />
      : <PlatformApp user={user} onLogout={() => { logoutAccount(); setUser(null); }}
          onUserUpdated={setUser}
          onStartGame={(players, startingLife, lobbyName, gameId, seed, engine, leagueEligible) => setGame({ players, startingLife, lobbyName, gameId, seed, engine, leagueEligible })} />;

  return <>{content}{cardSetupOpen && !sessionExpired && <CardDatabaseSetup onComplete={() => setCardSetupOpen(false)} onDismiss={() => setCardSetupOpen(false)} />}</>;
}
