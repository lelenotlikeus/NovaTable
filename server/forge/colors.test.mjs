import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const painter = "Painter's Servant";
const stone = "Grindstone";
const seats = [
  { id: "pilot", controlled: true, deck: [{ name: "Ancient Tomb", count: 22 }, { name: painter, count: 9 }, { name: stone, count: 9 }] },
  { id: "opponent", controlled: true, deck: [{ name: "Wastes", count: 40 }] }
];
let prompts = 0;
let choseBlue = false;
let activated = false;
await new Promise((resolve, reject) => {
  const worker = startForge({ format: "cube", seats }, (event) => {
    try {
      if (event.type === "error") throw new Error(event.message);
      const { type, prompt, seat, choices, players, hands, stack, instruction } = event;
      assert.ok(++prompts <= 450, `Forge did not finish the combo at ${type} / ${event.phase} / turn ${event.turn}`);
      const decide = (action) => {
        assert.ok(choices.includes(action), `${type}: ${action}`);
        worker.decide(prompt, action);
      };
      if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "attackers" || type === "blockers") return decide("confirmCombat");
      if (type === "effect") {
        if (instruction.startsWith("Discard down to")) {
          return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
        }
        assert.equal(seat, "pilot");
        assert.ok(instruction.includes(painter));
        assert.deepEqual(choices, ["color:W", "color:U", "color:B", "color:R", "color:G"]);
        choseBlue = true;
        return decide("color:U");
      }
      const pilot = players.find((player) => player.id === "pilot");
      const opponent = players.find((player) => player.id === "opponent");
      const servant = pilot.battlefield.find((card) => card.name === painter);
      if (servant) {
        assert.ok(choseBlue, "The player must choose the color before Painter's Servant enters");
        assert.deepEqual(servant.chosenColors, ["blue"]);
      }
      if (activated && opponent.libraryCount === 0) {
        assert.ok(opponent.graveyard.length > 2, "Grindstone repeatedly mills cards with the chosen color in common");
        worker.close();
        return resolve();
      }
      if (type === "target") return decide(`target:p:${opponent.forgeId}`);
      assert.equal(type, "priority");
      if (seat !== "pilot" || stack.length || activated) return decide("pass");
      const stoneId = pilot.battlefield.find((card) => card.name === stone)?.id;
      const activate = servant && choices.find((key) => key.startsWith(`activate:${stoneId}:`));
      if (activate) { activated = true; return decide(activate); }
      const play = choices.find((key) => key.startsWith("land:")) || choices.find((key) => key.startsWith("cast:") &&
        hands.pilot.some(({ id, name }) => key.startsWith(`cast:${id}:`) && (name === painter ? !servant : !stoneId)));
      decide(play || "pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge duel: Painter's Servant offers the five colors, publishes the chosen color, and Grindstone mills the full opposing library.");
