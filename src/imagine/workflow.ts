/**
 * Pure ComfyUI /imagine helpers. No I/O.
 */

export const DEFAULT_CHECKPOINT = "sd_xl_base_1.0.safetensors";
export const DEFAULT_NEGATIVE = "";
export const SDXL_WIDTH = 1024;
export const SDXL_HEIGHT = 1024;
export const SDXL_STEPS = 30;
export const SDXL_CFG = 7;
export const SDXL_SAMPLER = "dpmpp_2m";
export const SDXL_SCHEDULER = "karras";

export interface WorkflowOptions {
  prompt: string;
  negative?: string;
  checkpoint?: string;
  seed: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
  filenamePrefix?: string;
}

export interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
}

export type ComfyWorkflow = Record<string, ComfyNode>;

/** Standard SDXL txt2img graph in ComfyUI API format. */
export function buildSdxlWorkflow(opts: WorkflowOptions): ComfyWorkflow {
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error("imagine: prompt is required");
  const negative = (opts.negative ?? DEFAULT_NEGATIVE).trim();
  const checkpoint = (opts.checkpoint ?? DEFAULT_CHECKPOINT).trim() || DEFAULT_CHECKPOINT;
  const seed = Number.isFinite(opts.seed) ? Math.floor(opts.seed) : 0;

  return {
    "4": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: checkpoint },
    },
    "6": {
      class_type: "CLIPTextEncode",
      inputs: { text: prompt, clip: ["4", 1] },
    },
    "7": {
      class_type: "CLIPTextEncode",
      inputs: { text: negative, clip: ["4", 1] },
    },
    "5": {
      class_type: "EmptyLatentImage",
      inputs: {
        width: opts.width ?? SDXL_WIDTH,
        height: opts.height ?? SDXL_HEIGHT,
        batch_size: 1,
      },
    },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed,
        steps: opts.steps ?? SDXL_STEPS,
        cfg: opts.cfg ?? SDXL_CFG,
        sampler_name: opts.sampler ?? SDXL_SAMPLER,
        scheduler: opts.scheduler ?? SDXL_SCHEDULER,
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    "8": {
      class_type: "VAEDecode",
      inputs: { samples: ["3", 0], vae: ["4", 2] },
    },
    "9": {
      class_type: "SaveImage",
      inputs: { filename_prefix: opts.filenamePrefix ?? "kaldera", images: ["8", 0] },
    },
  };
}

export interface ImagineArgs {
  prompt: string;
  negative?: string;
}

/** Validate imagine tool arguments. */
export function parseImagineArgs(args: Record<string, unknown> | null | undefined): ImagineArgs {
  const prompt = typeof args?.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) throw new Error("imagine: prompt is required");
  const negative = typeof args?.negative === "string" ? args.negative.trim() : undefined;
  return negative ? { prompt, negative } : { prompt };
}

/** Parse a user `/imagine <idea>` line. Returns null when the line is not that command. */
export function parseImagineCommand(line: string): { idea: string } | null {
  const trimmed = line.trim();
  const match = trimmed.match(/^\/imagine(?:\s+([\s\S]+))?$/i);
  if (!match) return null;
  return { idea: (match[1] ?? "").trim() };
}

/** Pull a usable SDXL prompt out of a model rewrite, dropping think tags and fences. */
export function extractRewrittenPrompt(raw: string, fallback: string): string {
  let text = (raw ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = text.match(/```(?:\w+)?\n?([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  text = text.replace(/^["'`]+|["'`]+$/g, "").trim();
  const firstLine = text.split(/\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return firstLine || fallback.trim();
}

export interface HistoryImage {
  filename: string;
  subfolder: string;
  type: string;
}

/** Find the first saved image in a ComfyUI /history/<id> payload. */
export function extractHistoryImage(history: unknown, promptId: string): HistoryImage | null {
  if (!history || typeof history !== "object") return null;
  const entry = (history as Record<string, unknown>)[promptId];
  if (!entry || typeof entry !== "object") return null;
  const outputs = (entry as { outputs?: Record<string, { images?: HistoryImage[] }> }).outputs;
  if (!outputs) return null;
  for (const node of Object.values(outputs)) {
    const image = node?.images?.[0];
    if (image?.filename) {
      return {
        filename: image.filename,
        subfolder: image.subfolder ?? "",
        type: image.type ?? "output",
      };
    }
  }
  return null;
}

export function historyHasError(history: unknown, promptId: string): string | null {
  if (!history || typeof history !== "object") return null;
  const entry = (history as Record<string, unknown>)[promptId] as
    | { status?: { status_str?: string; messages?: unknown } }
    | undefined;
  if (!entry) return null;
  if (entry.status?.status_str === "error") {
    return "ComfyUI reported a workflow error";
  }
  return null;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 0x1_0000_0000);
}
