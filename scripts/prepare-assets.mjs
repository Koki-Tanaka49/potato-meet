import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const source = process.argv[2];
if (!source) {
  throw new Error("使い方: npm run assets -- <Classic、Sweet、Purpleを横に並べた透過画像>");
}

const names = ["potato-body.png", "potato-body-sweet.png", "potato-body-purple.png"];
const sheet = sharp(source);
const { width, height, hasAlpha } = await sheet.metadata();
if (!hasAlpha || !width || !height) throw new Error("透過画像を指定してください。");

// Reject a cut through a potato before overwriting any of the three bodies.
const alpha = await sheet.clone().extractChannel("alpha").raw().toBuffer();
const edges = [0, Math.round(width / 3), Math.round(2 * width / 3), width];
for (const x of [0, edges[1], edges[2], width - 1]) {
  for (let y = 0; y < height; y++) {
    if (alpha[y * width + x] > 10) throw new Error("3等分の境界と左右端に透明な余白が必要です。");
  }
}

const bodies = await Promise.all(names.map(async (_, i) => {
  const left = edges[i];
  const part = await sheet.clone().extract({ left, top: 0, width: edges[i + 1] - left, height }).png().toBuffer();
  if ((await sharp(part).stats()).channels[3].max === 0) throw new Error("空の列があります。");
  return sharp(part)
    .trim({ background: "#00000000" })
    .resize({ height: 762, withoutEnlargement: true })
    .png().toBuffer();
}));

const output = path.join(process.cwd(), "public/potato");
await mkdir(output, { recursive: true });
await Promise.all(names.map((name, i) => writeFile(path.join(output, name), bodies[i])));
console.log("Classic、Sweet、Purpleの本体を出力しました。");
