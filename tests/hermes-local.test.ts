/**
 * Hermes 4.3 local defaults: LM Studio URL + wire model id.
 */

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { makeStreamingOpenAiDriver, normalizeOpenAiBaseUrl } from "../src/drivers/streaming-openai.js";
import { defaultBaseUrl } from "../src/drivers/driver-factory.js";
import { wireLocalModel, defaultLocalBaseUrl } from "../src/local-hermes.js";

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

async function loadConfigWithArgv(argv: string[]) {
  const original = process.argv;
  process.argv = ["node", "main.js", ...argv];
  try {
    const { loadConfig } = await import("../src/cli/config.js");
    return loadConfig();
  } finally {
    process.argv = original;
  }
}

describe("Hermes 4.3 local defaults", () => {
  const prevLocal = process.env.KALDERA_LOCAL_BASE_URL;

  afterEach(() => {
    if (prevLocal === undefined) delete process.env.KALDERA_LOCAL_BASE_URL;
    else process.env.KALDERA_LOCAL_BASE_URL = prevLocal;
  });

  it("maps Hermes aliases and the Hugging Face id to hermes-4.3-36b", () => {
    assert.equal(wireLocalModel("hermes"), "hermes-4.3-36b");
    assert.equal(wireLocalModel("NousResearch/Hermes-4.3-36B"), "hermes-4.3-36b");
    assert.equal(wireLocalModel("llama3"), "llama3");
  });

  it("defaults Hermes to LM Studio and other local models to Ollama", () => {
    delete process.env.KALDERA_LOCAL_BASE_URL;
    assert.equal(defaultLocalBaseUrl("hermes-4.3-36b"), "http://127.0.0.1:1234");
    assert.equal(defaultBaseUrl("local", "hermes-4.3-36b"), "http://127.0.0.1:1234");
    assert.equal(defaultBaseUrl("local", "llama3"), "http://127.0.0.1:11434");
  });

  it("lets --base-url and KALDERA_LOCAL_BASE_URL win", async () => {
    process.env.KALDERA_LOCAL_BASE_URL = "http://127.0.0.1:9999";
    const envCfg = await loadConfigWithArgv(["-m", "hermes", "-p", "hi"]);
    assert.equal(envCfg.baseUrl, "http://127.0.0.1:9999");

    delete process.env.KALDERA_LOCAL_BASE_URL;
    const flagCfg = await loadConfigWithArgv(["-m", "hermes", "--base-url", "http://127.0.0.1:1234/v1", "-p", "hi"]);
    assert.equal(flagCfg.baseUrl, "http://127.0.0.1:1234/v1");
    assert.equal(normalizeOpenAiBaseUrl(flagCfg.baseUrl), "http://127.0.0.1:1234");
  });

  it("sends /v1/chat/completions with model hermes-4.3-36b", async () => {
    let seenUrl = "";
    let seenModel = "";
    const srv = await startServer((req, res) => {
      seenUrl = req.url || "";
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        seenModel = body.model;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }));
      });
    });

    try {
      const driver = makeStreamingOpenAiDriver({
        baseUrl: `http://127.0.0.1:${srv.port}/v1`,
        model: "hermes-4.3-36b",
      });
      const out = await driver.chat([{ role: "user", from: "User", content: "hi" }]);
      assert.equal(out.text, "ok");
      assert.equal(seenUrl, "/v1/chat/completions");
      assert.equal(seenModel, "hermes-4.3-36b");
    } finally {
      await srv.close();
    }
  });
});
