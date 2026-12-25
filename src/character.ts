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
    loadImage("sprout.png"),
    loadImage("potato-body.png"),
    loadImage("potato-body-sweet.png"),
    loadImage("potato-body-purple.png"),
    loadImage("leaves.png"),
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

// Coordinates follow the 240 × 254 design grid of the Sprout layers.
function drawSproutFace(ctx: CanvasRenderingContext2D, motion: FaceMotion, glasses: HTMLImageElement | null): void {
  const { smile, blink, aperture } = motion;
  ctx.fillStyle = ctx.strokeStyle = "#392012";
  if (glasses) {
    drawCentered(ctx, glasses, 161, 6 - smile * 4);
  } else {
    // A blink flattens the capsules into short horizontal lids.
    const width = 15 + blink * 4;
    const height = 7 + (1 - blink) * (29 - smile * 8 + aperture * 3);
    const y = 7 + blink * 5 - smile * 2;
    for (const x of [-24, 24]) {
      ctx.beginPath();
      ctx.roundRect(x - width / 2, y - height / 2, width, height, Math.min(width, height) / 2);
      ctx.fill();
    }
  }

  const halfWidth = 14 + smile * 13;
  const top = 45 - smile * 5;
  const curve = 8 + smile * 11;
  ctx.lineWidth = 10;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(-halfWidth, top);
  ctx.quadraticCurveTo(0, top + curve - aperture * 12, halfWidth, top);
  if (aperture > 0) {
    const bottom = top + (curve + aperture * 56) * 2 / 3;
    const side = halfWidth * (1 + 2 * aperture) / 3;
    ctx.bezierCurveTo(side, bottom, -side, bottom, -halfWidth, top);
    ctx.closePath();
    ctx.fill();
  }
  ctx.stroke();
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
    // The stem meets the body at (120, 57) in both layers.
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
