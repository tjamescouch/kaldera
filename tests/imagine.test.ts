/**
 * Imagine / ComfyUI: pure workflow + command parsing, client against a stub server.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSdxlWorkflow,
  parseImagineArgs,
  parseImagineCommand,
  extractRewrittenPrompt,
  extractHistoryImage,
} from "../src/imagine/workflow.js";
import { ComfyClient, ComfyUnreachableError } from "../src/imagine/comfy-client.js";
import { executeImagine } from "../src/tools/imagine.js";

function startServer(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        port,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

describe("SDXL workflow builder", () => {
  it("builds the standard txt2img graph", () => {
    const wf = buildSdxlWorkflow({ prompt: "a quiet kitchen at dusk", seed: 42 });
    assert.strictEqual(wf["4"].class_type, "CheckpointLoaderSimple");
    assert.strictEqual(wf["4"].inputs.ckpt_name, "sd_xl_base_1.0.safetensors");
    assert.strictEqual(wf["6"].class_type, "CLIPTextEncode");
    assert.strictEqual(wf["6"].inputs.text, "a quiet kitchen at dusk");
    assert.strictEqual(wf["7"].class_type, "CLIPTextEncode");
    assert.strictEqual(wf["5"].class_type, "EmptyLatentImage");
    assert.strictEqual(wf["5"].inputs.width, 1024);
    assert.strictEqual(wf["5"].inputs.height, 1024);
    assert.strictEqual(wf["3"].class_type, "KSampler");
    assert.strictEqual(wf["3"].inputs.steps, 30);
    assert.strictEqual(wf["3"].inputs.cfg, 7);
    assert.strictEqual(wf["3"].inputs.sampler_name, "dpmpp_2m");
    assert.strictEqual(wf["3"].inputs.scheduler, "karras");
    assert.strictEqual(wf["3"].inputs.seed, 42);
    assert.strictEqual(wf["8"].class_type, "VAEDecode");
    assert.strictEqual(wf["9"].class_type, "SaveImage");
  });

  it("rejects an empty prompt", () => {
    assert.throws(() => buildSdxlWorkflow({ prompt: "  ", seed: 1 }), /prompt is required/);
  });
});

describe("imagine prompt parsing", () => {
  it("parses /imagine ideas and ignores other lines", () => {
    assert.deepStrictEqual(parseImagineCommand("/imagine a quiet kitchen at dusk"), {
      idea: "a quiet kitchen at dusk",
    });
    assert.deepStrictEqual(parseImagineCommand("  /IMAGINE  fog over the ridge  "), {
      idea: "fog over the ridge",
    });
    assert.deepStrictEqual(parseImagineCommand("/imagine"), { idea: "" });
    assert.strictEqual(parseImagineCommand("imagine a kitchen"), null);
    assert.strictEqual(parseImagineCommand("hello"), null);
  });

  it("parses tool args", () => {
    assert.deepStrictEqual(parseImagineArgs({ prompt: " oak table ", negative: " blur " }), {
      prompt: "oak table",
      negative: "blur",
    });
    assert.throws(() => parseImagineArgs({}), /prompt is required/);
  });

  it("extracts a rewritten prompt from model text", () => {
    assert.strictEqual(
      extractRewrittenPrompt("<think>plan</think>\nA ceramic bowl of oranges on a sunlit oak table", "oranges"),
      "A ceramic bowl of oranges on a sunlit oak table",
    );
    assert.strictEqual(extractRewrittenPrompt("", "fallback idea"), "fallback idea");
  });

  it("reads the first history image", () => {
    const history = {
      abc: { outputs: { "9": { images: [{ filename: "kaldera_0001.png", subfolder: "", type: "output" }] } } },
    };
    assert.deepStrictEqual(extractHistoryImage(history, "abc"), {
      filename: "kaldera_0001.png",
      subfolder: "",
      type: "output",
    });
  });
});

describe("ComfyUI client against a stub server", () => {
  it("posts the workflow, polls history, fetches the image, and writes a sidecar", async () => {
    const png = Buffer.from("fake-png-bytes");
    let posted: unknown;
    const srv = await startServer((req, res) => {
      if (req.method === "POST" && req.url === "/prompt") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c as Buffer));
        req.on("end", () => {
          posted = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "pid-1" }));
        });
        return;
      }
      if (req.method === "GET" && req.url === "/history/pid-1") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          "pid-1": {
            outputs: { "9": { images: [{ filename: "kaldera_0001.png", subfolder: "", type: "output" }] } },
          },
        }));
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/view?")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(png);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const imagesDir = mkdtempSync(join(tmpdir(), "kaldera-images-"));
    try {
      const client = new ComfyClient({
        baseUrl: `http://127.0.0.1:${srv.port}`,
        imagesDir,
        pollMs: 10,
        timeoutMs: 2000,
      });
      const result = await client.render({ prompt: "a quiet kitchen at dusk" }, 99);
      assert.ok(existsSync(result.path));
      assert.deepStrictEqual(readFileSync(result.path), png);
      const sidecar = JSON.parse(readFileSync(result.sidecarPath, "utf8"));
      assert.strictEqual(sidecar.prompt, "a quiet kitchen at dusk");
      assert.strictEqual(sidecar.seed, 99);
      const body = posted as { prompt: Record<string, { class_type: string }> };
      assert.strictEqual(body.prompt["4"].class_type, "CheckpointLoaderSimple");
      assert.strictEqual(body.prompt["3"].class_type, "KSampler");
    } finally {
      await srv.close();
    }
  });

  it("fails gracefully when ComfyUI is unreachable", async () => {
    const client = new ComfyClient({
      baseUrl: "http://127.0.0.1:1",
      timeoutMs: 500,
    });
    await assert.rejects(() => client.render({ prompt: "x" }, 1), (err: unknown) => {
      assert.ok(err instanceof ComfyUnreachableError);
      assert.match((err as Error).message, /isn't reachable/);
      return true;
    });
    const msg = await executeImagine({ prompt: "x" }, client);
    assert.match(msg, /isn't reachable/);
  });
});
