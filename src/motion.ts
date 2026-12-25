import type { Category } from "@mediapipe/tasks-vision";
import { clamp, lerp } from "./geometry";
import type { FaceMotion, FaceObservation, Point } from "./types";

// 小さな開き方も拾えるよう、開く判定を少し敏感にする。
export const MOUTH_OPEN_THRESHOLD = 0.2;
export const MOUTH_CLOSE_THRESHOLD = 0.17;

export function nextMouthState(current: boolean, jawOpen: number): boolean {
  if (!current && jawOpen >= MOUTH_OPEN_THRESHOLD) return true;
  if (current && jawOpen <= MOUTH_CLOSE_THRESHOLD) return false;
  return current;
}

export function expressionScores(
  categories: Pick<Category, "categoryName" | "score">[] = []
): Pick<FaceObservation, "jawOpen" | "smile" | "blink"> {
  const score = (name: string) => categories.find((category) => category.categoryName === name)?.score ?? 0;
  return {
    jawOpen: score("jawOpen"),
    smile: (score("mouthSmileLeft") + score("mouthSmileRight")) / 2,
    blink: (score("eyeBlinkLeft") + score("eyeBlinkRight")) / 2
  };
}

function normalize(value: number, low: number, high: number): number {
  return clamp((value - low) / (high - low), 0, 1);
}

export function measuredMotion(observation: FaceObservation, mirrored: boolean, wasOpen: boolean): FaceMotion {
  const mouthOpen = nextMouthState(wasOpen, observation.jawOpen);
  return {
    roll: mirrored ? -observation.roll : observation.roll,
    yaw: mirrored ? -observation.yaw : observation.yaw,
    pitch: observation.pitch,
    mouthOpen,
    aperture: mouthOpen ? lerp(0.2, 1, normalize(observation.jawOpen, MOUTH_OPEN_THRESHOLD, 0.85)) : 0,
    smile: normalize(observation.smile, 0.15, 0.9),
    blink: normalize(observation.blink, 0.3, 0.7)
  };
}

const TRANSITION_MS = 90;
type DisplayMotion = FaceMotion & { sway: number };

export interface MotionTrack {
  target: FaceMotion;
  transition?: { from: DisplayMotion; startedAt: number };
}

function visiblyDifferent(a: FaceMotion, b: FaceMotion): boolean {
  return Math.max(Math.abs(a.roll - b.roll), Math.abs(a.yaw - b.yaw), Math.abs(a.pitch - b.pitch)) >= 1.5 ||
    Math.max(Math.abs(a.aperture - b.aperture), Math.abs(a.smile - b.smile), Math.abs(a.blink - b.blink)) >= 0.08;
}

export function updateMotion(previous: MotionTrack | undefined, target: FaceMotion, now: number): MotionTrack {
  if (!previous) return { target };
  // A second measurement of the same expression must not restart its animation.
  if (!visiblyDifferent(previous.target, target)) return { target, transition: previous.transition };
  const from = sampleMotion(previous, now);
  return { target, transition: { from, startedAt: now } };
}

export function sampleMotion(track: MotionTrack, now: number): DisplayMotion {
  const { target, transition } = track;
  if (!transition || now - transition.startedAt >= TRANSITION_MS) {
    track.transition = undefined;
    return { ...target, sway: 0 };
  }
  const { from, startedAt } = transition;
  const progress = Math.max(0, now - startedAt) / TRANSITION_MS;
  const t = progress * (2 - progress);
  const aperture = lerp(from.aperture, target.aperture, t);
  // The stem lags behind the head, then settles at its resting angle.
  const lag = (from.roll - target.roll) * 0.5 * Math.sin(Math.PI * progress);
  return {
    roll: lerp(from.roll, target.roll, t),
    yaw: lerp(from.yaw, target.yaw, t),
    pitch: lerp(from.pitch, target.pitch, t),
    aperture,
    mouthOpen: aperture > 0,
    smile: lerp(from.smile, target.smile, t),
    blink: lerp(from.blink, target.blink, t),
    sway: clamp(lerp(from.sway, 0, t) + lag, -10, 10)
  };
}

export function estimateHeadMotion(
  landmarks: Point[],
  frameWidth: number,
  frameHeight: number
): Pick<FaceMotion, "roll" | "yaw" | "pitch"> {
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const nose = landmarks[1];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  if (!leftEye || !rightEye || !nose || !leftCheek || !rightCheek || !forehead || !chin) {
    return { roll: 0, yaw: 0, pitch: 0 };
  }

  // MediaPipe normalizes x by the image width and y by its height.
  const roll = Math.atan2(
    (rightEye.y - leftEye.y) * frameHeight,
    (rightEye.x - leftEye.x) * frameWidth
  ) * (180 / Math.PI);
  const faceCenterX = (leftCheek.x + rightCheek.x) / 2;
  const faceHalfWidth = Math.max(0.001, Math.abs(rightCheek.x - leftCheek.x) / 2);
  const yaw = ((nose.x - faceCenterX) / faceHalfWidth) * 42;
  const faceHeight = Math.max(0.001, chin.y - forehead.y);
  const noseRatio = (nose.y - forehead.y) / faceHeight;
  const pitch = (noseRatio - 0.5) * 70;

  return {
    roll: clamp(roll, -25, 25),
    yaw: clamp(yaw, -35, 35),
    pitch: clamp(pitch, -25, 25)
  };
}
