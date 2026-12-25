import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LogLevel } from "./logger.js";

/** Project root, both when running from src/ (tsx) and from dist/ (compiled). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type ConnectMode = "auto" | "cdp" | "managed";

export interface AppConfig {
  logLevel: LogLevel;
  bridge: {
    /**
     * How the bridge reaches a browser:
     *  - "auto"    (default) reuse the user's everyday Chrome via chrome-devtools-mcp --autoConnect
     *  - "cdp"     attach to a running Chrome with remote debugging via AISTUDIO_CDP_URL
     *  - "managed" launch a separate Chrome with the project profile
     */
    connectMode: ConnectMode;
    /** Only for connectMode "cdp": e.g. http://127.0.0.1:9333 */
    cdpUrl?: string;
    /** Chrome channel for "auto" (default stable) or "managed" (optional). */
    channel?: string;
    /** Persistent Chrome profile used only when the bridge launches Chrome itself ("managed"). */
    userDataDir: string;
    /** Only for "managed"; the bridge never forces headless by default. */
    headless: boolean;
    viewport: string;
    executablePath?: string;
    extraArgs: string[];
    /** Override the chrome-devtools-mcp command line (e.g. "npx -y chrome-devtools-mcp@latest"). */
    commandOverride?: string;
    requestTimeoutMs: number;
  };
  aistudio: {
    url: string;
    allowedHosts: string[];
    /** How long to wait for a human to finish signing in before failing the tool call. 0 = fail immediately. */
    loginWaitMs: number;
    /** Start from an empty chat for each consultation. */
    freshChatPerAsk: boolean;
  };
  timing: {
    actionDelayMs: { min: number; max: number };
    pollIntervalMs: number;
    navTimeoutMs: number;
    responseTimeoutMs: number;
    settleMs: number;
    noResponseGraceMs: number;
  };
  limits: {
    maxQuestionChars: number;
    maxContextChars: number;
    maxAnswerChars: number;
  };
  debug: {
    dir: string;
    saveSnapshotOnError: boolean;
    saveScreenshotOnError: boolean;
  };
  /** Local archive of consultations (rolling, never sent to the web page). */
  localLog: {
    dir: string;
    retention: number;
  };
  /** Directories from which media attachments may be picked in the browser. */
  uploadRoots: string[];
  behavior: {
    autoOpenPage: boolean;
    /** Ensure Temporary chat is ON before every question (default true). */
    requireTemporaryChat: boolean;
    /** Set Media resolution to High whenever the question has attachments. */
    highMediaResolutionForAttachments: boolean;
  };
}

function loadDotEnv(): void {
  const envPath = path.join(PACKAGE_ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    // Node >= 20.12: built-in .env loader. Existing environment variables win.
    process.loadEnvFile(envPath);
  } catch {
    // A malformed .env should not prevent the server from starting with defaults.
  }
}

function envStr(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function envBool(name: string, fallback: boolean): boolean {
  const value = envStr(name);
  if (value === undefined) return fallback;
  const lower = value.toLowerCase();
  if (["1", "true", "yes", "on"].includes(lower)) return true;
  if (["0", "false", "no", "off"].includes(lower)) return false;
  return fallback;
}

function envInt(name: string, fallback: number, bounds: { min?: number; max?: number } = {}): number {
  const raw = envStr(name);
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  let value = Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
  if (bounds.min !== undefined) value = Math.max(bounds.min, value);
  if (bounds.max !== undefined) value = Math.min(bounds.max, value);
  return value;
}

function parseRange(min: number, max: number): { min: number; max: number } {
  const lo = Math.max(0, Math.min(min, max));
  const hi = Math.max(0, Math.max(min, max));
  return { min: lo, max: hi };
}

function parseList(raw: string | undefined, separators: RegExp = /\s+/): string[] | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
    } catch {
      // fall through to separator splitting
    }
  }
  return trimmed.split(separators).map((item) => item.trim()).filter(Boolean);
}

export function loadConfig(): AppConfig {
  loadDotEnv();

  const logLevelRaw = (envStr("AISTUDIO_LOG_LEVEL") ?? "info").toLowerCase();
  const logLevel: LogLevel = ["debug", "info", "warn", "error"].includes(logLevelRaw) ? (logLevelRaw as LogLevel) : "info";

  const actionDelayMs = parseRange(
    envInt("AISTUDIO_ACTION_DELAY_MIN_MS", 400, { min: 0, max: 60_000 }),
    envInt("AISTUDIO_ACTION_DELAY_MAX_MS", 1200, { min: 0, max: 60_000 }),
  );

  const cdpUrl = envStr("AISTUDIO_CDP_URL");
  const modeRaw = envStr("AISTUDIO_CONNECT_MODE")?.toLowerCase();
  let connectMode: ConnectMode;
  if (modeRaw === undefined) {
    connectMode = cdpUrl ? "cdp" : "auto";
  } else if (modeRaw === "auto" || modeRaw === "cdp" || modeRaw === "managed") {
    connectMode = modeRaw;
  } else {
    throw new Error(`AISTUDIO_CONNECT_MODE must be "auto", "cdp" or "managed", got "${modeRaw}"`);
  }
  if (connectMode === "cdp" && !cdpUrl) {
    throw new Error("AISTUDIO_CONNECT_MODE=cdp requires AISTUDIO_CDP_URL (e.g. http://127.0.0.1:9333)");
  }

  // chrome-devtools-mcp restricts local file access to its workspace roots.
  // We always pass the same roots to the child so upload_file can reach the
  // user's media files; policy.ts additionally enforces them on our side.
  const defaultUploadRoots = [
    path.join(os.homedir(), "Downloads"),
    os.tmpdir(),
    PACKAGE_ROOT,
  ];
  const uploadRoots = Array.from(
    new Set(
      [...defaultUploadRoots, ...(parseList(envStr("AISTUDIO_UPLOAD_ROOTS"), /[;,]/) ?? [])]
        .map((root) => path.resolve(root))
        .filter((root) => fs.existsSync(root)),
    ),
  );

  return {
    logLevel,
    bridge: {
      connectMode,
      cdpUrl,
      channel: envStr("AISTUDIO_CHROME_CHANNEL"),
      userDataDir: path.resolve(PACKAGE_ROOT, envStr("AISTUDIO_USER_DATA_DIR") ?? ".chrome-profile"),
      headless: envBool("AISTUDIO_HEADLESS", false),
      viewport: envStr("AISTUDIO_VIEWPORT") ?? "1280x900",
      executablePath: envStr("AISTUDIO_CHROME_PATH"),
      extraArgs: parseList(envStr("AISTUDIO_CHROME_DEVTOOLS_EXTRA_ARGS")) ?? [],
      commandOverride: envStr("AISTUDIO_CHROME_DEVTOOLS_CMD"),
      requestTimeoutMs: envInt("AISTUDIO_BRIDGE_TIMEOUT_MS", 60_000, { min: 5_000, max: 300_000 }),
    },
    aistudio: {
      url: envStr("AISTUDIO_URL") ?? "https://aistudio.google.com/",
      allowedHosts: (parseList(envStr("AISTUDIO_ALLOWED_HOSTS")) ?? ["aistudio.google.com"]).map((host) => host.toLowerCase()),
      loginWaitMs: envInt("AISTUDIO_LOGIN_WAIT_MS", 120_000, { min: 0, max: 600_000 }),
      freshChatPerAsk: envBool("AISTUDIO_FRESH_CHAT", true),
    },
    timing: {
      actionDelayMs,
      pollIntervalMs: envInt("AISTUDIO_POLL_INTERVAL_MS", 1200, { min: 200, max: 15_000 }),
      navTimeoutMs: envInt("AISTUDIO_NAV_TIMEOUT_MS", 45_000, { min: 5_000, max: 180_000 }),
      responseTimeoutMs: envInt("AISTUDIO_RESPONSE_TIMEOUT_MS", 180_000, { min: 15_000, max: 900_000 }),
      settleMs: envInt("AISTUDIO_SETTLE_MS", 1_800, { min: 300, max: 15_000 }),
      noResponseGraceMs: envInt("AISTUDIO_NO_RESPONSE_GRACE_MS", 45_000, { min: 5_000, max: 300_000 }),
    },
    limits: {
      maxQuestionChars: envInt("AISTUDIO_MAX_QUESTION_CHARS", 6_000, { min: 100, max: 50_000 }),
      maxContextChars: envInt("AISTUDIO_MAX_CONTEXT_CHARS", 8_000, { min: 0, max: 100_000 }),
      maxAnswerChars: envInt("AISTUDIO_MAX_ANSWER_CHARS", 20_000, { min: 500, max: 200_000 }),
    },
    debug: {
      dir: path.resolve(PACKAGE_ROOT, envStr("AISTUDIO_DEBUG_DIR") ?? ".debug"),
      saveSnapshotOnError: envBool("AISTUDIO_DEBUG_SNAPSHOT", true),
      saveScreenshotOnError: envBool("AISTUDIO_DEBUG_SCREENSHOT", false),
    },
    localLog: {
      dir: path.resolve(PACKAGE_ROOT, envStr("AISTUDIO_LOG_DIR") ?? "logs/conversations"),
      retention: envInt("AISTUDIO_LOG_RETENTION", 20, { min: 1, max: 500 }),
    },
    uploadRoots,
    behavior: {
      autoOpenPage: envBool("AISTUDIO_AUTO_OPEN", true),
      requireTemporaryChat: envBool("AISTUDIO_REQUIRE_TEMPORARY_CHAT", true),
      highMediaResolutionForAttachments: envBool("AISTUDIO_HIGH_MEDIA_RESOLUTION", true),
    },
  };
}
