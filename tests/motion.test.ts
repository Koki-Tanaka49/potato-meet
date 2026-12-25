import { describe, expect, it } from "vitest";
import {
  estimateHeadMotion, expressionScores, measuredMotion, nextMouthState, sampleMotion, updateMotion
} from "../src/motion";
import type { FaceObservation, Point } from "../src/types";

const neutral: FaceObservation = {
  box: { x: 0, y: 0, width: 1, height: 1 }, roll: 0, yaw: 0, pitch: 0, jawOpen: 0, smile: 0, blink: 0
};

describe("口の開閉", () => {
  it("開く値と閉じる値を分けて点滅を防ぐ", () => {
    expect(nextMouthState(false, 0.19)).toBe(false);
    expect(nextMouthState(false, 0.2)).toBe(true);
    expect(nextMouthState(true, 0.2)).toBe(true);
    expect(nextMouthState(true, 0.17)).toBe(false);
  });

  it("口が開いている間だけ開き具合を反映する", () => {
    const aperture = (jawOpen: number, wasOpen = false) => measuredMotion({ ...neutral, jawOpen }, false, wasOpen).aperture;
    expect(aperture(0.19)).toBe(0);
    expect(aperture(0.19, true)).toBe(0.2);
    expect(aperture(0.2)).toBe(0.2);
    expect(aperture(0.525)).toBeCloseTo(0.6);
    expect(aperture(1)).toBe(1);
  });
});

describe("表情の検出", () => {
  it("左右のスコアは名前で拾い、欠測した側はゼロとして平均する", () => {
    const scores = expressionScores([
      { categoryName: "eyeBlinkRight", score: 0.8 },
      { categoryName: "mouthSmileLeft", score: 0.7 },
      { categoryName: "jawOpen", score: 0.35 },
      { categoryName: "mouthSmileRight", score: 0.3 },
      { categoryName: "eyeSquintLeft", score: 0.9 }
    ]);
    expect(scores).toEqual({ blink: 0.4, smile: 0.5, jawOpen: 0.35 });
    expect(expressionScores()).toEqual({ blink: 0, smile: 0, jawOpen: 0 });
  });

  it("目の閉じ具合と笑顔をそれぞれの有効範囲で正規化する", () => {
    const measure = (blink: number, smile: number) => measuredMotion({ ...neutral, blink, smile }, false, false);
    expect(measure(0.29, 0.14)).toMatchObject({ blink: 0, smile: 0 });
    expect(measure(0.5, 0.525).blink).toBeCloseTo(0.5);
    expect(measure(0.5, 0.525).smile).toBeCloseTo(0.5);
    expect(measure(0.7, 0.9)).toMatchObject({ blink: 1, smile: 1 });
  });
});

describe("顔の向き", () => {
  function landmarks(overrides: Record<number, Point>): Point[] {
    const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
    for (const [index, point] of Object.entries(overrides)) points[Number(index)] = point;
    return points;
  }

  it("右へ移動した鼻を右向きとして返す", () => {
    const pose = estimateHeadMotion(landmarks({
      33: { x: 0.35, y: 0.4 },
      263: { x: 0.65, y: 0.4 },
      1: { x: 0.58, y: 0.5 },
      234: { x: 0.25, y: 0.52 },
      454: { x: 0.75, y: 0.52 },
      10: { x: 0.5, y: 0.2 },
      152: { x: 0.5, y: 0.8 }
    }), 256, 144);
    expect(pose.yaw).toBeGreaterThan(0);
    expect(pose.roll).toBeCloseTo(0);
  });

  it.each([[256, 144], [144, 256], [256, 256]])(
    "%d×%dの画像で両目の傾きを実寸から求める",
    (width, height) => {
      // The right eye is 60 pixels to the right and 10 pixels higher.
      const pose = estimateHeadMotion(landmarks({
        33: { x: 40 / width, y: 70 / height },
        263: { x: 100 / width, y: 60 / height }
      }), width, height);
      expect(pose.roll).toBeCloseTo(-9.462, 3);
    }
  );

});

describe("顔ごとの補間", () => {
  const still = measuredMotion(neutral, false, false);
  const moving = measuredMotion({ ...neutral, roll: 20, yaw: 15, pitch: -10, blink: 1, smile: 1, jawOpen: 0.9 }, false, false);

  it("初回と小さな変化は待たずに表示する", () => {
    const initial = updateMotion(undefined, moving, 0);
    expect(sampleMotion(initial, 0)).toEqual({ ...moving, sway: 0 });
    const next = updateMotion(initial, { ...moving, roll: 19.5, blink: 0.99 }, 63);
    expect(sampleMotion(next, 63)).toMatchObject({ roll: 19.5, blink: 0.99, sway: 0 });
    expect(next.transition).toBeUndefined();
  });

  it("頭の傾きに遅れて芽が揺れ、同じ測定値が届いても90msで止まる", () => {
    const track = updateMotion({ target: still }, moving, 0);
    expect(sampleMotion(track, 0)).toEqual({ ...still, sway: 0 });
    const middle = sampleMotion(track, 45);
    expect(middle.roll).toBeGreaterThan(0);
    expect(middle.roll).toBeLessThan(20);
    expect(middle.sway).toBeLessThan(0);
    const repeated = updateMotion(track, moving, 63);
    expect(sampleMotion(repeated, 90)).toEqual({ ...moving, sway: 0 });
    expect(repeated.transition).toBeUndefined();
    expect(sampleMotion(repeated, 625).blink).toBe(1);
  });

  it("動きの途中で向きや表情が変わっても現在の表示から続ける", () => {
    const track = updateMotion({ target: still }, moving, 0);
    const current = sampleMotion(track, 63);
    const reversed = updateMotion(track, still, 63);
    expect(sampleMotion(reversed, 63)).toEqual(current);
    expect(sampleMotion(reversed, 100).aperture).toBeLessThan(current.aperture);
    expect(sampleMotion(reversed, 153)).toEqual({ ...still, sway: 0 });
  });
});
