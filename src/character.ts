import { clamp } from "./geometry";
import type { FaceMotion, PotatoVariant } from "./types";

export interface Assets {
  bodies: Record<PotatoVariant, HTMLImageElement>;
  leaves: HTMLImageElement;
  sunglasses: HTMLImageElement;
  mouthClosed: HTMLImageElement;
  mouthOpen: HTMLImageElement;
}

async function loadImage(path: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = chrome.runtime.getURL(`potato/${path}`);
  await image.decode();
  return image;
}

export async function loadAssets(): Promise<Assets> {
  const [sprout, classic, sweet, purple, leaves, sunglasses, mouthClosed, mouthOpen] = await Promise.all([
    loadImage("sprout.svg"),
    loadImage("potato-body.png"),
    loadImage("potato-body-sweet.png"),
    loadImage("potato-body-purple.png"),
    loadImage("leaves.svg"),
    loadImage("sunglasses.png"),
    loadImage("mouth-closed.png"),
    loadImage("mouth-open.png")
  ]);
  return { bodies: { sprout, classic, sweet, purple }, leaves, sunglasses, mouthClosed, mouthOpen };
}

function drawCentered(ctx: CanvasRenderingContext2D, image: HTMLImageElement, width: number, y: number, scaleY = 1): void {
  const height = width * image.naturalHeight / image.naturalWidth * scaleY;
  ctx.drawImage(image, -width / 2, y - height / 2, width, height);
}

// Coordinates follow the 240 × 254 viewBox of the sprout illustration.
function drawSproutFace(ctx: CanvasRenderingContext2D, motion: FaceMotion, glasses: HTMLImageElement | null): void {
  const { smile, blink, aperture } = motion;
  const ink = "#492513";
  ctx.strokeStyle = ink;
  ctx.lineCap = "round";
  for (const side of [-1, 1]) {
    ctx.fillStyle = smile > 0.65 ? "#ff8165" : "#ff9769";
    ctx.beginPath();
    ctx.ellipse(side * 65, 42 - smile * 7, 14 + smile * 5, 8 + smile * 2, 0, 0, Math.PI * 2);
    ctx.fill();
    if (glasses) continue;
    const x = side * 44;
    const y = 19 - smile * 4;
    const eyeHeight = (14 + aperture * 2) * (1 - blink) * (1 - smile * smile);
    if (eyeHeight < 4) {
      // Raised arcs for a grin, relaxed lids when the eyes close.
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x - 11, y);
      ctx.quadraticCurveTo(x, y + 8 * blink - 16 * smile, x + 11, y);
      ctx.stroke();
    } else {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.ellipse(x, y, 10.5, eyeHeight, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fffcf1";
      ctx.beginPath();
      ctx.arc(x - 3, y - eyeHeight * 0.35, Math.min(3.7, eyeHeight * 0.33), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (glasses) drawCentered(ctx, glasses, 161, 6 - smile * 4);

  const halfWidth = 14 + smile * 14;
  const top = (glasses ? 42 : 39) - smile * 6;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-halfWidth, top);
  if (aperture > 0) {
    const depth = 9 + aperture * 29;
    ctx.quadraticCurveTo(0, top + smile * 8 - aperture * 8, halfWidth, top);
    ctx.bezierCurveTo(halfWidth, top + depth * 1.32, -halfWidth, top + depth * 1.32, -halfWidth, top);
    ctx.closePath();
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ff8c8b";
    ctx.beginPath();
    ctx.ellipse(0, top + depth * 0.76, halfWidth * 0.55, depth * 0.21, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.quadraticCurveTo(0, top + 10 + smile * 17, halfWidth, top);
    ctx.stroke();
  }
}

export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  assets: Assets,
  variant: PotatoVariant,
  sunglasses: boolean,
  pose: FaceMotion & { x: number; y: number; width: number; height: number; sway: number }
): void {
  const { width, height } = pose;
  const yaw = clamp(pose.yaw / 35, -1, 1);
  const pitch = clamp(pose.pitch / 25, -1, 1);
  const bodyScale = 1 - Math.abs(yaw) * 0.1;
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(clamp(pose.roll, -25, 25) * Math.PI / 180);
  ctx.scale(bodyScale, 1);
  if (variant === "sprout") {
    // The stem meets the body at (120, 57) in both SVG layers.
    const rootY = height * (57 / 254 - 0.5);
    ctx.save();
    ctx.translate(0, rootY);
    ctx.rotate(pose.sway * Math.PI / 180);
    ctx.drawImage(assets.leaves, -width / 2, -height / 2 - rootY, width, height);
    ctx.restore();
  }
  ctx.drawImage(assets.bodies[variant], -width / 2, -height / 2, width, height);
  ctx.translate(yaw * width * 0.1 / bodyScale, pitch * height * 0.06);
  if (variant === "sprout") {
    ctx.scale(width / 240, height / 254);
    drawSproutFace(ctx, pose, sunglasses ? assets.sunglasses : null);
  } else {
    if (sunglasses) drawCentered(ctx, assets.sunglasses, width * 0.68, -height * (0.13 + pitch * 0.015));
    ctx.scale(1 / bodyScale, 1);
    const mouthWidth = width * (0.27 + pose.smile * 0.08 + pose.aperture * 0.03);
    if (pose.aperture > 0) {
      drawCentered(ctx, assets.mouthOpen, mouthWidth, height * 0.2, 0.38 + pose.aperture * 0.72);
    } else {
      drawCentered(ctx, assets.mouthClosed, mouthWidth, height * 0.2);
    }
  }
  ctx.restore();
}
