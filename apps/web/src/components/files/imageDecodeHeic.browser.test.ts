import { expect, it } from "vite-plus/test";
import { loadHeicTo } from "../../lib/heicTo";
import { decodeImagePreview } from "./decodeImagePreview";

// 16x8 four-colour HEIC (HEVC, quality 100, 4:4:4), generated from a synthetic
// image with pillow-heif 1.9.0. It contains no third-party content.
const HEIC_BASE64 =
  "AAAAHGZ0eXBoZWl4AAAAAG1pZjFoZWl4bWlhZgAAAX5tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABogABAAAAAAAAAV4AAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/mlwcnAAAADeaXBjbwAAAHdodmNDAQQIAAAAnjgAAAAAHvAA/P/4+AAADwNgAAEAF0ABDAH//wQIAAADAJ44AAADAAAeugJAYQABACpCAQEECAAAAwCeOAAAAwAAHpAEECCy3VXTXNwENBgQAAADAZAAAAMAEIBiAAEACEQBwXMYMBiQAAAAE2NvbHJuY2x4AAEADQAGgAAAABRpc3BlAAAAAAAAAEAAAABAAAAAKGNsYXAAAAAQAAAAAQAAAAgAAAAB////0AAAAAL////IAAAAAgAAABBwaXhpAAAAAAMICAgAAAAYaXBtYQAAAAAAAAABAAEFgQIDBYQAAAFmbWRhdAAAAVooAa8GsgjILyuAaACBN5n+AEY/vmvI3I+av4/aq3CeAHFZNcRLvf813nER+SZBUe8HhGdVvYauFvIN3rAOkXogF3E79hy8QA+MaoQJHYu5q7j66+EwBUOyPvHf76ufirNsfe9baU/h/yP0YyU4jr81TvErVYpZu51dK7TsKTz4L85zRarf2+qWivbn5Xzf7CiiX6f/xV/yN/cYe2thDDn0v9+tf8kJ8xJmMhFjo0vu8Fv1lI2M7rxkKSOQ4+A/+PP7Ti7lMrbcj+o0FnZJ+YfWeq3oqHscRCDWitV+Gb+by+P+LfwV6qgSg8D9LG07HHNypmibWyeXy734SV83tma1qnhR30zZzH3zfDCKoH5VTkOz8Fm5TvXu3/d9VFF8Y9aw8kQmEY9A3ZiY4+Q6KEKhyQ0j0V/lVr76jcfR8hq1BXKAGj3Ae7KpWpw0hcWH2etfACboBmS+NT5g";

const SAMPLES: Array<[number, number, [number, number, number]]> = [
  [4, 2, [254, 0, 0]],
  [12, 2, [0, 255, 1]],
  [4, 6, [0, 1, 252]],
  [12, 6, [255, 255, 255]],
];

function heicBlob() {
  const bytes = Uint8Array.from(atob(HEIC_BASE64), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: "image/heic" });
}

async function pixelData(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas context.");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return { width: bitmap.width, height: bitmap.height, data };
  } finally {
    bitmap.close();
  }
}

function expectFixturePixels(width: number, data: Uint8ClampedArray) {
  for (const [x, y, expected] of SAMPLES) {
    const offset = (y * width + x) * 4;
    const actual = data.subarray(offset, offset + 4);
    expected.forEach((channel, index) => {
      expect(Math.abs(actual[index]! - channel)).toBeLessThanOrEqual(16);
    });
    expect(actual[3]).toBe(255);
  }
}

it("decodes a real HEIC through the image worker and the shared heic-to asset", async () => {
  const src = URL.createObjectURL(heicBlob());
  try {
    const blob = await decodeImagePreview(src, true, new AbortController().signal);
    expect(blob.type).toBe("image/png");
    const { width, height, data } = await pixelData(blob);
    expect([width, height]).toEqual([16, 8]);
    expectFixturePixels(width, data);
  } finally {
    URL.revokeObjectURL(src);
  }
});

it("loads the shared heic-to asset in the window", async () => {
  const heicTo = await loadHeicTo();
  const bitmap = await heicTo({ blob: heicBlob(), type: "bitmap" });
  try {
    expect([bitmap.width, bitmap.height]).toEqual([16, 8]);
  } finally {
    bitmap.close();
  }
});
