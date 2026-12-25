import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionMessage, ExtensionStateResponse, FaceObservation, OverlayPose } from "../src/types";
import type { MeetVideoCandidate } from "../src/meet-adapter";

const mocks = vi.hoisted(() => ({ scan: vi.fn(), createTracker: vi.fn(), createRenderer: vi.fn() }));
vi.mock("../src/meet-adapter", () => ({ findMeetCandidates: mocks.scan, updateCandidateLayout: () => false }));
vi.mock("../src/face-tracker", () => ({ FaceTracker: { create: mocks.createTracker } }));
vi.mock("../src/renderer", () => ({ PotatoRenderer: { create: mocks.createRenderer } }));
let listener: (message: ExtensionMessage, sender: object, respond: (value: ExtensionStateResponse) => void) => void;
let storageChanged: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void;
const send = (message: ExtensionMessage) => new Promise<ExtensionStateResponse>((resolve) => listener(message, {}, resolve));
const toggle = (enabled: boolean) => send({ type: "POTATO_SET_ENABLED", enabled });
const getState = () => send({ type: "POTATO_GET_STATE" });
const observation: FaceObservation = {
  box: { x: 0.3, y: 0.2, width: 0.3, height: 0.4 }, jawOpen: 0, roll: 0, yaw: 0, pitch: 0, smile: 0, blink: 0
};
function renderer() {
  const draw = vi.fn<(poses: OverlayPose[]) => void>();
  return {
    draw, destroy: vi.fn(), resize: vi.fn(), setVariant: vi.fn(), setSunglassesEnabled: vi.fn(),
    get potatoCount() { return draw.mock.lastCall?.[0].length ?? 0; }
  };
}
function candidate(): MeetVideoCandidate {
  const tile = document.createElement("div");
  const video = document.createElement("video");
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: 1 }) as VideoPlaybackQuality;
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 360 } });
  tile.append(video); document.body.append(tile);
  const rect = { x: 0, y: 0, width: 320, height: 180 };
  return { tile, video, tileRect: rect, videoRect: rect, objectFit: "cover", mirrored: false };
}
async function loadController(get: () => Promise<object>) {
  vi.resetModules();
  delete (globalThis as { potatoMeetInitialized?: boolean }).potatoMeetInitialized;
  vi.stubGlobal("chrome", {
    runtime: { onMessage: { addListener: (callback: typeof listener) => { listener = callback; } } },
    storage: { local: { get }, onChanged: { addListener: (callback: typeof storageChanged) => { storageChanged = callback; } } }
  });
  await import("../src/content");
}
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetAllMocks();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  mocks.scan.mockReturnValue([]);
  mocks.createRenderer.mockResolvedValue(renderer());
  mocks.createTracker.mockResolvedValue({ detect: vi.fn().mockResolvedValue({ readable: true, observations: [] }), close: vi.fn() });
  await loadController(async () => ({}));
});
afterEach(async () => {
  await toggle(false);
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete (globalThis as { potatoMeetInitialized?: boolean }).potatoMeetInitialized;
});

it("does not initialize face tracking until a visible candidate appears", async () => {
  await toggle(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(mocks.createTracker).not.toHaveBeenCalled();
  mocks.scan.mockReturnValue([candidate()]);
  await vi.advanceTimersByTimeAsync(750);
  expect(mocks.createTracker).toHaveBeenCalledOnce();
});

it("does not scan hidden-tab DOM mutations, and resumes on visibility", async () => {
  await toggle(true);
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  document.dispatchEvent(new Event("visibilitychange"));
  const before = mocks.scan.mock.calls.length;
  candidate(); // Even video-related changes must wait while hidden.
  await vi.advanceTimersByTimeAsync(1000);
  expect(mocks.scan).toHaveBeenCalledTimes(before);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(mocks.scan.mock.calls.length).toBeGreaterThan(before);
});

it("continues tracking others when a participant disappears during detection", async () => {
  const first = candidate(), second = candidate();
  mocks.scan.mockReturnValue([first, second]);
  let finish!: (outcome: { readable: boolean; observations: [] }) => void;
  const detect = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue({ readable: true, observations: [] });
  mocks.createTracker.mockResolvedValue({ detect, close: vi.fn() });
  await toggle(true); await vi.advanceTimersByTimeAsync(10);
  expect(detect).toHaveBeenCalledOnce();
  first.tile.remove(); mocks.scan.mockReturnValue([second]);
  await vi.advanceTimersByTimeAsync(750);
  finish({ readable: true, observations: [] });
  await vi.advanceTimersByTimeAsync(200);
  expect(detect).toHaveBeenCalledWith(second.video, 256);
});

it("an old renderer load cannot replace the renderer from a later On", async () => {
  let finish!: (value: ReturnType<typeof renderer>) => void;
  const oldRenderer = renderer(), newRenderer = renderer();
  mocks.createRenderer.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue(newRenderer);
  const oldStart = toggle(true); await vi.advanceTimersByTimeAsync(0);
  await toggle(false); await toggle(true);
  finish(oldRenderer); await oldStart;
  storageChanged({ potatoVariant: { newValue: "purple" } }, "local");
  expect(oldRenderer.destroy).toHaveBeenCalledOnce();
  expect(newRenderer.setVariant).toHaveBeenCalledWith("purple");
});

it("keeps changes made during the initial read and restores defaults on deletion", async () => {
  let finish!: (stored: object) => void;
  await loadController(() => new Promise((resolve) => { finish = resolve; }));
  const output = renderer();
  mocks.createRenderer.mockResolvedValue(output);
  const startup = toggle(true);
  storageChanged({ potatoVariant: { newValue: "sweet" } }, "local");
  finish({ potatoVariant: "classic", sunglassesEnabled: true });
  await startup;
  expect(mocks.createRenderer).toHaveBeenCalledWith("sweet", true);
  storageChanged({ potatoVariant: { oldValue: "sweet" }, sunglassesEnabled: { oldValue: true } }, "local");
  expect(output.setVariant).toHaveBeenLastCalledWith("sprout");
  expect(output.setSunglassesEnabled).toHaveBeenLastCalledWith(false);
});

it("reports an initial settings read failure without turning on", async () => {
  await loadController(async () => { throw new Error("Storage unavailable"); });
  expect(await toggle(true)).toMatchObject({
    enabled: false, detectorError: expect.stringContaining("Could not read your settings")
  });
  expect(mocks.createRenderer).not.toHaveBeenCalled();
});

it("stops tracking and reports the failure if a frame cannot be drawn", async () => {
  const output = renderer();
  output.draw.mockImplementation(() => { throw new Error("Canvas failed"); });
  mocks.createRenderer.mockResolvedValue(output);
  mocks.scan.mockReturnValue([candidate()]);
  const close = vi.fn();
  mocks.createTracker.mockResolvedValue({ detect: vi.fn().mockResolvedValue({ readable: true, observations: [] }), close });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(await getState()).toMatchObject({
    enabled: false, potatoCount: 0, detectorError: expect.stringContaining("Could not draw")
  });
  expect(close).toHaveBeenCalledOnce();
  expect(output.destroy).toHaveBeenCalledOnce();
});

it("coalesces ordinary text updates without rescanning the full Meet page", async () => {
  await toggle(true);
  const before = mocks.scan.mock.calls.length;
  const caption = document.createElement("span");
  document.body.append(caption);
  for (let index = 0; index < 5; index += 1) {
    caption.textContent = `Caption ${index}`;
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(mocks.scan).toHaveBeenCalledTimes(before);
});

it("Off cancels an unfinished tracker initialization without blocking the next On", async () => {
  mocks.scan.mockReturnValue([candidate()]);
  let pendingSignal: AbortSignal | undefined;
  mocks.createTracker.mockImplementationOnce((signal: AbortSignal) => {
    pendingSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Aborted"))));
  });
  await toggle(true);
  expect(pendingSignal?.aborted).toBe(false);
  await toggle(false);
  expect(pendingSignal?.aborted).toBe(true);
  await toggle(true);
  await vi.advanceTimersByTimeAsync(10);
  expect(mocks.createTracker).toHaveBeenCalledTimes(2);
  expect(await send({ type: "POTATO_GET_STATE" })).toMatchObject({ enabled: true, detectorReady: true });
});

it("keeps four camera faces visible when inference takes longer than the fixed hold time", async () => {
  const candidates = Array.from({ length: 4 }, () => candidate());
  for (const { video } of candidates) {
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: Math.floor(performance.now()) + 1 }) as VideoPlaybackQuality;
  }
  mocks.scan.mockReturnValue(candidates);
  const output = renderer();
  mocks.createRenderer.mockResolvedValue(output);
  mocks.createTracker.mockResolvedValue({
    detect: vi.fn().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { readable: true, observations: [observation] };
    }),
    close: vi.fn()
  });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(3500);
  expect(output.draw.mock.lastCall?.[0]).toHaveLength(4);
});

it("tracks two faces independently when result order changes and removes a missing face", async () => {
  const target = candidate();
  target.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: Math.floor(performance.now()) + 1 }) as VideoPlaybackQuality;
  mocks.scan.mockReturnValue([target]);
  const output = renderer();
  mocks.createRenderer.mockResolvedValue(output);
  const left: FaceObservation = { ...observation, box: { x: 0.1, y: 0.2, width: 0.2, height: 0.4 }, jawOpen: 0.3 };
  const right: FaceObservation = { ...left, box: { ...left.box, x: 0.65 }, jawOpen: 0 };
  let observations = [left, right];
  mocks.createTracker.mockResolvedValue({ detect: vi.fn().mockImplementation(async () => ({ readable: true, observations })), close: vi.fn() });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(150);
  expect(output.draw.mock.lastCall?.[0]).toHaveLength(2);
  // 0.19 keeps an open mouth open and a closed mouth closed: a swap is observable.
  observations = [{ ...right, jawOpen: 0.19 }, { ...left, jawOpen: 0.19 }];
  await vi.advanceTimersByTimeAsync(150);
  const poses = [...(output.draw.mock.lastCall?.[0] as OverlayPose[])].sort((a, b) => a.x - b.x);
  expect(poses.map((pose) => pose.mouthOpen)).toEqual([true, false]);
  observations = [right];
  await vi.advanceTimersByTimeAsync(700);
  expect(output.draw.mock.lastCall?.[0]).toHaveLength(1);
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(30_000);
  observations = [];
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(700);
  expect(output.draw.mock.lastCall?.[0]).toHaveLength(0);
});

it("clears all visible potatoes when the tracking worker fails", async () => {
  const cameras = [candidate(), candidate()];
  for (const { video } of cameras) {
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: performance.now() + 1 }) as VideoPlaybackQuality;
  }
  mocks.scan.mockReturnValue(cameras);
  const detect = vi.fn().mockResolvedValue({ readable: true, observations: [observation] });
  const close = vi.fn();
  mocks.createTracker.mockResolvedValue({ detect, close });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(250);
  expect((await getState()).potatoCount).toBe(2);
  detect.mockResolvedValueOnce({ readable: false, failed: true, observations: [] });
  await vi.advanceTimersByTimeAsync(100);
  expect(await getState()).toMatchObject({
    enabled: true, detectorReady: false, potatoCount: 0, detectorError: expect.stringContaining("worker stopped")
  });
  expect(close).toHaveBeenCalledOnce();
  expect((await toggle(false)).detectorError).toBeUndefined();
});

it("expires a missing face once even if the video freezes, keeping other faces in that frame", async () => {
  const target = candidate();
  let frame = 1;
  target.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frame }) as VideoPlaybackQuality;
  mocks.scan.mockReturnValue([target]);
  const second = { ...observation, box: { ...observation.box, x: 0.65 } };
  const detect = vi.fn().mockResolvedValue({ readable: true, observations: [observation, second] });
  mocks.createTracker.mockResolvedValue({ detect, close: vi.fn() });
  const output = renderer();
  mocks.createRenderer.mockResolvedValue(output);
  await toggle(true);
  await vi.advanceTimersByTimeAsync(100);
  frame++;
  await vi.advanceTimersByTimeAsync(100);
  expect((await getState()).potatoCount).toBe(2);
  const initialDraws = output.draw.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1200);
  expect(output.draw).toHaveBeenCalledTimes(initialDraws);

  detect.mockResolvedValue({ readable: true, observations: [second] });
  frame++;
  await vi.advanceTimersByTimeAsync(100);
  expect((await getState()).potatoCount).toBe(2);
  await vi.advanceTimersByTimeAsync(600);
  expect((await getState()).potatoCount).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(detect).toHaveBeenCalledTimes(3);
  expect(output.draw).toHaveBeenCalledTimes(initialDraws + 2);
});

it("drops a tile outside the largest eight and requires two detections when it returns", async () => {
  const first = candidate();
  let frame = 1;
  first.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frame }) as VideoPlaybackQuality;
  const others = Array.from({ length: 8 }, () => candidate());
  mocks.scan.mockReturnValue([first, ...others]);
  const detect = vi.fn(async (video: HTMLVideoElement) => ({
    readable: true, observations: video === first.video ? [observation] : []
  }));
  mocks.createTracker.mockResolvedValue({ detect, close: vi.fn() });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(100);
  frame++;
  await vi.advanceTimersByTimeAsync(900);
  expect(await getState()).toMatchObject({ trackedCount: 9, potatoCount: 1 });
  const small = { ...first, tileRect: { ...first.tileRect, width: 160 } };
  mocks.scan.mockReturnValue([small, ...others]);
  await vi.advanceTimersByTimeAsync(600);
  expect((await getState()).potatoCount).toBe(0);
  mocks.scan.mockReturnValue([first, ...others]);
  await vi.advanceTimersByTimeAsync(1400);
  expect((await getState()).potatoCount).toBe(0);
  frame++;
  await vi.advanceTimersByTimeAsync(900);
  expect((await getState()).potatoCount).toBe(1);
});

async function startExpressionChange() {
  const target = candidate();
  target.mirrored = true;
  let frame = 1;
  target.video.getVideoPlaybackQuality = () => ({ totalVideoFrames: frame }) as VideoPlaybackQuality;
  mocks.scan.mockReturnValue([target]);
  const output = renderer();
  mocks.createRenderer.mockResolvedValue(output);
  const detect = vi.fn().mockResolvedValue({ readable: true, observations: [{ ...observation, jawOpen: 1 }] });
  mocks.createTracker.mockResolvedValue({ detect, close: vi.fn() });
  await toggle(true);
  await vi.advanceTimersByTimeAsync(20);
  frame++;
  await vi.advanceTimersByTimeAsync(50);
  const current = () => output.draw.mock.lastCall?.[0][0];
  expect(current()).toMatchObject({ aperture: 1, mouthOpen: true, blink: 0, sway: 0 });

  const nextFrame = (jawOpen: number) => {
    frame++;
    detect.mockResolvedValue({ readable: true, observations: [{ ...observation, jawOpen, blink: 1, roll: 16, yaw: 12 }] });
  };
  nextFrame(0);
  await vi.advanceTimersByTimeAsync(50);
  return { detect, output, current, nextFrame };
}

it("animates independently of new detections and keeps the measured mouth state during closing", async () => {
  const { detect, output, current, nextFrame } = await startExpressionChange();
  expect(current()?.aperture).toBeGreaterThan(0);
  expect(current()?.aperture).toBeLessThan(1);
  expect(current()?.mouthOpen).toBe(true);
  expect(current()?.sway).toBeGreaterThan(0);
  // The last measurement closed the mouth. A value between thresholds must keep it closed.
  nextFrame(0.19);
  await vi.advanceTimersByTimeAsync(80);
  expect(current()).toMatchObject({ roll: -16, yaw: -12, aperture: 0, mouthOpen: false, blink: 1, sway: 0 });
  const settled = output.draw.mock.calls.length;
  await vi.advanceTimersByTimeAsync(625);
  expect(detect).toHaveBeenCalledTimes(4);
  expect(output.draw).toHaveBeenCalledTimes(settled);
  expect(current()?.blink).toBe(1);
});

it("shows the measured expression immediately without sway when motion is reduced", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await loadController(async () => ({}));
  const { output, current } = await startExpressionChange();
  expect(current()).toMatchObject({ roll: -16, blink: 1, aperture: 0, sway: 0 });
  const before = output.draw.mock.calls.length;
  await vi.advanceTimersByTimeAsync(150);
  expect(output.draw).toHaveBeenCalledTimes(before);
});

it.each(["hidden", "off"])("stops a running transition when the tab is %s", async (reason) => {
  const { output, current } = await startExpressionChange();
  expect(current()?.sway).toBeGreaterThan(0);
  const before = output.draw.mock.calls.length;
  if (reason === "off") {
    await toggle(false);
  } else {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }
  await vi.advanceTimersByTimeAsync(200);
  expect(output.draw).toHaveBeenCalledTimes(before);
});
