// SPDX-License-Identifier: GPL-3.0-only
import com.google.gson.Gson;
import com.google.common.collect.ListMultimap;
import com.google.common.eventbus.Subscribe;
import forge.GuiDesktop;
import forge.ai.AiController;
import forge.ai.AiCostDecision;
import forge.ai.ComputerUtil;
import forge.ai.ComputerUtilMana;
import forge.ai.LobbyPlayerAi;
import forge.ai.PlayerControllerAi;
import forge.card.ColorSet;
import forge.card.MagicColor;
import forge.card.mana.ManaAtom;
import forge.card.mana.ManaCostShard;
import forge.deck.Deck;
import forge.deck.DeckFormat;
import forge.deck.DeckSection;
import forge.game.Game;
import forge.game.GameActionUtil;
import forge.game.GameEntity;
import forge.game.GameObject;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.ability.effects.CharmEffect;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.card.CardCollectionView;
import forge.game.card.CardLists;
import forge.game.card.CardPredicates;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.cost.Cost;
import forge.game.cost.CostAdjustment;
import forge.game.cost.CostDiscard;
import forge.game.cost.CostExile;
import forge.game.cost.CostPart;
import forge.game.cost.CostPartMana;
import forge.game.cost.CostPayLife;
import forge.game.cost.CostPayment;
import forge.game.cost.CostPutCounter;
import forge.game.cost.CostRemoveCounter;
import forge.game.cost.CostReturn;
import forge.game.cost.CostSacrifice;
import forge.game.cost.CostTap;
import forge.game.cost.ICostVisitor;
import forge.game.cost.PaymentDecision;
import forge.game.event.GameEventAttackersDeclared;
import forge.game.event.GameEventBlockersDeclared;
import forge.game.event.GameEventLandPlayed;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.keyword.Emerge;
import forge.game.keyword.Keyword;
import forge.game.mana.Mana;
import forge.game.player.DelayedReveal;
import forge.game.player.Player;
import forge.game.player.PlayerActionConfirmMode;
import forge.game.player.RegisteredPlayer;
import forge.game.replacement.ReplacementEffect;
import forge.game.spellability.AbilitySub;
import forge.game.spellability.OptionalCost;
import forge.game.spellability.OptionalCostValue;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.model.FModel;
import forge.player.GamePlayerUtil;
import forge.util.ITriggerEvent;
import forge.util.collect.FCollectionView;
import forge.util.MyRandom;
import org.apache.commons.lang3.tuple.ImmutablePair;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

public final class NovaForge {
    private record Entry(String name, int count) {}
    private record Seat(String id, List<Entry> deck, String commander, boolean controlled) {}
    private record Setup(String format, List<Seat> seats, boolean league, boolean handReveals, String replaySeed) {}
    private static final class DeckError extends IllegalArgumentException {
        final String seat;
        DeckError(String seat, String message) { super(message); this.seat = seat; }
    }
    private record Decision(int prompt, String action) {}
    private record ModePlan(List<AbilitySub> modes, CardCollection discards) {}
    private record VisibleCard(int id, String name, boolean tapped, Integer power, Integer toughness,
                               Map<String, Integer> counters, List<String> chosenColors, List<String> protection,
                               Integer attachedTo, Boolean prepared, Boolean land) {}
    private record CommanderInfo(int id, String name, int tax) {}
    private record CommanderHit(int commanderId, String owner, String name, int damage) {}
    private record DungeonProgress(String name, String room) {}
    private record PublicSeat(String id, int forgeId, int life, int handCount, int libraryCount, Map<String, Integer> mana,
                              Map<String, Integer> counters,
                              List<VisibleCard> battlefield, List<VisibleCard> graveyard,
                              List<VisibleCard> exile, List<VisibleCard> command,
                              List<CommanderInfo> commanders, List<CommanderHit> commanderDamage,
                              Boolean monarch, Boolean initiative, DungeonProgress dungeon) {}
    private record StackItem(int id, String source, String description) {}
    private record PublicAttack(int attacker, String defenderKind, int defender, boolean blocked, List<Integer> blockers) {}
    private record HandReveal(int id, String owner, List<String> cards) {}
    private record VoteReveal(int id, String source, List<String> ballots) {}
    private record Priority(String type, int prompt, String seat, String activeSeat, String phase, int turn,
                            List<PublicSeat> players, Map<String, List<VisibleCard>> hands, List<StackItem> stack,
                            List<PublicAttack> combat,
                            List<String> choices, Map<String, String> labels, String instruction, List<String> selection,
                            Integer amountMax, Map<String, HandReveal> handReveals, VoteReveal voteReveal, String replayDigest) {
        boolean accepts(String action) {
            return choices.contains(action) || (amountMax != null && action.matches("amount:[1-9][0-9]{0,9}")
                && Long.parseLong(action.substring(7)) <= amountMax);
        }
    }

    public static final class PlayedCards {
        private final Game game;
        private final Map<String, Integer> totals = new LinkedHashMap<>();
        PlayedCards(Game game) { this.game = game; }
        @Subscribe public void landPlayed(GameEventLandPlayed event) {
            totals.merge(event.player().getName(), 1, Integer::sum);
        }
        @Subscribe public void spellCast(GameEventSpellAbilityCast event) {
            SpellAbility spell = game.getStack().peekAbility();
            if (spell != null && spell.getId() == event.sa().getId() && spell.isSpell() && !spell.isCopied()) {
                totals.merge(spell.getActivatingPlayer().getName(), 1, Integer::sum);
            }
        }
    }

    public static final class CombatVisibility {
        private final Game game;
        private Combat announced;
        private final Set<Integer> defendingPlayers = new HashSet<>();

        CombatVisibility(Game game) { this.game = game; }

        @Subscribe public void attackersDeclared(GameEventAttackersDeclared event) {
            announced = game.getCombat();
            defendingPlayers.clear();
        }

        @Subscribe public void blockersDeclared(GameEventBlockersDeclared event) {
            if (announced == game.getCombat()) defendingPlayers.add(event.defendingPlayer().getId());
        }

        List<PublicAttack> snapshot() {
            Combat combat = game.getCombat();
            // The same Forge Combat is edited during declaration; share only after the engine's declaration events.
            if (combat == null || combat != announced) return List.of();
            var result = new ArrayList<PublicAttack>();
            combat.getAttackersAndDefenders().forEach((attacker, defender) -> {
                if (defender == null) return;
                Player player = combat.getDefenderPlayerByAttacker(attacker);
                boolean confirmed = player != null && defendingPlayers.contains(player.getId());
                result.add(new PublicAttack(attacker.getId(), defender instanceof Player ? "player" : "card", defender.getId(),
                    confirmed && combat.isBlocked(attacker),
                    confirmed ? combat.getBlockers(attacker).stream().map(Card::getId).toList() : List.of()));
            });
            result.sort(Comparator.comparingInt(PublicAttack::attacker));
            return result;
        }
    }

    private static final Gson JSON = new Gson();
    private static final BufferedReader INPUT = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    private static final PrintStream OUTPUT = new PrintStream(System.out, true, StandardCharsets.UTF_8);
    private static CombatVisibility combatVisibility;
    private static Map<String, HandReveal> handReveals;
    private static VoteReveal voteReveal;
    private static boolean seededReplay;
    private static int revealId;
    private static int promptId = 0;

    private static void emit(Object value) { OUTPUT.println(JSON.toJson(value)); OUTPUT.flush(); }

    private static Map<String, Integer> counterTotals(GameEntity entity) {
        if (entity.getCounters().isEmpty()) return null;
        var counters = new LinkedHashMap<String, Integer>();
        entity.getCounters().entrySet().forEach(entry -> counters.put(entry.getElement().getName(), entry.getCount()));
        return counters;
    }

    private static List<VisibleCard> cards(Player p, ZoneType zone) {
        List<VisibleCard> result = new ArrayList<>();
        for (Card c : p.getCardsIn(zone)) {
            boolean stats = zone == ZoneType.Battlefield && c.isCreature();
            var counters = zone == ZoneType.Battlefield ? counterTotals(c) : null;
            List<String> colors = null;
            if (zone == ZoneType.Battlefield && !c.isFaceDown() && c.hasChosenColor()) {
                colors = new ArrayList<>();
                for (String color : c.getChosenColors()) colors.add(color);
            }
            var protection = zone == ZoneType.Battlefield && !c.isFaceDown() && c.hasKeyword(Keyword.PROTECTION)
                ? c.getKeywords(Keyword.PROTECTION).stream().map(keyword -> keyword.getTitle().replaceFirst("^Protection (?:from )+", ""))
                    .distinct().sorted().toList() : null;
            result.add(new VisibleCard(c.getId(), c.isFaceDown() ? "Face down" : c.getName(), c.isTapped(),
                stats ? c.getNetPower() : null, stats ? c.getNetToughness() : null, counters, colors, protection,
                zone == ZoneType.Battlefield && c.getAttachedTo() instanceof Card host ? host.getId() : null,
                zone == ZoneType.Battlefield && !c.isFaceDown() && c.isPrepared() ? true : null,
                zone == ZoneType.Battlefield ? c.isLand() : null));
        }
        return result;
    }

    private static Priority view(Game game, Player seat, String type, List<String> choices) {
        return view(game, seat, type, choices, Map.of(), "", List.of());
    }

    private static Priority view(Game game, Player seat, String type, List<String> choices, Map<String, String> labels,
                                 String instruction, List<String> selection) {
        return view(game, seat, type, choices, labels, instruction, selection, null);
    }

    private static Priority view(Game game, Player seat, String type, List<String> choices, Map<String, String> labels,
                                 String instruction, List<String> selection, Integer amountMax) {
        List<PublicSeat> players = new ArrayList<>();
        var hands = new java.util.HashMap<String, List<VisibleCard>>();
        for (Player p : game.getPlayers()) {
            var mana = new LinkedHashMap<String, Integer>();
            for (byte color : MagicColor.WUBRGC) {
                // Forge stores floating colorless mana as a ManaAtom, not the MagicColor sentinel.
                int amount = p.getManaPool().getAmountOfColor(color == MagicColor.COLORLESS ? (byte) ManaAtom.COLORLESS : color);
                if (amount > 0) mana.put(MagicColor.toShortString(color).toUpperCase(Locale.ROOT), amount);
            }
            hands.put(p.getName(), cards(p, ZoneType.Hand));
            var commanders = p.getCommanders().stream()
                .map(card -> new CommanderInfo(card.getId(), commanderName(card), 2 * p.getCommanderCast(card))).toList();
            var damage = new ArrayList<CommanderHit>();
            for (var hit : p.getCommanderDamage()) {
                Card card = hit.getKey();
                damage.add(new CommanderHit(card.getId(), card.getOwner().getName(), commanderName(card), hit.getValue()));
            }
            damage.sort(Comparator.comparingInt(CommanderHit::damage).reversed().thenComparingInt(CommanderHit::commanderId));
            var dungeon = p.getCardsIn(ZoneType.Command).stream()
                .filter(card -> card.getType().isDungeon())
                .map(card -> new DungeonProgress(card.getName(), card.getCurrentRoom()))
                .findFirst().orElse(null);
            players.add(new PublicSeat(p.getName(), p.getId(), p.getLife(), p.getCardsIn(ZoneType.Hand).size(),
                p.getCardsIn(ZoneType.Library).size(), mana, counterTotals(p), cards(p, ZoneType.Battlefield), cards(p, ZoneType.Graveyard),
                cards(p, ZoneType.Exile), cards(p, ZoneType.Command), commanders.isEmpty() ? null : commanders, damage.isEmpty() ? null : damage,
                p.isMonarch() ? true : null, p.hasInitiative() ? true : null, dungeon));
        }
        var phase = game.getPhaseHandler();
        List<StackItem> stack = new ArrayList<>();
        game.getStack().forEach(item -> {
            var ability = item.getSpellAbility();
            Card card = ability.getHostCard();
            String source = card != null && !card.isFaceDown() &&
                card.isInZones(List.of(ZoneType.Stack, ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command))
                ? card.getName() : "";
            String detail = item.getStackDescription();
            if (ability instanceof WrappedAbility trigger) {
                // Unlike the spell description, Forge's trigger text lists targets without their allocated amounts.
                var allocations = new ArrayList<String>();
                for (var step = trigger.getWrappedAbility(); step != null; step = step.getSubAbility()) {
                    if (!step.isDividedAsYouChoose()) continue;
                    for (GameObject target : step.getTargets()) {
                        Integer amount = step.getDividedValue(target);
                        if (amount != null && (target instanceof Player || target instanceof Card permanent && isPublicEffectSource(permanent))) {
                            allocations.add(description(target) + " (" + amount + dividedUnit(step) + ")");
                        }
                    }
                }
                if (!allocations.isEmpty()) detail += " · " + String.join(" · ", allocations);
            }
            stack.add(new StackItem(item.getId(), source, detail));
        });
        return new Priority(type, ++promptId, seat.getName(), phase.getPlayerTurn() == null ? null : phase.getPlayerTurn().getName(),
            phase.getPhase() == null ? "OPENING_HAND" : phase.getPhase().name(), phase.getTurn(), players, hands, stack,
            combatVisibility.snapshot(), choices, labels, instruction, selection, amountMax, handReveals, voteReveal,
            seededReplay ? privateReplayDigest(game) : null);
    }

    private static String privateReplayDigest(Game game) {
        var state = new ArrayList<Object>();
        for (Player player : game.getPlayers()) {
            state.add(player.getName());
            for (ZoneType zone : List.of(ZoneType.Library, ZoneType.Hand, ZoneType.Exile, ZoneType.Battlefield, ZoneType.Command,
                    ZoneType.Graveyard, ZoneType.Sideboard)) {
                state.add(player.getCardsIn(zone).stream().map(card -> List.of(card.getId(), card.getName(),
                    card.getPaperCard() == null ? "" : card.getPaperCard().getName(), card.getCurrentStateName().name(),
                    card.getOwner().getName(), card.isFaceDown())).toList());
            }
        }
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(JSON.toJson(state).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private static String awaitDecision(Priority state) {
        emit(state);
        try {
            while (true) {
                String line = INPUT.readLine();
                if (line == null) System.exit(0);
                Decision decision;
                try { decision = JSON.fromJson(line, Decision.class); }
                catch (com.google.gson.JsonParseException error) { decision = null; }
                if (decision != null && decision.action() != null && decision.prompt() == state.prompt() && state.accepts(decision.action())) return decision.action();
                emit(Map.of("type", "reject", "prompt", state.prompt(), "message", "Decision does not match the active prompt."));
            }
        } catch (Exception error) { throw new IllegalStateException("Could not read a Forge decision", error); }
    }

    // shortcut: unbridged decisions use Forge AI; add their human callbacks before public play.
    private static final class ConsoleSeat extends LobbyPlayerAi {
        ConsoleSeat(String name) { super(name, Set.of()); }

        @Override public Player createIngamePlayer(Game game, int id) {
            Player player = new Player(getName(), game, id);
            player.setFirstController(new PlayerControllerAi(game, player, this) {
                private SpellAbility preparedCharm;
                private WrappedAbility announcingModalTrigger;
                private List<AbilitySub> preparedModes;
                private CardCollection preparedDiscards;
                private CardCollection preparedDelve;
                private Card publicPlayChoice;
                private Card emergePayment;
                private AiController discardChooser;

                @Override public AiController getAi() {
                    if (preparedDiscards == null) return super.getAi();
                    if (discardChooser == null) {
                        AiController base = super.getAi();
                        discardChooser = new AiController(player, game) {
                            @Override public CardCollection getCardsToDiscard(int count, String[] types,
                                    SpellAbility sa, CardCollectionView excluded) {
                                if (sa != preparedCharm) return base.getCardsToDiscard(count, types, sa, excluded);
                                if (count != preparedDiscards.size() || !java.util.Arrays.equals(types, new String[] {"Card"})
                                        || !modalDiscards(sa, player).containsAll(preparedDiscards)
                                        || preparedDiscards.stream().anyMatch(excluded::contains)) {
                                    // Forge converts null here into an empty payment; never accept a changed cost as paid.
                                    throw new IllegalStateException("The selected modal discard no longer matches Forge's cost.");
                                }
                                return new CardCollection(preparedDiscards);
                            }
                        };
                    }
                    return discardChooser;
                }

                @Override public Player chooseStartingPlayer(boolean isFirstGame) {
                    var labels = new LinkedHashMap<String, String>();
                    var choices = new LinkedHashMap<String, Player>();
                    String message = isFirstGame ? "You won the coin toss." : "You lost the previous game.";
                    if (game.getPlayers().size() == 2) {
                        labels.put("startPlay", "Play first");
                        labels.put("startDraw", "Draw first");
                        choices.put("startPlay", player);
                        choices.put("startDraw", game.getNextPlayerAfter(player));
                        message += " Play first or draw first?";
                    } else {
                        message += " Choose who takes the first turn.";
                        for (Player seat : game.getPlayersInTurnOrder()) {
                            String key = "start:p:" + seat.getId();
                            choices.put(key, seat);
                            labels.put(key, seat == player ? "Play first" : "Start with " + seat.getName());
                        }
                    }
                    return choices.get(awaitDecision(view(game, player, "startChoice", new ArrayList<>(choices.keySet()), labels, message, List.of())));
                }

                @Override public boolean mulliganKeepHand(Player firstPlayer, int cardsToBottom) {
                    return "keep".equals(awaitDecision(view(game, player, "openingHand", List.of("keep", "mulligan"),
                        Map.of(), cardsToBottom == 0 ? "" : "Keeping means putting " + cardsToBottom + " card(s) on the bottom.", List.of())));
                }

                @Override public CardCollectionView tuckCardsViaMulligan(CardCollectionView hand, int count) {
                    var selected = new CardCollection();
                    while (true) {
                        var labels = new LinkedHashMap<String, String>();
                        var cards = new LinkedHashMap<String, Card>();
                        if (selected.size() < count) for (Card card : hand) {
                            if (selected.contains(card)) continue;
                            String key = "bottom:" + card.getId();
                            cards.put(key, card);
                            labels.put(key, "Bottom " + description(card));
                        }
                        if (!selected.isEmpty()) labels.put("undoChoice", "Undo last card");
                        if (selected.size() == count) labels.put("confirmBottom", "Confirm bottom cards");
                        String action = awaitDecision(view(game, player, "bottom", new ArrayList<>(labels.keySet()), labels,
                            "Put " + count + " card(s) on the bottom · " + selected.size() + "/" + count + " selected",
                            selected.stream().map(NovaForge::description).toList()));
                        if ("confirmBottom".equals(action)) return selected;
                        if ("undoChoice".equals(action)) selected.remove(selected.size() - 1);
                        else selected.add(cards.get(action));
                    }
                }
                @Override public List<SpellAbility> chooseSpellAbilityToPlay() {
                    publicPlayChoice = null;
                    var plays = new LinkedHashMap<String, SpellAbility>();
                    var labels = new LinkedHashMap<String, String>();
                    var emergePayments = new LinkedHashMap<String, Card>();
                    var sources = new CardCollection(player.getCardsIn(ZoneType.Hand, ZoneType.Command, ZoneType.Battlefield));
                    sources.addAll(game.getCardsIn(List.of(ZoneType.Graveyard, ZoneType.Exile)));
                    for (Card card : sources) {
                        if (card.isFaceDown() && card.isInZone(ZoneType.Exile)) continue;
                        int index = 0;
                        for (SpellAbility ability : card.getAllPossibleAbilities(player, true)) {
                            final int option = ++index;
                            if (ability.isLandAbility() && ability.canPlay()) {
                                String key = "land:" + card.getId();
                                if (plays.containsKey(key)) key += ":" + option;
                                plays.put(key, ability);
                                labels.put(key, ability.toUnsuppressedString());
                            } else if (!card.isFaceDown() && ability.isSpell() && ability.isEmerge()
                                    && ability.getKeyword() instanceof Emerge emerge) {
                                // Forge asks its controller for a sacrifice even when only checking affordability.
                                try {
                                    for (Card candidate : CardLists.filter(player.getCardsIn(ZoneType.Battlefield),
                                            CardPredicates.restriction(emerge.getValidType(), player, card, ability),
                                            CardPredicates.canBeSacrificedBy(ability, false))) {
                                        emergePayment = candidate;
                                        if (!canAnnounce(game, player, ability)) continue;
                                        String key = "cast:" + card.getId() + ":" + option + ":" + candidate.getId();
                                        plays.put(key, ability);
                                        emergePayments.put(key, candidate);
                                        labels.put(key, "Cast via emerge · Sacrifice " + choiceName(candidate));
                                    }
                                } finally {
                                    emergePayment = null;
                                }
                            } else if (!card.isFaceDown() && (ability.isSpell() || ability.isAbility())
                                    && (canAnnounce(game, player, ability) || !optionalCasts(game, player, ability).isEmpty())) {
                                String key = (ability.isSpell() ? "cast:" : "activate:") + card.getId() + ":" + option;
                                plays.put(key, ability);
                                labels.put(key, ability.getDescription());
                            }
                        }
                    }
                    var choices = new ArrayList<>(List.of("pass", "suggest", "concede"));
                    choices.addAll(plays.keySet());
                    String action = awaitDecision(view(game, player, "priority", choices, labels, "", List.of()));
                    if ("pass".equals(action)) return null;
                    if ("concede".equals(action)) { player.concede(); return null; }
                    if ("suggest".equals(action)) return super.chooseSpellAbilityToPlay();
                    SpellAbility ability = plays.get(action);
                    if (ability.isLandAbility()) return List.of(ability);
                    ability = ability.copy(ability.getHostCard(), false, true);
                    emergePayment = emergePayments.get(action);
                    SpellAbility paid = null;
                    try {
                        paid = prepareCast(chooseOptionalCast(game, player, ability));
                        return paid == null ? List.of() : List.of(paid);
                    } finally {
                        if (paid == null) emergePayment = null;
                    }
                }

                private SpellAbility prepareCast(SpellAbility ability) {
                    if (ability == null || !chooseManaColor(game, player, ability)) return null;
                    if (ability.costHasManaX() && !chooseX(game, player, ability)) return null;
                    var lifeX = lifeXCost(ability);
                    if (lifeX != null && !chooseLifeX(game, player, ability, lifeX)) return null;
                    ModePlan modes = null;
                    if (ability.getApi() == ApiType.Charm) {
                        modes = chooseModes(game, player, ability);
                        if (modes == null) return null;
                    } else {
                        for (SpellAbility step = ability; step != null; step = step.getSubAbility()) {
                            if (step.usesTargeting() && !chooseTargets(game, player, step, step.getParamOrDefault("TgtPrompt", ""))) return null;
                        }
                    }
                    SpellAbility paid = chooseCastPayment(game, player, ability);
                    if (paid == null || !prepareDelve(paid)) return null;
                    if (modes != null) {
                        preparedCharm = paid;
                        preparedModes = modes.modes();
                        preparedDiscards = modes.discards();
                    }
                    return paid;
                }

                private void clearPreparedCast() {
                    preparedCharm = null;
                    preparedModes = null;
                    preparedDiscards = null;
                    preparedDelve = null;
                }

                @Override public boolean playChosenSpellAbility(SpellAbility sa) {
                    try {
                        return super.playChosenSpellAbility(sa);
                    } finally {
                        clearPreparedCast();
                        emergePayment = null;
                    }
                }

                @Override public SpellAbility getAbilityToPlay(Card card, List<SpellAbility> options, ITriggerEvent event) {
                    if (game.isSimulationCopy() || card != publicPlayChoice || options.size() < 2) {
                        return super.getAbilityToPlay(card, options, event);
                    }
                    var labels = new LinkedHashMap<String, String>();
                    for (int i = 0; i < options.size(); i++) labels.put("playChoice:" + i, options.get(i).getDescription());
                    labels.put("skipPlay", "Do not cast");
                    String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                        "Choose how to cast · " + choiceName(card), List.of()));
                    if ("skipPlay".equals(action)) { publicPlayChoice = null; return null; }
                    return options.get(Integer.parseInt(action.substring("playChoice:".length())));
                }

                @Override public boolean playSaFromPlayEffect(SpellAbility spell) {
                    boolean publicOffer = spell.getHostCard() == publicPlayChoice;
                    publicPlayChoice = null;
                    // shortcut: mandatory casts and effects that expose hidden cards need their own announcement flow.
                    if (game.isSimulationCopy() || !publicOffer || !spell.isSpell() || !spell.hasParam("WithoutManaCost")
                            || spell.getPayCosts().isMandatory() || !supportedCost(spell)) {
                        return super.playSaFromPlayEffect(spell);
                    }
                    if (!hasTargets(game, spell) || !canPay(spell, player, minimumX(spell)) || !canChooseModes(game, spell)) return false;
                    try {
                        SpellAbility prepared = prepareCast(spell);
                        if (prepared == null || !playWithRollback(prepared, null)) return false;
                        if (prepared != spell) spell.setHostCard(prepared.getHostCard());
                        return true;
                    } finally {
                        clearPreparedCast();
                    }
                }

                @Override public CardCollectionView chooseCardsToDelve(int count, CardCollection graveyard) {
                    if (preparedDelve == null || game.isSimulationCopy()) return super.chooseCardsToDelve(count, graveyard);
                    if (preparedDelve.size() > count || !graveyard.containsAll(preparedDelve)) {
                        throw new IllegalStateException("The confirmed Delve payment no longer matches Forge's cost.");
                    }
                    return new CardCollection(preparedDelve);
                }

                private boolean prepareDelve(SpellAbility spell) {
                    if (!spell.isSpell() || !spell.getHostCard().hasKeyword(Keyword.DELVE)) return true;
                    // shortcut: a separate additional graveyard-exile cost needs a joint selection with Delve.
                    if (spell.getPayCosts().getCostParts().stream().anyMatch(part -> part instanceof CostExile exile
                            && exile.getFrom().contains(ZoneType.Graveyard))) return true;
                    int x = spell.getXManaCostPaid() == null ? 0 : spell.getXManaCostPaid();
                    var available = new CardCollection(player.getCardsIn(ZoneType.Graveyard));
                    available.remove(spell.getHostCard());
                    available.removeIf(CardPredicates.canExiledBy(spell, false).negate());
                    boolean keep = false;
                    try {
                        preparedDelve = new CardCollection();
                        var cost = ComputerUtilMana.calculateManaCost(spell.getPayCosts(), spell, player, true, x, false);
                        int max = Math.min(available.size(), cost.getUnpaidShards(ManaCostShard.GENERIC));
                        int min = 0;
                        while (!canPay(spell, player, x)) {
                            if (min == max) return false;
                            preparedDelve.add(available.get(min++));
                        }
                        preparedDelve = chooseCards(game, player, available, min, max,
                            "Delve · " + choiceName(spell.getHostCard()) + " · Exile cards to pay generic mana", true);
                        keep = preparedDelve != null && canPay(spell, player, x);
                        return keep;
                    } finally {
                        if (!keep) preparedDelve = null;
                    }
                }

                @Override public List<AbilitySub> chooseModeForAbility(SpellAbility sa, List<AbilitySub> possible,
                        int min, int max, boolean repeat) {
                    if (sa == announcingModalTrigger) return chooseTriggerModes(game, player, sa, possible, min, max, repeat);
                    if (sa != preparedCharm) return super.chooseModeForAbility(sa, possible, min, max, repeat);
                    // Forge moved the spell to its stack zone; give its regular casting path the choices made in hand.
                    preparedModes.forEach(mode -> mode.setHostCard(sa.getHostCard()));
                    return preparedModes;
                }

                @Override public void declareAttackers(Player attacker, Combat combat) {
                    chooseCombat(game, player, attacker, combat, true);
                }

                @Override public void declareBlockers(Player defender, Combat combat) {
                    chooseCombat(game, player, defender, combat, false);
                }

                @Override public Map<Card, Integer> assignCombatDamage(Card source, CardCollectionView opponents,
                        CardCollectionView remaining, int damage, GameEntity defender, boolean freeOrder) {
                    // shortcut: cards with alternate assignment rules need their own confirmation before using this split.
                    if (source.hasKeyword("You may assign CARDNAME's combat damage divided as you choose among " +
                            "defending player and/or any number of creatures they control.")) {
                        return super.assignCombatDamage(source, opponents, remaining, damage, defender, freeOrder);
                    }
                    boolean trample = defender != null && (source.hasKeyword(Keyword.TRAMPLE) || source.hasKeyword("Trample:Planeswalker"));
                    if (!trample && opponents.size() <= 1) {
                        return opponents.isEmpty() ? java.util.Collections.singletonMap(null, damage) : Map.of(opponents.get(0), damage);
                    }
                    return splitCombatDamage(game, player, source, opponents, damage, trample ? defender : null, freeOrder);
                }

                @Override public boolean payCostToPreventEffect(Cost cost, SpellAbility sa, boolean alreadyPaid,
                        FCollectionView<Player> payers) {
                    String payment;
                    if (cost.isOnlyManaCost() && cost.getTotalMana().countX() == 0) {
                        if (!ComputerUtilMana.canPayManaCost(cost, sa, player, 0, true)) return false;
                        payment = cost.getTotalMana().toString();
                    } else if (cost.getCostParts().size() == 1 && cost.getCostParts().getFirst() instanceof CostPayLife life
                            && life.convertAmount() != null) {
                        if (!life.canPay(sa, player, true)) return false;
                        payment = life.convertAmount() + " life";
                    } else {
                        return super.payCostToPreventEffect(cost, sa, alreadyPaid, payers);
                    }
                    String decision = awaitDecision(view(game, player, "effect", List.of("confirmPayment", "declinePayment"),
                        Map.of("confirmPayment", "Pay " + payment, "declinePayment", "Don't pay"),
                        "Resolve " + sa.getHostCard().getName() + " · Pay the optional cost?", List.of()));
                    return "confirmPayment".equals(decision)
                        && new CostPayment(cost, sa).payComputerCosts(new AiCostDecision(player, sa, true));
                }

                @Override public CardCollectionView choosePermanentsToSacrifice(SpellAbility sa, int min, int max,
                        CardCollectionView valid, String message) {
                    if (sa.isSpell() && sa.isEmerge()) {
                        return emergePayment != null && valid.contains(emergePayment)
                            ? new CardCollection(emergePayment) : new CardCollection();
                    }
                    return chooseCards(game, player, valid, min, max, "Choose permanents to sacrifice · " + sa.getHostCard().getName());
                }

                @Override public CardCollectionView choosePermanentsToDestroy(SpellAbility sa, int min, int max,
                        CardCollectionView valid, String message) {
                    return chooseCards(game, player, valid, min, max, "Choose permanents to destroy · " + sa.getHostCard().getName());
                }

                @Override public CardCollection chooseCardsToDiscardFrom(Player owner, SpellAbility sa, CardCollection valid,
                        int min, int max, CardCollectionView visible) {
                    String mode = sa.getParamOrDefault("Mode", "");
                    if (owner != player && !mode.startsWith("Reveal") && !mode.startsWith("Look")) {
                        return super.chooseCardsToDiscardFrom(owner, sa, valid, min, max, visible);
                    }
                    return chooseCards(game, player, valid, min, max, "Choose cards to discard");
                }

                @Override public CardCollectionView chooseCardsToDiscardToMaximumHandSize(int count) {
                    return chooseCards(game, player, player.getCardsIn(ZoneType.Hand), count, count,
                        "Discard down to " + player.getMaxHandSize() + " cards");
                }

                @Override public void reveal(CardCollectionView cards, ZoneType zone, Player owner, String message, boolean addToLog) {
                    if (handReveals == null || game.isSimulationCopy() || zone != ZoneType.Hand || owner == null || owner == player) return;
                    var names = cards.stream().map(NovaForge::choiceName).sorted().toList();
                    if (!names.isEmpty()) handReveals.put(player.getName(), new HandReveal(++revealId, owner.getName(), names));
                }

                @Override public ImmutablePair<CardCollection, CardCollection> arrangeForScry(CardCollection topN) {
                    return arrangeLibrary(game, player, topN, false);
                }

                @Override public ImmutablePair<CardCollection, CardCollection> arrangeForSurveil(CardCollection topN) {
                    return arrangeLibrary(game, player, topN, true);
                }

                @Override public CardCollectionView orderMoveToZoneList(CardCollectionView cards, ZoneType destination, SpellAbility sa) {
                    if (!game.isSimulationCopy() && destination == ZoneType.Library && sa != null && !cards.isEmpty()) {
                        if (sa.getApi() == ApiType.RearrangeTopOfLibrary || cards.size() > 1 && sa.getApi() == ApiType.ChangeZone
                                && sa.hasParam("Reorder") && sa.getParamOrDefault("LibraryPosition", "0").equals("0")
                                && cards.stream().allMatch(card -> card.getOwner() == player && card.isInZone(ZoneType.Hand))) {
                            return chooseLibraryOrder(game, player, cards, sa.getHostCard(), false);
                        }
                        if (cards.size() > 1 && allowsLibraryDig(sa)
                                && !sa.hasParam("RestRandomOrder") && !sa.getParamOrDefault("DestinationZone", "Hand").equals("Library")
                                && sa.getParamOrDefault("DestinationZone2", "Library").equals("Library")
                                && sa.getParamOrDefault("LibraryPosition2", "-1").equals("-1")
                                && cards.stream().allMatch(card -> card.getOwner() == player && card.isInZone(ZoneType.Library))) {
                            return chooseLibraryOrder(game, player, cards, sa.getHostCard(), true);
                        }
                    }
                    return super.orderMoveToZoneList(cards, destination, sa);
                }

                @Override public ColorSet chooseColors(String title, SpellAbility sa, int min, int max, ColorSet allowed) {
                    if (game.isSimulationCopy() || min > allowed.countColors()) return super.chooseColors(title, sa, min, max, allowed);
                    return chooseEffectColors(game, player, title, sa, min, max, allowed);
                }

                @Override public String chooseProtectionType(SpellAbility sa, List<String> options) {
                    if (game.isSimulationCopy()) return super.chooseProtectionType(sa, options);
                    if (options.size() <= 1) return options.isEmpty() ? null : options.get(0);
                    var labels = new LinkedHashMap<String, String>();
                    for (int i = 0; i < options.size(); i++) labels.put("protection:" + i, "Protection from " + options.get(i));
                    var source = sa.getHostCard();
                    String instruction = "Choose protection" + (isPublicEffectSource(source) ? " · " + choiceName(source) : "");
                    String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels, instruction, List.of()));
                    return options.get(Integer.parseInt(action.substring("protection:".length())));
                }

                @Override public List<SpellAbility> orderSimultaneousSa(List<SpellAbility> abilities) {
                    if (abilities.size() < 2) return abilities;
                    if (abilities.stream().anyMatch(a -> !a.isTrigger() || a.getActivatingPlayer() != player)) {
                        return super.orderSimultaneousSa(abilities);
                    }
                    return orderTriggers(game, player, abilities);
                }

                @Override public void orderAndPlaySimultaneousSa(List<SpellAbility> abilities) {
                    for (SpellAbility ability : orderSimultaneousSa(abilities)) {
                        if (!game.isSimulationCopy() && ability instanceof WrappedAbility trigger && !trigger.isCopied()
                                && trigger.getActivatingPlayer() == player) {
                            var step = trigger.getWrappedAbility();
                            if (interactiveTriggerTarget(step)) {
                                if (chooseTriggerTarget(game, player, step, step.getParamOrDefault("TgtPrompt", "Triggered ability"))) {
                                    ComputerUtil.playStack(trigger, player, game);
                                }
                                continue;
                            }
                            if (interactiveTriggerModes(step)) {
                                announcingModalTrigger = trigger;
                                try {
                                    if (!CharmEffect.makeChoices(trigger)) continue;
                                } finally {
                                    announcingModalTrigger = null;
                                }
                                boolean legal = true;
                                for (SpellAbility mode = trigger.getSubAbility(); mode != null; mode = mode.getSubAbility()) {
                                    if (mode.usesTargeting() && !chooseTriggerTarget(game, player, mode, modeLabel(mode))) {
                                        legal = false;
                                        break;
                                    }
                                }
                                if (legal) ComputerUtil.playStack(trigger, player, game);
                                continue;
                            }
                        }
                        // shortcut: multi-target groups need per-slot replacements and allocation preservation.
                        if (!game.isSimulationCopy() && ability.isCopied() && ability.isMayChooseNewTargets()
                                && ability.getAllTargetChoices().stream().allMatch(group -> group.size() <= 1)) {
                            ability.setupNewTargets(player);
                            ability.setMayChooseNewTargets(false);
                        }
                        super.orderAndPlaySimultaneousSa(List.of(ability));
                    }
                }

                @Override public TargetChoices chooseNewTargetsFor(SpellAbility ability, Predicate<GameObject> filter, boolean optional) {
                    if (game.isSimulationCopy() || !optional || !ability.getRootAbility().isCopied() || ability.getTargets().size() != 1) {
                        return super.chooseNewTargetsFor(ability, filter, optional);
                    }
                    TargetChoices original = ability.getTargets();
                    Map<String, GameObject> options;
                    ability.setTargets(new TargetChoices());
                    try { options = targets(game, ability); }
                    finally { ability.setTargets(original); }
                    options.values().removeIf(target -> original.contains(target) || filter != null && !filter.test(target));
                    if (options.isEmpty()) return null;
                    var labels = new LinkedHashMap<String, String>();
                    options.forEach((key, target) -> labels.put(key, description(target)));
                    labels.put("keepTargets", "Keep original target");
                    String action = awaitDecision(view(game, player, "target", new ArrayList<>(labels.keySet()), labels,
                        "Choose a new target for the copy of " + choiceName(ability.getHostCard()),
                        List.of("Original target: " + description(original.getFirst()))));
                    if ("keepTargets".equals(action)) return null;
                    GameObject target = options.get(action);
                    var replacement = new TargetChoices();
                    replacement.add(target);
                    Integer allocation = original.getDividedValue(original.getFirst());
                    if (allocation != null) replacement.addDividedAllocation(target, allocation);
                    ability.setTargets(replacement);
                    return replacement;
                }

                @Override public boolean confirmAction(SpellAbility sa, PlayerActionConfirmMode mode, String message,
                        List<String> options, Card cardToShow, Map<String, Object> params) {
                    Card card = sa == null ? null : sa.getHostCard();
                    if (!game.isSimulationCopy() && mode == null && sa != null
                            && sa.getApi() == ApiType.RearrangeTopOfLibrary && sa.hasParam("MayShuffle")) {
                        return "shuffleLibrary".equals(awaitDecision(view(game, player, "effect", List.of("keepLibrary", "shuffleLibrary"),
                            Map.of("keepLibrary", "Keep order", "shuffleLibrary", "Shuffle"),
                            "Shuffle the library? · " + choiceName(card), List.of())));
                    }
                    if (!game.isSimulationCopy() && mode == null && sa != null && sa.getApi() == ApiType.Play
                            && cardToShow != null && cardToShow == publicPlayChoice) {
                        boolean cast = "acceptPlay".equals(awaitDecision(view(game, player, "effect", List.of("acceptPlay", "skipPlay"),
                            Map.of("acceptPlay", "Cast spell", "skipPlay", "Do not cast"),
                            "Cast " + choiceName(cardToShow) + " without paying its mana cost?", List.of())));
                        if (!cast) publicPlayChoice = null;
                        return cast;
                    }
                    if (mode == PlayerActionConfirmMode.ChangeZoneToAltDestination && commanderDecision(game, player, card)
                            && card.isInZones(List.of(ZoneType.Graveyard, ZoneType.Exile))) {
                        return chooseCommandZone(game, player, card, card.isInZone(ZoneType.Graveyard) ? "Leave in graveyard" : "Leave in exile");
                    }
                    return super.confirmAction(sa, mode, message, options, cardToShow, params);
                }

                @Override public ReplacementEffect chooseSingleReplacementEffect(List<ReplacementEffect> effects) {
                    if (game.isSimulationCopy() || effects.size() < 2
                            || effects.stream().anyMatch(effect -> !isPublicEffectSource(effect.getHostCard()))) {
                        // shortcut: mixing hidden sources needs viewer-specific replacement labels before it can be prompted safely.
                        return super.chooseSingleReplacementEffect(effects);
                    }
                    var labels = new LinkedHashMap<String, String>();
                    for (int i = 0; i < effects.size(); i++) {
                        labels.put("replace:" + i, replacementLabel(effects.get(i)));
                    }
                    String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                        "Choose which replacement or prevention effect to apply first", List.of()));
                    return effects.get(Integer.parseInt(action.substring("replace:".length())));
                }

                @Override public boolean confirmReplacementEffect(ReplacementEffect replacement, SpellAbility sa, GameEntity affected, String question) {
                    if (replacement.hasParam("CommanderMoveReplacement") && affected instanceof Card card && commanderDecision(game, player, card)) {
                        return chooseCommandZone(game, player, card, "Let it move as normal");
                    }
                    if (!game.isSimulationCopy() && isPublicEffectSource(replacement.getHostCard())) {
                        String instruction = "Apply optional replacement? · " + replacementLabel(replacement);
                        if (affected instanceof Player || affected instanceof Card card && isVisibleChoice(card, player)) {
                            instruction += " · Affected: " + description(affected);
                        }
                        return "applyReplacement".equals(awaitDecision(view(game, player, "effect",
                            List.of("applyReplacement", "declineReplacement"),
                            Map.of("applyReplacement", "Apply effect", "declineReplacement", "Keep original event"), instruction, List.of())));
                    }
                    return super.confirmReplacementEffect(replacement, sa, affected, question);
                }

                @Override public List<SpellAbility> chooseSpellAbilitiesForEffect(List<SpellAbility> choices,
                        SpellAbility sa, String title, int count, Map<String, Object> params) {
                    // shortcut: resolution choices with targets or multiple selections need a separate follow-up decision.
                    if (game.isSimulationCopy() || count != 1 || choices.size() < 2 || sa == null || sa.getApi() != ApiType.GenericChoice
                            || !isPublicEffectSource(sa.getHostCard()) || choices.stream().anyMatch(choice -> {
                                if (choice.getHostCard() != sa.getHostCard()) return true;
                                for (SpellAbility step = choice; step != null; step = step.getSubAbility()) {
                                    if (step.usesTargeting()) return true;
                                }
                                return false;
                            })) {
                        return super.chooseSpellAbilitiesForEffect(choices, sa, title, count, params);
                    }
                    var labels = new LinkedHashMap<String, String>();
                    for (int i = 0; i < choices.size(); i++) labels.put("resolve:" + i, modeLabel(choices.get(i)));
                    String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                        title + " · " + choiceName(sa.getHostCard()), List.of()));
                    return List.of(choices.get(Integer.parseInt(action.substring("resolve:".length()))));
                }

                @Override public boolean confirmTrigger(WrappedAbility trigger) {
                    var step = trigger.getWrappedAbility();
                    if (game.isSimulationCopy() || trigger.isMandatory() || !step.getPayCosts().isFree()
                            || !step.getParamOrDefault("Cost", "0").equals("0")) {
                        return super.confirmTrigger(trigger);
                    }
                    Card source = trigger.getHostCard();
                    String question = "Use optional trigger?";
                    if (!source.isFaceDown() && source.isInZones(List.of(ZoneType.Battlefield, ZoneType.Graveyard,
                            ZoneType.Exile, ZoneType.Command, ZoneType.Stack))) {
                        question = choiceName(source) + " · " + trigger.getStackDescription(false) + " · Use this trigger?";
                    }
                    return "confirmTrigger".equals(awaitDecision(view(game, player, "effect",
                        List.of("confirmTrigger", "declineTrigger"),
                        Map.of("confirmTrigger", "Use ability", "declineTrigger", "Decline"), question, List.of())));
                }

                @Override public Card chooseSingleCardForZoneChange(ZoneType destination, List<ZoneType> origin,
                        SpellAbility sa, CardCollection candidates, DelayedReveal reveal, String message, boolean optional, Player decider) {
                    // Forge already determined which cards this chooser may look at. Don't expose their library order.
                    var sorted = new CardCollection(candidates.stream().sorted(Comparator.comparing(NovaForge::choiceName)
                        .thenComparingInt(GameEntity::getId)).toList());
                    var selected = chooseCards(game, player, sorted, optional ? 0 : 1, 1, message);
                    return selected.isEmpty() ? null : selected.get(0);
                }

                @Override public CardCollectionView chooseCardsForEffect(CardCollectionView candidates, SpellAbility sa,
                        String title, int min, int max, boolean optional, Map<String, Object> params) {
                    if (game.isSimulationCopy() || candidates.stream().anyMatch(card -> !isVisibleChoice(card, player))) {
                        return super.chooseCardsForEffect(candidates, sa, title, min, max, optional, params);
                    }
                    if (max == 1) {
                        var card = chooseEffectEntity(game, player, candidates, title, optional || min == 0);
                        return card == null ? new CardCollection() : new CardCollection(card);
                    }
                    return chooseCards(game, player, candidates, min, max, title, false, optional);
                }

                @Override public <T extends GameEntity> T chooseSingleEntityForEffect(FCollectionView<T> candidates,
                        DelayedReveal reveal, SpellAbility sa, String title, boolean optional, Player related, Map<String, Object> params) {
                    boolean dig = allowsLibraryDig(sa);
                    boolean play = sa != null && sa.getApi() == ApiType.Play;
                    if (play) publicPlayChoice = null;
                    if (game.isSimulationCopy() || reveal != null && !dig) {
                        return super.chooseSingleEntityForEffect(candidates, reveal, sa, title, optional, related, params);
                    }
                    var revealed = dig ? digLibraryIds(reveal) : Set.<Integer>of();
                    for (T entity : candidates) {
                        if (!(entity instanceof Player) && !(entity instanceof Card card && (isVisibleChoice(card, player)
                                || dig && isVisibleDigCard(card, player, revealed)))) {
                            return super.chooseSingleEntityForEffect(candidates, reveal, sa, title, optional, related, params);
                        }
                    }
                    T chosen = chooseEffectEntity(game, player, candidates, title, optional);
                    if (play && sa.hasParam("WithoutManaCost") && sa.hasParam("Optional") && !sa.hasParam("CopyCard")
                            && chosen instanceof Card card && isPublicEffectSource(card)) publicPlayChoice = card;
                    return chosen;
                }

                @Override public <T extends GameEntity> List<T> chooseEntitiesForEffect(FCollectionView<T> candidates,
                        int min, int max, DelayedReveal reveal, SpellAbility sa, String title, Player related, Map<String, Object> params) {
                    if (!game.isSimulationCopy() && sa != null) {
                        if (sa.getApi() == ApiType.Proliferate && reveal == null && candidates.allMatch(entity ->
                                entity instanceof Player || entity instanceof Card card && card.isInZone(ZoneType.Battlefield))) {
                            return chooseEntities(game, player, candidates, min, max,
                                "Proliferate · Choose permanents or players", false, false);
                        }
                        if (allowsLibraryDig(sa)) {
                            var revealed = digLibraryIds(reveal);
                            if (candidates.allMatch(entity -> entity instanceof Card card && isVisibleDigCard(card, player, revealed))) {
                                return chooseEntities(game, player, candidates, min, max, title, false, false);
                            }
                        }
                    }
                    return super.chooseEntitiesForEffect(candidates, min, max, reveal, sa, title, related, params);
                }

                @Override public Object vote(SpellAbility sa, String title, List<Object> options,
                        ListMultimap<Object, Player> votes, Player votingFor, boolean optional) {
                    if (game.isSimulationCopy() || !isPublicEffectSource(sa.getHostCard())
                            || options.stream().anyMatch(option -> !isPublicVoteOption(option))) {
                        // shortcut: hidden or unfamiliar ballot options need their own safe projection.
                        return super.vote(sa, title, options, votes, votingFor, optional);
                    }
                    if (options.isEmpty()) return null;
                    boolean secret = sa.hasParam("Secretly");
                    var labels = new LinkedHashMap<String, String>();
                    var choices = new LinkedHashMap<String, Object>();
                    for (int i = 0; i < options.size(); i++) {
                        Object option = options.get(i);
                        String key = option instanceof Player voter ? "choose:p:" + voter.getId()
                            : option instanceof Card card ? "choose:" + card.getId() : "vote:" + i;
                        choices.put(key, option);
                        labels.put(key, voteName(option));
                    }
                    if (optional) labels.put("abstain", "Abstain");
                    var earlier = secret ? List.<String>of() : votes.entries().stream()
                        .filter(ballot -> isPublicVoteOption(ballot.getKey()))
                        .map(ballot -> ballot.getValue().getName() + " → " + voteName(ballot.getKey())).toList();
                    String instruction = (secret ? "Secret vote" : "Vote") + " · " + choiceName(sa.getHostCard())
                        + (votingFor != player ? " · Voting for " + votingFor.getName() : "");
                    return choices.get(awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                        instruction, earlier)));
                }

                @Override public int chooseNumber(SpellAbility sa, String title, int min, int max, Map<String, Object> params) {
                    if (game.isSimulationCopy() || sa == null || sa.getApi() != ApiType.Vote || min != 0 || max <= 0
                            || !isPublicEffectSource(sa.getHostCard())) return super.chooseNumber(sa, title, min, max, params);
                    if (max == 1) return "extraVote".equals(awaitDecision(view(game, player, "effect", List.of("extraVote", "noExtraVotes"),
                        Map.of("extraVote", "Cast one more vote", "noExtraVotes", "No extra votes"), title, List.of()))) ? 1 : 0;
                    String action = awaitDecision(view(game, player, "effect", List.of("noExtraVotes"),
                        Map.of("noExtraVotes", "No extra votes"), title, List.of(), max));
                    return "noExtraVotes".equals(action) ? 0 : Integer.parseInt(action.substring("amount:".length()));
                }

                @Override public void notifyOfValue(SpellAbility sa, GameObject source, String message) {
                    // Forge broadcasts this notice only after all secret ballots are in.
                    if (!game.isSimulationCopy() && sa != null && sa.getApi() == ApiType.Vote && sa.hasParam("Secretly")
                            && source == sa.getHostCard() && isPublicEffectSource(sa.getHostCard()) && !message.isBlank()) {
                        voteReveal = new VoteReveal(promptId, choiceName(sa.getHostCard()), message.lines().toList());
                    }
                    super.notifyOfValue(sa, source, message);
                }
            });
            return player;
        }
    }

    private static String commanderName(Card card) {
        return card.getPaperCard() == null ? choiceName(card) : card.getPaperCard().getName();
    }

    private static ColorSet chooseEffectColors(Game game, Player player, String title, SpellAbility sa,
            int min, int max, ColorSet allowed) {
        var picked = new ArrayList<Byte>();
        while (true) {
            var colors = new LinkedHashMap<String, Byte>();
            var labels = new LinkedHashMap<String, String>();
            if (picked.size() < max) for (byte color : MagicColor.WUBRG) {
                if (!allowed.hasAnyColor(color) || picked.contains(color)) continue;
                String key = "color:" + MagicColor.toShortString(color);
                colors.put(key, color);
                labels.put(key, MagicColor.toLongString(color));
            }
            if (!picked.isEmpty()) labels.put("undoColor", "Undo last color");
            if (picked.size() >= min) labels.put("confirmColors", "Confirm colors");
            if (labels.isEmpty()) return ColorSet.C;
            String instruction = title + (sa == null ? "" : " · " + choiceName(sa.getHostCard()));
            String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels, instruction,
                picked.stream().map(MagicColor::toLongString).toList()));
            if (action.equals("confirmColors")) break;
            if (action.equals("undoColor")) picked.removeLast();
            else if (min == 1 && max == 1) return ColorSet.fromMask(colors.get(action));
            else picked.add(colors.get(action));
        }
        int mask = 0;
        for (byte color : picked) mask |= color;
        return ColorSet.fromMask(mask);
    }

    private static boolean commanderDecision(Game game, Player seat, Card card) {
        return !game.isSimulationCopy() && card != null && card.isRealCommander() && card.getOwner() == seat;
    }

    private static boolean chooseCommandZone(Game game, Player seat, Card card, String decline) {
        return "confirmCommandZone".equals(awaitDecision(view(game, seat, "effect", List.of("confirmCommandZone", "declineCommandZone"),
            Map.of("confirmCommandZone", "Move to command zone", "declineCommandZone", decline),
            "Move " + commanderName(card) + " to the command zone?", List.of())));
    }

    private static ImmutablePair<CardCollection, CardCollection> arrangeLibrary(Game game, Player seat, CardCollection cards,
            boolean surveil) {
        var moves = new LinkedHashMap<Card, Boolean>();
        String away = surveil ? "Graveyard" : "Bottom";
        String effect = surveil ? "Surveil" : "Scry";
        while (!cards.isEmpty()) {
            var labels = new LinkedHashMap<String, String>();
            var candidates = new LinkedHashMap<String, Card>();
            for (Card card : cards) {
                if (moves.containsKey(card)) continue;
                String top = "choose:top:" + card.getId(), other = "choose:away:" + card.getId();
                candidates.put(top, card); candidates.put(other, card);
                labels.put(top, "Top · " + choiceName(card)); labels.put(other, away + " · " + choiceName(card));
            }
            if (!moves.isEmpty()) labels.put("undoChoice", "Undo last move");
            labels.put("confirmArrangement", moves.isEmpty() ? "Keep order" : "Confirm order");
            var selection = moves.entrySet().stream().map(move ->
                (move.getValue() ? away : "Top") + " · " + choiceName(move.getKey())).toList();
            String action = awaitDecision(view(game, seat, "effect", new ArrayList<>(labels.keySet()), labels,
                effect + " " + cards.size() + " · Top picks are drawn first; untouched cards stay in order underneath", selection));
            if ("confirmArrangement".equals(action)) break;
            if ("undoChoice".equals(action)) moves.pollLastEntry();
            else moves.put(candidates.get(action), action.startsWith("choose:away:"));
        }
        var top = new CardCollection();
        var moved = new CardCollection();
        moves.forEach((card, awayFromTop) -> (awayFromTop ? moved : top).add(card));
        for (Card card : cards) if (!moves.containsKey(card)) top.add(card);
        return ImmutablePair.of(top, moved);
    }

    private static CardCollection chooseLibraryOrder(Game game, Player seat, CardCollectionView cards, Card source, boolean bottom) {
        var order = new CardCollection();
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            var available = new LinkedHashMap<String, Card>();
            for (Card card : cards) {
                if (order.contains(card)) continue;
                String key = "choose:" + card.getId();
                available.put(key, card);
                labels.put(key, choiceName(card));
            }
            if (!order.isEmpty()) labels.put("undoChoice", "Undo last choice");
            labels.put("confirmOrder", order.isEmpty() ? "Keep listed order" : "Confirm order");
            String action = awaitDecision(view(game, seat, "effect", new ArrayList<>(labels.keySet()), labels,
                (bottom ? "Order the bottom of the library · " : "Order the top of the library · ")
                    + choiceName(source) + " · Choose the card you would draw first",
                order.stream().map(NovaForge::choiceName).toList()));
            if ("confirmOrder".equals(action)) {
                order.addAll(available.values());
                // Inserting at position zero reverses the submitted order; appending does not.
                return bottom ? order : new CardCollection(order.reversed());
            }
            if ("undoChoice".equals(action)) order.remove(order.size() - 1);
            else order.add(available.get(action));
        }
    }

    private static List<SpellAbility> orderTriggers(Game game, Player seat, List<SpellAbility> abilities) {
        var chosen = new ArrayList<SpellAbility>();
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            var available = new LinkedHashMap<String, SpellAbility>();
            for (int i = 0; i < abilities.size(); i++) {
                var ability = abilities.get(i);
                if (chosen.contains(ability)) continue;
                String key = "order:" + i;
                labels.put(key, triggerLabel(ability));
                available.put(key, ability);
            }
            if (!chosen.isEmpty()) labels.put("undoChoice", "Undo last choice");
            labels.put("confirmOrder", chosen.isEmpty() ? "Keep stack order" : "Confirm trigger order");
            String action = awaitDecision(view(game, seat, "effect", new ArrayList<>(labels.keySet()), labels,
                "Order simultaneous triggers · Choose the first to resolve", chosen.stream().map(NovaForge::triggerLabel).toList()));
            if ("confirmOrder".equals(action)) {
                var stackOrder = new ArrayList<>(available.values());
                stackOrder.addAll(chosen.reversed());
                return stackOrder;
            }
            if ("undoChoice".equals(action)) chosen.removeLast();
            else chosen.add(available.get(action));
        }
    }

    private static String triggerLabel(SpellAbility ability) {
        return ability.getHostCard().getName() + " · " + ability;
    }

    private static Map<Card, Integer> splitCombatDamage(Game game, Player seat, Card source, CardCollectionView opponents,
            int damage, GameEntity defender, boolean freeOrder) {
        var targets = new ArrayList<Card>();
        opponents.forEach(targets::add);
        if (defender != null) targets.add(null); // Forge uses a null card key for damage to the defender.
        int[] assigned = new int[targets.size()];
        int[] lethal = new int[opponents.size()];
        for (int i = 0; i < lethal.length; i++) {
            Card target = targets.get(i);
            lethal[i] = target.isPlaneswalker() ? target.getCurrentLoyalty()
                : Math.max(0, target.getLethalDamage());
            if (!target.isPlaneswalker() && source.hasKeyword(Keyword.DEATHTOUCH)) lethal[i] = Math.min(1, lethal[i]);
        }
        var history = new ArrayList<int[]>();
        int left = damage;
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            var selection = new ArrayList<String>();
            boolean previousLethal = true;
            for (int i = 0; i < targets.size(); i++) {
                Card target = targets.get(i);
                String name = target == null ? description(defender) : (i + 1) + ". " + choiceName(target);
                boolean requiresLethalBefore = !freeOrder || target == null
                    || (target.isPlaneswalker() && source.hasKeyword("Trample:Planeswalker"));
                if (left > 0 && (!requiresLethalBefore || previousLethal)) {
                    labels.put("damage:" + i, "Assign 1 to " + name);
                    int toLethal = target == null ? 0 : lethal[i] - assigned[i];
                    if (toLethal > 1 && toLethal < left) {
                        labels.put("damage:" + i + ":lethal", "Assign lethal (" + toLethal + ") to " + name);
                    }
                    if (left > 1) labels.put("damage:" + i + ":all", "Assign remaining " + left + " to " + name);
                }
                selection.add(name + " · " + assigned[i] +
                    (target != null && (defender != null || !freeOrder) ? " / " + lethal[i] + " lethal" : ""));
                if (target != null) previousLethal &= assigned[i] >= lethal[i];
            }
            if (!history.isEmpty()) labels.put("undoDamage", "Undo last assignment");
            if (left == 0) labels.put("confirmDamage", "Confirm damage");
            String action = awaitDecision(view(game, seat, "effect", new ArrayList<>(labels.keySet()), labels,
                "Assign combat damage · " + choiceName(source) + " · " + left + "/" + damage + " remaining", selection));
            if ("confirmDamage".equals(action)) {
                var result = new LinkedHashMap<Card, Integer>();
                for (int i = 0; i < assigned.length; i++) if (assigned[i] > 0) result.put(targets.get(i), assigned[i]);
                return result;
            }
            if ("undoDamage".equals(action)) {
                int[] last = history.removeLast();
                assigned[last[0]] -= last[1];
                left += last[1];
            } else {
                String[] parts = action.split(":");
                int i = Integer.parseInt(parts[1]);
                int amount = parts.length == 2 ? 1 : "all".equals(parts[2]) ? left : lethal[i] - assigned[i];
                history.add(new int[] {i, amount});
                assigned[i] += amount;
                left -= amount;
            }
        }
    }

    private static CardCollection chooseCards(Game game, Player seat, CardCollectionView candidates,
            int min, int max, String instruction) {
        return chooseCards(game, seat, candidates, min, max, instruction, false);
    }

    private static CardCollection chooseCards(Game game, Player seat, CardCollectionView candidates,
            int min, int max, String instruction, boolean canCancel) {
        return chooseCards(game, seat, candidates, min, max, instruction, canCancel, false);
    }

    private static CardCollection chooseCards(Game game, Player seat, CardCollectionView candidates,
            int min, int max, String instruction, boolean canCancel, boolean optional) {
        var selected = chooseEntities(game, seat, candidates, min, max, instruction, canCancel, optional);
        return selected == null ? null : new CardCollection(selected);
    }

    private static <T extends GameEntity> List<T> chooseEntities(Game game, Player seat, Collection<T> candidates,
            int min, int max, String instruction, boolean canCancel, boolean optional) {
        max = Math.min(max, candidates.size());
        min = Math.min(min, max);
        var selected = new ArrayList<T>();
        if (max <= 0) return selected;
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            var choices = new LinkedHashMap<String, T>();
            if (selected.size() < max) for (T entity : candidates) {
                if (selected.contains(entity)) continue;
                String key = (entity instanceof Player ? "choose:p:" : "choose:") + entity.getId();
                choices.put(key, entity);
                labels.put(key, choiceName(entity));
            }
            if (!selected.isEmpty()) labels.put("undoChoice", "Undo last choice");
            if (selected.size() >= min || optional && selected.isEmpty()) {
                labels.put("confirmSelection", selected.isEmpty() ? "Choose none" : "Confirm selection");
            }
            if (canCancel) labels.put("cancel", "Cancel cast");
            String range = min == max ? String.valueOf(max) : min + "–" + max;
            String action = awaitDecision(view(game, seat, "effect", new ArrayList<>(labels.keySet()), labels,
                instruction + " · " + selected.size() + " selected (" + range + ")", selected.stream().map(NovaForge::choiceName).toList()));
            if ("confirmSelection".equals(action)) return selected;
            if ("cancel".equals(action)) return null;
            if ("undoChoice".equals(action)) selected.remove(selected.size() - 1);
            else selected.add(choices.get(action));
        }
    }

    private static boolean isPublicEffectSource(Card card) {
        return card != null && !card.isFaceDown()
            && card.isInZones(List.of(ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command, ZoneType.Stack));
    }

    private static boolean isPublicVoteOption(Object option) {
        return option instanceof String || option instanceof Player || option instanceof Card card && card.isInZone(ZoneType.Battlefield);
    }

    private static String voteName(Object option) {
        return option instanceof GameEntity entity ? choiceName(entity) : option.toString();
    }

    private static String replacementLabel(ReplacementEffect effect) {
        String detail = effect.getDescription();
        return choiceName(effect.getHostCard()) + (detail.isBlank() ? "" : " · " + detail);
    }

    private static boolean isVisibleChoice(Card card, Player player) {
        // shortcut: other hidden-zone decisions need explicit reveal permissions and their own projection.
        return card.isInZones(List.of(ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command, ZoneType.Stack))
            || card.isInZone(ZoneType.Hand) && card.getOwner() == player;
    }

    private static boolean allowsLibraryDig(SpellAbility sa) {
        return sa != null && sa.getApi() == ApiType.Dig && !sa.hasParam("NoLooking")
            && sa.getParamOrDefault("SourceZone", "Library").equals("Library");
    }

    private static boolean isVisibleDigCard(Card card, Player choiceOwner, Set<Integer> revealed) {
        // Forge gives the chooser only the looked-at cards. Require an explicit reveal for another player's library.
        return card.isInZone(ZoneType.Library) && (card.getOwner() == choiceOwner || revealed.contains(card.getId()));
    }

    private static Set<Integer> digLibraryIds(DelayedReveal reveal) {
        if (reveal == null || !reveal.getZone().equals(Set.of(ZoneType.Library))) return Set.of();
        var ids = new HashSet<Integer>();
        for (var card : reveal.getCards()) ids.add(card.getId());
        return ids;
    }

    private static <T extends GameEntity> T chooseEffectEntity(Game game, Player player, Iterable<T> options,
            String title, boolean optional) {
        var choices = new LinkedHashMap<String, T>();
        var labels = new LinkedHashMap<String, String>();
        for (T entity : options) {
            String key = (entity instanceof Player ? "choose:p:" : "choose:") + entity.getId();
            choices.put(key, entity);
            labels.put(key, entity instanceof Card card ? choiceName(card) : description(entity));
        }
        if (choices.isEmpty()) return null;
        if (!optional && choices.size() == 1) return choices.firstEntry().getValue();
        if (optional) labels.put("confirmSelection", "Choose none");
        return choices.get(awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels, title, List.of())));
    }

    private static String choiceName(GameEntity entity) { return entity instanceof Card card && card.isFaceDown() ? "Face down" : entity.getName(); }

    private static ZoneType cardPaymentZone(CostPart part) {
        if (part.convertAmount() == null || part.convertAmount() < 1 || part.payCostFromSource()) return null;
        if (part instanceof CostReturn && part.getType().matches("[A-Za-z]+(\\.[A-Za-z+]+)?")) return ZoneType.Battlefield;
        if (part instanceof CostSacrifice && part.getType().matches("(Artifact|Creature|Land|Permanent)(\\.(Other|White|Blue|Black|Red|Green))?(;(Artifact|Creature|Land|Permanent))*")) {
            return ZoneType.Battlefield;
        }
        if (part instanceof CostExile exile && exile.zoneRestriction == 1 && exile.getFrom().size() == 1) {
            ZoneType from = exile.getFrom().get(0);
            if (from == ZoneType.Hand && part.getType().matches("Card\\.[A-Za-z]+(\\+Other)?")
                    || from == ZoneType.Graveyard && part.getType().matches("Card(?:\\.Other)?")) return from;
        }
        return null;
    }

    private static CardCollection cardPaymentCandidates(SpellAbility ability, Player player, CostPart part, ZoneType zone) {
        Card source = ability.getHostCard();
        var candidates = CardLists.getValidCards(player.getCardsIn(zone), part.getType().split(";"), player, source, ability);
        if (part instanceof CostExile) {
            candidates.remove(source);
            candidates.removeIf(CardPredicates.canExiledBy(ability, false).negate());
        } else if (part instanceof CostSacrifice) {
            candidates.removeIf(CardPredicates.canBeSacrificedBy(ability, false).negate());
            if (candidates.stream().anyMatch(card -> canBeSpentForMana(player, card)) && !floatingManaCanPay(ability, player)) {
                candidates.removeIf(card -> canBeSpentForMana(player, card));
            }
        }
        return candidates;
    }

    private static boolean floatingManaCanPay(SpellAbility spell, Player player) {
        var cost = ComputerUtilMana.calculateManaCost(spell.getPayCosts(), spell, player, true, 0, false);
        var pool = player.getManaPool();
        var spent = new ArrayList<Mana>();
        try {
            return pool.payManaCostFromPool(cost, spell, false, spent);
        } finally {
            // Forge's pool probe does not refund partial payments on its own.
            pool.refundMana(spent);
        }
    }

    private static boolean canBeSpentForMana(Player player, Card reserved) {
        // shortcut: float mana first if a mana ability could consume the reserved permanent; a source-aware payment UI can remove this check.
        for (Card source : player.getCardsIn(ZoneType.Battlefield, ZoneType.Command)) {
            for (SpellAbility mana : source.getManaAbilities()) {
                if (mana.getPayCosts() == null || (source.isTapped() && mana.getPayCosts().hasTapCost())) continue;
                for (CostPart cost : mana.getPayCosts().getCostParts()) {
                    boolean consumesPermanent = cost instanceof CostSacrifice || cost instanceof CostReturn
                        || cost instanceof CostExile exile && exile.getFrom().contains(ZoneType.Battlefield);
                    if (consumesPermanent && (!cost.payCostFromSource() || source.equals(reserved))) return true;
                }
            }
        }
        return false;
    }

    private static SpellAbility chooseCastPayment(Game game, Player player, SpellAbility ability) {
        if (!ability.isSpell()) return ability;
        var costs = ability.getPayCosts().getCostParts();
        for (int index = 0; index < costs.size(); index++) {
            CostPart part = costs.get(index);
            ZoneType zone = cardPaymentZone(part);
            if (zone == null) continue;
            var candidates = cardPaymentCandidates(ability, player, part, zone);
            int count = part.convertAmount();
            if (candidates.size() < count) return null;
            var selected = chooseCards(game, player, candidates, count, count, "Pay cost · " + ability.getHostCard().getName()
                + " · " + ability.getPayCosts(), true);
            if (selected == null) return null;
            var cast = ability.copy();
            cast.getPayCosts().getCostParts().set(index, bindCardPayment(cast, part, selected));
            return cast;
        }
        return ability;
    }

    // Keep Forge's normal cost checks, stack handling and zone-change triggers. Only replace its AI card selection.
    private static CostPart bindCardPayment(SpellAbility cast, CostPart part, CardCollection cards) {
        var payment = PaymentDecision.card(cards);
        if (part instanceof CostExile exile) {
            ZoneType from = exile.getFrom().get(0);
            return new CostExile(part.getAmount(), part.getType(), part.getTypeDescription(), from) {
                @SuppressWarnings("unchecked")
                @Override public <T> T accept(ICostVisitor<T> visitor) {
                    if (!(visitor instanceof AiCostDecision decision)) return super.accept(visitor);
                    return decision.getPlayer().getCardsIn(from).containsAll(cards) ? (T) payment : null;
                }
            };
        }
        if (part instanceof CostSacrifice) {
            return new CostSacrifice(part.getAmount(), part.getType(), part.getTypeDescription()) {
                @SuppressWarnings("unchecked")
                @Override public <T> T accept(ICostVisitor<T> visitor) {
                    if (!(visitor instanceof AiCostDecision decision)) return super.accept(visitor);
                    Player payer = decision.getPlayer();
                    return cardPaymentCandidates(cast, payer, this, ZoneType.Battlefield).containsAll(cards) ? (T) payment : null;
                }
            };
        }
        return new CostReturn(part.getAmount(), part.getType(), part.getTypeDescription()) {
            @SuppressWarnings("unchecked")
            @Override public <T> T accept(ICostVisitor<T> visitor) {
                if (!(visitor instanceof AiCostDecision decision)) return super.accept(visitor);
                return decision.getPlayer().getCardsIn(ZoneType.Battlefield).containsAll(cards) ? (T) payment : null;
            }
        };
    }

    private static boolean canAnnounce(Game game, Player player, SpellAbility ability) {
        return ability.canPlay() && supportedCost(ability) && hasTargets(game, ability)
            && canPay(ability, player, minimumX(ability)) && canChooseModes(game, ability);
    }

    private static Map<String, SpellAbility> optionalCasts(Game game, Player player, SpellAbility ability) {
        var casts = new LinkedHashMap<String, SpellAbility>();
        Card source = ability.getHostCard();
        if (!ability.isSpell() || !(source.hasKeyword(Keyword.KICKER) || source.hasKeyword(Keyword.BUYBACK))) return casts;
        // shortcut: only ordinary mana Kicker/Buyback; escalating, repeated and non-mana costs need dedicated payment choices.
        var options = GameActionUtil.getOptionalCostValues(ability).stream()
            .filter(value -> (value.getType() == OptionalCost.Kicker1 || value.getType() == OptionalCost.Kicker2
                || value.getType() == OptionalCost.Buyback) && value.getCost().isOnlyManaCost()).toList();
        if (options.size() > 3) return casts;
        for (int bits = 1; bits < (1 << options.size()); bits++) {
            var selected = new ArrayList<OptionalCostValue>();
            for (int i = 0; i < options.size(); i++) if ((bits & (1 << i)) != 0) selected.add(options.get(i));
            var cast = GameActionUtil.addOptionalCosts(ability, selected);
            if (canAnnounce(game, player, cast)) {
                String label = String.join(" + ", selected.stream().map(OptionalCostValue::toString).toList());
                casts.put("Cast with " + label, cast);
            }
        }
        return casts;
    }

    private static SpellAbility chooseOptionalCast(Game game, Player player, SpellAbility ability) {
        var variants = optionalCasts(game, player, ability);
        if (variants.isEmpty()) return ability;
        var choices = new LinkedHashMap<String, SpellAbility>();
        var labels = new LinkedHashMap<String, String>();
        if (canAnnounce(game, player, ability)) {
            choices.put("normalCast", ability);
            labels.put("normalCast", "Cast without optional costs");
        }
        variants.forEach((label, cast) -> {
            String key = "optional:" + choices.size();
            choices.put(key, cast);
            labels.put(key, label + " · Total " + cast.getPayCosts().toSimpleString());
        });
        labels.put("cancel", "Cancel");
        return choices.get(awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
            "Optional costs · " + choiceName(ability.getHostCard()), List.of())));
    }

    private static boolean chooseX(Game game, Player player, SpellAbility ability) {
        var labels = new LinkedHashMap<String, String>();
        int min = minimumX(ability);
        for (int x = min; x <= 99 && canPay(ability, player, x); x++) {
            labels.put("x:" + x, "X = " + x);
        }
        labels.put("cancel", "Cancel");
        String action = awaitDecision(view(game, player, "castX", new ArrayList<>(labels.keySet()), labels,
            "Choose X · " + ability.getHostCard().getName(), List.of()));
        if ("cancel".equals(action)) return false;
        ability.setXManaCostPaid(Integer.parseInt(action.substring(2)));
        return true;
    }

    private static CostPayLife lifeXCost(SpellAbility ability) {
        if (ability.costHasManaX() || !"Count$xPaid".equals(ability.getSVar("X")) || ability.hasParam("XAlternative")) return null;
        CostPayLife life = null;
        for (CostPart part : ability.getPayCosts().getCostParts()) {
            if (part instanceof CostPartMana) continue;
            if (life != null || !(part instanceof CostPayLife payment) || !"X".equals(payment.getAmount())) return null;
            life = payment;
        }
        return life;
    }

    private static boolean chooseLifeX(Game game, Player player, SpellAbility ability, CostPayLife cost) {
        int maximum = cost.getMaxAmountX(ability, player, false);
        String action = awaitDecision(view(game, player, "castX", List.of("x:0", "cancel"),
            Map.of("x:0", "Pay 0 life", "cancel", "Cancel"),
            "Choose X · " + choiceName(ability.getHostCard()) + " · Life to pay (0–" + maximum + ")", List.of(),
            maximum > 0 ? maximum : null));
        if ("cancel".equals(action)) return false;
        ability.setXManaCostPaid("x:0".equals(action) ? 0 : Integer.parseInt(action.substring(7)));
        return canPay(ability, player, 0);
    }

    private static boolean chooseManaColor(Game game, Player player, SpellAbility ability) {
        var mana = ability.getManaPart();
        // shortcut: plain "any one color" abilities; combinations and reflected mana need their own choices.
        if (!ability.isManaAbility() || mana == null || !"Any".equals(mana.getOrigProduced())) return true;
        var labels = new LinkedHashMap<String, String>();
        for (byte color : MagicColor.WUBRG) {
            String symbol = MagicColor.toShortString(color);
            labels.put("mana:" + symbol, MagicColor.toLongString(color) + " (" + symbol + ")");
        }
        labels.put("cancelMana", "Cancel activation");
        String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
            "Choose mana color · " + choiceName(ability.getHostCard()), List.of()));
        if ("cancelMana".equals(action)) return false;
        mana.setExpressChoice(action.substring("mana:".length()));
        return true;
    }

    private static String description(GameObject object) {
        if (object instanceof SpellAbility spell) return spell.getHostCard().getName();
        if (object instanceof Card card && card.isFaceDown()) return "Face down";
        return object.toString();
    }

    private static boolean canChooseModes(Game game, SpellAbility ability) {
        if (ability.getApi() != ApiType.Charm) return true;
        Card source = ability.getHostCard();
        // shortcut: special choosers and nonstandard mode counts need separate announcement steps.
        if (ability.isEntwine() || ability.hasParam("Pawprint") || ability.hasParam("Random") || ability.hasParam("Chooser")
                || ability.hasParam("Optional")) {
            return false;
        }
        if (!source.hasKeyword(Keyword.SPREE) && !source.hasKeyword(Keyword.TIERED)
                && ability.getAdditionalAbilityList("Choices").stream().anyMatch(mode -> mode.hasParam("ModeCost"))) return false;
        int min = modeCount(ability, "MinCharmNum", ability.getParamOrDefault("CharmNum", "1"));
        var options = availableModes(game, ability);
        int available = modeCosts(ability) ? (int) options.stream()
            .filter(mode -> payableModes(ability, ability.getActivatingPlayer(), List.of(mode)) != null).count() : options.size();
        return min == 0 || (ability.hasParam("CanRepeatModes") ? available > 0 : available >= min);
    }

    private static int modeCount(SpellAbility ability, String key, String fallback) {
        return AbilityUtils.calculateAmount(ability.getHostCard(), ability.getParamOrDefault(key, fallback), ability);
    }

    private static List<AbilitySub> availableModes(Game game, SpellAbility ability) {
        return CharmEffect.makePossibleOptions(ability).stream()
            .filter(mode -> supportedTargets(mode) && hasTargets(game, mode)).toList();
    }

    private static String modeLabel(SpellAbility ability) {
        String cost = ability.hasParam("ModeCost") ? "+" + new Cost(ability.getParam("ModeCost"), false).toSimpleString() + " · " : "";
        return cost + ability.getParamOrDefault("SpellDescription", ability.toUnsuppressedString())
            .replace("CARDNAME", ability.getHostCard().getName());
    }

    private static boolean modeCosts(SpellAbility ability) {
        Card source = ability.getHostCard();
        return source.hasKeyword(Keyword.ESCALATE) || source.hasKeyword(Keyword.SPREE) || source.hasKeyword(Keyword.TIERED);
    }

    private static void chainModes(SpellAbility ability, List<AbilitySub> modes) {
        CharmEffect.chainAbilities(ability, modes);
        if (!modes.isEmpty() && ability.getHostCard().hasKeyword(Keyword.ESCALATE)) {
            // Forge reads the mode number from the final step, which can be a nested effect.
            ability.getTailAbility().setSVar("CharmOrder", Integer.toString(modes.size()));
        }
    }

    private static CardCollection modalDiscards(SpellAbility ability, Player player) {
        var candidates = new CardCollection(player.getCardsIn(ZoneType.Hand));
        candidates.remove(ability.getHostCard());
        candidates.removeIf(card -> !card.canBeDiscardedBy(ability, false));
        return candidates;
    }

    // shortcut: support mana and one plain discard cost; other mode payments need their own selectors.
    private static Cost checkedModeCost(SpellAbility ability, Player player) {
        Cost adjusted = CostAdjustment.adjust(ability.getPayCosts(), ability, false);
        if (adjusted.getTotalMana().countX() > ability.getPayCosts().getTotalMana().countX()) return null;
        int discards = 0;
        for (CostPart part : adjusted.getCostParts()) {
            if (part instanceof CostPartMana) continue;
            if (!(part instanceof CostDiscard) || !"Card".equals(part.getType())
                    || part.convertAmount() == null || part.convertAmount() < 1 || discards != 0) return null;
            discards = part.convertAmount();
        }
        return (discards == 0 || discards <= modalDiscards(ability, player).size())
            && adjusted.canPay(ability, player, false) && ComputerUtilMana.canPayManaCost(ability, player, 0, false) ? adjusted : null;
    }

    private static Cost payableModes(SpellAbility ability, Player player, List<AbilitySub> selected) {
        var copy = ability.copy(ability.getHostCard(), false, true);
        copy.setSubAbility(null);
        chainModes(copy, new ArrayList<>(selected));
        return checkedModeCost(copy, player);
    }

    private static ModePlan chooseModes(Game game, Player player, SpellAbility ability) {
        var options = availableModes(game, ability);
        var selected = new ArrayList<AbilitySub>();
        boolean repeat = ability.hasParam("CanRepeatModes");
        int max = modeCount(ability, "CharmNum", "1");
        int min = modeCount(ability, "MinCharmNum", ability.getParamOrDefault("CharmNum", "1"));
        boolean paidModes = modeCosts(ability);
        if (!repeat) max = Math.min(max, options.size());
        if (options.isEmpty()) max = 0;
        if (min > max) return null;
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            if (selected.size() < max) for (int i = 0; i < options.size(); i++) {
                var mode = options.get(i);
                if (!repeat && selected.contains(mode)) continue;
                if (paidModes) {
                    var next = new ArrayList<>(selected);
                    next.add(mode);
                    if (payableModes(ability, player, next) == null) continue;
                }
                labels.put("mode:" + i, modeLabel(mode));
            }
            if (!selected.isEmpty()) labels.put("undoMode", "Undo last mode");
            Cost currentCost = paidModes ? payableModes(ability, player, selected) : null;
            if (selected.size() >= min && (!paidModes || currentCost != null)) labels.put("confirmModes", "Confirm modes");
            labels.put("cancel", "Cancel");
            String count = min == max ? String.valueOf(min) : min + "–" + max;
            String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                "Choose " + count + " mode(s) · " + ability.getHostCard().getName() + " · " + selected.size() + " selected"
                    + (currentCost == null ? "" : " · Cost: " + currentCost.toSimpleString()),
                selected.stream().map(NovaForge::modeLabel).toList()));
            if ("cancel".equals(action)) return null;
            if ("confirmModes".equals(action)) break;
            if ("undoMode".equals(action)) selected.removeLast();
            else selected.add(options.get(Integer.parseInt(action.substring("mode:".length()))));
        }

        // Forge orders the modes as printed, not in click order. Copy each occurrence for repeatable modes.
        var modes = new ArrayList<AbilitySub>();
        for (AbilitySub mode : selected) modes.add((AbilitySub) mode.copy(player));
        ability.setSubAbility(null);
        chainModes(ability, modes);
        SpellAbility announced = ability.getSubAbility();
        for (AbilitySub mode : modes) {
            for (SpellAbility step = mode; step != null; step = step.getSubAbility(), announced = announced.getSubAbility()) {
                if (!step.usesTargeting()) continue;
                if (!chooseTargets(game, player, announced, modeLabel(mode))) return null;
                if (step.isDividedAsYouChoose()) step.clearTargets();
                step.setTargets(announced.getTargets());
            }
        }
        CardCollection discards = null;
        if (paidModes) {
            Cost cost = checkedModeCost(ability, player);
            if (cost == null) return null;
            for (CostPart part : cost.getCostParts()) if (part instanceof CostDiscard) {
                int count = part.convertAmount();
                discards = chooseCards(game, player, modalDiscards(ability, player), count, count,
                    "Pay cost · " + ability.getHostCard().getName() + " · " + part, true);
                if (discards == null) return null;
            }
            if (!modes.isEmpty() && ability.getHostCard().hasKeyword(Keyword.ESCALATE)) {
                var last = modes.getLast();
                if (last.getTailAbility() != last) last.getTailAbility().setSVar("CharmOrder", Integer.toString(modes.size()));
            }
        }
        ability.setSubAbility(null);
        return new ModePlan(modes, discards);
    }

    private static boolean chooseTargets(Game game, Player player, SpellAbility ability, String detail) {
        return chooseTargets(game, player, ability, detail, false);
    }

    private static boolean chooseTargets(Game game, Player player, SpellAbility ability, String detail, boolean trigger) {
        ability.clearTargets();
        if (ability.getMaxTargets() == 0) return ability.isTargetNumberValid();
        SpellAbility root = ability.getRootAbility();
        Integer total = ability.getDividedValue();
        boolean single = ability.getMinTargets() == 1 && ability.getMaxTargets() == 1;
        while (true) {
            int maxTargets = total == null ? ability.getMaxTargets() : Math.min(ability.getMaxTargets(), Math.max(0, total));
            var candidates = ability.getTargets().size() < maxTargets ? targets(game, ability) : Map.<String, GameObject>of();
            if (ability.getTargets().isEmpty() && ability.getMinTargets() == 2 && !candidates.isEmpty()) {
                var possible = List.copyOf(candidates.values());
                candidates.values().removeIf(card -> maxTargets < 2 || !hasSecondTarget(ability, card, possible));
            }
            if (trigger && candidates.isEmpty() && ability.getTargets().isEmpty()) return ability.isTargetNumberValid();
            var names = new LinkedHashMap<String, String>();
            candidates.forEach((key, target) -> names.put(key, description(target)));
            if (!ability.getTargets().isEmpty()) names.put("undoChoice", "Undo last target");
            if (ability.isTargetNumberValid() && (trigger || canPay(root, player, 0))) {
                names.put("confirmTargets", trigger && ability.getTargets().isEmpty() ? "Choose no targets" : "Confirm targets");
            }
            boolean blocked = names.isEmpty();
            if (!trigger) names.put("cancel", "Cancel");
            String count = single ? "" : " · " + ability.getTargets().size() + " selected (" + ability.getMinTargets() + "–" + maxTargets + ")";
            String action = awaitDecision(view(game, player, "target", new ArrayList<>(names.keySet()), names,
                "Choose target" + (single ? "" : "s") + " for " + choiceName(ability.getHostCard()) + count
                    + (detail == null || detail.isBlank() ? "" : " · " + detail)
                    + (total == null ? "" : " · " + Math.max(0, total) + " to divide")
                    + (blocked ? " · No legal selection; cancel to change your choices" : ""),
                ability.getTargets().stream().map(NovaForge::description).toList()));
            if ("cancel".equals(action)) { ability.resetTargets(); return false; }
            if ("undoChoice".equals(action)) {
                ability.getTargets().remove(ability.getTargets().getLast());
                continue;
            }
            if (!"confirmTargets".equals(action)) {
                ability.getTargets().add(candidates.get(action));
                if (!single || !trigger && !canPay(root, player, 0)) continue;
            }
            if (total == null || ability.getTargets().isEmpty()) return true;
            String result = divideAmongTargets(game, player, ability, total, !trigger);
            if (result == null) return true;
            if ("cancel".equals(result)) { ability.resetTargets(); return false; }
        }
    }

    private static String divideAmongTargets(Game game, Player player, SpellAbility ability, int total, boolean canCancel) {
        var chosen = ability.getTargets();
        var amounts = new ArrayList<Integer>();
        var assigned = new ArrayList<String>();
        int left = total;
        for (int i = 0; i < chosen.size(); i++) {
            int max = left - (chosen.size() - i - 1);
            int amount = i == chosen.size() - 1 ? left : 1;
            if (i < chosen.size() - 1 && max > 1) {
                String action = awaitDecision(view(game, player, "effect", canCancel ? List.of("backToTargets", "cancel") : List.of("backToTargets"),
                    Map.of("backToTargets", "Back to targets"), "Assign" + dividedUnit(ability) + " to " + description(chosen.get(i))
                        + " · " + left + " remaining · Target " + (i + 1) + "/" + chosen.size(), assigned, max));
                if (!action.startsWith("amount:")) return action;
                amount = Integer.parseInt(action.substring(7));
            }
            amounts.add(amount);
            assigned.add(description(chosen.get(i)) + " · " + amount);
            left -= amount;
        }
        for (int i = 0; i < chosen.size(); i++) ability.addDividedAllocation(chosen.get(i), amounts.get(i));
        return null;
    }

    private static String dividedUnit(SpellAbility ability) {
        return ability.getApi() == ApiType.DealDamage ? " damage" : ability.getApi() == ApiType.PutCounter ? " counters" : "";
    }

    private static Map<String, GameObject> targets(Game game, SpellAbility ability) {
        var result = new LinkedHashMap<String, GameObject>();
        var restrictions = ability.getTargetRestrictions();
        for (GameEntity entity : restrictions.getAllCandidates(ability)) {
            if (entity instanceof Player p) result.put("target:p:" + p.getId(), p);
            else if (entity instanceof Card c && c.isInZones(List.of(ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command))) {
                result.put("target:c:" + c.getId(), c);
            }
        }
        for (var item : game.getStack()) {
            if (ability.canTarget(item.getSpellAbility())) result.put("target:s:" + item.getId(), item.getSpellAbility());
        }
        result.values().removeIf(ability.getTargets()::contains);
        return result;
    }

    private static void chooseCombat(Game game, Player seat, Player side, Combat combat, boolean attacking) {
        while (true) {
            var edits = new LinkedHashMap<String, Runnable>();
            var labels = new LinkedHashMap<String, String>();
            var selection = new ArrayList<String>();
            if (attacking) {
                for (Card creature : side.getCreaturesInPlay()) {
                    var assigned = combat.getDefenderByAttacker(creature);
                    if (assigned != null) {
                        selection.add("Attacking: " + description(creature) + " → " + description(assigned));
                        String key = "unattack:" + creature.getId();
                        edits.put(key, () -> combat.removeFromCombat(creature));
                        labels.put(key, "Remove " + description(creature));
                    } else for (GameEntity opponent : combat.getDefenders()) {
                        if (!CombatUtil.canAttack(creature, opponent)) continue;
                        String key = "attack:" + creature.getId() + ":" + (opponent instanceof Player ? "p" : "c") + ":" + opponent.getId();
                        edits.put(key, () -> combat.addAttacker(creature, opponent));
                        labels.put(key, description(creature) + " → " + description(opponent));
                    }
                }
            } else {
                var defended = combat.getDefendersControlledBy(side);
                for (Card blocker : side.getCreaturesInPlay()) for (Card attack : combat.getAttackers()) {
                    if (!defended.contains(combat.getDefenderByAttacker(attack))) continue;
                    boolean assigned = combat.isBlocking(blocker, attack);
                    if (!assigned && !CombatUtil.canBlock(attack, blocker, combat)) continue;
                    String key = (assigned ? "unblock:" : "block:") + blocker.getId() + ":" + attack.getId();
                    if (assigned) selection.add("Blocking: " + description(blocker) + " → " + description(attack));
                    edits.put(key, () -> {
                        if (assigned) combat.removeBlockAssignment(attack, blocker);
                        else combat.addBlocker(attack, blocker);
                    });
                    labels.put(key, (assigned ? "Remove block: " : "") + description(blocker) + " → " + description(attack));
                }
            }
            String error = attacking ? (CombatUtil.validateAttackers(combat) ? null : "Choose a legal attack before confirming.")
                : CombatUtil.validateBlocks(combat, side);
            if (error == null) { edits.put("confirmCombat", () -> {}); labels.put("confirmCombat", attacking ? "Confirm attackers" : "Confirm blockers"); }
            if (edits.isEmpty()) throw new IllegalStateException("Forge has no legal combat choices.");
            String action = awaitDecision(view(game, seat, attacking ? "attackers" : "blockers", new ArrayList<>(edits.keySet()), labels,
                error == null ? (attacking ? "Declare attackers" : "Declare blockers") : error, selection));
            if ("confirmCombat".equals(action)) return;
            edits.get(action).run();
        }
    }

    private static int minimumX(SpellAbility ability) {
        return ability.costHasManaX() ? ability.getPayCosts().getCostMana().getXMin() : 0;
    }

    private static boolean canPay(SpellAbility ability, Player player, int extraX) {
        return CostPayment.canPayAdditionalCosts(ability.getPayCosts(), ability, false, player)
            && ComputerUtilMana.canPayManaCost(ability, player, extraX, false);
    }

    private static boolean supportedCost(SpellAbility ability) {
        var cost = ability.getPayCosts();
        if (cost == null) return false;
        if (ability.costHasManaX()) {
            // shortcut: other definitions of X need a separate announcement flow.
            if (!cost.isOnlyManaCost() || !"Count$xPaid".equals(ability.getSVar("X")) || ability.hasParam("XAlternative")) return false;
            ability.setXManaCostPaid(null);
        }
        if (lifeXCost(ability) != null) {
            ability.setXManaCostPaid(0);
            return supportedTargets(ability);
        }
        boolean cardPayment = false;
        for (var part : cost.getCostParts()) {
            if (part instanceof CostPartMana || part instanceof CostTap) continue;
            if (part.convertAmount() != null && (part instanceof CostPayLife ||
                    part.payCostFromSource() && (part instanceof CostSacrifice || part instanceof CostPutCounter ||
                    part instanceof CostRemoveCounter remove && remove.counter != null))) continue;
            // shortcut: one selectable cost on a spell; multiple payments need a joint selection.
            ZoneType zone = cardPaymentZone(part);
            if (ability.isSpell() && !cardPayment && zone != null &&
                    cardPaymentCandidates(ability, ability.getActivatingPlayer(), part, zone).size() >= part.convertAmount()) {
                cardPayment = true;
                continue;
            }
            return false;
        }
        return supportedTargets(ability);
    }

    private static boolean hasTargets(Game game, SpellAbility ability) {
        for (SpellAbility step = ability; step != null; step = step.getSubAbility()) {
            if (!step.usesTargeting() || step.getMinTargets() == 0) continue;
            var available = targets(game, step).values();
            if (available.size() < step.getMinTargets()) return false;
            if (step.getMinTargets() == 2 && step.getTargets().isEmpty()) {
                boolean pair = false;
                for (GameObject first : available) if (hasSecondTarget(step, first, available)) { pair = true; break; }
                if (!pair) return false;
            }
        }
        return true;
    }

    private static boolean hasSecondTarget(SpellAbility step, GameObject first, Collection<GameObject> candidates) {
        TargetChoices before = step.getTargets();
        TargetChoices probe = before.clone();
        probe.add(first);
        step.setTargets(probe);
        try {
            return candidates.stream().anyMatch(second -> !probe.contains(second) && step.canTarget(second));
        } finally {
            step.setTargets(before);
        }
    }

    private static boolean interactiveTriggerTarget(SpellAbility ability) {
        // shortcut: groups requiring more than two targets need a bounded feasibility search.
        if (!ability.usesTargeting() || !ability.getPayCosts().isFree() || ability.getApi() == ApiType.Charm
                || ability.getMinTargets() > 2
                || !supportedTargets(ability)) return false;
        for (SpellAbility step = ability.getSubAbility(); step != null; step = step.getSubAbility()) {
            if (step.usesTargeting()) return false;
        }
        return List.of(ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command, ZoneType.Stack)
            .containsAll(ability.getTargetRestrictions().getZone());
    }

    private static boolean interactiveTriggerModes(SpellAbility ability) {
        // shortcut: special choosers, costs and targets need separate announcement prompts.
        if (ability.getApi() != ApiType.Charm || !ability.getPayCosts().isFree() || ability.usesTargeting()
                || ability.isEntwine() || ability.hasParam("Random") || ability.hasParam("Chooser")
                || ability.hasParam("Optional") || ability.hasParam("Pawprint")) return false;
        for (AbilitySub mode : ability.getAdditionalAbilityList("Choices")) {
            if (mode.hasParam("ModeCost")) return false;
            if (mode.usesTargeting()) {
                if (!interactiveTriggerTarget(mode)) return false;
            } else {
                for (SpellAbility step = mode.getSubAbility(); step != null; step = step.getSubAbility()) {
                    if (step.usesTargeting()) return false;
                }
            }
        }
        return true;
    }

    private static List<AbilitySub> chooseTriggerModes(Game game, Player player, SpellAbility ability,
            List<AbilitySub> possible, int min, int max, boolean repeat) {
        var options = possible.stream().filter(mode -> hasTargets(game, mode)).toList();
        var selected = new ArrayList<AbilitySub>();
        if (!repeat) max = Math.min(max, options.size());
        if (min > max || options.isEmpty() || max == 0) return selected;
        while (true) {
            var labels = new LinkedHashMap<String, String>();
            if (selected.size() < max) for (int i = 0; i < options.size(); i++) {
                var mode = options.get(i);
                if (repeat || !selected.contains(mode)) labels.put("mode:" + i, modeLabel(mode));
            }
            if (!selected.isEmpty()) labels.put("undoMode", "Undo last mode");
            if (selected.size() >= min) labels.put("confirmModes", selected.isEmpty() ? "Skip trigger" : "Confirm modes");
            String action = awaitDecision(view(game, player, "effect", new ArrayList<>(labels.keySet()), labels,
                "Choose " + (min == max ? min : min + "–" + max) + " trigger mode" + (max == 1 ? "" : "s")
                    + " · " + choiceName(ability.getHostCard()),
                selected.stream().map(NovaForge::modeLabel).toList()));
            if ("confirmModes".equals(action)) return selected;
            if ("undoMode".equals(action)) selected.removeLast();
            else {
                selected.add(options.get(Integer.parseInt(action.substring("mode:".length()))));
                if (max == 1) return selected;
            }
        }
    }

    private static boolean chooseTriggerTarget(Game game, Player player, SpellAbility ability, String detail) {
        return chooseTargets(game, player, ability, detail, true);
    }

    private static boolean supportedTargets(SpellAbility ability) {
        // shortcut: distribution at resolution and another player's selections need separate decisions.
        for (SpellAbility step = ability; step != null; step = step.getSubAbility()) {
            if (step.usesTargeting() && (step.hasParam("DividerOnResolution") || step.getTargetRestrictions().isRandomTarget()
                    || step.getTargetRestrictions().isRandomNumTargets() || step.hasParam("TargetingPlayer"))) return false;
        }
        return true;
    }

    private static void play(Setup setup) {
        boolean commander = "commander".equals(setup.format());
        if (!commander && !"cube".equals(setup.format())) throw new IllegalArgumentException("Expected cube or commander.");
        int seats = setup.seats().size();
        if (seats != 2 && !(commander && seats == 4)) throw new IllegalArgumentException("Wrong seat count.");
        var ids = new java.util.HashSet<String>();
        var type = commander ? GameType.Commander : GameType.Constructed;
        var rules = new GameRules(type);
        rules.setGamesPerMatch(1);
        rules.setAppliedVariants(EnumSet.of(type));
        var registered = new ArrayList<RegisteredPlayer>();
        for (Seat seat : setup.seats()) {
            if (seat.id() == null || !seat.id().matches("[A-Za-z0-9_-]{1,80}") || !ids.add(seat.id())) throw new IllegalArgumentException("Invalid seat ID.");
            var deck = new Deck(seat.id());
            int count = 0;
            for (Entry entry : seat.deck()) {
                if (entry.name() == null || entry.name().isBlank() || entry.name().length() > 160 || entry.count() < 1 || entry.count() > 100) throw new DeckError(seat.id(), "Invalid deck entry.");
                count += entry.count();
                if (count > 100) throw new DeckError(seat.id(), "Deck exceeds 100 cards.");
                deck.getMain().add(entry.name(), entry.count());
                if (deck.getMain().countAll() != count) throw new DeckError(seat.id(), "Forge does not recognize " + entry.name() + ".");
            }
            if (commander) {
                if (count != 99 || seat.commander() == null || seat.commander().isBlank()) throw new DeckError(seat.id(), "Expected a commander and 99 main deck cards.");
                var command = deck.getOrCreate(DeckSection.Commander);
                command.add(seat.commander(), 1);
                if (command.countAll() != 1) throw new DeckError(seat.id(), "Forge does not recognize the commander.");
                if (setup.league()) {
                    String problem = DeckFormat.Commander.getDeckConformanceProblem(deck);
                    if (problem != null) throw new DeckError(seat.id(), "Commander deck does not conform: " + problem);
                    var format = FModel.getFormats().getFormat("Commander");
                    if (format == null || !format.isDeckLegal(deck)) {
                        throw new DeckError(seat.id(), "Commander deck includes cards illegal in the installed Forge format.");
                    }
                }
            } else if (count < 40) throw new DeckError(seat.id(), "Cube decks need 40 cards.");
            var player = commander ? RegisteredPlayer.forCommander(deck) : new RegisteredPlayer(deck);
            player.setPlayer(seat.controlled() ? new ConsoleSeat(seat.id()) : GamePlayerUtil.createAiPlayer(seat.id(), registered.size()));
            registered.add(player);
        }
        var match = new Match(rules, registered, "NovaTable");
        var game = match.createGame();
        var played = new PlayedCards(game);
        // Only publish the per-seat map when the server confirms it knows how to filter it.
        handReveals = setup.handReveals() ? new LinkedHashMap<>() : null;
        combatVisibility = new CombatVisibility(game);
        game.subscribeToEvents(played);
        game.subscribeToEvents(combatVisibility);
        match.startGame(game);
        var winner = game.getOutcome().getWinningLobbyPlayer();
        emit(Map.of("type", "finished", "winner", winner == null ? "" : winner.getName(), "plays", played.totals));
    }

    public static void main(String[] args) {
        System.setOut(System.err);
        try {
            String line = INPUT.readLine();
            if (line == null) throw new IllegalArgumentException("Missing match setup.");
            var setup = JSON.fromJson(line, Setup.class);
            GuiBase.setInterface(new GuiDesktop());
            FModel.initialize(null, null);
            if (setup.replaySeed() != null) {
                if (!setup.replaySeed().matches("[0-9a-fA-F]{64}")) throw new IllegalArgumentException("Invalid Forge replay seed.");
                var random = SecureRandom.getInstance("SHA1PRNG", "SUN");
                random.setSeed(HexFormat.of().parseHex(setup.replaySeed()));
                MyRandom.setRandom(random);
                seededReplay = true;
            }
            play(setup);
            System.exit(0);
        } catch (DeckError error) {
            emit(Map.of("type", "error", "deckSeat", error.seat, "message", error.getMessage()));
            System.exit(1);
        } catch (Exception error) {
            emit(Map.of("type", "error", "message", error.toString()));
            System.exit(1);
        }
    }
}
