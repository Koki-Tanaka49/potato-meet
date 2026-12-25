import { drawCharacter, loadAssets, type Assets } from "../character";
import { DEFAULT_VARIANT, isPotatoVariant, type FaceMotion, type PotatoVariant } from "../types";

const canvas = document.querySelector<HTMLCanvasElement>("#selection-preview")!;
const play = document.querySelector<HTMLButtonElement>("#play-demo")!;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const idle = { roll: 0, yaw: 0, pitch: 0, sway: 0, aperture: 0.55, smile: 0.45, blink: 0 };
const sproutIdle = { ...idle, aperture: 0, smile: 0 };
let assets: Assets;
let variant: PotatoVariant = DEFAULT_VARIANT;
let sunglasses = false;
let playing = false;

function paint(
  target: HTMLCanvasElement, style: PotatoVariant, shades: boolean,
  pose?: Partial<Omit<FaceMotion, "mouthOpen"> & { sway: number }>
): void {
  const ctx = target.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  const motion = { ...(style === "sprout" ? sproutIdle : idle), ...pose };
  const body = assets.bodies[style];
  const thumbnail = target !== canvas;
  const height = thumbnail ? 92 : 292;
  const width = height * body.naturalWidth / body.naturalHeight;
  ctx.clearRect(0, 0, target.width, target.height);
  drawCharacter(ctx, assets, style, shades, {
    x: target.width / 2, y: thumbnail ? target.height / 2 : 240,
    width, height, ...motion, mouthOpen: motion.aperture > 0
  });
}

export function updatePreview(style: PotatoVariant, shades: boolean): void {
  variant = style;
  sunglasses = shades;
  if (assets) paint(canvas, variant, sunglasses);
}

canvas.addEventListener("pointermove", (event) => {
  if (!assets || playing || reducedMotion.matches) return;
  const x = event.offsetX / canvas.clientWidth * 2 - 1;
  const y = event.offsetY / canvas.clientHeight * 2 - 1;
  paint(canvas, variant, sunglasses, { yaw: x * 32, roll: x * 10, pitch: y * 23 });
});

canvas.addEventListener("pointerleave", () => {
  if (assets && !playing) paint(canvas, variant, sunglasses);
});

play.addEventListener("click", () => {
  if (playing) return;
  playing = true;
  play.querySelector("span")!.textContent = "Playing…";
  const start = performance.now();
  function animate(now: number): void {
    const t = Math.max(0, now - start) / 2400;
    if (t >= 1) {
      playing = false;
      play.querySelector("span")!.textContent = "Try motion";
      paint(canvas, variant, sunglasses);
      return;
    }
    const phase = t * Math.PI * 2;
    const turn = reducedMotion.matches ? 0 : Math.sin(phase);
    const tilt = reducedMotion.matches ? 0 : Math.sin(phase * 2);
    const grin = Math.max(0, 1 - Math.abs(t - 0.7) * 5);
    const base = variant === "sprout" ? sproutIdle : idle;
    const openness = variant === "sprout" ? -Math.cos(phase * 4) : Math.cos(phase * 4);
    paint(canvas, variant, sunglasses, {
      yaw: turn * 28, roll: turn * 14, pitch: tilt * 18, sway: tilt * 11,
      smile: base.smile + grin * (1 - base.smile),
      blink: Math.max(0, 1 - Math.abs(t - 0.22) * 13),
      aperture: Math.max(0, openness * idle.aperture + 0.4 * Math.sin(phase * 1.5))
    });
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
});

void loadAssets().then((loaded) => {
  assets = loaded;
  for (const option of document.querySelectorAll<HTMLInputElement>("input[name='potato-variant']")) {
    if (isPotatoVariant(option.value)) paint(option.labels![0]!.querySelector("canvas")!, option.value, false);
  }
  paint(canvas, variant, sunglasses);
  play.disabled = false;
}).catch(() => {
  document.getElementById("preview-error")!.hidden = false;
});
