import fs from "node:fs";
import path from "node:path";
import type { LogLevel } from "../logger.js";

/**
 * 在尝试任何浏览器操作之前抛出的策略违规错误。
 * 这些错误绝不会被吞掉：策略违规意味着存在 bug 或对桥接器的误用，
 * 而不是页面不稳定。
 */
export class PolicyViolationError extends Error {
  readonly rule: string;

  constructor(rule: string, message: string) {
    super(message);
    this.name = "PolicyViolationError";
    this.rule = rule;
  }
}

/**
 * 本项目唯一允许调用的 chrome-devtools-mcp 工具。
 *
 * 有意不包含（因此无法通过桥接器调用）：
 *  - evaluate_script / 任何页面内 JS 执行（否则将允许我们调用页面 API）
 *  - 网络检查工具（list_network_requests、get_network_request）
 *  - console / performance / memory / lighthouse / emulation / drag 工具
 *  - 第三方 / WebMCP 工具发现（页面绝不能具备调用工具的能力）
 *
 * `upload_file` 仅允许用于用户提供的媒体附件：每个路径都会先在本地校验
 * （绝对路径、存在的常规文件、媒体扩展名、大小限制），
 * 然后才会让浏览器在文件选择器中选中它。
 *
 * 此列表中的所有工具，要么是对无障碍树的被动观察，
 * 要么是类人输入操作。
 */
export const ALLOWED_BRIDGE_TOOLS = [
  "list_pages",
  "new_page",
  "navigate_page",
  "close_page",
  "take_snapshot",
  "take_screenshot",
  "click",
  "type_text",
  "press_key",
  "hover",
  "wait_for",
  "handle_dialog",
  "upload_file",
] as const;

export type BridgeToolName = (typeof ALLOWED_BRIDGE_TOOLS)[number];

const ALLOWED_TOOL_SET: ReadonlySet<string> = new Set(ALLOWED_BRIDGE_TOOLS);

/** 会改变页面/浏览器状态的工具，因此需要类人的操作节奏。 */
const UI_TOOLS: ReadonlySet<BridgeToolName> = new Set<BridgeToolName>([
  "new_page",
  "navigate_page",
  "close_page",
  "click",
  "type_text",
  "press_key",
  "hover",
  "handle_dialog",
  "upload_file",
]);

/** 每个工具的精确参数白名单。未知键会被拒绝。 */
const ALLOWED_ARGS: Record<BridgeToolName, readonly string[]> = {
  list_pages: [],
  new_page: ["url", "timeout", "background"],
  navigate_page: ["pageId", "type", "url", "ignoreCache", "handleBeforeUnload", "timeout"],
  close_page: ["pageId"],
  take_snapshot: ["pageId", "verbose"],
  take_screenshot: ["pageId", "format", "quality", "uid", "fullPage", "omitBackground"],
  click: ["pageId", "uid", "dblClick"],
  type_text: ["pageId", "text", "submitKey"],
  press_key: ["pageId", "key"],
  hover: ["pageId", "uid"],
  wait_for: ["pageId", "text", "timeout", "visible"],
  handle_dialog: ["pageId", "action"],
  upload_file: ["pageId", "uid", "filePaths", "includeSnapshot"],
};

const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^[A-Za-z0-9+ ]{1,64}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const MAX_TYPED_TEXT = 30_000;
const MAX_WAIT_TEXTS = 10;
const MAX_WAIT_TEXT_CHARS = 500;
const MAX_UPLOAD_FILES = 8;
const MAX_UPLOAD_FILE_BYTES = 500 * 1024 * 1024;

/**
 * 只允许在线模型实际能够消费的媒体（及 PDF）文件通过浏览器的
 * 文件选择器离开本机。文本/配置/源码文件会被拒绝，
 * 以防被提示词注入的模型泄露机密。
 */
export const ALLOWED_UPLOAD_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic", ".heif", ".avif",
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus",
  ".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v",
  ".pdf",
]);

export function assertUploadPaths(value: unknown, uploadRoots: readonly string[]): void {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_UPLOAD_FILES) {
    throw new PolicyViolationError("arg-filePaths", `filePaths must be a non-empty array of at most ${MAX_UPLOAD_FILES} paths`);
  }
  for (const raw of value) {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) {
      throw new PolicyViolationError("arg-filePaths", "each upload path must be a non-empty string (max 1024 chars)");
    }
    if (!path.isAbsolute(raw)) {
      throw new PolicyViolationError("attachment-path", `Upload path must be absolute: ${JSON.stringify(raw)}`);
    }
    let resolved: string;
    try {
      resolved = fs.realpathSync(raw);
    } catch {
      throw new PolicyViolationError("attachment-missing", `Upload file does not exist: ${JSON.stringify(raw)}`);
    }
    const withinRoot = uploadRoots.some((root) => {
      const relative = path.relative(root, resolved);
      return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
    });
    if (!withinRoot) {
      throw new PolicyViolationError(
        "attachment-root",
        `Upload path is outside the allowed upload roots (${uploadRoots.join(", ")}): ${JSON.stringify(raw)}`,
      );
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      throw new PolicyViolationError(
        "attachment-extension",
        `Refusing to upload ${JSON.stringify(path.basename(resolved))}: only media/PDF files are allowed (${[...ALLOWED_UPLOAD_EXTENSIONS].join(", ")}).`,
      );
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new PolicyViolationError("attachment-missing", `Upload file cannot be inspected: ${JSON.stringify(raw)}`);
    }
    if (!stat.isFile()) {
      throw new PolicyViolationError("attachment-type", `Upload path is not a regular file: ${JSON.stringify(raw)}`);
    }
    if (stat.size === 0) {
      throw new PolicyViolationError("attachment-empty", `Upload file is empty: ${JSON.stringify(raw)}`);
    }
    if (stat.size > MAX_UPLOAD_FILE_BYTES) {
      throw new PolicyViolationError(
        "attachment-size",
        `Upload file is too large (${stat.size} bytes, max ${MAX_UPLOAD_FILE_BYTES} bytes): ${JSON.stringify(raw)}`,
      );
    }
  }
}

export function assertBridgeToolAllowed(tool: string): asserts tool is BridgeToolName {
  if (!ALLOWED_TOOL_SET.has(tool)) {
    throw new PolicyViolationError(
      "bridge-tool-allowlist",
      `Tool "${tool}" is not allowed through the AI Studio bridge. The bridge only performs human-like UI actions and accessibility-tree snapshots.`,
    );
  }
}

export function isUiTool(tool: BridgeToolName): boolean {
  return UI_TOOLS.has(tool);
}

/**
 * 导航仅限于明确允许的主机上的 https URL。
 * 这会阻止 javascript:、data:、file:、chrome:// 以及任何非 AI Studio 主机。
 */
export function assertNavigationUrlAllowed(rawUrl: string, allowedHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new PolicyViolationError("navigation-url", `Refusing to navigate to an unparsable URL: ${JSON.stringify(rawUrl)}`);
  }
  if (url.protocol !== "https:") {
    throw new PolicyViolationError("navigation-url", `Refusing to navigate to non-https URL (${url.protocol}). Only https URLs are allowed.`);
  }
  if (url.username || url.password) {
    throw new PolicyViolationError("navigation-url", "Refusing to navigate to a URL that embeds credentials.");
  }
  const host = url.hostname.toLowerCase();
  const allowed = allowedHosts.some((allowedHost) => {
    const pattern = allowedHost.toLowerCase();
    if (!HOST_RE.test(pattern)) return false;
    return host === pattern || host.endsWith(`.${pattern}`);
  });
  if (!allowed) {
    throw new PolicyViolationError(
      "navigation-host",
      `Refusing to navigate to host "${host}". Allowed hosts: ${allowedHosts.join(", ") || "(none)"}.`,
    );
  }
  return url;
}

function assertPageId(value: unknown): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new PolicyViolationError("arg-pageId", `pageId must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
}

function assertUid(name: string, value: unknown): void {
  if (typeof value !== "string" || !UID_RE.test(value)) {
    throw new PolicyViolationError("arg-uid", `${name} must look like a snapshot uid, got ${JSON.stringify(value)}`);
  }
}

function assertKey(name: string, value: unknown): void {
  if (typeof value !== "string" || !KEY_RE.test(value)) {
    throw new PolicyViolationError("arg-key", `${name} must be a short key name or chord like "Enter" or "Shift+Enter", got ${JSON.stringify(value)}`);
  }
}

/** 对每次桥接工具调用进行完整的参数校验。 */
export function assertBridgeToolArgs(
  tool: BridgeToolName,
  args: Record<string, unknown>,
  allowedHosts: readonly string[],
  uploadRoots: readonly string[] = [],
): void {
  assertBridgeToolAllowed(tool);
  const allowedKeys = ALLOWED_ARGS[tool];
  for (const key of Object.keys(args)) {
    if (!allowedKeys.includes(key)) {
      throw new PolicyViolationError(
        "bridge-arg-allowlist",
        `Argument "${key}" is not allowed for tool "${tool}". Allowed: ${allowedKeys.join(", ") || "(none)"}.`,
      );
    }
  }
  if ("pageId" in args) assertPageId(args.pageId);

  switch (tool) {
    case "new_page": {
      if (typeof args.url !== "string") throw new PolicyViolationError("arg-url", "new_page requires a url string");
      assertNavigationUrlAllowed(args.url, allowedHosts);
      if (args.background !== undefined && typeof args.background !== "boolean") {
        throw new PolicyViolationError("arg-background", "background must be a boolean");
      }
      break;
    }
    case "navigate_page": {
      if (args.type === "url") {
        if (typeof args.url !== "string") throw new PolicyViolationError("arg-url", "navigate_page with type=url requires a url string");
        assertNavigationUrlAllowed(args.url, allowedHosts);
      } else if (args.type !== undefined && !["back", "forward", "reload"].includes(String(args.type))) {
        throw new PolicyViolationError("arg-type", `navigate_page type must be url|back|forward|reload, got ${JSON.stringify(args.type)}`);
      } else if (args.url !== undefined) {
        throw new PolicyViolationError("arg-url", "navigate_page only accepts url when type=url");
      }
      if (args.handleBeforeUnload !== undefined && !["accept", "dismiss"].includes(String(args.handleBeforeUnload))) {
        throw new PolicyViolationError("arg-handleBeforeUnload", "handleBeforeUnload must be accept or dismiss");
      }
      break;
    }
    case "close_page":
    case "take_snapshot":
    case "take_screenshot":
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", `${tool} requires pageId`);
      if (tool === "take_snapshot" && args.verbose !== undefined && typeof args.verbose !== "boolean") {
        throw new PolicyViolationError("arg-verbose", "verbose must be a boolean");
      }
      if (tool === "take_screenshot") {
        if (args.format !== undefined && !["png", "jpeg", "webp"].includes(String(args.format))) {
          throw new PolicyViolationError("arg-format", "format must be png, jpeg or webp");
        }
        if (args.quality !== undefined && (typeof args.quality !== "number" || args.quality < 0 || args.quality > 100)) {
          throw new PolicyViolationError("arg-quality", "quality must be a number between 0 and 100");
        }
        if (args.uid !== undefined) assertUid("uid", args.uid);
      }
      break;
    case "click":
    case "hover":
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", `${tool} requires pageId`);
      assertUid("uid", args.uid);
      if (tool === "click" && args.dblClick !== undefined && typeof args.dblClick !== "boolean") {
        throw new PolicyViolationError("arg-dblClick", "dblClick must be a boolean");
      }
      break;
    case "type_text": {
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", "type_text requires pageId");
      if (typeof args.text !== "string") throw new PolicyViolationError("arg-text", "type_text requires a text string");
      if (args.text.length > MAX_TYPED_TEXT) {
        throw new PolicyViolationError("arg-text-length", `type_text text is too long (${args.text.length} chars, max ${MAX_TYPED_TEXT}). Shorten the prompt.`);
      }
      if (args.submitKey !== undefined) assertKey("submitKey", args.submitKey);
      break;
    }
    case "press_key":
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", "press_key requires pageId");
      assertKey("key", args.key);
      break;
    case "wait_for": {
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", "wait_for requires pageId");
      const texts = args.text;
      if (!Array.isArray(texts) || texts.length === 0 || texts.length > MAX_WAIT_TEXTS) {
        throw new PolicyViolationError("arg-text", `wait_for text must be a non-empty array of at most ${MAX_WAIT_TEXTS} strings`);
      }
      for (const item of texts) {
        if (typeof item !== "string" || item.length === 0 || item.length > MAX_WAIT_TEXT_CHARS) {
          throw new PolicyViolationError("arg-text", `wait_for text entries must be non-empty strings of at most ${MAX_WAIT_TEXT_CHARS} chars`);
        }
      }
      if (args.visible !== undefined && typeof args.visible !== "boolean") {
        throw new PolicyViolationError("arg-visible", "visible must be a boolean");
      }
      break;
    }
    case "handle_dialog": {
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", "handle_dialog requires pageId");
      if (!["accept", "dismiss"].includes(String(args.action))) {
        throw new PolicyViolationError("arg-action", "action must be accept or dismiss");
      }
      break;
    }
    case "upload_file": {
      if (args.pageId === undefined) throw new PolicyViolationError("arg-pageId", "upload_file requires pageId");
      assertUid("uid", args.uid);
      assertUploadPaths(args.filePaths, uploadRoots);
      if (args.includeSnapshot !== undefined && typeof args.includeSnapshot !== "boolean") {
        throw new PolicyViolationError("arg-includeSnapshot", "includeSnapshot must be a boolean");
      }
      break;
    }
    case "list_pages":
      break;
  }
}

export function assertWithinLimit(label: string, value: string, maxChars: number): void {
  if (value.length > maxChars) {
    throw new PolicyViolationError(
      "input-too-long",
      `${label} is too long (${value.length} chars, max ${maxChars}). Shorten it: the goal is a focused consultation, not dumping a whole repository.`,
    );
  }
}
