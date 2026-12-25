import { FaceTracker } from "./face-tracker";
import { expandAndClampFace, faceBoxToPageRect } from "./geometry";
import { findMeetCandidates, updateCandidateLayout, type MeetVideoCandidate } from "./meet-adapter";
import { measuredMotion, sampleMotion, updateMotion, type MotionTrack } from "./motion";
import { performanceProfileFor } from "./performance";
import { PotatoRenderer } from "./renderer";
import {
  DEFAULT_VARIANT,
  isPotatoVariant,
  type ExtensionMessage,
  type ExtensionStateResponse,
  type FaceObservation,
  type OverlayPose,
  type PotatoVariant
} from "./types";

interface TrackedFace {
  observation: FaceObservation;
  motion: MotionTrack;
  lastSeenAt: number;
  consecutiveDetections: number;
  trackingConfirmed: boolean;
}

interface ParticipantState {
  candidate: MeetVideoCandidate;
  faces: TrackedFace[];
  readable: boolean;
  lastVideoFrame: number;
  lastDetectionAt: number;
  faceHoldMs: number;
}

const MIN_FACE_HOLD_MS = 500;

function faceHoldDuration(participantCount: number): number {
  const profile = performanceProfileFor(participantCount);
  return Math.max(MIN_FACE_HOLD_MS, profile.detectionDelay * profile.maxTrackedFaces * 2);
}

function videoFrameToken(video: HTMLVideoElement): number {
  const totalFrames = video.getVideoPlaybackQuality().totalVideoFrames;
  return totalFrames > 0 ? totalFrames : video.currentTime;
}

class PotatoMeetController {
  private enabled = false;
  private variant: PotatoVariant = DEFAULT_VARIANT;
  private sunglassesEnabled = false;
  private detectorReady = false;
  private detectorError: string | undefined;
  private renderer: PotatoRenderer | null = null;
  private tracker: FaceTracker | null = null;
  private readonly participants = new Map<HTMLVideoElement, ParticipantState>();
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private mutationObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private scanTimer: number | null = null;
  private layoutTimer: number | null = null;
  private detectionTimer: number | null = null;
  private scanDebounce: number | null = null;
  private animationFrame: number | null = null;
  private detectionCursor = 0;
  private generation = 0;
  private trackerLoading: AbortController | null = null;
  private detectionInFlight = false;
  private detectionTargets: ParticipantState[] = [];

  getState(): ExtensionStateResponse {
    return {
      enabled: this.enabled,
      available: true,
      trackedCount: this.participants.size,
      detectorReady: this.detectorReady,
      potatoCount: this.renderer?.potatoCount ?? 0,
      performanceMode: performanceProfileFor(this.participants.size).mode,
      detectorError: this.detectorError
    };
  }

  setVariant(variant: PotatoVariant): void {
    this.variant = variant;
    this.renderer?.setVariant(variant);
    this.requestRender();
  }

  setSunglassesEnabled(enabled: boolean): void {
    this.sunglassesEnabled = enabled;
    this.renderer?.setSunglassesEnabled(enabled);
    this.requestRender();
  }

  async setEnabled(enabled: boolean): Promise<ExtensionStateResponse> {
    if (enabled === this.enabled) return this.getState();
    if (!enabled) {
      this.stop();
      return this.getState();
    }
    this.enabled = true;
    this.detectorError = undefined;
    const generation = ++this.generation;
    try {
      await this.start(generation);
    } catch {
      if (generation === this.generation) {
        this.stop(this.renderer
          ? "Could not start the potato overlay. Reload the Meet tab."
          : "Could not load the potato assets. Reload the Meet tab after updating the extension.");
      }
    }
    return this.getState();
  }

  private async start(generation: number): Promise<void> {
    const renderer = await PotatoRenderer.create(this.variant, this.sunglassesEnabled);
    if (!this.enabled || generation !== this.generation) {
      renderer.destroy();
      return;
    }
    this.renderer = renderer;
    renderer.setVariant(this.variant);
    renderer.setSunglassesEnabled(this.sunglassesEnabled);

    this.scan();
    this.mutationObserver = new MutationObserver((records) => {
      if (document.hidden) return;
      // Chat text, captions and the overlay's own nodes cannot add/remove video.
      // The periodic scan still refreshes labels and attributes for classification.
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node instanceof Element && (node.matches("video") || node.querySelector("video"))) {
            this.scheduleScan();
            return;
          }
        }
      }
    });
    this.mutationObserver.observe(document.documentElement, { childList: true, subtree: true });
    this.resizeObserver = new ResizeObserver(() => this.updateLayouts());
    for (const state of this.participants.values()) this.observeCandidate(state.candidate);
    this.scanTimer = window.setInterval(() => {
      if (!document.hidden) this.scan();
    }, 750);
    this.layoutTimer = window.setInterval(() => {
      if (!document.hidden) this.updateLayouts();
    }, 120);
    window.addEventListener("resize", this.handleWindowResize, { passive: true });
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.requestRender();
  }

  private ensureTracker(): void {
    if (!this.enabled || document.hidden || this.participants.size === 0 ||
        this.tracker || this.trackerLoading || this.detectorError) return;
    const loading = new AbortController();
    this.trackerLoading = loading;
    void this.loadTracker(this.generation, loading);
  }

  private async loadTracker(generation: number, loading: AbortController): Promise<void> {
    try {
      const tracker = await FaceTracker.create(loading.signal);
      if (!this.enabled || generation !== this.generation) {
        tracker.close();
        return;
      }
      this.tracker = tracker;
      this.detectorReady = true;
      this.scheduleDetection(0);
    } catch (error) {
      if (!this.enabled || generation !== this.generation) return;
      this.detectorReady = false;
      this.detectorError = error instanceof Error ? error.message : String(error);
      // カメラ映像だと確認できないため、顔検出を使えない場合は描画しない。
    } finally {
      if (this.trackerLoading === loading) this.trackerLoading = null;
    }
  }

  private stop(error?: string): void {
    this.enabled = false;
    this.generation += 1;
    this.detectorReady = false;
    this.detectorError = error;
    this.mutationObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.mutationObserver = null;
    this.resizeObserver = null;
    if (this.scanTimer !== null) clearInterval(this.scanTimer);
    if (this.layoutTimer !== null) clearInterval(this.layoutTimer);
    if (this.detectionTimer !== null) clearTimeout(this.detectionTimer);
    if (this.scanDebounce !== null) clearTimeout(this.scanDebounce);
    if (this.animationFrame !== null) cancelAnimationFrame(this.animationFrame);
    this.scanTimer = null;
    this.layoutTimer = null;
    this.detectionTimer = null;
    this.scanDebounce = null;
    this.animationFrame = null;
    window.removeEventListener("resize", this.handleWindowResize);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.trackerLoading?.abort();
    this.trackerLoading = null;
    this.detectionInFlight = false;
    this.detectionTargets = [];
    this.tracker?.close();
    this.tracker = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.participants.clear();
  }

  private readonly handleWindowResize = (): void => {
    this.renderer?.resize();
    this.updateLayouts();
    this.requestRender();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      if (this.detectionTimer !== null) clearTimeout(this.detectionTimer);
      if (this.animationFrame !== null) cancelAnimationFrame(this.animationFrame);
      if (this.scanDebounce !== null) clearTimeout(this.scanDebounce);
      this.scanDebounce = null;
      this.detectionTimer = null;
      this.animationFrame = null;
      return;
    }
    // Hidden time is not detector latency; reacquire faces from the current frames.
    for (const state of this.detectionTargets) this.resetTracking(state);
    this.scan();
    this.updateLayouts();
    this.requestRender();
    this.scheduleDetection(0);
  };

  private scheduleScan(): void {
    // Coalesce mutation bursts without postponing discovery indefinitely.
    if (!this.enabled || document.hidden || this.scanDebounce !== null) return;
    this.scanDebounce = window.setTimeout(() => {
      this.scanDebounce = null;
      this.scan();
    }, 150);
  }

  private scan(): void {
    if (!this.enabled || document.hidden) return;
    const candidates = findMeetCandidates();
    const activeVideos = new Set(candidates.map((candidate) => candidate.video));
    let changed = false;

    for (const [video, state] of this.participants) {
      if (!activeVideos.has(video) || !state.candidate.tile.isConnected || !video.isConnected) {
        this.unobserveCandidate(state.candidate);
        this.participants.delete(video);
        changed = true;
      }
    }

    for (const candidate of candidates) {
      const existing = this.participants.get(candidate.video);
      if (existing) {
        const previous = existing.candidate;
        const candidateChanged =
          previous.tile !== candidate.tile ||
          previous.tileRect.x !== candidate.tileRect.x ||
          previous.tileRect.y !== candidate.tileRect.y ||
          previous.tileRect.width !== candidate.tileRect.width ||
          previous.tileRect.height !== candidate.tileRect.height ||
          previous.videoRect.x !== candidate.videoRect.x ||
          previous.videoRect.y !== candidate.videoRect.y ||
          previous.videoRect.width !== candidate.videoRect.width ||
          previous.videoRect.height !== candidate.videoRect.height ||
          previous.objectFit !== candidate.objectFit ||
          previous.mirrored !== candidate.mirrored;
        if (previous.tile !== candidate.tile) {
          this.unobserveCandidate(previous);
          this.observeCandidate(candidate);
        }
        existing.candidate = candidate;
        changed ||= candidateChanged;
      } else {
        this.participants.set(candidate.video, {
          candidate,
          faces: [],
          lastDetectionAt: 0,
          faceHoldMs: faceHoldDuration(candidates.length),
          readable: true,
          lastVideoFrame: -1
        });
        this.observeCandidate(candidate);
        changed = true;
      }
    }
    if (changed) {
      this.updateDetectionTargets();
      this.requestRender();
    }
    this.ensureTracker();
    if (this.detectionTimer === null) this.scheduleDetection(0);
  }

  private resetTracking(state: ParticipantState): void {
    state.lastDetectionAt = 0;
    state.lastVideoFrame = -1;
    state.faces = [];
    state.faceHoldMs = faceHoldDuration(this.participants.size);
  }

  private updateDetectionTargets(): void {
    const targets = [...this.participants.values()]
      .sort((a, b) => b.candidate.tileRect.width * b.candidate.tileRect.height -
        a.candidate.tileRect.width * a.candidate.tileRect.height)
      .slice(0, performanceProfileFor(this.participants.size).maxTrackedFaces);
    for (const state of this.detectionTargets) {
      if (!targets.includes(state)) this.resetTracking(state);
    }
    this.detectionTargets = targets;
  }

  private updateLayouts(): void {
    if (!this.enabled || document.hidden) return;
    let changed = false;
    for (const state of this.participants.values()) changed = updateCandidateLayout(state.candidate) || changed;
    if (changed) {
      this.updateDetectionTargets();
      this.requestRender();
    }
  }

  private scheduleDetection(delay = 45): void {
    if (!this.enabled || !this.tracker || document.hidden || this.detectionInFlight ||
        this.detectionTargets.length === 0) return;
    if (this.detectionTimer !== null) clearTimeout(this.detectionTimer);
    this.detectionTimer = window.setTimeout(() => {
      this.detectionTimer = null;
      void this.detectNext();
    }, delay);
  }

  private async detectNext(): Promise<void> {
    if (!this.enabled || !this.tracker || document.hidden || this.detectionInFlight) return;
    const generation = this.generation;
    this.detectionInFlight = true;
    try {
      await this.detectOne();
    } finally {
      if (generation === this.generation) {
        this.detectionInFlight = false;
        this.scheduleDetection(performanceProfileFor(this.participants.size).detectionDelay);
      }
    }
  }

  private async detectOne(): Promise<void> {
    if (!this.tracker) return;
    const tracker = this.tracker;
    const generation = this.generation;
    const profile = performanceProfileFor(this.participants.size);
    const states = this.detectionTargets;
    const state = states[this.detectionCursor % states.length];
    this.detectionCursor = (this.detectionCursor + 1) % Math.max(1, states.length);
    if (!state) {
      return;
    }

    const videoFrame = videoFrameToken(state.candidate.video);
    if (videoFrame === state.lastVideoFrame) {
      // A frozen frame retains the faces actually seen in it, not ones already lost.
      if (state.readable) {
        const now = performance.now();
        state.lastDetectionAt = now;
        for (let i = state.faces.length - 1; i >= 0; i--) {
          const face = state.faces[i]!;
          if (face.consecutiveDetections > 0) {
            face.lastSeenAt = now;
          } else if (now - face.lastSeenAt > state.faceHoldMs) {
            state.faces.splice(i, 1);
            this.requestRender();
          }
        }
      }
      return;
    }

    const startedAt = performance.now();
    const video = state.candidate.video;
    const outcome = await tracker.detect(video, profile.detectionSize);
    if (!this.enabled || generation !== this.generation || tracker !== this.tracker) return;
    if (outcome.failed) {
      this.detectorReady = false;
      this.detectorError = "The face-tracking worker stopped unexpectedly.";
      tracker.close();
      this.tracker = null;
      for (const target of this.detectionTargets) this.resetTracking(target);
      this.requestRender();
      return;
    }
    if (document.hidden || !this.detectionTargets.includes(state)) return;
    if (outcome.readable) state.lastVideoFrame = videoFrame;
    const now = performance.now();
    // Include actual inference time in the round trip, not just scheduled delays.
    const interval = state.lastDetectionAt > 0 ? now - state.lastDetectionAt : now - startedAt;
    state.faceHoldMs = Math.max(faceHoldDuration(this.participants.size), interval * 2);
    state.lastDetectionAt = now;
    state.readable = outcome.readable;
    const previous = state.faces.filter((face) => now - face.lastSeenAt <= state.faceHoldMs);
    const unmatched = new Set(previous);
    state.faces = outcome.observations.map((observation) => {
      // Match by overlapping face boxes so detection order cannot swap expressions.
      const box = observation.box;
      let match: TrackedFace | undefined;
      let bestOverlap = 0;
      for (const face of unmatched) {
        const other = face.observation.box;
        const width = Math.max(0, Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x));
        const height = Math.max(0, Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y));
        const intersection = width * height;
        const overlap = intersection / (box.width * box.height + other.width * other.height - intersection);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          match = face;
        }
      }
      if (match) unmatched.delete(match);
      const consecutiveDetections = (match?.consecutiveDetections ?? 0) + 1;
      // Hysteresis follows the last measurement, even while the drawn mouth is closing.
      const target = measuredMotion(observation, state.candidate.mirrored, match?.motion.target.mouthOpen ?? false);
      const previousMotion = match?.trackingConfirmed && !this.reducedMotion.matches ? match.motion : undefined;
      return {
        observation,
        motion: updateMotion(previousMotion, target, now),
        lastSeenAt: now,
        consecutiveDetections,
        trackingConfirmed: Boolean(match?.trackingConfirmed || consecutiveDetections >= 2)
      };
    });
    for (const face of unmatched) {
      face.consecutiveDetections = 0;
      state.faces.push(face);
    }
    this.requestRender();
  }

  private poses(now: number): OverlayPose[] {
    const poses: OverlayPose[] = [];
    for (const state of this.detectionTargets) {
      const candidate = state.candidate;
      for (const face of state.faces) {
        const shouldTrack = Boolean(
          state.readable &&
          face.trackingConfirmed &&
          now - face.lastSeenAt <= state.faceHoldMs
        );
        // 顔を連続して確認できた映像だけを、カメラONの対象として描画する。
        // これにより、分類用の目印がない画面共有やカメラOFF映像へは表示しない。
        if (!shouldTrack) continue;

        const potatoRect = expandAndClampFace(
          faceBoxToPageRect(
            face.observation.box,
            candidate.videoRect,
            candidate.video.videoWidth,
            candidate.video.videoHeight,
            candidate.objectFit,
            candidate.mirrored
          ),
          candidate.tileRect,
          this.variant
        );
        if (this.reducedMotion.matches) face.motion.transition = undefined;
        const motion = sampleMotion(face.motion, now);
        if (face.motion.transition) this.requestRender();
        poses.push({
          ...motion,
          x: potatoRect.x + potatoRect.width / 2,
          y: potatoRect.y + potatoRect.height / 2,
          width: potatoRect.width,
          height: potatoRect.height,
          tile: candidate.tileRect,
          isStatic: false
        });
      }
    }
    return poses;
  }

  private requestRender(): void {
    if (!this.enabled || !this.renderer || document.hidden || this.animationFrame !== null) return;
    this.animationFrame = requestAnimationFrame((timestamp) => {
      this.animationFrame = null;
      if (!this.enabled || !this.renderer || document.hidden) return;
      try {
        this.renderer.draw(this.poses(timestamp));
      } catch {
        this.stop("Could not draw the potato overlay. Reload the Meet tab.");
      }
    });
  }

  private observeCandidate(candidate: MeetVideoCandidate): void {
    this.resizeObserver?.observe(candidate.tile);
    this.resizeObserver?.observe(candidate.video);
  }

  private unobserveCandidate(candidate: MeetVideoCandidate): void {
    this.resizeObserver?.unobserve(candidate.tile);
    this.resizeObserver?.unobserve(candidate.video);
  }
}

// Reconnection can inject this bundle while document_idle injection is racing.
// Register exactly one controller/listener set in each extension execution world.
const contentScope = globalThis as typeof globalThis & { potatoMeetInitialized?: boolean };
if (!contentScope.potatoMeetInitialized) {
  contentScope.potatoMeetInitialized = true;
  initializeContent();
}

function initializeContent(): void {
  const controller = new PotatoMeetController();
  let variantChanged = false;
  let sunglassesChanged = false;

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.potatoVariant) {
      variantChanged = true;
      const variant = changes.potatoVariant.newValue;
      controller.setVariant(isPotatoVariant(variant) ? variant : DEFAULT_VARIANT);
    }
    if (changes.sunglassesEnabled) {
      sunglassesChanged = true;
      controller.setSunglassesEnabled(changes.sunglassesEnabled.newValue === true);
    }
  });

  // A change event can arrive before the initial read resolves, including a removal.
  const controllerReady = chrome.storage.local.get(["potatoVariant", "sunglassesEnabled"]).then(
    ({ potatoVariant, sunglassesEnabled }) => {
      if (!variantChanged && isPotatoVariant(potatoVariant)) controller.setVariant(potatoVariant);
      if (!sunglassesChanged && typeof sunglassesEnabled === "boolean") {
        controller.setSunglassesEnabled(sunglassesEnabled);
      }
    },
    () => "Could not read your settings. Reload the Meet tab."
  );

  chrome.runtime.onMessage.addListener(
    (message: ExtensionMessage, _sender, sendResponse: (response: ExtensionStateResponse) => void) => {
      if (message?.type !== "POTATO_GET_STATE" && message?.type !== "POTATO_SET_ENABLED") return;
      void controllerReady.then(async (loadError) => {
        if (loadError) return { ...controller.getState(), detectorError: loadError };
        if (message.type === "POTATO_SET_ENABLED") return controller.setEnabled(message.enabled);
        return controller.getState();
      }).then(sendResponse);
      return true;
    }
  );
}
