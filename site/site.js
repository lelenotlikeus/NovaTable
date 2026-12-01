const motion = matchMedia("(prefers-reduced-motion: no-preference)");
const pointer = matchMedia("(hover: hover) and (pointer: fine) and (min-width: 1051px)");
const hero = document.querySelector(".hero");
const meter = document.querySelector(".scroll-meter");

fetch("/updates/latest.json", { cache: "no-store" }).then((response) => {
  if (!response.ok) throw new Error("Release unavailable");
  return response.json();
}).then((release) => {
  if (!/^\d+\.\d+\.\d+$/.test(release.version)) return;
  document.querySelectorAll(".download small").forEach((element) => { element.textContent = `v${release.version}`; });
  const label = document.querySelector(".release-card header b");
  if (label) label.textContent = `v${release.version} · WINDOWS x64`;
}).catch(() => { /* The direct download remains available without release metadata. */ });

let tiltFrame = 0;
hero?.addEventListener("pointermove", (event) => {
  if (!motion.matches || !pointer.matches || event.pointerType !== "mouse") return;
  const { clientX, clientY } = event;
  cancelAnimationFrame(tiltFrame);
  tiltFrame = requestAnimationFrame(() => {
    const bounds = hero.getBoundingClientRect();
    const x = (clientX - bounds.left) / bounds.width - .5;
    const y = (clientY - bounds.top) / bounds.height - .5;
    hero.style.setProperty("--tilt-x", `${x}`);
    hero.style.setProperty("--tilt-y", `${y}`);
  });
});
hero?.addEventListener("pointerleave", () => {
  cancelAnimationFrame(tiltFrame);
  hero.style.removeProperty("--tilt-x");
  hero.style.removeProperty("--tilt-y");
});
document.querySelectorAll("[data-card-tilt]").forEach((card) => {
  card.addEventListener("pointermove", (event) => {
    if (!motion.matches || !pointer.matches || event.pointerType !== "mouse") return;
    const bounds = card.getBoundingClientRect(); const x = (event.clientX - bounds.left) / bounds.width - .5; const y = (event.clientY - bounds.top) / bounds.height - .5;
    card.style.transform = `perspective(1100px) rotateX(${y * -6}deg) rotateY(${x * 7}deg) translateY(-7px)`;
    card.style.setProperty("--spot-x", `${(x + .5) * 100}%`); card.style.setProperty("--spot-y", `${(y + .5) * 100}%`);
  });
  card.addEventListener("pointerleave", () => { card.style.transform = ""; });
});
const shots = {
  table: "A four-player Commander table. Select the image to see it full size.",
  stack: "Read the stack from the top: Counterspell is set to resolve before Lightning Bolt.",
  hand: "Your hand stays in view, with the turn timeline alongside the battlefield.",
};
const lens = document.querySelector(".table-lens");
const screen = document.querySelector(".screen-frame");
const caption = document.querySelector("#table-caption");
if (lens && screen && caption) {
  lens.hidden = false;
  const buttons = [...lens.querySelectorAll("button[data-lens]")];
  for (const button of buttons) button.addEventListener("click", () => {
    const view = button.dataset.lens;
    if (!Object.hasOwn(shots, view)) return;
    screen.dataset.view = view;
    caption.textContent = shots[view];
    for (const control of buttons) control.setAttribute("aria-pressed", String(control === button));
  });
}

if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add("is-visible");
    observer.unobserve(entry.target);
  }), { threshold: .12 });
  document.querySelectorAll(".reveal").forEach((element) => observer.observe(element));
  document.documentElement.classList.add("js-ready");
}
let scrollFrame = 0;
addEventListener("scroll", () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const max = document.documentElement.scrollHeight - innerHeight;
    const depth = hero ? Math.min(1, Math.max(0, scrollY / hero.offsetHeight)) : 0;
    meter?.style.setProperty("transform", `scaleX(${max > 0 ? scrollY / max : 0})`);
    if (motion.matches) hero?.style.setProperty("--hero-travel", String(depth));
  });
}, { passive: true });
