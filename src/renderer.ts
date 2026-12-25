import { drawCharacter, loadAssets, type Assets } from "./character";
import type { OverlayPose, PotatoVariant } from "./types";

export class PotatoRenderer {
  private variant: PotatoVariant;
  private sunglassesEnabled: boolean;
  private renderCount = 0;
  private drawnCount = 0;

  get potatoCount(): number {
    return this.drawnCount;
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly context: CanvasRenderingContext2D,
    private readonly assets: Assets,
    variant: PotatoVariant,
    sunglassesEnabled: boolean
  ) {
    this.variant = variant;
    this.sunglassesEnabled = sunglassesEnabled;
    this.canvas.dataset.potatoVariant = variant;
  }

  static async create(variant: PotatoVariant, sunglassesEnabled: boolean): Promise<PotatoRenderer> {
    document.getElementById("potato-meet-overlay")?.remove();
    const canvas = document.createElement("canvas");
    canvas.id = "potato-meet-overlay";
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, {
      position: "fixed",
      inset: "0",
      width: "100vw",
      height: "100vh",
      pointerEvents: "none",
      zIndex: "2147483646"
    });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create the rendering canvas.");
    const assets = await loadAssets();
    (document.body ?? document.documentElement).append(canvas);
    const renderer = new PotatoRenderer(
      canvas,
      context,
      assets,
      variant,
      sunglassesEnabled
    );
    renderer.resize();
    return renderer;
  }

  setVariant(variant: PotatoVariant): void {
    this.variant = variant;
    this.canvas.dataset.potatoVariant = variant;
  }

  setSunglassesEnabled(enabled: boolean): void {
    this.sunglassesEnabled = enabled;
  }

  resize(): void {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(innerWidth * ratio));
    const height = Math.max(1, Math.round(innerHeight * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  draw(poses: OverlayPose[]): void {
    this.context.clearRect(0, 0, innerWidth, innerHeight);
    let staticCount = 0;
    let openMouthCount = 0;
    for (const pose of poses) {
      if (pose.isStatic) staticCount += 1;
      if (pose.mouthOpen) openMouthCount += 1;
    }
    for (const pose of poses) this.drawPotato(pose);
    this.drawnCount = poses.length;
    this.renderCount += 1;
    this.canvas.dataset.potatoCount = String(poses.length);
    this.canvas.dataset.staticCount = String(staticCount);
    this.canvas.dataset.openMouthCount = String(openMouthCount);
    this.canvas.dataset.sunglassesCount = String(this.sunglassesEnabled ? poses.length : 0);
    this.canvas.dataset.renderCount = String(this.renderCount);
  }

  private drawPotato(pose: OverlayPose): void {
    const { context } = this;
    const visibleBottomPadding = Math.min(48, pose.tile.height * 0.18);
    const bottomSafeLeft = Math.min(140, pose.tile.width * 0.36);
    const bottomSafeRight = Math.min(80, pose.tile.width * 0.2);
    context.save();
    context.beginPath();
    context.rect(pose.tile.x, pose.tile.y, pose.tile.width, Math.max(0, pose.tile.height - visibleBottomPadding));
    context.rect(
      pose.tile.x + bottomSafeLeft,
      pose.tile.y + pose.tile.height - visibleBottomPadding,
      Math.max(0, pose.tile.width - bottomSafeLeft - bottomSafeRight),
      visibleBottomPadding
    );
    context.clip();
    drawCharacter(context, this.assets, this.variant, this.sunglassesEnabled, pose);
    context.restore();
  }

  destroy(): void {
    this.context.clearRect(0, 0, innerWidth, innerHeight);
    this.canvas.remove();
  }
}
