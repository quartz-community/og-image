import { Worker } from "node:worker_threads";
import type { ImageTask, ImageWorkerInit } from "./imageWorker.js";

type Pending = { resolve: (image: Buffer) => void; reject: (err: Error) => void };

/**
 * Worker threads that make social images. satori lays an image out on the thread that calls it
 * (about 7 ms an image), so with one thread a large site's images took tens of seconds; each
 * worker loads satori and the fonts once and makes images until the build's are done. Each
 * worker gets two images at a time, so its satori work overlaps sharp's encoding (which runs on
 * Node's thread pool).
 */
export class ImagePool {
  private readonly workers: Worker[] = [];
  /** One entry per free slot (two per worker). */
  private readonly free: Worker[] = [];
  private readonly waiting: (Pending & { task: ImageTask })[] = [];
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private broken: Error | undefined;

  constructor(threads: number, init: ImageWorkerInit, perWorker = 2) {
    for (let i = 0; i < threads; i++) {
      const worker = new Worker(new URL("./imageWorker.js", import.meta.url), {
        // rendering allocates heavily: V8's default young generation spends much time collecting
        resourceLimits: { maxYoungGenerationSizeMb: 64 },
      });
      worker.postMessage({ init });
      worker.on("message", (msg: { id: number; image?: Uint8Array; error?: string }) => {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        this.free.push(worker);
        if (msg.error !== undefined) p?.reject(new Error(msg.error));
        else
          p?.resolve(Buffer.from(msg.image!.buffer, msg.image!.byteOffset, msg.image!.byteLength));
        this.pump();
      });
      // a worker that crashed takes its images with it: fail them, and every image after them
      const fail = (err: Error) => {
        this.broken ??= err;
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        for (const w of this.waiting.splice(0)) w.reject(err);
      };
      worker.on("error", fail);
      worker.on("exit", (code) => {
        if (code !== 0 && !this.closing)
          fail(new Error(`og-image worker exited with code ${code}`));
      });
      this.workers.push(worker);
      for (let j = 0; j < perWorker; j++) this.free.push(worker);
    }
  }

  private closing = false;

  render(task: ImageTask): Promise<Buffer> {
    if (this.broken) return Promise.reject(this.broken);
    return new Promise((resolve, reject) => {
      this.waiting.push({ task, resolve, reject });
      this.pump();
    });
  }

  private pump() {
    while (!this.broken && this.free.length > 0 && this.waiting.length > 0) {
      const worker = this.free.shift()!;
      const { task, resolve, reject } = this.waiting.shift()!;
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, task });
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
