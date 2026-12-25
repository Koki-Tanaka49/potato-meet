import {
  DEFAULT_VARIANT,
  isPotatoVariant,
  type ExtensionMessage,
  type ExtensionStateResponse,
  type PotatoVariant
} from "../types";
import { sendToTab } from "./connection";
import { updatePreview } from "./preview";

const toggle = document.querySelector<HTMLInputElement>("#potato-toggle")!;
const idleNote = document.querySelector<HTMLElement>("#idle-note")!;
const connectionNotice = document.querySelector<HTMLElement>("#connection-notice")!;
const trackingStatus = document.querySelector<HTMLElement>("#tracking-status")!;
const variants = document.querySelector<HTMLFieldSetElement>("#variants")!;
const variantInputs = variants.querySelectorAll<HTMLInputElement>("input[name='potato-variant']");
const sunglasses = document.querySelector<HTMLInputElement>("#sunglasses-toggle")!;
const preview = document.querySelector<HTMLCanvasElement>("#selection-preview")!;
const summary = document.querySelector<HTMLElement>("#selection-summary")!;
const preferencesError = document.querySelector<HTMLElement>("#preferences-error")!;

const labels: Record<PotatoVariant, string> = {
  sprout: "Sprout",
  classic: "Classic potato",
  sweet: "Sweet potato",
  purple: "Purple potato"
};

interface Preferences {
  potatoVariant: PotatoVariant;
  sunglassesEnabled: boolean;
}

let preferences: Preferences | undefined;
let changesDuringRead: Partial<Preferences> | undefined;

function showMessage(element: HTMLElement, message: string): void {
  if (element.textContent !== message) element.textContent = message;
  element.hidden = !message;
}

function renderPreferences({ potatoVariant, sunglassesEnabled }: Preferences): void {
  for (const input of variantInputs) input.checked = input.value === potatoVariant;
  sunglasses.checked = sunglassesEnabled;
  const name = labels[potatoVariant] + (sunglassesEnabled ? " + sunglasses" : "");
  summary.textContent = name;
  preview.setAttribute("aria-label", name);
  preview.dataset.variant = potatoVariant;
  updatePreview(potatoVariant, sunglassesEnabled);
}

async function readPreferences(): Promise<void> {
  if (changesDuringRead) return;
  changesDuringRead = {};
  variants.disabled = sunglasses.disabled = true;
  try {
    const stored = await chrome.storage.local.get(["potatoVariant", "sunglassesEnabled"]);
    // A newer change may apply to just one of the two settings.
    preferences = {
      potatoVariant: isPotatoVariant(stored.potatoVariant) ? stored.potatoVariant : DEFAULT_VARIANT,
      sunglassesEnabled: stored.sunglassesEnabled === true,
      ...changesDuringRead
    };
  } catch {
    preferences = undefined;
    for (const input of variantInputs) input.checked = false;
    sunglasses.checked = false;
    preview.hidden = true;
    document.getElementById("play-demo")!.hidden = true;
    summary.textContent = "";
    showMessage(preferencesError, "Could not load your style. Reopen Potato Meet to retry.");
    return;
  } finally {
    changesDuringRead = undefined;
  }
  variants.disabled = sunglasses.disabled = false;
  renderPreferences(preferences);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || (!changes.potatoVariant && !changes.sunglassesEnabled)) return;
  const patch: Partial<Preferences> = {};
  if (changes.potatoVariant) {
    const value = changes.potatoVariant.newValue;
    patch.potatoVariant = isPotatoVariant(value) ? value : DEFAULT_VARIANT;
  }
  if (changes.sunglassesEnabled) patch.sunglassesEnabled = changes.sunglassesEnabled.newValue === true;
  if (changesDuringRead) Object.assign(changesDuringRead, patch);
  else if (preferences) renderPreferences(Object.assign(preferences, patch));
});

async function savePreferences(patch: Partial<Preferences>): Promise<void> {
  try {
    // The popup and Meet both apply the confirmed change via storage.onChanged.
    await chrome.storage.local.set(patch);
    if (preferences) showMessage(preferencesError, "");
  } catch {
    showMessage(preferencesError, "Could not save your style. Please try again.");
    await readPreferences();
  }
}

for (const input of variantInputs) {
  input.addEventListener("change", () => {
    if (input.checked && isPotatoVariant(input.value)) void savePreferences({ potatoVariant: input.value });
  });
}

sunglasses.addEventListener("change", () => {
  void savePreferences({ sunglassesEnabled: sunglasses.checked });
});

function trackingMessage(state: ExtensionStateResponse): string {
  if (state.detectorError) {
    return state.enabled ? "Face tracking failed. Switch off and on to retry." : state.detectorError;
  }
  if (!state.enabled) return "";
  if (!state.trackedCount) return "Waiting for other cameras";
  if (!state.detectorReady) return "Starting face tracking…";
  if (!state.potatoCount) return "Looking for faces…";
  const { potatoCount, trackedCount, performanceMode } = state;
  const mode = { full: "Standard", balanced: "Balanced", light: "Light" }[performanceMode];
  const potatoes = potatoCount === 1 ? "1 potato" : `${potatoCount} potatoes`;
  const videos = trackedCount === 1 ? "1 video" : `${trackedCount} videos`;
  return `${potatoes} · ${videos} · ${mode}`;
}

function renderConnection(state: ExtensionStateResponse | null, unavailableMessage: string): void {
  toggle.disabled = !state?.available;
  toggle.checked = Boolean(state?.enabled);
  idleNote.hidden = !state?.available || state.enabled || Boolean(state.detectorError);
  showMessage(connectionNotice, state?.available ? "" : unavailableMessage);
  showMessage(trackingStatus, state ? trackingMessage(state) : "");
}

let changingEnabled = false;
let actionRevision = 0;

async function requestState(message: ExtensionMessage, reconnect = false): Promise<void> {
  const revision = actionRevision;
  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    if (revision === actionRevision) renderConnection(null, "Could not check this tab. Reopen Potato Meet.");
    return;
  }
  const state = await sendToTab(tab, message, reconnect);
  if (revision !== actionRevision) return;
  renderConnection(state, tab?.url?.startsWith("https://meet.google.com/")
    ? "Could not connect. Check site access and reload Meet."
    : "Open Google Meet to use this effect");
}

toggle.disabled = true;
toggle.addEventListener("change", async () => {
  actionRevision++;
  changingEnabled = true;
  toggle.disabled = true;
  try {
    await requestState({ type: "POTATO_SET_ENABLED", enabled: toggle.checked });
  } finally {
    changingEnabled = false;
  }
});

async function poll(reconnect = false): Promise<void> {
  if (!changingEnabled) await requestState({ type: "POTATO_GET_STATE" }, reconnect);
  window.setTimeout(() => void poll(), 1_000);
}

void readPreferences();
void poll(true);
