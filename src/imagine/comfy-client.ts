/**
 * ComfyUI HTTP client. Side effects live here: fetch, disk, macOS `open`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { timedFetch } from "../utils/timed-fetch.js";
import {
  DEFAULT_CHECKPOINT,
  buildSdxlWorkflow,
  extractHistoryImage,
  historyHasError,
  randomSeed,
  type ImagineArgs,
} from "./workflow.js";

export interface ComfyClientConfig {
  baseUrl?: string;
  checkpoint?: string;
  imagesDir?: string;
  pollMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ImagineResult {
  path: string;
  sidecarPath: string;
  prompt: string;
  negative: string;
  seed: number;
}

export class ComfyUnreachableError extends Error {
  constructor(url: string, cause?: unknown) {
    super(`ComfyUI isn't reachable at ${url}. Start ComfyUI locally, or set KALDERA_COMFYUI_URL.`);
    this.name = "ComfyUnreachableError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function resolveComfyUrl(explicit?: string): string {
  const raw = (explicit || process.env.KALDERA_COMFYUI_URL || "http://127.0.0.1:8188").trim();
  return raw.replace(/\/+$/, "");
}

export function resolveCheckpoint(explicit?: string): string {
  return (explicit || process.env.KALDERA_COMFYUI_CHECKPOINT || DEFAULT_CHECKPOINT).trim() || DEFAULT_CHECKPOINT;
}

export function defaultImagesDir(): string {
  return process.env.KALDERA_IMAGES_DIR?.trim()
    || join(process.env.HOME || homedir(), ".kaldera", "images");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ComfyClient {
  readonly baseUrl: string;
  readonly checkpoint: string;
  readonly imagesDir: string;
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: ComfyClientConfig = {}) {
    this.baseUrl = resolveComfyUrl(cfg.baseUrl);
    this.checkpoint = resolveCheckpoint(cfg.checkpoint);
    this.imagesDir = cfg.imagesDir ?? defaultImagesDir();
    this.pollMs = cfg.pollMs ?? 400;
    this.timeoutMs = cfg.timeoutMs ?? 120_000;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  async render(args: ImagineArgs, seed = randomSeed()): Promise<ImagineResult> {
    const workflow = buildSdxlWorkflow({
      prompt: args.prompt,
      negative: args.negative,
      checkpoint: this.checkpoint,
      seed,
    });

    let promptId: string;
    try {
      promptId = await this.queue(workflow);
    } catch (err) {
      if (err instanceof ComfyUnreachableError) throw err;
      throw new ComfyUnreachableError(this.baseUrl, err);
    }

    const image = await this.waitForImage(promptId);
    const bytes = await this.fetchView(image);
    return this.save(bytes, {
      prompt: args.prompt,
      negative: args.negative ?? "",
      seed,
    });
  }

  private async queue(workflow: unknown): Promise<string> {
    const res = await this.request(`${this.baseUrl}/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: "kaldera" }),
      timeoutMs: 15_000,
      where: "comfy /prompt",
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`ComfyUI /prompt failed (${res.status}): ${text.slice(0, 300)}`);
    }
    const data = await res.json() as { prompt_id?: string; error?: unknown };
    if (!data.prompt_id) {
      throw new Error(`ComfyUI /prompt returned no prompt_id: ${JSON.stringify(data).slice(0, 300)}`);
    }
    return data.prompt_id;
  }

  private async waitForImage(promptId: string) {
    const deadline = Date.now() + this.timeoutMs;
    while (Date.now() < deadline) {
      const res = await this.request(`${this.baseUrl}/history/${encodeURIComponent(promptId)}`, {
        timeoutMs: 10_000,
        where: "comfy /history",
      });
      if (!res.ok) {
        throw new Error(`ComfyUI /history failed (${res.status})`);
      }
      const history = await res.json();
      const err = historyHasError(history, promptId);
      if (err) throw new Error(err);
      const image = extractHistoryImage(history, promptId);
      if (image) return image;
      await sleep(this.pollMs);
    }
    throw new Error(`ComfyUI timed out waiting for prompt ${promptId}`);
  }

  private async fetchView(image: { filename: string; subfolder: string; type: string }): Promise<Buffer> {
    const q = new URLSearchParams({
      filename: image.filename,
      subfolder: image.subfolder,
      type: image.type,
    });
    const res = await this.request(`${this.baseUrl}/view?${q.toString()}`, {
      timeoutMs: 30_000,
      where: "comfy /view",
    });
    if (!res.ok) throw new Error(`ComfyUI /view failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  private save(bytes: Buffer, meta: { prompt: string; negative: string; seed: number }): ImagineResult {
    mkdirSync(this.imagesDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = `${stamp}-${meta.seed}`;
    const path = join(this.imagesDir, `${base}.png`);
    const sidecarPath = join(this.imagesDir, `${base}.json`);
    writeFileSync(path, bytes);
    writeFileSync(sidecarPath, JSON.stringify({
      prompt: meta.prompt,
      negative: meta.negative,
      seed: meta.seed,
      path,
      checkpoint: this.checkpoint,
      comfyUrl: this.baseUrl,
      createdAt: new Date().toISOString(),
    }, null, 2) + "\n");
    return { path, sidecarPath, prompt: meta.prompt, negative: meta.negative, seed: meta.seed };
  }

  private async request(url: string, init: RequestInit & { timeoutMs?: number; where?: string }) {
    try {
      if (this.fetchImpl === fetch) return await timedFetch(url, init);
      return await this.fetchImpl(url, init);
    } catch (err) {
      throw new ComfyUnreachableError(this.baseUrl, err);
    }
  }
}

/** Open a saved image on macOS. No-op elsewhere; never throws. */
export function openImageIfMac(path: string): void {
  if (process.platform !== "darwin") return;
  try {
    spawnSync("open", [path], { stdio: "ignore" });
  } catch {
    /* best effort */
  }
}

export function formatImagineSuccess(result: ImagineResult): string {
  return `Saved image: ${result.path}\nseed: ${result.seed}`;
}

export function formatImagineError(err: unknown): string {
  if (err instanceof ComfyUnreachableError) return err.message;
  const msg = err instanceof Error ? err.message : String(err);
  return `imagine failed: ${msg}`;
}
