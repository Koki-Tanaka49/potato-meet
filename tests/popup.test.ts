import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updatePreview } from "../src/popup/preview";
import type { ExtensionMessage, ExtensionStateResponse } from "../src/types";

vi.mock("../src/popup/preview", () => ({ updatePreview: vi.fn() }));

const state = (enabled: boolean): ExtensionStateResponse => ({
  enabled, available: true, trackedCount: 1, detectorReady: enabled,
  potatoCount: enabled ? 1 : 0, performanceMode: "full"
});

const get = vi.fn<() => Promise<Record<string, unknown>>>();
const set = vi.fn<(values: Record<string, unknown>) => Promise<void>>();
const sendMessage = vi.fn<(id: number, message: ExtensionMessage) => Promise<ExtensionStateResponse>>();
const executeScript = vi.fn();
let notify: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let toggle: HTMLInputElement;
const element = (id: string) => document.getElementById(id)!;
const variant = (value: string) => document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.resetAllMocks();
  document.documentElement.innerHTML = readFileSync("src/popup/popup.html", "utf8")
    .replace(/<link[^>]*>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");
  toggle = document.querySelector<HTMLInputElement>("#potato-toggle")!;
  get.mockResolvedValue({});
  set.mockImplementation(async (patch) => {
    notify(Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }])), "local");
  });
  sendMessage.mockImplementation(async (_id, message) =>
    state(message.type === "POTATO_SET_ENABLED" && message.enabled)
  );
  vi.stubGlobal("chrome", {
    tabs: { query: async () => [{ id: 42, url: "https://meet.google.com/test-room" }], sendMessage },
    scripting: { executeScript },
    storage: {
      local: { get, set },
      onChanged: { addListener: (listener: typeof notify) => { notify = listener; } }
    }
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function openPopup() {
  await import("../src/popup/popup");
  await vi.advanceTimersByTimeAsync(0);
}

it("waits for a connected tab before enabling the switch and does not overlap polls", async () => {
  let resolve!: (result: ExtensionStateResponse) => void;
  sendMessage.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await openPopup();
  expect(toggle.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(sendMessage).toHaveBeenCalledOnce();
  resolve(state(false));
  await vi.advanceTimersByTimeAsync(0);
  expect(toggle.disabled).toBe(false);
  expect(element("idle-note").hidden).toBe(false);
});

it("a delayed Off poll cannot undo a completed On action or a style change", async () => {
  await openPopup();
  expect(toggle.checked).toBe(false);
  let resolvePoll!: (value: ExtensionStateResponse) => void;
  sendMessage.mockReturnValueOnce(new Promise((resolve) => { resolvePoll = resolve; }));
  await vi.advanceTimersByTimeAsync(1000);
  toggle.click();
  variant("purple").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(toggle.checked).toBe(true);
  resolvePoll(state(false));
  await vi.advanceTimersByTimeAsync(0);
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  expect(element("tracking-status").textContent).toBe("1 potato · 1 video · Standard");
  expect(element("selection-summary").textContent).toBe("Purple potato");
});

it("reconnects an existing Meet tab and keeps it off until clicked", async () => {
  sendMessage.mockRejectedValueOnce(new Error("Receiving end does not exist"));
  await openPopup();
  expect(executeScript).toHaveBeenCalledOnce();
  expect(toggle.disabled).toBe(false);
  expect(toggle.checked).toBe(false);
  expect(element("connection-notice").hidden).toBe(true);
  toggle.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(toggle.disabled).toBe(false);
  expect(toggle.checked).toBe(true);
});

it("keeps a change received during the first read and loads the unaffected setting", async () => {
  let resolve!: (stored: Record<string, unknown>) => void;
  get.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await openPopup();
  notify({ potatoVariant: { newValue: "sweet" } }, "local");
  resolve({ potatoVariant: "classic", sunglassesEnabled: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(variant("sweet").checked).toBe(true);
  expect(element("selection-preview").getAttribute("aria-label")).toBe("Sweet potato + sunglasses");
  expect(updatePreview).toHaveBeenLastCalledWith("sweet", true);
  notify({ potatoVariant: {}, sunglassesEnabled: {} }, "local");
  expect(element("selection-summary").textContent).toBe("Sprout");
  expect(updatePreview).toHaveBeenLastCalledWith("sprout", false);
});

it("keeps appearance in local storage, independent of delayed tab responses", async () => {
  let resolvePoll!: (value: ExtensionStateResponse) => void;
  await openPopup();
  sendMessage.mockReturnValueOnce(new Promise((resolve) => { resolvePoll = resolve; }));
  await vi.advanceTimersByTimeAsync(1000);
  variant("purple").click();
  element("sunglasses-toggle").click();
  expect(set.mock.calls).toEqual([[{ potatoVariant: "purple" }], [{ sunglassesEnabled: true }]]);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  resolvePoll({ ...state(true), potatoCount: 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(element("tracking-status").textContent).toBe("2 potatoes · 1 video · Standard");
  expect(element("selection-summary").textContent).toBe("Purple potato + sunglasses");
  expect(updatePreview).toHaveBeenLastCalledWith("purple", true);
});

it("reports a failed save, re-reads storage and clears the error on a successful edit", async () => {
  get.mockResolvedValueOnce({ potatoVariant: "classic" }).mockResolvedValueOnce({ potatoVariant: "sweet" });
  set.mockRejectedValueOnce(new Error("Write failed"));
  await openPopup();
  variant("purple").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(get).toHaveBeenCalledTimes(2);
  expect(variant("sweet").checked).toBe(true);
  expect(updatePreview).toHaveBeenLastCalledWith("sweet", false);
  expect(element("preferences-error").hidden).toBe(false);
  expect(element("preferences-error").textContent).toMatch(/could not save/i);
  element("sunglasses-toggle").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(element("preferences-error").hidden).toBe(true);
  expect(updatePreview).toHaveBeenLastCalledWith("sweet", true);
});

it("does not present defaults as saved settings if loading failed", async () => {
  get.mockRejectedValueOnce(new Error("Read failed"));
  await openPopup();
  expect(element("preferences-error").textContent).toMatch(/could not load/i);
  expect((element("variants") as HTMLFieldSetElement).disabled).toBe(true);
  expect((element("sunglasses-toggle") as HTMLInputElement).disabled).toBe(true);
  expect(document.querySelector("input[type=radio]:checked")).toBeNull();
  expect(element("selection-preview").hidden).toBe(true);
  notify({ sunglassesEnabled: { newValue: true } }, "local");
  expect(updatePreview).not.toHaveBeenCalled();
  expect(element("preferences-error").hidden).toBe(false);
});
