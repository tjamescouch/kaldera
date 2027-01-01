/**
 * Thin process client for the ocontext Python engine.
 * Side effects live here: spawn python3, speak JSON lines, shut down.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Logger } from "../../logger.js";
import { resolveBridgePath, resolveOcontextRoot, defaultOcontextDir, sanitizeNamespace } from "./resolve.js";

export interface OContextClientConfig {
  namespace?: string;
  rootDir?: string;
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

export class OContextClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private ready: Promise<void> | null = null;
  readonly namespace: string;
  readonly rootDir: string;

  constructor(cfg: OContextClientConfig = {}) {
    this.namespace = sanitizeNamespace(cfg.namespace);
    this.rootDir = cfg.rootDir ?? defaultOcontextDir();
  }

  async init(): Promise<void> {
    if (!this.ready) this.ready = this.start();
    await this.ready;
  }

  private async start(): Promise<void> {
    const python = process.env.KALDERA_PYTHON || "python3";
    const bridge = resolveBridgePath();
    const ocontextRoot = resolveOcontextRoot();
    this.proc = spawn(python, [bridge], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, OCONTEXT_ROOT: ocontextRoot, PYTHONUNBUFFERED: "1" },
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.proc.stderr.on("data", (chunk: string) => {
      const t = chunk.trim();
      if (t) Logger.warn(`[ocontext] ${t}`);
    });
    this.proc.unref();
    this.proc.on("exit", (code) => {
      const err = new Error(`ocontext bridge exited (${code ?? "null"})`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.proc = null;
      this.ready = null;
    });
    await this.callRaw("init", { namespace: this.namespace, root_dir: this.rootDir });
  }

  private onStdout(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) !== -1) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg: { id?: number; ok?: boolean; result?: unknown; error?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        Logger.warn(`[ocontext] non-json bridge line: ${line.slice(0, 120)}`);
        continue;
      }
      const id = typeof msg.id === "number" ? msg.id : -1;
      const pending = this.pending.get(id);
      if (!pending) continue;
      this.pending.delete(id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || "ocontext bridge error"));
    }
  }

  async call<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    await this.init();
    return this.callRaw<T>(op, args);
  }

  private callRaw<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!this.proc) throw new Error("ocontext bridge is not running");
    const id = this.nextId++;
    const payload = JSON.stringify({ id, op, args }) + "\n";
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject });
      this.proc!.stdin.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  close(): void {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch { /* ignore */ }
    try { this.proc.kill(); } catch { /* ignore */ }
    this.proc = null;
    this.ready = null;
  }
}
