import fs from "node:fs/promises";
import path from "node:path";
import type { ChromeDevtoolsBridge, BridgeResult } from "../bridge/chrome-devtools-client.js";
import type { AppConfig } from "../config.js";
import type { Logger } from "../logger.js";
import { assertUploadPaths, assertWithinLimit, type BridgeToolName } from "../safety/policy.js";
import { errorMessage, randomInt, sleep, truncate } from "../util/sleep.js";
import { AIStudioError } from "./errors.js";
import { ConsultationLog } from "./local-log.js";
import {
  classifyPage,
  extractAnswer,
  findAdvancedSettingsButton,
  findAttachButton,
  findClosePanelButton,
  findComposer,
  findMediaResolutionCombobox,
  findMoreActionsButton,
  findNewChatButton,
  findOption,
  findResetDefaultSettingsButton,
  findSendButton,
  findStopButton,
  findSystemInstructionsButton,
  findSystemInstructionsCombobox,
  findTemporaryChatMenuItem,
  findUploadFilesMenuItem,
  getComboboxValue,
  hasAttachmentChip,
  hasCompletedResponse,
  isMediaProcessing,
  isTemporaryChatOn,
  type PageState,
} from "./page-model.js";
import { AISTUDIO } from "./selectors.js";
import { buildExpertPrompt } from "./prompts.js";
import { parseSnapshot, type AxNode, type ParsedSnapshot } from "./snapshot.js";

export interface PageRef {
  pageId: number;
  label: string;
  selected: boolean;
}

/** 解析 list_pages / new_page 返回的 "## Pages" 文本。 */
export function parsePages(text: string): PageRef[] {
  const pages: PageRef[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\d+):\s+(.*)$/.exec(line.trim());
    if (!match) continue;
    const pageId = Number(match[1]);
    let label = (match[2] ?? "").trim();
    const selected = /\[selected\]$/.test(label);
    if (selected) label = label.replace(/\s*\[selected\]$/, "").trim();
    if (!Number.isFinite(pageId)) continue;
    pages.push({ pageId, label, selected });
  }
  return pages;
}

function isAiStudioPage(page: PageRef): boolean {
  return /aistudio\.google\.com/i.test(page.label) || /google ai studio/i.test(page.label) || /^aistudio\b/i.test(page.label);
}

export interface AskInput {
  /** 要回答的聚焦且独立完整的问题。必填；原样发送。 */
  question: string;
  /**
   * 专家所需的可选背景信息：相关代码/数据片段、
   * 约束条件、环境信息、已经尝试过什么以及为何失败。
   * 追加在问题之后，以空行分隔，同样原样发送。
   */
  context?: string;
  /** 等待回答的最长时间（默认为配置的响应超时时间）。 */
  timeoutMs?: number;
  /** 要附加到问题中的媒体/PDF 文件的绝对路径。 */
  attachments?: string[];
  /** 已保存的系统指令预设的精确（或无歧义子串）名称。 */
  systemPrompt?: string;
}

export interface AskResult {
  answer: string;
  elapsedMs: number;
  pageId: number;
  pageUrl?: string;
  temporaryChat: boolean;
  attachments: string[];
  systemPrompt?: string;
  mediaResolution?: string;
}

export type SessionPageState = PageState | "not_open" | "stale";

export interface SessionStatus {
  /** chrome-devtools-mcp 桥接器是否可达。 */
  bridgeConnected: boolean;
  /**
   * AI Studio 自动化标签页的状态：
   * ready（可发送提问）
   * generating（正在生成回答）
   * login_required（未登录）
   * unknown（加载中或选择器未识别），
   * not_open（桥接不可用或自动化标签页未打开）、
   * stale（标签页存在但快照获取失败）。
   */
  pageState: SessionPageState;
  /** 本服务器管理的自动化标签页的 pageId；仅当标签页存在时提供。 */
  pageId?: number;
  /** 该标签页在 list_pages 输出中的标签（页面标题或 URL）；仅当标签页存在时提供。 */
  pageLabel?: string;
  /** 页面当前 URL；仅当快照获取成功时提供。 */
  pageUrl?: string;
  /** 页面当前标题；仅当快照获取成功时提供。 */
  pageTitle?: string;
  /** “临时聊天”当前是否开启（决定对话是否会写入 AI Studio 历史记录）；仅当快照获取成功时提供。 */
  temporaryChat?: boolean;
  /** 面向调用方的下一步操作提示，如需登录、标签页尚未打开、快照失败原因等。 */
  hint?: string;
}

export interface StopResult {
  stopped: boolean;
  hint?: string;
}

/**
 * 高层的 Google AI Studio 会话，仅通过类人的浏览器操作
 * （点击 / 输入 / 按键 / 文件选择器）和无障碍树快照驱动。
 * 绝不调用页面 API，也不在页面中执行 JavaScript。
 */
export class AIStudioSession {
  private tail: Promise<void> = Promise.resolve();
  private readonly log: Logger;
  private readonly localLog: ConsultationLog;
  /**
   * 本服务器为自动化而打开的 AI Studio 标签页。我们只操作这个标签页，
   * 因此绝不会触碰用户已有的 AI Studio 标签页。
   * pageId 在 chrome-devtools-mcp 子进程的生命周期内保持稳定，
   * 其他标签页打开或关闭时绝不会重新编号。
   */
  private ownedPageId?: number;

  constructor(
    private readonly bridge: ChromeDevtoolsBridge,
    private readonly cfg: AppConfig,
    log: Logger,
  ) {
    this.log = log;
    this.localLog = new ConsultationLog(cfg.localLog.dir, cfg.localLog.retention, log);
  }

  private findOwnedPage(pages: PageRef[]): PageRef | undefined {
    if (this.ownedPageId === undefined) return undefined;
    const page = pages.find((candidate) => candidate.pageId === this.ownedPageId);
    if (!page) {
      this.log.info("the automation tab was closed; a new one will be opened on the next consultation", { pageId: this.ownedPageId });
      this.ownedPageId = undefined;
    }
    return page;
  }

  // ---------------------------------------------------------------- 锁定

  /** 串行化咨询，避免两个工具调用争抢同一个标签页。 */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(fn).finally(release);
  }

  // ------------------------------------------------------------- 桥接 I/O

  private async callOk(tool: BridgeToolName, args: Record<string, unknown> = {}): Promise<BridgeResult> {
    let result: BridgeResult;
    try {
      result = await this.bridge.callTool(tool, args);
    } catch (error) {
      if (error instanceof Error && error.name === "PolicyViolationError") throw error;
      const tail = truncate(this.bridge.stderrTailText, 600);
      throw new AIStudioError(
        "BRIDGE_ERROR",
        `chrome-devtools-mcp call "${tool}" failed: ${errorMessage(error)}`,
        tail ? `chrome-devtools-mcp stderr tail:\n${tail}` : undefined,
      );
    }
    if (result.isError) {
      const detail = truncate(result.text.replace(/^Error:\s*/i, "").trim(), 600) || "(no error text)";
      throw new AIStudioError("BRIDGE_ERROR", `chrome-devtools-mcp tool "${tool}" returned an error: ${detail}`);
    }
    return result;
  }

  private async listPages(): Promise<PageRef[]> {
    const result = await this.callOk("list_pages");
    return parsePages(result.text);
  }

  private async snapshot(pageId: number, verbose = false): Promise<ParsedSnapshot> {
    const result = await this.callOk("take_snapshot", verbose ? { pageId, verbose: true } : { pageId });
    return parseSnapshot(result.text);
  }

  private async clickNode(pageId: number, node: AxNode | undefined, label: string): Promise<void> {
    if (!node?.uid) {
      throw new AIStudioError("PAGE_NOT_READY", `Could not locate ${label} in the AI Studio page.`);
    }
    this.log.info(`clicking ${label}`, { uid: node.uid });
    await this.callOk("click", { pageId, uid: node.uid });
    await this.bridge.naturalPause(0.5);
  }

  private async openAiStudioPage(): Promise<PageRef> {
    this.log.info("opening a dedicated AI Studio automation tab in the background", { url: this.cfg.aistudio.url });
    let previousIds = new Set<number>();
    try {
      previousIds = new Set((await this.listPages()).map((candidate) => candidate.pageId));
    } catch {
      // 如果此时列举页面失败，new_page 会暴露真正的错误。
    }
    const isNew = (candidate: PageRef): boolean => !previousIds.has(candidate.pageId);
    // background: true 会让用户当前标签页保持聚焦/可见；
    // 我们后续所有工作都通过显式指定 pageId 完成。
    const result = await this.callOk("new_page", {
      url: this.cfg.aistudio.url,
      timeout: this.cfg.timing.navTimeoutMs,
      background: true,
    });
    const fromResult = parsePages(result.text);
    let page = fromResult.find((candidate) => candidate.selected && isNew(candidate)) ?? fromResult.find(isNew);
    if (!page) {
      const pages = await this.listPages();
      page = pages.find((candidate) => isNew(candidate) && candidate.selected) ?? pages.find(isNew);
    }
    if (!page) {
      throw new AIStudioError(
        "PAGE_NOT_READY",
        "A new browser tab was requested but its page id could not be determined from list_pages output.",
      );
    }
    this.ownedPageId = page.pageId;
    return page;
  }

  // ------------------------------------------------------------------ 调试

  private stamp(tag: string): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return `${stamp}-${tag}`;
  }

  private async saveDebugArtifacts(tag: string, view: ParsedSnapshot): Promise<string | undefined> {
    if (!this.cfg.debug.saveSnapshotOnError) return undefined;
    try {
      await fs.mkdir(this.cfg.debug.dir, { recursive: true });
      const file = path.join(this.cfg.debug.dir, `${this.stamp(tag)}.snapshot.txt`);
      const header = `# tag=${tag} capturedAt=${new Date().toISOString()} url=${view.url ?? ""} title=${view.title ?? ""}\n`;
      await fs.writeFile(file, header + view.raw, "utf8");
      this.log.info("saved debug snapshot", { file });
      return file;
    } catch (error) {
      this.log.warn("failed to save debug snapshot", errorMessage(error));
      return undefined;
    }
  }

  private async saveDebugScreenshot(pageId: number, tag: string): Promise<string | undefined> {
    if (!this.cfg.debug.saveScreenshotOnError) return undefined;
    try {
      const result = await this.bridge.callTool("take_screenshot", { pageId, format: "png" });
      const image = result.images[0];
      if (!image) return undefined;
      await fs.mkdir(this.cfg.debug.dir, { recursive: true });
      const file = path.join(this.cfg.debug.dir, `${this.stamp(tag)}.png`);
      await fs.writeFile(file, Buffer.from(image.data, "base64"));
      this.log.info("saved debug screenshot", { file });
      return file;
    } catch (error) {
      this.log.warn("failed to save debug screenshot", errorMessage(error));
      return undefined;
    }
  }

  private loginRequiredError(): AIStudioError {
    return new AIStudioError(
      "LOGIN_REQUIRED",
      "Google AI Studio is not signed in.",
      "Switch to the AI Studio automation tab in Chrome (it stays in the background so it does not interrupt you), sign in to Google there, then call the tool again.",
    );
  }

  // ----------------------------------------------------------- 页面就绪检查

  private async pollState(
    pageId: number,
    deadline: number,
    done: (state: PageState) => boolean,
  ): Promise<{ view: ParsedSnapshot; state: PageState }> {
    let view = await this.snapshot(pageId);
    let state = classifyPage(view);
    while (!done(state) && Date.now() < deadline) {
      await sleep(this.cfg.timing.pollIntervalMs);
      view = await this.snapshot(pageId);
      state = classifyPage(view);
    }
    return { view, state };
  }

  /** 等待用户登录（这是用户在可见的 Chrome 窗口中完成的人工操作）。 */
  private async waitForLogin(pageId: number, view: ParsedSnapshot): Promise<{ view: ParsedSnapshot; state: PageState }> {
    const waitMs = this.cfg.aistudio.loginWaitMs;
    if (waitMs <= 0) return { view, state: "login_required" };
    this.log.info(`AI Studio requires sign-in; waiting up to ${Math.round(waitMs / 1000)}s for a human to sign in in the Chrome window`);
    const loginDeadline = Date.now() + waitMs;
    let latest = { view, state: "login_required" as PageState };
    while (Date.now() < loginDeadline) {
      await sleep(2500);
      try {
        latest = { view: await this.snapshot(pageId), state: "unknown" };
        latest.state = classifyPage(latest.view);
      } catch (error) {
        this.log.debug("snapshot while waiting for login failed; retrying", errorMessage(error));
        continue;
      }
      if (latest.state !== "login_required") break;
    }
    if (latest.state === "unknown") {
      latest = await this.pollState(pageId, Date.now() + this.cfg.timing.navTimeoutMs, (state) => state !== "unknown");
    }
    return latest;
  }

  private async ensureReady(): Promise<{ page: PageRef; view: ParsedSnapshot; state: "ready" | "generating" }> {
    let pages: PageRef[];
    try {
      pages = await this.listPages();
    } catch (error) {
      if (error instanceof AIStudioError) throw error;
      throw new AIStudioError("BRIDGE_ERROR", `Could not list browser pages: ${errorMessage(error)}`, truncate(this.bridge.stderrTailText, 600) || undefined);
    }
    let page = this.findOwnedPage(pages);
    if (!page) {
      if (!this.cfg.behavior.autoOpenPage) {
        throw new AIStudioError(
          "PAGE_NOT_READY",
          "No AI Studio automation tab is open in the bridge browser.",
          `Enable AISTUDIO_AUTO_OPEN=true (default) so the bridge can open ${this.cfg.aistudio.url}, or open it in the automation tab manually.`,
        );
      }
      page = await this.openAiStudioPage();
    } else if (!isAiStudioPage(page) && !/accounts\.google\.com|sign ?in|登录/i.test(page.label)) {
      this.log.info("automation tab is not on AI Studio; navigating back", { pageId: page.pageId, label: page.label });
      await this.callOk("navigate_page", {
        pageId: page.pageId,
        type: "url",
        url: this.cfg.aistudio.url,
        timeout: this.cfg.timing.navTimeoutMs,
      });
    }
    // 每次浏览器调用都通过 pageId 显式指定该标签页，
    // 因此该标签页从不需要被选中或带到前台。
    const pageId = page.pageId;

    let { view, state } = await this.pollState(pageId, Date.now() + this.cfg.timing.navTimeoutMs, (s) => s !== "unknown");

    if (state === "login_required") {
      ({ view, state } = await this.waitForLogin(pageId, view));
      if (state === "login_required") throw this.loginRequiredError();
    }

    if (state !== "ready" && state !== "generating") {
      const saved = await this.saveDebugArtifacts("page-not-ready", view);
      throw new AIStudioError(
        "PAGE_NOT_READY",
        `Google AI Studio did not reach a recognizable state within ${Math.round(this.cfg.timing.navTimeoutMs / 1000)}s.`,
        `${saved ? `Snapshot saved to ${saved}. ` : ""}The page UI may have changed: check src/aistudio/selectors.ts and docs/exploration-checklist.md.`,
      );
    }
    return { page, view, state };
  }

  // ------------------------------------------------------------- 新聊天

  private async startFreshChat(page: PageRef, view: ParsedSnapshot): Promise<{ view: ParsedSnapshot; state: PageState }> {
    const navDeadline = () => Date.now() + this.cfg.timing.navTimeoutMs;
    const done = (state: PageState): boolean => state === "ready" || state === "generating" || state === "login_required";

    const newChat = findNewChatButton(view);
    if (newChat?.uid) {
      this.log.info("starting a fresh chat via the New chat button");
      await this.callOk("click", { pageId: page.pageId, uid: newChat.uid });
      const after = await this.pollState(page.pageId, navDeadline(), done);
      if (after.state !== "unknown" && after.state !== "login_required") return after;
      this.log.warn("clicking New chat did not lead to a ready page; falling back to navigation");
    } else {
      this.log.info("no enabled New chat control found; navigating to the AI Studio start URL");
    }

    await this.callOk("navigate_page", {
      pageId: page.pageId,
      type: "url",
      url: this.cfg.aistudio.url,
      timeout: this.cfg.timing.navTimeoutMs,
    });
    const afterNav = await this.pollState(page.pageId, navDeadline(), done);
    if (afterNav.state === "login_required") throw this.loginRequiredError();
    if (afterNav.state === "unknown") {
      const saved = await this.saveDebugArtifacts("fresh-chat-not-ready", afterNav.view);
      throw new AIStudioError(
        "PAGE_NOT_READY",
        "The AI Studio page did not become ready after navigating to the start URL.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    return afterNav;
  }

  // ------------------------------------------------------ 运行设置 / UI

  /**
   * 重置运行设置，以清除之前应用的已保存系统指令、
   * 并重置媒体分辨率，同时不删除已保存的预设。
   */
  private async resetRunSettings(pageId: number): Promise<ParsedSnapshot> {
    const view = await this.snapshot(pageId);
    const reset = findResetDefaultSettingsButton(view);
    if (!reset?.uid) return view;
    this.log.info("resetting AI Studio run settings to their defaults");
    await this.callOk("click", { pageId, uid: reset.uid });
    await sleep(800);
    return this.snapshot(pageId);
  }

  /** 确保“临时聊天”处于开启状态；若未开启，则通过更多操作菜单切换。 */
  private async ensureTemporaryChat(pageId: number, view: ParsedSnapshot): Promise<ParsedSnapshot> {
    if (isTemporaryChatOn(view)) {
      this.log.info("Temporary chat is already on");
      return view;
    }
    this.log.info("Temporary chat is off; switching it on");
    const more = findMoreActionsButton(view);
    if (!more?.uid) {
      const saved = await this.saveDebugArtifacts("temporary-chat-menu-missing", view);
      throw new AIStudioError(
        "TEMPORARY_CHAT_FAILED",
        "Could not find the more-actions button to enable Temporary chat.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    await this.clickNode(pageId, more, "more-actions button");
    await sleep(400);
    const menuView = await this.snapshot(pageId);
    const item = findTemporaryChatMenuItem(menuView);
    if (!item?.uid) {
      const saved = await this.saveDebugArtifacts("temporary-chat-item-missing", menuView);
      throw new AIStudioError(
        "TEMPORARY_CHAT_FAILED",
        "Could not find the Temporary chat menu item.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    await this.clickNode(pageId, item, "Temporary chat menu item");
    await sleep(700);
    const after = await this.snapshot(pageId);
    if (!isTemporaryChatOn(after)) {
      const saved = await this.saveDebugArtifacts("temporary-chat-still-off", after);
      throw new AIStudioError(
        "TEMPORARY_CHAT_FAILED",
        "Temporary chat did not turn on after clicking the menu item. Refusing to ask a question that could be saved to AI Studio history.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    return after;
  }

  /** 关闭残留的 Angular Material 浮层，且不改变页面状态。 */
  private async dismissOverlay(pageId: number): Promise<void> {
    try {
      await this.callOk("press_key", { pageId, key: "Escape" });
    } catch (error) {
      this.log.debug("Escape to dismiss overlay failed", errorMessage(error));
    }
    await sleep(250);
  }

  /**
   * 按名称选择用户已保存的系统指令预设之一。
   * 只执行下拉菜单选择：绝不会输入或创建自定义系统指令。
   * CDK 浮层的时机问题会通过重新获取快照来重试。
   */
  private async applySystemPrompt(pageId: number, name: string): Promise<ParsedSnapshot> {
    const normalized = name.trim().toLowerCase();
    const maxAttempts = 3;
    let lastError: AIStudioError | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let view = await this.snapshot(pageId);
      if (!findClosePanelButton(view)) {
        await this.clickNode(pageId, findSystemInstructionsButton(view), "System instructions button");
        await sleep(700);
        view = await this.snapshot(pageId);
        if (!findClosePanelButton(view)) {
          lastError = new AIStudioError("SYSTEM_PROMPT_FAILED", "The System instructions panel did not open.");
          await this.dismissOverlay(pageId);
          continue;
        }
      }

      const combobox = findSystemInstructionsCombobox(view);
      if (!combobox?.uid) {
        lastError = new AIStudioError("SYSTEM_PROMPT_FAILED", "Could not find the System instructions preset dropdown.");
        await this.dismissOverlay(pageId);
        continue;
      }
      if (getComboboxValue(combobox)?.toLowerCase() === normalized) {
        return this.closeSystemInstructionsPanel(pageId, name);
      }

      let optionsView: ParsedSnapshot;
      try {
        await this.clickNode(pageId, combobox, "System instructions combobox");
        await sleep(700);
        optionsView = await this.snapshot(pageId, true);
      } catch (error) {
        if (!(error instanceof AIStudioError) || error.code !== "BRIDGE_ERROR" || attempt === maxAttempts) throw error;
        lastError = error;
        this.log.warn("system instructions dropdown click failed; retrying", { attempt, message: errorMessage(error) });
        await this.dismissOverlay(pageId);
        continue;
      }

      const exact = findOption(optionsView, [new RegExp(`^${escapeRegExp(name.trim())}$`, "i")]);
      const candidate = exact ?? optionsView.nodes.find(
        (node) => node.role === "option" && (node.name ?? "").toLowerCase().includes(normalized),
      );
      if (!candidate?.uid) {
        const available = optionsView.nodes
          .filter((node) => node.role === "option" && node.name)
          .map((node) => node.name)
          .join(", ");
        lastError = new AIStudioError(
          "SYSTEM_PROMPT_NOT_FOUND",
          `No saved system instruction matching "${name}" was found.`,
          available
            ? `Available presets: ${available}`
            : "Open the System instructions panel in AI Studio to check your saved presets. Only saved presets can be selected; custom instructions are never typed.",
        );
        // 该选项可能尚未出现在无障碍树中；重新打开并重试。
        await this.dismissOverlay(pageId);
        continue;
      }

      let afterSelect: ParsedSnapshot;
      try {
        await this.clickNode(pageId, candidate, `system instruction option "${candidate.name ?? name}"`);
        await sleep(600);
        afterSelect = await this.snapshot(pageId);
      } catch (error) {
        if (!(error instanceof AIStudioError) || error.code !== "BRIDGE_ERROR" || attempt === maxAttempts) throw error;
        lastError = error;
        this.log.warn("system instruction option click failed; reopening dropdown", { attempt, message: errorMessage(error) });
        await this.dismissOverlay(pageId);
        continue;
      }

      const value = getComboboxValue(findSystemInstructionsCombobox(afterSelect));
      if (value && value.toLowerCase().includes(normalized)) {
        return this.closeSystemInstructionsPanel(pageId, name);
      }
      lastError = new AIStudioError(
        "SYSTEM_PROMPT_FAILED",
        `Could not confirm selection of system instruction "${name}" (current value: ${value ?? "unknown"}).`,
      );
      await this.dismissOverlay(pageId);
    }

    throw lastError ?? new AIStudioError("SYSTEM_PROMPT_FAILED", `Could not select system instruction "${name}".`);
  }

  /** 关闭“System instructions”浮层并确认它已消失。 */
  private async closeSystemInstructionsPanel(pageId: number, name: string): Promise<ParsedSnapshot> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const view = await this.snapshot(pageId);
      const close = findClosePanelButton(view);
      if (!close?.uid) return view;
      await this.callOk("click", { pageId, uid: close.uid });
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        await sleep(400);
        const latest = await this.snapshot(pageId);
        if (!findClosePanelButton(latest)) return latest;
      }
    }
    const saved = await this.saveDebugArtifacts("system-instructions-panel-still-open", await this.snapshot(pageId));
    throw new AIStudioError(
      "SYSTEM_PROMPT_FAILED",
      `System instruction "${name}" was selected but the panel could not be closed.`,
      saved ? `Snapshot saved to ${saved}.` : undefined,
    );
  }

  /** 将“媒体分辨率”设为高（当问题带有附件时使用）。 */
  private async setMediaResolutionHigh(pageId: number): Promise<string | undefined> {
    let view = await this.snapshot(pageId);
    const advanced = findAdvancedSettingsButton(view);
    if (advanced?.uid && advanced.attrs.expanded !== true) {
      await this.clickNode(pageId, advanced, "advanced settings button");
      view = await this.snapshot(pageId);
    }
    let combobox = findMediaResolutionCombobox(view);
    if (!combobox?.uid) {
      const saved = await this.saveDebugArtifacts("media-resolution-missing", view);
      throw new AIStudioError(
        "MEDIA_RESOLUTION_FAILED",
        "Could not find the Media resolution setting in the Run settings panel.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    if (getComboboxValue(combobox) === "High") return "High";

    await this.clickNode(pageId, combobox, "Media resolution combobox");
    await sleep(400);
    const optionsView = await this.snapshot(pageId, true);
    const high = findOption(optionsView, AISTUDIO.mediaResolutionHighOptionNames);
    if (!high?.uid) {
      const saved = await this.saveDebugArtifacts("media-resolution-high-missing", optionsView);
      throw new AIStudioError(
        "MEDIA_RESOLUTION_FAILED",
        "Could not find the High option for Media resolution.",
        saved ? `Snapshot saved to ${saved}.` : undefined,
      );
    }
    await this.clickNode(pageId, high, "Media resolution High option");
    await sleep(400);
    const after = await this.snapshot(pageId);
    combobox = findMediaResolutionCombobox(after);
    const value = getComboboxValue(combobox);
    if (value !== "High") {
      throw new AIStudioError("MEDIA_RESOLUTION_FAILED", `Media resolution was not set to High (current value: ${value ?? "unknown"}).`);
    }
    return value;
  }

  /** 通过浏览器原生文件选择器上传媒体文件，并等待其就绪。 */
  private async uploadAttachments(pageId: number, filePaths: string[]): Promise<ParsedSnapshot> {
    const maxAttempts = 3;
    let lastError: AIStudioError | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const view = await this.snapshot(pageId, true);
      const attachButton = findAttachButton(view);
      if (!attachButton?.uid) {
        const saved = await this.saveDebugArtifacts("attach-button-missing", view);
        throw new AIStudioError(
          "ATTACHMENT_FAILED",
          "Could not find the attachment button in the AI Studio page.",
          saved ? `Snapshot saved to ${saved}.` : undefined,
        );
      }
      await this.clickNode(pageId, attachButton, "attachment button");
      // 给 Angular Material CDK 菜单足够的时间变为可交互状态。
      await sleep(750);
      const menuView = await this.snapshot(pageId, true);
      const uploadItem = findUploadFilesMenuItem(menuView);
      if (!uploadItem?.uid) {
        lastError = new AIStudioError("ATTACHMENT_FAILED", "Could not find the Upload files item in the attachment menu.");
        this.log.warn("Upload files menu item missing; dismissing menu and retrying", { attempt });
        await this.dismissOverlay(pageId);
        continue;
      }
      // upload_file 接受一个会打开文件选择器的代理元素的 uid。
      this.log.info("uploading attachments through the file picker", { attempt, count: filePaths.length });
      try {
        await this.callOk("upload_file", { pageId, uid: uploadItem.uid, filePaths });
      } catch (error) {
        if (!(error instanceof AIStudioError) || error.code !== "BRIDGE_ERROR" || attempt === maxAttempts) throw error;
        // 代理元素点击可能在 CDK 浮层仍在播放动画时超时。
        // 放弃前先重置菜单，并用新的 uid 重试。
        lastError = error;
        this.log.warn("upload_file failed; closing menu and retrying", { attempt, message: errorMessage(error) });
        const afterFailure = await this.snapshot(pageId, true);
        if (hasAttachmentChip(afterFailure)) return this.waitForAttachmentReady(pageId, afterFailure);
        await this.dismissOverlay(pageId);
        continue;
      }
      return this.waitForAttachmentReady(pageId, menuView);
    }

    throw lastError ?? new AIStudioError("ATTACHMENT_FAILED", "Could not open the Upload files picker.");
  }

  private async waitForAttachmentReady(pageId: number, initialView: ParsedSnapshot): Promise<ParsedSnapshot> {
    const deadline = Date.now() + 90_000;
    let latest = initialView;
    while (Date.now() < deadline) {
      await sleep(800);
      latest = await this.snapshot(pageId, true);
      if (hasAttachmentChip(latest) && !isMediaProcessing(latest) && findSendButton(latest)?.uid) {
        this.log.info("attachment upload and processing finished");
        return latest;
      }
    }
    const saved = await this.saveDebugArtifacts("attachment-timeout", latest);
    throw new AIStudioError(
      "ATTACHMENT_TIMEOUT",
      "Uploaded attachments did not finish processing within 90s.",
      saved ? `Snapshot saved to ${saved}.` : undefined,
    );
  }

  // --------------------------------------------------------------- 回答

  /**
   * 向在线模型咨询一个问题。串行执行：并发调用会排队。
   */
  async ask(input: AskInput): Promise<AskResult> {
    return this.exclusive(async () => {
      const startedAt = Date.now();
      const question = input.question.trim();
      if (!question) throw new AIStudioError("INVALID_INPUT", "question must not be empty.");
      const context = input.context?.trim() || undefined;
      assertWithinLimit("question", question, this.cfg.limits.maxQuestionChars);
      if (context) assertWithinLimit("context", context, this.cfg.limits.maxContextChars);
      const attachments = input.attachments?.map((item) => item.trim()).filter(Boolean) ?? [];
      if (attachments.length > 0) assertUploadPaths(attachments, this.cfg.uploadRoots);
      const systemPrompt = input.systemPrompt?.trim() || undefined;
      // 问题原样发送：无包装，不注入任何指令。
      const prompt = buildExpertPrompt({ question, context });

      let activePageId: number | undefined;
      let pageUrl: string | undefined;
      let temporaryChat = false;
      let mediaResolution: string | undefined;
      try {
        const ready = await this.ensureReady();
        const page = ready.page;
        activePageId = page.pageId;
        let view = ready.view;
        let state: PageState = ready.state;
        if (state === "generating") {
          throw new AIStudioError(
            "BUSY",
            "Google AI Studio is already generating an answer (possibly a previous consultation).",
            "Wait for it to finish or call stop_generation, then retry.",
          );
        }

        if (this.cfg.aistudio.freshChatPerAsk) {
          const fresh = await this.startFreshChat(page, view);
          view = fresh.view;
          state = fresh.state;
          if (state === "generating") {
            throw new AIStudioError("BUSY", "AI Studio started generating right after opening a fresh chat.", "Call stop_generation, then retry.");
          }
        }

        // 先清理运行设置，避免之前的系统提示词泄露到无关问题中；
        // “恢复默认设置”不会删除已保存的预设。
        if (!systemPrompt) {
          view = await this.resetRunSettings(page.pageId);
        }
        if (this.cfg.behavior.requireTemporaryChat) {
          view = await this.ensureTemporaryChat(page.pageId, view);
        }
        temporaryChat = isTemporaryChatOn(view);
        if (systemPrompt) {
          view = await this.applySystemPrompt(page.pageId, systemPrompt);
        }
        if (attachments.length > 0) {
          if (this.cfg.behavior.highMediaResolutionForAttachments) {
            mediaResolution = await this.setMediaResolutionHigh(page.pageId);
          }
          view = await this.uploadAttachments(page.pageId, attachments);
        }
        pageUrl = view.url;

        const composer = findComposer(view);
        if (!composer?.uid) {
          const saved = await this.saveDebugArtifacts("no-composer", view);
          throw new AIStudioError(
            "NO_COMPOSER",
            "Could not find the prompt input box in the AI Studio page.",
            `${saved ? `Snapshot saved to ${saved}. ` : ""}The composer locator in src/aistudio/selectors.ts probably needs updating.`,
          );
        }

        // 一次性写入整个提示词，就像粘贴到输入框中一样。
        this.log.info("writing prompt into the AI Studio composer (single write)", { chars: prompt.length });
        await this.callOk("click", { pageId: page.pageId, uid: composer.uid });
        await this.bridge.naturalPause(0.5);
        await this.callOk("type_text", { pageId: page.pageId, text: prompt });
        await this.bridge.naturalPause(0.8);

        // 提交：有可用的发送按钮就点击它，否则按 Enter。
        const beforeSend = await this.snapshot(page.pageId);
        const sendButton = findSendButton(beforeSend);
        if (sendButton?.uid) {
          this.log.info("clicking the Send button");
          await this.callOk("click", { pageId: page.pageId, uid: sendButton.uid });
        } else {
          this.log.info("no enabled Send button found; pressing Enter");
          await this.callOk("press_key", { pageId: page.pageId, key: "Enter" });
        }

        const timeoutMs = input.timeoutMs ?? this.cfg.timing.responseTimeoutMs;
        const answer = await this.waitForAnswer(page.pageId, prompt, timeoutMs);
        const result: AskResult = {
          answer,
          elapsedMs: Date.now() - startedAt,
          pageId: page.pageId,
          pageUrl,
          temporaryChat,
          attachments,
          systemPrompt,
          mediaResolution,
        };
        await this.localLog.save({
          timestamp: new Date().toISOString(),
          question,
          context,
          prompt,
          attachments,
          systemPrompt,
          temporaryChat,
          mediaResolution,
          answer,
          elapsedMs: result.elapsedMs,
          pageUrl,
        });
        return result;
      } catch (error) {
        await this.localLog.save({
          timestamp: new Date().toISOString(),
          question,
          context,
          prompt,
          attachments,
          systemPrompt,
          temporaryChat,
          mediaResolution,
          elapsedMs: Date.now() - startedAt,
          pageUrl,
          error: errorMessage(error),
        });
        throw error;
      }
    });
  }

  private async waitForAnswer(pageId: number, prompt: string, timeoutMs: number): Promise<string> {
    const cfg = this.cfg.timing;
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    let sawGenerating = false;
    let lastAnswer = "";
    let lastChangeAt = Date.now();
    let lastView: ParsedSnapshot | undefined;
    let lastSnapshotError: unknown;

    while (Date.now() < deadline) {
      let view: ParsedSnapshot | undefined;
      try {
        // 详细快照会保留 Prompt/Response actions 工具栏以及
        // 完整的文本节点，而精简快照有时会裁剪掉这些内容。
        view = await this.snapshot(pageId, true);
        lastSnapshotError = undefined;
      } catch (error) {
        lastSnapshotError = error;
        this.log.debug("snapshot during answer wait failed; retrying", errorMessage(error));
      }

      if (view) {
        lastView = view;
        const state = classifyPage(view);
        if (state === "generating") sawGenerating = true;
        if (state === "login_required") throw this.loginRequiredError();

        const answer = extractAnswer(view, { prompt });
        if (answer && answer !== lastAnswer) {
          lastAnswer = answer;
          lastChangeAt = Date.now();
        }
        const stableFor = Date.now() - lastChangeAt;
        const generating = state === "generating";

        // 只有当前助手轮次出现其 Response actions 工具栏后才返回：
        // 流式回答已包含部分文本，否则会被误判为已完成的回答。
        if (lastAnswer && !generating && hasCompletedResponse(view) && stableFor >= cfg.settleMs) {
          return lastAnswer;
        }

        if (!lastAnswer && !sawGenerating && Date.now() - startedAt >= cfg.noResponseGraceMs) {
          const saved = await this.saveDebugArtifacts("no-response", view);
          await this.saveDebugScreenshot(pageId, "no-response");
          throw new AIStudioError(
            "NO_RESPONSE",
            "No answer appeared after sending the prompt (no generating indicator was seen either).",
            `${saved ? `Snapshot saved to ${saved}. ` : ""}The prompt probably was not submitted. Check the Send button / composer rules in src/aistudio/selectors.ts.`,
          );
        }
      }

      await sleep(cfg.pollIntervalMs + randomInt(0, 250));
    }

    if (lastView) await this.saveDebugArtifacts("answer-timeout", lastView);
    await this.saveDebugScreenshot(pageId, "answer-timeout");
    await this.requestStop(pageId).catch((error: unknown) => this.log.debug("stop after timeout failed", errorMessage(error)));
    throw new AIStudioError(
      "ANSWER_TIMEOUT",
      `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the answer.${lastSnapshotError ? ` Last snapshot error: ${errorMessage(lastSnapshotError)}` : ""}`,
      "The generation was asked to stop. You can retry with a longer timeoutSeconds or check the saved debug snapshot.",
    );
  }

  private async requestStop(pageId: number): Promise<boolean> {
    const view = await this.snapshot(pageId);
    const stop = findStopButton(view);
    if (!stop?.uid) return false;
    this.log.info("clicking the Stop button");
    await this.callOk("click", { pageId, uid: stop.uid });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      await sleep(800);
      try {
        const latest = await this.snapshot(pageId);
        if (classifyPage(latest) !== "generating") break;
      } catch (error) {
        this.log.debug("snapshot while stopping failed; retrying", errorMessage(error));
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ 公共方法

  async stop(): Promise<StopResult> {
    return this.exclusive(async () => {
      const pages = await this.listPages();
      const page = this.findOwnedPage(pages);
      if (!page) return { stopped: false, hint: "No AI Studio automation tab is open." };
      const stopped = await this.requestStop(page.pageId);
      if (!stopped) return { stopped: false, hint: "No generation in progress (no Stop button found)." };
      return { stopped: true };
    });
  }

  async status(): Promise<SessionStatus> {
    try {
      await this.bridge.ensureConnected();
    } catch (error) {
      return {
        bridgeConnected: false,
        pageState: "not_open",
        hint: `chrome-devtools-mcp is not reachable: ${truncate(errorMessage(error), 400)}`,
      };
    }
    let pages: PageRef[];
    try {
      pages = await this.listPages();
    } catch (error) {
      return {
        bridgeConnected: this.bridge.isConnected,
        pageState: "not_open",
        hint: `Could not list pages: ${truncate(errorMessage(error), 400)}`,
      };
    }
    const page = this.findOwnedPage(pages);
    if (!page) {
      return {
        bridgeConnected: true,
        pageState: "not_open",
        hint: `No AI Studio automation tab is open yet. The next ask_expert call will open ${this.cfg.aistudio.url} in a new background tab of the connected browser${pages.length > 0 ? ` (${pages.length} tab(s) currently open)` : ""}. Existing AI Studio tabs that were not opened by this server are left untouched.`,
      };
    }
    try {
      const view = await this.snapshot(page.pageId);
      const state = classifyPage(view);
      let hint: string | undefined;
      if (state === "login_required") hint = "Switch to the AI Studio automation tab in Chrome (it stays in the background) and sign in to Google, then retry.";
      else if (state === "unknown") hint = "The page is loading or its UI is not recognized by the current selectors.";
      return {
        bridgeConnected: true,
        pageState: state,
        pageId: page.pageId,
        pageLabel: page.label,
        pageUrl: view.url,
        pageTitle: view.title,
        temporaryChat: isTemporaryChatOn(view),
        hint,
      };
    } catch (error) {
      return {
        bridgeConnected: this.bridge.isConnected,
        pageState: "stale",
        pageId: page.pageId,
        pageLabel: page.label,
        hint: `Snapshot failed: ${truncate(errorMessage(error), 400)}`,
      };
    }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
