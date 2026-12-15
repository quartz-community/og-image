import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire as requireFrom } from "node:module";
import path from "node:path";
import sharp from "sharp";
import type { SatoriOptions } from "satori";

/** Bumped when the cached images of the same element could look different. */
const CACHE_FORMAT = 1;

const pluginVersion: string = (() => {
  try {
    return (requireFrom(import.meta.url)("../package.json") as { version: string }).version;
  } catch {
    return "unknown";
  }
})();

class Uncacheable extends Error {}

/**
 * What an image is drawn from: the element tree the design returned, without Preact's internal
 * fields (`__v` counts vnodes, so it differs between builds). A function in it (a component of a
 * custom design) can't be compared, so such an image isn't cached.
 */
function describe(node: unknown): unknown {
  if (node === null || node === undefined || typeof node === "boolean") return null;
  if (typeof node === "string" || typeof node === "number") return node;
  if (Array.isArray(node)) return node.map(describe);
  if (typeof node === "function" || typeof node === "symbol" || typeof node === "bigint") {
    throw new Uncacheable();
  }
  const obj = node as Record<string, unknown>;
  if ("type" in obj && "props" in obj) {
    if (typeof obj.type !== "string") throw new Uncacheable();
    return [obj.type, describe(obj.props)];
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) out[key] = describe(obj[key]);
  return out;
}

/**
 * Generated images, kept between builds in `quartz/.quartz-cache/og-images/` (next to the font
 * cache). An image is looked up by a hash of everything it is drawn from: the element tree, the
 * fonts, its size and format, and the versions of this plugin and sharp. A full build removes the
 * images it didn't use.
 */
export class ImageCache {
  private readonly used = new Set<string>();

  private constructor(
    private readonly dir: string,
    private readonly base: string,
    private readonly ext: string,
  ) {}

  static async open(
    dir: string,
    fonts: SatoriOptions["fonts"],
    opts: { width: number; height: number; imageFormat?: string; colorScheme?: string },
    ext: string,
  ): Promise<ImageCache | undefined> {
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch {
      return undefined;
    }
    const hash = createHash("sha256");
    hash.update(
      JSON.stringify([
        CACHE_FORMAT,
        pluginVersion,
        sharp.versions,
        opts.width,
        opts.height,
        opts.imageFormat ?? "webp",
        opts.colorScheme,
      ]),
    );
    for (const font of fonts) {
      hash.update(JSON.stringify([font.name, font.weight, font.style]));
      hash.update(new Uint8Array(font.data as ArrayBuffer));
    }
    return new ImageCache(dir, hash.digest("hex"), ext);
  }

  /** The key of the image drawn from `element`, or undefined when it can't be cached. */
  key(element: unknown): string | undefined {
    let described: unknown;
    try {
      described = describe(element);
    } catch (err) {
      if (err instanceof Uncacheable) return undefined;
      throw err;
    }
    return createHash("sha256").update(this.base).update(JSON.stringify(described)).digest("hex");
  }

  private file(key: string) {
    return path.join(this.dir, key + this.ext);
  }

  /** Copies the cached image to `dest`; false when there is none. */
  async copyTo(key: string, dest: string): Promise<boolean> {
    try {
      await fs.copyFile(this.file(key), dest);
      this.used.add(key);
      return true;
    } catch {
      return false;
    }
  }

  async put(key: string, image: Uint8Array): Promise<void> {
    this.used.add(key);
    const file = this.file(key);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      await fs.writeFile(tmp, image);
      await fs.rename(tmp, file);
    } catch {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  /** After a full build: remove the images it didn't use (pages changed or removed). */
  async prune(): Promise<void> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter(
          (name) => name.endsWith(this.ext) && !this.used.has(name.slice(0, -this.ext.length)),
        )
        .map((name) => fs.rm(path.join(this.dir, name), { force: true }).catch(() => {})),
    );
  }
}
