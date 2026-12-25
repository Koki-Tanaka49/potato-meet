import { clamp } from "./geometry";
import type { FaceMotion, PotatoVariant } from "./types";

export interface Assets {
  bodies: Record<PotatoVariant, HTMLImageElement>;
  leaves: HTMLImageElement;
  sunglasses: HTMLImageElement;
}

async function loadImage(path: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = chrome.runtime.getURL(`potato/${path}`);
  await image.decode();
  return image;
}

export async function loadAssets(): Promise<Assets> {
  const [sprout, classic, sweet, purple, leaves, sunglasses] = await Promise.all([
    loadImage("sprout.png"),
    loadImage("potato-body.png"),
    loadImage("potato-body-sweet.png"),
    loadImage("potato-body-purple.png"),
    loadImage("leaves.png"),
    loadImage("sunglasses.png")
  ]);
  return { bodies: { sprout, classic, sweet, purple }, leaves, sunglasses };
}

const faceColors: Record<PotatoVariant, string> = {
  sprout: "#392012",
  classic: "#32190c",
  sweet: "#fff1c6",
  purple: "#f6e7ff"
};

function drawFace(ctx: CanvasRenderingContext2D, motion: FaceMotion, color: string, glasses: HTMLImageElement | null): void {
  const { smile, blink, aperture } = motion;
  ctx.fillStyle = ctx.strokeStyle = color;
  if (glasses) {
    const width = 161;
    const height = width * glasses.naturalHeight / glasses.naturalWidth;
    ctx.drawImage(glasses, -width / 2, 6 - smile * 4 - height / 2, width, height);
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
  } else {
    // Center the face on the tuber and keep the eyes proportional on tall varieties.
    const scale = Math.min(width / 208, height / 254);
    ctx.scale(scale, scale);
    ctx.translate(0, -25);
  }
  drawFace(ctx, pose, faceColors[variant], sunglasses ? assets.sunglasses : null);
  ctx.restore();
}
