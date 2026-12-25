import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AppConfig } from "../config.js";
import type { Logger } from "../logger.js";
import { HumanPacer } from "../safety/pacing.js";
import {
  assertBridgeToolAllowed,
  assertBridgeToolArgs,
  isUiTool,
  type BridgeToolName,
} from "../safety/policy.js";

const require = createRequire(import.meta.url);

const SERVER_NAME = "aistudio-mcp";
const SERVER_VERSION = "0.1.0";

/**
 * Hardening flags passed to the chrome-devtools-mcp child process:
 *  - no in-page JavaScript evaluation (evaluate_script, initScript, javascript: URLs)
 *  - no network / performance / memory tool categories
 *  - no DevTools comments tools, no usage statistics, no CrUX network calls
 * Tool discovery from the page (WebMCP / third-party tools) is off by default and
 * is intentionally never enabled, so the page can never register tools.
 */
const CHILD_SAFETY_ARGS = [
  "--no-javascript-evaluation",
  "--no-category-network",
  "--no-category-performance",
  "--no-category-memory",
  "--no-devtools-comments",
  "--no-usage-statistics",
  "--no-performance-crux",
];

const MAX_STDERR_TAIL_LINES = 60;

export interface BridgeImage {
  mimeType: string;
  data: string;
}

export interface BridgeResult {
  isError: boolean;
  text: string;
  images: BridgeImage[];
}

/** Locate the locally installed chrome-devtools-mcp entry script, if present. */
function resolveLocalServerEntry(): string | undefined {
  try {
    const pkgPath = require.resolve("chrome-devtools-mcp/package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { bin?: Record<string, string> | string };
    const binRel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.["chrome-devtools-mcp"];
    if (!binRel) return undefined;
    const entry = path.resolve(path.dirname(pkgPath), binRel);
    return fs.existsSync(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

export interface ChildSpec {
  command: string;
  args: string[];
}

export function buildChildArgs(cfg: AppConfig): string[] {
  const args = [...CHILD_SAFETY_ARGS];
  const { bridge } = cfg;
  switch (bridge.connectMode) {
    case "auto":
      // Reuse the user's everyday Chrome (visible window, real profile/cookies).
      // Requires Chrome 144+ with remote debugging allowed at chrome://inspect/#remote-debugging.
      args.push("--autoConnect", `--channel=${bridge.channel ?? "stable"}`);
      break;
    case "cdp":
      if (!bridge.cdpUrl) throw new Error("connectMode=cdp requires AISTUDIO_CDP_URL");
      args.push(`--browserUrl=${bridge.cdpUrl}`);
      break;
    case "managed":
      // Fallback: let chrome-devtools-mcp launch its own Chrome with a project profile.
      args.push(`--userDataDir=${bridge.userDataDir}`, `--viewport=${bridge.viewport}`);
      if (bridge.headless) args.push("--headless");
      if (bridge.executablePath) args.push(`--executablePath=${bridge.executablePath}`);
      if (bridge.channel) args.push(`--channel=${bridge.channel}`);
      break;
  }
  // Allow upload_file to reach the user's media files (Downloads / temp /
  // project / AISTUDIO_UPLOAD_ROOTS). Our own policy enforces the same roots
  // plus media-only extensions and size limits before any call is made.
  for (const root of cfg.uploadRoots) {
    args.push(`--workspace=${root}`);
  }
  args.push(...bridge.extraArgs);
  return args;
}

export function buildChildSpec(cfg: AppConfig): ChildSpec {
  const flags = buildChildArgs(cfg);
  const override = cfg.bridge.commandOverride;
  if (override) {
    const parts = override.startsWith("[")
      ? (JSON.parse(override) as unknown[]).filter((p): p is string => typeof p === "string")
      : override.split(/\s+/).filter(Boolean);
    const [command, ...rest] = parts;
    if (!command) throw new Error("AISTUDIO_CHROME_DEVTOOLS_CMD is empty");
    return { command, args: [...rest, ...flags] };
  }
  const localEntry = resolveLocalServerEntry();
  if (localEntry) {
    // Launch the installed entry script with the current Node binary: no shell,
    // no npx network lookup, deterministic version.
    return { command: process.execPath, args: [localEntry, ...flags] };
  }
  // Fallback when the dependency is missing (e.g. a global install without node_modules).
  return { command: "npx", args: ["-y", "chrome-devtools-mcp@latest", ...flags] };
}

function currentEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

function toBridgeResult(raw: unknown): BridgeResult {
  const result = (raw ?? {}) as { content?: unknown; isError?: unknown };
  const texts: string[] = [];
  const images: BridgeImage[] = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (!item || typeof item !== "object") continue;
      const entry = item as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown };
      if (entry.type === "text" && typeof entry.text === "string") texts.push(entry.text);
      else if (entry.type === "image" && typeof entry.data === "string") {
        images.push({ mimeType: typeof entry.mimeType === "string" ? entry.mimeType : "image/png", data: entry.data });
      }
    }
  }
  return { isError: result.isError === true, text: texts.join("\n"), images };
}

/**
 * MCP client for a private chrome-devtools-mcp child process.
 *
 * This is the single choke point between our tool and the browser: every call
 * passes the allowlist in safety/policy.ts and every UI action is paced.
 */
export class ChromeDevtoolsBridge {
  private client: Client | null = null;
  private transport: StdioClientTransport | null = null;
  private connecting: Promise<void> | null = null;
  private closing = false;
  private readonly stderrTail: string[] = [];
  private readonly pacer: HumanPacer;
  private readonly allowedHosts: readonly string[];
  private readonly childLog: Logger;

  constructor(
    private readonly cfg: AppConfig,
    private readonly log: Logger,
  ) {
    this.pacer = new HumanPacer(cfg.timing.actionDelayMs.min, cfg.timing.actionDelayMs.max);
    this.allowedHosts = cfg.aistudio.allowedHosts;
    this.childLog = log.child("child");
  }

  get isConnected(): boolean {
    return this.client !== null;
  }

  get stderrTailText(): string {
    return this.stderrTail.join("\n");
  }

  /** Natural pause for callers between composite steps (not a bridge tool call). */
  async naturalPause(scale = 1): Promise<void> {
    await this.pacer.pause(scale);
  }

  async ensureConnected(): Promise<void> {
    if (this.client) return;
    if (this.closing) throw new Error("chrome-devtools-mcp bridge is closing");
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = null;
      });
    }
    await this.connecting;
  }

  private pushStderr(chunk: string | Buffer): void {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      this.stderrTail.push(line);
      while (this.stderrTail.length > MAX_STDERR_TAIL_LINES) this.stderrTail.shift();
      this.childLog.debug(line);
    }
  }

  private async connect(): Promise<void> {
    const spec = buildChildSpec(this.cfg);
    this.log.info("starting chrome-devtools-mcp child process", { command: spec.command, args: spec.args });
    const transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args,
      stderr: "pipe",
      env: currentEnv(),
    });
    transport.stderr?.on("data", (chunk: string | Buffer) => this.pushStderr(chunk));

    const client = new Client({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: {} });
    client.onclose = () => {
      if (this.client === client) {
        this.client = null;
        this.transport = null;
        this.log.warn("chrome-devtools-mcp child connection closed");
      }
    };

    try {
      await client.connect(transport);
    } catch (error) {
      try {
        await client.close();
      } catch {
        // ignore cleanup errors
      }
      throw error;
    }
    if (this.closing) {
      try {
        await client.close();
      } catch {
        // ignore
      }
      return;
    }
    this.client = client;
    this.transport = transport;
    this.log.info("chrome-devtools-mcp child connected");
  }

  /**
   * Call one of the allowlisted chrome-devtools-mcp tools.
   * Throws PolicyViolationError for anything outside the allowlist.
   */
  async callTool(tool: BridgeToolName, args: Record<string, unknown> = {}): Promise<BridgeResult> {
    assertBridgeToolAllowed(tool);
    assertBridgeToolArgs(tool, args, this.allowedHosts, this.cfg.uploadRoots);
    await this.ensureConnected();
    const client = this.client;
    if (!client) throw new Error("chrome-devtools-mcp is not connected");

    const ui = isUiTool(tool);
    if (ui) await this.pacer.waitTurn();
    try {
      const raw: unknown = await client.callTool({ name: tool, arguments: args }, undefined, {
        timeout: this.cfg.bridge.requestTimeoutMs,
      });
      const result = toBridgeResult(raw);
      if (result.isError) this.log.debug(`bridge tool ${tool} returned isError`, { text: result.text.slice(0, 300) });
      return result;
    } finally {
      if (ui) this.pacer.mark();
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    try {
      await client?.close();
    } catch {
      // ignore
    }
    try {
      await transport?.close();
    } catch {
      // ignore
    }
  }
}
