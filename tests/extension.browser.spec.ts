import { expect, test, chromium, type Page, type Worker } from "@playwright/test";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import os from "node:os";
import sharp from "sharp";
import path from "node:path";
import type { ExtensionStateResponse } from "../src/types";

async function sendToMeet(worker: Worker, enabled: boolean): Promise<void> {
  await worker.evaluate(async (nextEnabled) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("模擬Meetタブが見つかりません。");
    await chrome.tabs.sendMessage(tab.id, { type: "POTATO_SET_ENABLED", enabled: nextEnabled });
  }, enabled);
}

async function getMeetState(worker: Worker): Promise<ExtensionStateResponse> {
  return worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("模擬Meetタブが見つかりません。");
    return chrome.tabs.sendMessage(tab.id, { type: "POTATO_GET_STATE" });
  });
}

// Run the bundled model on four synthetic camera frames. Measure the actual drawing
// rather than exposing a participant's blink or smile scores on the Meet page.
async function checkExpressions(page: Page, worker: Worker): Promise<void> {
  const sheet = await readFile("tests/fixtures/expressions.png");
  await worker.evaluate(() => chrome.storage.local.set({ potatoVariant: "sprout", sunglassesEnabled: false }));
  await page.route("https://meet.google.com/mock-potato-room", (route) => route.fulfill({
    contentType: "text/html",
    body: '<body style="margin:0"><div data-participant-id="test" style="width:500px;height:500px"><video width="500" height="500" autoplay muted playsinline></video></div>'
  }));
  await page.reload();
  await page.evaluate(async (source) => {
    const video = document.querySelector("video")!;
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext("2d")!;
    const side = image.width / 2;
    function draw() {
      const i = Number(video.dataset.expression ?? 0);
      ctx.drawImage(image, i % 2 * side, Math.floor(i / 2) * side, side, side, 0, 0, 512, 512);
      requestAnimationFrame(draw);
    }
    video.srcObject = canvas.captureStream(12);
    draw();
    await video.play();
  }, `data:image/png;base64,${sheet.toString("base64")}`);
  const overlay = page.locator("#potato-meet-overlay");
  await sendToMeet(worker, true);
  await expect(overlay).toHaveAttribute("data-potato-count", "1", { timeout: 10_000 });

  // The left eye and mouth each stay inside a fixed region in these aligned portraits.
  async function inkExtent(color: readonly number[], x: number, y: number, width: number, height: number) {
    const area = await page.screenshot({ clip: { x, y, width, height } });
    const rgb = await sharp(area).removeAlpha().raw().toBuffer();
    let left = width, right = -1, top = height, bottom = -1;
    for (let i = 0; i < width * height; i++) {
      // Match the drawn face, excluding dimples and antialiased edges.
      if (color.some((channel, j) => Math.abs(rgb[i * 3 + j]! - channel) > 4)) continue;
      left = Math.min(left, i % width);
      right = Math.max(right, i % width);
      top = Math.min(top, Math.floor(i / width));
      bottom = Math.max(bottom, Math.floor(i / width));
    }
    if (right < 0) return { width: 0, height: 0 };
    return { width: right - left + 1, height: bottom - top + 1 };
  }

  const change = (index: number) => page.locator("video").evaluate((video, i) => {
    video.dataset.expression = String(i);
  }, index);
  const colors = {
    sprout: [57, 32, 18],
    classic: [50, 25, 12],
    sweet: [255, 241, 198],
    purple: [246, 231, 255]
  };
  for (const [variant, color] of Object.entries(colors)) {
    await worker.evaluate(potatoVariant => chrome.storage.local.set({ potatoVariant }), variant);
    await expect(overlay).toHaveAttribute("data-potato-variant", variant);
    // Sprout reserves space for leaves, so its face is smaller in the same tile.
    const sprout = variant === "sprout";
    const eye = () => sprout ? inkExtent(color, 202, 183, 50, 54) : inkExtent(color, 195, 166, 50, 80);
    const mouth = () => sprout ? inkExtent(color, 215, 247, 85, 83) : inkExtent(color, 195, 248, 124, 102);
    const neutral = async () => {
      const { width } = await mouth();
      return sprout ? width > 25 && width < 55 : width > 45 && width < 70;
    };

    await expect.poll(async () => (await eye()).height).toBeGreaterThan(sprout ? 28 : 40);
    await expect.poll(neutral).toBe(true);
    await change(1); // A grin widens the mouth even below the jaw-open threshold.
    await expect.poll(async () => (await mouth()).width).toBeGreaterThan(sprout ? 65 : 85);
    await expect(overlay).toHaveAttribute("data-open-mouth-count", "0");
    await change(2);
    await expect.poll(neutral).toBe(true);
    await expect.poll(async () => {
      const { height } = await eye();
      return height > 5 && height < 18;
    }).toBe(true);
    await change(3);
    await expect.poll(async () => (await mouth()).height).toBeGreaterThan(sprout ? 50 : 60);
    await expect(overlay).toHaveAttribute("data-open-mouth-count", "1");
    await change(0);
    await expect(overlay).toHaveAttribute("data-open-mouth-count", "0");
  }
  await sendToMeet(worker, false);
}

for (const mode of ["normal", "csp", "reconnect"] as const) {
const restrictiveCsp = mode !== "normal";
test(`模擬Meetで相手だけに表示し、ON/OFFを繰り返せる (${mode})`, async () => {
  let extensionPath = path.resolve("dist");
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "potato-meet-chrome-"));
  if (mode === "reconnect") {
    extensionPath = path.join(userDataDir, "extension");
    await cp(path.resolve("dist"), extensionPath, { recursive: true });
    const manifest = JSON.parse(await readFile(path.join(extensionPath, "manifest.json"), "utf8"));
    delete manifest.content_scripts; // Model a tab opened before extension installation/update.
    await writeFile(path.join(extensionPath, "manifest.json"), JSON.stringify(manifest));
  }
  const mockTemplate = await readFile(path.resolve("tests/mock-meet.html"), "utf8");
  const portrait = await readFile(path.resolve("tests/fixtures/remote-face-open.png"));
  const mockHtml = mockTemplate.replace(
    "__REMOTE_PORTRAIT_DATA_URL__",
    `data:image/png;base64,${portrait.toString("base64")}`
  );
  const externalRequests: string[] = [];
  const browserErrors: string[] = [];
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-first-run",
      "--disable-default-apps"
    ]
  });

  try {
    await context.route("https://meet.google.com/mock-potato-room", async (route) => {
      await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: mockHtml,
        headers: restrictiveCsp ? {
          // The Blob worker used before 0.3.3 inherits this policy and fails WASM initialization.
          "Content-Security-Policy": "script-src 'self' 'unsafe-inline'; worker-src 'self' blob:;"
        } : {}
      });
    });
    context.on("request", (request) => {
      const url = request.url();
      if (/^https?:/.test(url) && url !== "https://meet.google.com/mock-potato-room") externalRequests.push(url);
    });

    const page = context.pages()[0] ?? await context.newPage();
    page.on("pageerror", (error) => browserErrors.push(error.message));
    await page.goto("https://meet.google.com/mock-potato-room");
    await expect(page.locator("[data-participant-id='remote-aki'] video")).toHaveJSProperty("readyState", 4);

    let worker = context.serviceWorkers()[0];
    worker ??= await context.waitForEvent("serviceworker", { timeout: 15_000 });
    if (mode === "reconnect") {
      await expect(getMeetState(worker)).rejects.toThrow();
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.scripting.executeScript({ target: { tabId: tab!.id! }, files: ["content.js"] });
      });
      expect(await getMeetState(worker)).toMatchObject({ enabled: false });
    }
    // Enabling before a camera is visible must not load MediaPipe yet.
    await page.locator("[data-participant-id='remote-aki']").evaluate((tile) => {
      (tile as HTMLElement).style.display = "none";
    });
    await sendToMeet(worker, true);
    await page.waitForTimeout(900);
    expect(await getMeetState(worker)).toMatchObject({ detectorReady: false, trackedCount: 0 });
    await expect(page.locator('iframe[src$="/face-tracker-host.html"]')).toHaveCount(0);
    await page.locator("[data-participant-id='remote-aki']").evaluate((tile) => {
      (tile as HTMLElement).style.display = "";
    });

    const overlay = page.locator("#potato-meet-overlay");
    await expect(overlay).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => {
      const state = await getMeetState(worker);
      if (state.detectorError) throw new Error(`顔検出の初期化に失敗: ${state.detectorError}`);
      return state.detectorReady;
    }, { timeout: 10_000 }).toBe(true);
    await expect(overlay).toHaveAttribute("data-potato-count", "1", { timeout: 4_000 });
    expect((await getMeetState(worker)).trackedCount).toBe(1);
    if (mode === "reconnect") {
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.scripting.executeScript({ target: { tabId: tab!.id! }, files: ["content.js"] });
      });
      expect(await getMeetState(worker)).toMatchObject({ enabled: true, detectorReady: true });
      await expect(page.locator('iframe[src$="/face-tracker-host.html"]')).toHaveCount(1);
    }
    await expect(overlay).toHaveAttribute("data-static-count", "0", { timeout: 5_000 });
    await expect(overlay).toHaveAttribute("data-open-mouth-count", "1", { timeout: 5_000 });
    await expect(overlay).toHaveAttribute("data-potato-variant", "sprout");
    expect((await getMeetState(worker)).potatoCount).toBe(1);
    await page.screenshot({ path: test.info().outputPath("sprout.png") });
    await expect(overlay).toHaveAttribute("data-sunglasses-count", "0");

    await page.evaluate(async () => {
      const sourceVideo = document.querySelector<HTMLVideoElement>("[data-participant-id='slides'] video");
      if (!sourceVideo?.srcObject) throw new Error("複製元の画面共有映像がありません。");
      const tile = document.createElement("div");
      tile.id = "unmarked-screen-share";
      tile.dataset.participantId = "unknown-content";
      Object.assign(tile.style, {
        position: "fixed",
        left: "20px",
        top: "80px",
        width: "320px",
        height: "180px"
      });
      const video = document.createElement("video");
      Object.assign(video.style, { width: "100%", height: "100%", objectFit: "contain" });
      video.muted = true;
      video.srcObject = sourceVideo.srcObject;
      tile.append(video);
      document.body.append(tile);
      await video.play();
    });
    await expect.poll(async () => (await getMeetState(worker)).trackedCount).toBe(2);
    await page.waitForTimeout(1_200);
    await expect(overlay).toHaveAttribute("data-potato-count", "1");
    await page.locator("#unmarked-screen-share").evaluate((element) => element.remove());
    await expect.poll(async () => (await getMeetState(worker)).trackedCount).toBe(1);

    // A single camera can contain two people; each face needs its own overlay.
    await page.locator("#remote").evaluate((video) => { video.dataset.faces = "2"; });
    await expect(overlay).toHaveAttribute("data-potato-count", "2", { timeout: 10_000 });
    await page.screenshot({ path: test.info().outputPath("two-faces-one-camera.png"), fullPage: true });
    await page.locator("#remote").evaluate((video) => { video.dataset.faces = "4"; });
    await expect(overlay).toHaveAttribute("data-potato-count", "4", { timeout: 10_000 });
    expect(await getMeetState(worker)).toMatchObject({ trackedCount: 1, potatoCount: 4 });
    await page.screenshot({ path: test.info().outputPath("four-faces-one-camera.png"), fullPage: true });
    await page.locator("#remote").evaluate((video) => { delete video.dataset.faces; });
    await expect(overlay).toHaveAttribute("data-potato-count", "1", { timeout: 10_000 });

    const renderCountBefore = Number(await overlay.getAttribute("data-render-count"));
    await page.waitForTimeout(1_000);
    const renderCountAfter = Number(await overlay.getAttribute("data-render-count"));
    // 模擬映像は8fps。映像や配置が変わらない間に60fpsで同じ絵を描き直さない。
    expect(renderCountAfter - renderCountBefore).toBeLessThanOrEqual(15);

    await worker.evaluate(() => chrome.storage.local.set({ sunglassesEnabled: true }));
    await expect(overlay).toHaveAttribute("data-sunglasses-count", "1");
    expect(await worker.evaluate(() => chrome.storage.local.get("sunglassesEnabled"))).toEqual({ sunglassesEnabled: true });
    await page.screenshot({ path: test.info().outputPath("meet.png"), fullPage: true });
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: test.info().outputPath("meet-1280x800.png"), fullPage: true });
    if (originalViewport) await page.setViewportSize(originalViewport);

    await worker.evaluate(() => chrome.storage.local.set({ potatoVariant: "sweet" }));
    await expect(overlay).toHaveAttribute("data-potato-variant", "sweet");
    expect(await worker.evaluate(() => chrome.storage.local.get("potatoVariant"))).toEqual({ potatoVariant: "sweet" });

    await page.evaluate(async () => {
      const sourceVideo = document.querySelector<HTMLVideoElement>("[data-participant-id='remote-aki'] video");
      if (!sourceVideo?.srcObject) throw new Error("複製元の参加者映像がありません。");
      const extras = document.createElement("div");
      extras.id = "performance-test-participants";
      extras.style.position = "fixed";
      extras.style.inset = "0";
      extras.style.pointerEvents = "none";
      for (let index = 0; index < 8; index += 1) {
        const tile = document.createElement("div");
        tile.dataset.participantId = `extra-${index}`;
        Object.assign(tile.style, {
          position: "absolute",
          left: `${20 + (index % 4) * 115}px`,
          top: `${80 + Math.floor(index / 4) * 85}px`,
          width: "104px",
          height: "76px"
        });
        const video = document.createElement("video");
        Object.assign(video.style, { width: "100%", height: "100%", objectFit: "cover" });
        video.muted = true;
        video.srcObject = sourceVideo.srcObject;
        tile.append(video);
        extras.append(tile);
        await video.play();
      }
      document.body.append(extras);
    });
    await expect(overlay).toHaveAttribute("data-potato-count", "8", { timeout: 5_000 });
    await expect.poll(async () => (await getMeetState(worker)).performanceMode).toBe("light");
    expect(await getMeetState(worker)).toMatchObject({ trackedCount: 9, potatoCount: 8 });
    await expect(overlay).toHaveAttribute("data-sunglasses-count", "8");
    await page.locator("#performance-test-participants").evaluate((element) => element.remove());
    await expect(overlay).toHaveAttribute("data-potato-count", "1", { timeout: 10_000 });

    await worker.evaluate(() => chrome.storage.local.set({ sunglassesEnabled: false }));
    await expect(overlay).toHaveAttribute("data-sunglasses-count", "0");
    expect(await worker.evaluate(() => chrome.storage.local.get("sunglassesEnabled"))).toEqual({ sunglassesEnabled: false });

    for (let index = 0; index < 10; index += 1) {
      await sendToMeet(worker, index % 2 === 1);
    }
    await expect(page.locator("#potato-meet-overlay")).toBeVisible();
    await expect(page.locator("#potato-meet-overlay")).toHaveCount(1);
    await expect.poll(async () => (await getMeetState(worker)).detectorReady, { timeout: 10_000 }).toBe(true);

    const started = Date.now();
    await sendToMeet(worker, false);
    await expect(page.locator("#potato-meet-overlay")).toHaveCount(0, { timeout: 1_000 });
    await expect(page.locator('iframe[src$="/face-tracker-host.html"]')).toHaveCount(0);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(externalRequests).toEqual([]);
    expect(browserErrors).toEqual([]);

    await worker.evaluate(() => chrome.storage.local.set({ sunglassesEnabled: true }));

    const extensionId = new URL(worker.url()).host;
    const popup = await context.newPage();
    popup.on("pageerror", (error) => browserErrors.push(error.message));
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    await popup.setViewportSize({ width: 376, height: 600 });
    const preview = popup.locator("#selection-preview");
    const play = popup.getByRole("button", { name: "Try motion" });
    const shades = popup.getByRole("switch", { name: "Sunglasses" });
    const effect = popup.getByRole("switch", { name: "Show potatoes" });
    const fits = () => popup.evaluate(() => document.documentElement.scrollHeight <= innerHeight &&
      document.documentElement.scrollWidth <= innerWidth);
    await expect(popup.getByRole("heading", { name: "Potato Meet" })).toBeVisible();
    await expect(popup.getByRole("radio")).toHaveCount(4);
    await expect(popup.getByRole("radio", { name: "Sweet potato" })).toBeChecked();
    await expect(shades).toBeChecked();
    await expect(preview).toHaveAccessibleName("Sweet potato + sunglasses");
    await expect(play).toBeEnabled();
    await expect(popup.locator("#privacy-note")).toBeVisible();
    await expect(popup.locator("#privacy-note")).toContainText(
      "Visible Meet video, face estimates and tile text are processed on this device, never saved or uploaded."
    );
    await expect(popup.locator("#connection-notice")).toContainText("Open Google Meet");
    await expect(effect).toBeDisabled();
    expect(await fits()).toBe(true);

    // Sample the cheek and outer lens away from the eyes and mouth on the 752 × 436 canvas.
    const colors = () => preview.evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext("2d")!;
      const [r, g, b, a] = ctx.getImageData(346, 265, 1, 1).data;
      const [lens] = ctx.getImageData(340, 225, 1, 1).data;
      // The shaded PNGs have partially transparent interiors (alpha 253).
      return { skin: a! > 245, red: r! - b! > 60, purple: b! - g! > 45, lens: lens! < 70 };
    });
    expect(await colors()).toMatchObject({ skin: true, red: true, purple: false, lens: true });
    await popup.locator(".accessory").click();
    await expect(preview).toHaveAccessibleName("Sweet potato");
    expect((await colors()).lens).toBe(false);
    await popup.locator(".accessory").click();
    await expect(preview).toHaveAccessibleName("Sweet potato + sunglasses");

    // A storage change from another context updates the popup without reopening it.
    await worker.evaluate(() => chrome.storage.local.set({
      potatoVariant: "purple",
      sunglassesEnabled: false
    }));
    await expect(popup.getByRole("radio", { name: "Purple" })).toBeChecked();
    await expect(shades).not.toBeChecked();
    await expect(preview).toHaveAccessibleName("Purple potato");
    expect(await colors()).toMatchObject({ skin: true, purple: true, red: false, lens: false });
    await popup.locator(".options label").filter({ hasText: "Classic" }).click();
    await expect(preview).toHaveAccessibleName("Classic potato");
    await popup.keyboard.press("ArrowLeft");
    await expect(preview).toHaveAccessibleName("Sprout");
    await expect(popup.locator("#selection-summary")).toHaveText("Sprout");
    await popup.locator("main").screenshot({ path: test.info().outputPath("popup.png") });

    const frame = () => preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
    const idle = await frame();
    await play.click();
    await expect.poll(async () => (await frame()) !== idle).toBe(true);
    await expect.poll(async () => (await frame()) === idle).toBe(true);
    await expect(page.locator("#potato-meet-overlay")).toHaveCount(0);
    await expect(page.locator('iframe[src$="/face-tracker-host.html"]')).toHaveCount(0);

    // Keep Meet active while exercising the extension UI in the background tab.
    await page.bringToFront();
    await expect(effect).toBeEnabled();
    await effect.evaluate((el: HTMLInputElement) => el.click());
    await expect(popup.locator("#tracking-status")).toHaveText("1 potato · 1 video · Standard", { timeout: 15_000 });
    await expect(effect).toBeChecked();
    await expect(overlay).toHaveAttribute("data-potato-count", "1");
    await expect(overlay).toHaveAttribute("data-potato-variant", "sprout");
    expect(await fits()).toBe(true);
    await popup.locator("main").screenshot({ path: test.info().outputPath("popup-tracking.png") });
    await shades.evaluate((el: HTMLInputElement) => el.click());
    await expect(overlay).toHaveAttribute("data-sunglasses-count", "1");
    await popup.getByRole("radio", { name: "Classic" }).evaluate((el: HTMLInputElement) => el.click());
    await expect(overlay).toHaveAttribute("data-potato-variant", "classic");
    await effect.evaluate((el: HTMLInputElement) => el.click());
    await expect(popup.locator("#tracking-status")).toBeHidden();
    await expect(overlay).toHaveCount(0);
    if (mode === "normal") await checkExpressions(page, worker);
    expect(externalRequests).toEqual([]);
    expect(browserErrors).toEqual([]);
  } finally {
    await context.close();
    const expectedPrefix = `${os.tmpdir()}${path.sep}potato-meet-chrome-`;
    if (!userDataDir.startsWith(expectedPrefix)) throw new Error("一時Chromeプロファイル以外は削除できません。");
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 2 });
  }
});

}
