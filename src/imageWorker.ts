import { parentPort } from "node:worker_threads";
import satori, { type SatoriOptions } from "satori";
import sharp from "sharp";
import type { GlobalConfiguration } from "@quartz-community/types";
import {
  defaultImage,
  defaultOptions,
  loadAdditionalAsset,
  ogImageOutput,
  type SocialImageFileData,
  type SocialImageOptions,
} from "./emitter.js";

/** Sent once to each worker: what every image of the build shares. */
export type ImageWorkerInit = {
  fonts: SatoriOptions["fonts"];
  cfg: GlobalConfiguration;
  /** The plugin's options without its functions (the defaults are used in the worker). */
  userOpts: Omit<SocialImageOptions, "imageStructure" | "readingTimeText">;
  iconBase64: string | undefined;
};

/** One image to make. */
export type ImageTask = { title: string; description: string; fileData: SocialImageFileData };

let init: ImageWorkerInit | undefined;

async function render(task: ImageTask): Promise<Uint8Array> {
  const { fonts, cfg, iconBase64 } = init!;
  const userOpts = { ...defaultOptions, ...init!.userOpts } as SocialImageOptions;
  const element = defaultImage({
    cfg,
    userOpts,
    title: task.title,
    description: task.description,
    fonts,
    fileData: task.fileData,
    iconBase64,
  });
  const svg = await satori(element as Parameters<typeof satori>[0], {
    width: userOpts.width,
    height: userOpts.height,
    fonts,
    loadAdditionalAsset,
  });
  const out = await ogImageOutput(userOpts.imageFormat)
    .encode(sharp(Buffer.from(svg)))
    .toBuffer();
  // a copy in memory of its own: sharp's buffer is native memory, which can't be transferred
  return new Uint8Array(out);
}

parentPort?.on("message", (msg: { init?: ImageWorkerInit; id?: number; task?: ImageTask }) => {
  if (msg.init) {
    init = msg.init;
    return;
  }
  const id = msg.id!;
  render(msg.task!).then(
    (image) => parentPort!.postMessage({ id, image }, [image.buffer as ArrayBuffer]),
    (err: unknown) =>
      parentPort!.postMessage({
        id,
        error: err instanceof Error ? (err.stack ?? err.message) : String(err),
      }),
  );
});
