import { randomBytes } from "node:crypto";
import { forgeCheckpoint, forgeReplayRevision, replayForge, startForge } from "./worker.mjs";

const prompts = new Set(["priority", "startChoice", "openingHand", "bottom", "target", "attackers", "blockers", "effect", "castX"]);

function setupFor(lobby) {
  const format = lobby.format === "Commander" ? "commander" : lobby.format === "Vintage Cube" ? "cube" : null;
  if (!format) throw new Error("Forge preview is only available for Commander and Vintage Cube.");
  const seats = lobby.players.map((player) => {
    const commander = format === "commander" ? player.commander : undefined;
    let removed = false;
    const deck = (player.cards || []).flatMap(({ name, quantity }) => {
      if (commander && !removed && name.toLowerCase() === commander.toLowerCase()) { removed = true; quantity--; }
      return quantity > 0 ? [{ name, count: quantity }] : [];
    });
    if (commander && player.bot && !deck.length) {
      const basics = commander.startsWith("Isshin") ? ["Plains", "Swamp", "Mountain"]
        : commander.startsWith("Lathril") ? ["Swamp", "Forest"] : ["Island", "Swamp", "Forest"];
      deck.push(...basics.map((name, i) => ({ name, count: Math.floor(99 / basics.length) + Number(i < 99 % basics.length) })));
    }
    if (format === "commander" && lobby.engine === "forge" && (!commander ||
        deck.some(({ count }) => !Number.isSafeInteger(count)) || deck.reduce((total, { count }) => total + count, 0) !== 99)) {
      throw new Error("Every Forge Commander deck needs a commander and 99 main-deck cards.");
    }
    return { id: player.userId, deck, commander, controlled: !player.bot };
  });
  return { format, seats, league: lobby.leagueEligible === true, handReveals: true };
}

export function createForgeSessions({ launch = startForge, loadResult = () => null, saveResult = () => {}, journals, maxActive = 1 } = {}) {
  const capacity = Number.isSafeInteger(maxActive) ? Math.min(8, Math.max(1, maxActive)) : 1;
  const sessions = new Map();
  const active = (entry) => entry?.status === "starting" || entry?.status === "playing";
  const full = () => [...sessions.values()].filter(active).length >= capacity;
  const canResume = (gameId) => {
    const entry = sessions.get(gameId);
    return (!entry || entry.status === "error" && !entry.replayFailed) && !loadResult(gameId) && Boolean(journals?.has(gameId));
  };
  function persist(gameId, entry) {
    if (!entry.journal) return;
    if (entry.startedAt !== undefined) entry.journal.elapsed = Math.max(entry.journal.elapsed ?? 0, Date.now() - entry.startedAt);
    journals.save(gameId, entry.journal);
  }
  function failReplay(entry) {
    entry.worker?.close();
    entry.state = null;
    entry.status = "error";
    entry.replayFailed = true;
    entry.message = "Forge could not verify the saved match. No result was recorded.";
    entry.ready.resolve({ message: entry.message });
  }
  return {
    isActive(gameId) { return active(sessions.get(gameId)); },
    canResume,
    resume(lobby) {
      if (!canResume(lobby.id)) return;
      if (full()) return { status: "starting" };
      sessions.delete(lobby.id);
      this.start(lobby, true);
    },
    read(gameId, seatId) {
      const entry = sessions.get(gameId);
      if (!entry) {
        const result = loadResult(gameId);
        return result ? { status: "finished", ...result } : { status: "available" };
      }
      if (!entry.state) return { status: entry.status, ...entry.result, message: entry.message };
      const { hands, choices, labels, instruction, selection, amountMax, handReveals, replayDigest, ...visible } = entry.state;
      const actionable = visible.seat === seatId && !entry.pending;
      return { ...visible, status: "playing", hand: hands[seatId] ?? [], handReveal: Object.hasOwn(handReveals ?? {}, seatId) ? handReveals[seatId] : undefined,
        choices: actionable ? choices.filter((choice) => choice !== "suggest") : [],
        labels: actionable ? labels : {}, instruction: actionable ? instruction : "", selection: actionable ? selection : [],
        amountMax: actionable ? amountMax : undefined, pending: entry.pending };
    },
    start(lobby, resume = false) {
      if (sessions.has(lobby.id)) return sessions.get(lobby.id).ready.promise;
      if (loadResult(lobby.id)) return Promise.resolve({ message: "This match has already finished." });
      if (full()) {
        throw new Error("All Forge tables are in use. Try again after another match ends.");
      }
      if (sessions.size >= 32) {
        const expired = [...sessions].find(([, entry]) => !active(entry));
        if (expired) sessions.delete(expired[0]);
      }
      const entry = { status: "starting", pending: false, ready: Promise.withResolvers() };
      sessions.set(lobby.id, entry);
      try {
        const setup = setupFor(lobby);
        if (resume) {
          entry.journal = journals.load(lobby.id);
          if (entry.journal.revision !== forgeReplayRevision) throw new Error("The Forge adapter changed since this match started.");
        } else if (journals && lobby.engine === "forge") {
          entry.journal = { revision: forgeReplayRevision, seed: randomBytes(32).toString("hex"), rows: [] };
        }
        if (entry.journal) setup.replaySeed = entry.journal.seed;
        let restoring = resume;
        const receive = (event) => {
          if (sessions.get(lobby.id) !== entry || entry.status === "finished" || entry.status === "error") return;
          entry.pending = false;
          if (event.type === "reject") {
            const row = entry.journal?.rows.at(-1);
            if (row) {
              delete row.action;
              try { persist(lobby.id, entry); } catch { failReplay(entry); }
            }
            return;
          }
          if (restoring) {
            // A verified replay is not playing time; restore the already earned duration.
            if (Number.isSafeInteger(entry.journal.elapsed) && entry.journal.elapsed >= 0) entry.startedAt = Date.now() - entry.journal.elapsed;
            restoring = false;
            if (event.type === "error") { failReplay(entry); return; }
          }
          if (prompts.has(event.type)) {
            if (event.type === "priority") entry.startedAt ??= Date.now();
            if (entry.journal) {
              try {
                if (entry.journal.rows.at(-1)?.prompt !== event.prompt) {
                  entry.journal.rows.push({ prompt: event.prompt, fingerprint: forgeCheckpoint(event) });
                }
                persist(lobby.id, entry);
              } catch { failReplay(entry); return; }
            }
            entry.status = "playing"; entry.state = event; entry.ready.resolve(null); return;
          }
          entry.state = null;
          entry.status = event.type === "finished" && (event.winner === "" || setup.seats.some((seat) => seat.id === event.winner)) ? "finished" : "error";
          if (entry.status === "finished") {
            const result = { winner: event.winner, finishedAt: Date.now() };
            entry.result = result;
            try {
              entry.result = saveResult(lobby.id, result, { startedAt: entry.startedAt, plays: event.plays }) ?? result;
              if (entry.journal && loadResult(lobby.id)) journals.discard(lobby.id);
            }
            catch (error) { console.error("Could not save Forge result:", error); entry.message = "The result could not be saved for later."; }
          }
          else {
            console.error("Forge preview failed:", event.deckSeat ? "A deck did not pass validation." : event.message);
            entry.message = "Forge could not continue this game. Check the engine logs for deck validation or runtime errors.";
          }
          entry.ready.resolve({ message: event.message || "Forge ended before opening the game.", deckSeat: event.deckSeat });
        };
        const options = { idleMs: 10 * 60_000 };
        entry.worker = resume ? replayForge(setup, entry.journal.rows, receive, options) : launch(setup, receive, options);
      } catch (error) {
        if (resume) failReplay(entry);
        else { sessions.delete(lobby.id); throw error; }
      }
      return entry.ready.promise;
    },
    decide(gameId, seatId, { prompt, action } = {}) {
      const entry = sessions.get(gameId);
      if (!entry?.state || entry.pending || entry.state.prompt !== prompt) throw new Error("This decision is no longer open.");
      if (entry.state.seat !== seatId) throw new Error("Wait for your decision.");
      const { amountMax, choices } = entry.state;
      const validAmount = Number.isSafeInteger(amountMax) && typeof action === "string" &&
        /^amount:[1-9][0-9]{0,9}$/.test(action) && Number(action.slice(7)) <= amountMax;
      if (action === "suggest" || (!choices.includes(action) && !validAmount)) throw new Error("That action is not available.");
      const row = entry.journal?.rows.at(-1);
      if (row) {
        row.action = action;
        try { persist(gameId, entry); } catch {
          delete row.action;
          throw new Error("The move could not be saved. Try it again.");
        }
      }
      if (!entry.worker.decide(prompt, action)) {
        if (row) {
          delete row.action;
          try { persist(gameId, entry); } catch { failReplay(entry); }
        }
        throw new Error("Forge is no longer accepting decisions.");
      }
      entry.pending = true;
    },
    abort(gameId) {
      const entry = sessions.get(gameId);
      sessions.delete(gameId);
      entry?.ready.resolve({ message: "The game was cancelled before opening." });
      entry?.worker?.close();
      journals?.discard(gameId);
    }
  };
}
