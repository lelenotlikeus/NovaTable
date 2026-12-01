import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const decks = (cards) => Object.entries(cards).map(([name, count]) => ({ name, count }));
const cases = {
  mana: [{ Island: 22, "Mana Drain": 10, "Mind Stone": 8 }, { Mountain: 22, "Goblin Piker": 18 }],
  ritual: [{ Swamp: 30, "Dark Ritual": 10 }, { Mountain: 40 }],
  oculus: [{ Island: 19, "Thought Scour": 16, "Abhorrent Oculus": 5 }, { Swamp: 40 }],
  prepared: [{ Mountain: 22, "Goblin Glasswright": 18 }, { Swamp: 40 }],
  crab: [{ Swamp: 23, "Crabomination": 10, "Mind Stone": 7 }, { Mountain: 40 }],
  equip: [{ Plains: 20, "Savannah Lions": 10, Bonesplitter: 10 }, { Mountain: 40 }],
};
cases.emerge = cases.crab;

async function run(kind) {
  await new Promise((resolve, reject) => {
    let turns = 0, drain = false, tappedBefore = 0, stone = false, exile = -1, castCrab = false, preparedSpell, preparedCast = false, spentTreasure = false;
    const trace = [];
    const worker = startForge({ format: "cube", replaySeed: "94".repeat(32),
      seats: cases[kind].map((cards, index) => ({ id: index ? "rival" : "pilot", controlled: true, deck: decks(cards) })) }, (state) => {
      try {
        const { type, seat, phase, turn, choices = [], labels = {}, instruction = "", stack = [], selection = [] } = state;
        if (type === "error" || type === "reject" || type === "finished") throw new Error(`${state.message || type}\n${trace.join("\n")}`);
        const decide = (action) => {
          assert.ok(action && choices.includes(action), `${type} ${instruction}: ${action}\n${trace.join("\n")}`);
          assert.ok(worker.decide(state.prompt, action));
        };
        const done = () => { worker.close(); resolve(); };
        const [pilot, rival] = state.players;
        const hand = state.hands[seat];
        const available = (name, cards = hand) => choices.filter((key) => cards.some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
        const activation = (card) => card && choices.find((key) => key.startsWith(`activate:${card.id}:`));
        if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "target") return decide(choices.find((key) => kind === "mana" ? key.startsWith("target:s:") : key === `target:p:${pilot.forgeId}`) ?? choices.find((key) => key.startsWith("target:")));
        if (type === "effect") {
          if (instruction.startsWith("Choose permanents to sacrifice") && (kind === "crab" || kind === "emerge")) {
            throw new Error("Emerge should not ask for a sacrifice outside its selected casting action: " + instruction);
          }
          if (kind === "prepared" && choices.includes("mana:U")) return decide("mana:U");
          if (instruction.startsWith("Pay cost") && kind === "oculus") return decide(selection.length === 6 ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
          if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
          return decide(choices.find((key) => key === "confirmSelection" || key === "declineTrigger" || key === "cancel") ?? choices[0]);
        }
        assert.equal(type, "priority");
        if (turn > 27 || ++turns > 520) throw new Error(`${kind} timed out\n${trace.join("\n")}`);
        if (kind === "mana") {
          if (seat === "pilot" && !drain && stack.some((item) => item.source === "Goblin Piker") && available("Mana Drain")[0]) {
            drain = true; return decide(available("Mana Drain")[0]);
          }
          if (stone && stack.some((item) => item.source === "Mind Stone")) {
            assert.equal(pilot.mana.C ?? 0, 0, "Mana Drain mana should have paid the spell");
            assert.equal(pilot.battlefield.filter((card) => card.tapped).length, tappedBefore, "Pay with the floating mana, not lands");
            return done();
          }
          if (seat === "pilot" && drain && phase === "MAIN1" && !stack.length && pilot.mana.C > 0) {
            assert.equal(pilot.mana.C, 2);
            assert.ok(available("Mind Stone")[0], "Floating mana should be available to cast a spell");
            tappedBefore = pilot.battlefield.filter((card) => card.tapped).length;
            stone = true; return decide(available("Mind Stone")[0]);
          }
        }
        if (kind === "ritual" && pilot.graveyard.some((card) => card.name === "Dark Ritual")) {
          assert.equal(pilot.mana.B, 3, "Resolved mana-producing spells should credit the public pool");
          return done();
        }
        if (kind === "oculus" && exile >= 0 && pilot.battlefield.some((card) => card.name === "Abhorrent Oculus")) {
          assert.equal(pilot.exile.length - exile, 6);
          return done();
        }
        if (kind === "prepared" && preparedCast && seat === "pilot") {
          const treasure = pilot.battlefield.find((card) => /^Treasure(?: Token)?$/.test(card.name));
          if (spentTreasure) {
            assert.equal(pilot.mana.U, 1, "The Treasure should add the chosen mana");
            assert.equal(treasure, undefined);
            assert.ok(!pilot.graveyard.some((card) => /^Treasure(?: Token)?$/.test(card.name)));
            return done();
          }
          if (treasure) {
            assert.ok(!pilot.exile.some((card) => card.id === preparedSpell), "The prepared copy should leave exile after casting");
            assert.ok(!pilot.battlefield.some((card) => card.name === "Goblin Glasswright" && card.prepared));
            spentTreasure = true;
            return decide(activation(treasure));
          }
        }
        if ((kind === "crab" || kind === "emerge") && castCrab && stack.some((item) => item.source === "Crabomination")) {
          assert.equal(pilot.battlefield.some((card) => card.name === "Mind Stone"), kind === "crab",
            "The artifact should be sacrificed only if casting via emerge");
          return done();
        }
        if (kind === "equip" && pilot.battlefield.some((card) => card.name === "Bonesplitter" && card.attachedTo)) {
          const creature = pilot.battlefield.find((card) => card.name === "Savannah Lions");
          assert.equal(pilot.battlefield.find((card) => card.name === "Bonesplitter").attachedTo, creature.id);
          assert.equal(creature.power, 4);
          return done();
        }
        if (seat !== state.activeSeat || phase !== "MAIN1" || stack.length) return decide("pass");
        const land = choices.find((key) => key.startsWith("land:"));
        if (land) return decide(land);
        if (seat === "rival") {
          if (kind === "mana" && !drain && pilot.battlefield.length >= 2 && available("Goblin Piker")[0]) return decide(available("Goblin Piker")[0]);
          return decide("pass");
        }
        trace.push(`${turn}: lands=${pilot.battlefield.length}, graveyard=${pilot.graveyard.length}, pool=${JSON.stringify(pilot.mana)}, exile=${pilot.exile.map(c => c.name)}, choices=${Object.values(labels).slice(0, 22)}`);
        if (trace.length > 10) trace.shift();
        if (kind === "ritual" && available("Dark Ritual")[0]) {
          return decide(available("Dark Ritual")[0]);
        } else if (kind === "oculus") {
          if (pilot.graveyard.length >= 6 && available("Abhorrent Oculus")[0]) { exile = pilot.exile.length; return decide(available("Abhorrent Oculus")[0]); }
          if (available("Thought Scour")[0]) return decide(available("Thought Scour")[0]);
        } else if (kind === "prepared") {
          const prepared = pilot.exile.find((card) => card.name === "Craft with Pride");
          if (prepared && available("Craft with Pride", pilot.exile)[0]) {
            assert.ok(pilot.battlefield.some((card) => card.name === "Goblin Glasswright" && card.prepared));
            preparedSpell = prepared.id;
            preparedCast = true; return decide(available("Craft with Pride", pilot.exile)[0]);
          }
          if (!pilot.battlefield.some((card) => card.name === "Goblin Glasswright") && available("Goblin Glasswright")[0]) return decide(available("Goblin Glasswright")[0]);
        } else if (kind === "crab" || kind === "emerge") {
          const artifact = pilot.battlefield.some((card) => card.name === "Mind Stone");
          if (!artifact && available("Mind Stone")[0]) return decide(available("Mind Stone")[0]);
          const options = available("Crabomination");
          const emerge = options.find((key) => /via emerge.*Mind Stone/i.test(labels[key]));
          const normal = options.find((key) => !/via emerge/i.test(labels[key]));
          if (artifact && emerge && (kind === "emerge" || normal)) {
            castCrab = true; return decide(kind === "emerge" ? emerge : normal);
          }
        } else if (kind === "equip") {
          const creature = pilot.battlefield.find((card) => card.name === "Savannah Lions");
          const equipment = pilot.battlefield.find((card) => card.name === "Bonesplitter");
          if (!creature && available("Savannah Lions")[0]) return decide(available("Savannah Lions")[0]);
          if (!equipment && available("Bonesplitter")[0]) return decide(available("Bonesplitter")[0]);
          if (creature && activation(equipment)) return decide(activation(equipment));
        }
        return decide("pass");
      } catch (error) { worker.close(); reject(error); }
    });
  });
  console.log(`Forge playtest regression passed: ${kind}`);
}

for (const kind of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases)) await run(kind);
