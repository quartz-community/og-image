import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "preact";
import { ImageCache } from "../src/imageCache";
import { defaultImage, defaultOptions, imageWorkerThreads } from "../src/emitter";

const fonts = [
  {
    name: "Body",
    data: new Uint8Array([1, 2, 3]).buffer,
    weight: 400 as const,
    style: "normal" as const,
  },
];
const opts = { width: 1200, height: 630, imageFormat: "webp", colorScheme: "lightMode" };

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
async function open(o = opts, f = fonts) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "og-image-cache-"));
  dirs.push(dir);
  return { dir, cache: (await ImageCache.open(dir, f, o, ".webp"))! };
}

const image = (title: string) =>
  h(
    "div",
    { style: { display: "flex", color: "red" } },
    h("h1", null, title),
    h("p", null, "text"),
  );

describe("ImageCache keys", () => {
  it("are the same for the same element, built anew (Preact's vnode counter is ignored)", async () => {
    const { cache } = await open();
    expect(cache.key(image("A"))).toBe(cache.key(image("A")));
  });

  it("change with anything drawn", async () => {
    const { cache } = await open();
    expect(cache.key(image("A"))).not.toBe(cache.key(image("B")));
    const red = h("div", { style: { color: "red" } }, "x");
    const blue = h("div", { style: { color: "blue" } }, "x");
    expect(cache.key(red)).not.toBe(cache.key(blue));
  });

  it("change with the fonts and the image's size", async () => {
    const a = (await open()).cache.key(image("A"));
    const otherFonts = [{ ...fonts[0]!, data: new Uint8Array([9]).buffer }];
    expect((await open(opts, otherFonts)).cache.key(image("A"))).not.toBe(a);
    expect((await open({ ...opts, width: 600 })).cache.key(image("A"))).not.toBe(a);
  });

  it("don't exist for an element with a component of a custom design (a function)", async () => {
    const { cache } = await open();
    const Custom = () => h("div", null, "x");
    expect(cache.key(h("div", null, h(Custom, null)))).toBeUndefined();
  });
});

describe("ImageCache storage", () => {
  it("copies a stored image, and a full build's prune removes the ones it didn't use", async () => {
    const { dir, cache } = await open();
    const used = cache.key(image("used"))!;
    const old = cache.key(image("old"))!;
    await cache.put(used, new Uint8Array([1, 2]));
    await cache.put(old, new Uint8Array([3]));

    // the next build uses only one of them
    const next = (await ImageCache.open(dir, fonts, opts, ".webp"))!;
    const dest = path.join(dir, "out.webp");
    expect(await next.copyTo(used, dest)).toBe(true);
    expect([...(await fs.readFile(dest))]).toEqual([1, 2]);
    expect(await next.copyTo(cache.key(image("missing"))!, dest)).toBe(false);
    await next.prune();
    const left = (await fs.readdir(dir)).filter((f) => f !== "out.webp");
    expect(left).toEqual([`${used}.webp`]);
  });
});

describe("imageWorkerThreads", () => {
  it("uses worker threads for many images of the built-in design", () => {
    expect(imageWorkerThreads(defaultOptions, 3000)).toBeGreaterThan(0);
  });

  it("keeps a small site, or a design given as a function, in the main thread", () => {
    expect(imageWorkerThreads(defaultOptions, 100)).toBe(0);
    const custom = {
      ...defaultOptions,
      imageStructure: (o: Parameters<typeof defaultImage>[0]) => defaultImage(o),
    };
    expect(imageWorkerThreads(custom, 3000)).toBe(0);
    expect(
      imageWorkerThreads({ ...defaultOptions, readingTimeText: (m) => `${m} min` }, 3000),
    ).toBe(0);
  });
});
