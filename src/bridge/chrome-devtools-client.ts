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
 * 传给 chrome-devtools-mcp 子进程的安全加固参数：
 *  - 禁止页面内 JavaScript 求值（evaluate_script、initScript、javascript: URL）
 *  - 禁用 network / performance / memory 工具类别
 *  - 禁用 DevTools comments 工具、使用统计以及 CrUX 网络请求
 * 默认关闭且有意永不启用从页面发现工具（WebMCP / 第三方工具），
 * 因此页面永远无法注册工具。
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

/** 查找本地安装的 chrome-devtools-mcp 入口脚本（如果存在）。 */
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
      // 复用用户日常使用的 Chrome（可见窗口、真实的配置文件和 Cookie）。
      // 需要 Chrome 144+，并在 chrome://inspect/#remote-debugging 中允许远程调试。
      args.push("--autoConnect", `--channel=${bridge.channel ?? "stable"}`);
      break;
    case "cdp":
      if (!bridge.cdpUrl) throw new Error("connectMode=cdp requires AISTUDIO_CDP_URL");
      args.push(`--browserUrl=${bridge.cdpUrl}`);
      break;
    case "managed":
      // 回退方案：让 chrome-devtools-mcp 使用项目配置目录启动自己的 Chrome。
      args.push(`--userDataDir=${bridge.userDataDir}`, `--viewport=${bridge.viewport}`);
      if (bridge.headless) args.push("--headless");
      if (bridge.executablePath) args.push(`--executablePath=${bridge.executablePath}`);
      if (bridge.channel) args.push(`--channel=${bridge.channel}`);
      break;
  }
  // 允许 upload_file 访问用户的媒体文件（Downloads / 临时目录 /
  // 项目目录 / AISTUDIO_UPLOAD_ROOTS）。我们自己的策略在发起任何调用前
  // 同样会校验这些目录，并额外限制仅允许媒体扩展名和大小限制。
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
    // 使用当前 Node 可执行文件直接启动已安装的入口脚本：不经过 shell，
    // 不触发 npx 网络查询，版本确定。
    return { command: process.execPath, args: [localEntry, ...flags] };
  }
  // 依赖缺失时的回退方案（例如没有 node_modules 的全局安装）。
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
 * 私有 chrome-devtools-mcp 子进程的 MCP 客户端。
 *
 * 这是我们的工具与浏览器之间的唯一关卡：每次调用都要经过
 * safety/policy.ts 的白名单，每个 UI 操作都有节奏控制。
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

  /** 供调用方在组合步骤之间使用的自然停顿（不是桥接工具调用）。 */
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
        // 忽略清理错误
      }
      throw error;
    }
    if (this.closing) {
      try {
        await client.close();
      } catch {
        // 忽略
      }
      return;
    }
    this.client = client;
    this.transport = transport;
    this.log.info("chrome-devtools-mcp child connected");
  }

  /**
   * 调用白名单中的某个 chrome-devtools-mcp 工具。
   * 对白名单之外的任何调用抛出 PolicyViolationError。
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
      // 忽略
    }
    try {
      await transport?.close();
    } catch {
      // 忽略
    }
  }
}
