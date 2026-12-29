import { AISTUDIO } from "./selectors.js";
import { isTextLikeNode, type AxNode, type ParsedSnapshot } from "./snapshot.js";

export type PageState = "login_required" | "generating" | "ready" | "unknown";

export function matchesAny(value: string | undefined, patterns: readonly RegExp[]): boolean {
  if (!value) return false;
  return patterns.some((pattern) => pattern.test(value));
}

function isUsable(node: AxNode): boolean {
  return node.attrs.disabled !== true;
}

function findLastIndex<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i]!)) return i;
  }
  return -1;
}

export function classifyPage(view: ParsedSnapshot): PageState {
  const url = view.url ?? "";
  if (matchesAny(url, AISTUDIO.loginUrlPatterns)) return "login_required";

  const hasLoginButton = view.nodes.some(
    (node) =>
      (node.role === "button" || node.role === "link") && matchesAny(node.name, AISTUDIO.loginButtonNames),
  );
  if (hasLoginButton && !findComposer(view)) return "login_required";

  if (findStopButton(view)) return "generating";
  if (findComposer(view)) return "ready";
  return "unknown";
}

/** 基于评分查找提示词输入框；分数相同时取最后一个匹配项（输入框位于页面底部）。 */
export function findComposer(view: ParsedSnapshot): AxNode | undefined {
  const candidates = view.nodes.filter(
    (node) =>
      node.uid !== undefined &&
      node.role !== undefined &&
      AISTUDIO.composerRoles.includes(node.role) &&
      isUsable(node),
  );
  if (candidates.length === 0) return undefined;
  let best: AxNode | undefined;
  let bestScore = -1;
  for (const node of candidates) {
    let score = 1;
    if (matchesAny(node.name, AISTUDIO.composerNamePatterns)) score += 2;
    if (node.attrs.focused === true) score += 1;
    if (score >= bestScore) {
      best = node;
      bestScore = score;
    }
  }
  return best;
}

export function findSendButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.sendButtonNames);
}

export function findStopButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.stopButtonNames);
}

export function findNewChatButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.newChatButtonNames, ["button", "link", "menuitem"]);
}

/** 当刚上传的附件仍在被 AI Studio 处理时返回 true。 */
export function isMediaProcessing(view: ParsedSnapshot): boolean {
  return view.nodes.some(
    (node) =>
      node.role === "button" &&
      matchesAny(node.name, AISTUDIO.sendButtonNames) &&
      matchesAny(typeof node.attrs.description === "string" ? node.attrs.description : undefined, [AISTUDIO.mediaProcessingDescription]),
  );
}

/** 当输入框中至少可见一个已上传附件的标签时返回 true。 */
export function hasAttachmentChip(view: ParsedSnapshot): boolean {
  return view.nodes.some(
    (node) => node.role === "button" && matchesAny(node.name, AISTUDIO.attachmentRemoveButtonNames),
  );
}

/**
 * 当仅在“临时聊天”模式下才会出现的静态文本存在时返回 true。
 * 有意不使用单独的“Temporary chat”标签，因为在普通模式下打开
 * 更多操作菜单时，它也会作为菜单项出现。
 */
export function isTemporaryChatOn(view: ParsedSnapshot): boolean {
  return view.nodes.some(
    (node) =>
      (node.role === undefined || node.role === "StaticText" || node.role === "generic") &&
      matchesAny(node.name, AISTUDIO.temporaryChatOnTextPatterns),
  );
}

export function findMoreActionsButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.moreActionsButtonNames);
}

export function findTemporaryChatMenuItem(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.temporaryChatMenuItemNames, ["menuitem", "button"]);
}

export function findAttachButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.attachButtonNames);
}

export function findUploadFilesMenuItem(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.uploadFilesMenuItemNames, ["menuitem", "button"]);
}

export function findResetDefaultSettingsButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.resetDefaultSettingsNames);
}

export function findSystemInstructionsButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.systemInstructionsButtonNames);
}

export function findClosePanelButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.closeSystemInstructionsNames);
}

export function findAdvancedSettingsButton(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.advancedSettingsButtonNames);
}

export function findMediaResolutionCombobox(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, AISTUDIO.mediaResolutionComboboxNames, ["combobox"]);
}

export function getComboboxValue(node: AxNode | undefined): string | undefined {
  const value = node?.attrs.value;
  return typeof value === "string" ? value : undefined;
}

export function findOption(view: ParsedSnapshot, patterns: readonly RegExp[]): AxNode | undefined {
  return findButton(view, patterns, ["option"]);
}

export function findResponseActionsToolbar(view: ParsedSnapshot): AxNode | undefined {
  let found: AxNode | undefined;
  for (const node of view.nodes) {
    if (
      node.uid &&
      node.role === "toolbar" &&
      matchesAny(node.name, AISTUDIO.responseActionsToolbarNames)
    ) {
      found = node;
    }
  }
  return found;
}

/**
 * 当最新的助手轮次出现其“Response actions”工具栏时返回 true，
 * 该工具栏只在生成结束后出现。通过要求它位于最后一个 Model 标题之后，
 * 来忽略属于更早轮次的工具栏。
 */
export function hasCompletedResponse(view: ParsedSnapshot): boolean {
  if (findStopButton(view)) return false;
  if (
    view.nodes.some(
      (node) => node.role === "toolbar" && matchesAny(node.name, AISTUDIO.responseActionsToolbarNames),
    )
  ) {
    return true;
  }
  // 精简快照有时会裁剪掉该工具栏；这些按钮只会出现在
  // 已完成的助手轮次上。
  return view.nodes.some(
    (node) =>
      node.role === "button" &&
      matchesAny(node.name, [/^good response$/i, /^bad response$/i]),
  );
}

/** “System instructions”浮层中显示当前预设名称的下拉框。 */
export function findSystemInstructionsCombobox(view: ParsedSnapshot): AxNode | undefined {
  return findButton(view, [/.+/], ["combobox"]);
}

function findButton(
  view: ParsedSnapshot,
  patterns: readonly RegExp[],
  roles: readonly string[] = ["button"],
): AxNode | undefined {
  let found: AxNode | undefined;
  for (const node of view.nodes) {
    if (!node.uid || !node.role || !roles.includes(node.role) || !isUsable(node)) continue;
    if (matchesAny(node.name, patterns)) found = node;
  }
  return found;
}

function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function isNoiseNode(node: AxNode): boolean {
  if (node.role === undefined || node.role === "StaticText") {
    return matchesAny(node.name?.trim(), AISTUDIO.uiNoiseNames);
  }
  return false;
}

function isTimestampOrBullet(text: string): boolean {
  const trimmed = text.trim();
  return (
    /^[•·\s]*$/.test(trimmed) ||
    /^\d{1,2}:\d{2}(\s*[AP]M)?$/i.test(trimmed) ||
    /^\d+(?:\.\d+)?s$/i.test(trimmed) ||
    /^\d[\d,]*\s*tokens$/i.test(trimmed)
  );
}

function collectAnswerText(nodes: readonly AxNode[]): string {
  let out = "";
  let headingBreak = false;
  let skippedModelLabel = false;
  for (const node of nodes) {
    if (node.role === "LineBreak") {
      out += "\n";
      continue;
    }
    if (node.role === "heading") {
      // 标题的文本位于其子 StaticText 节点中；跳过标题本身
      // 可避免重复。设置分隔可让提取出的类 Markdown 文本
      // 中各个段落保持分开。
      if (!matchesAny(node.name, AISTUDIO.modelHeadingNames)) headingBreak = true;
      continue;
    }
    // 段落节点通常没有无障碍名称；它的存在表示
    // 行内 StaticText/strong 片段之间的边界。
    if (node.role === "paragraph" || node.role === "listitem" || node.role === "blockquote") {
      if (out && !out.endsWith("\n")) out += "\n";
      continue;
    }
    if (!isTextLikeNode(node)) continue;
    const text = node.name?.trimEnd() ?? "";
    if (!text || isNoiseNode(node) || isTimestampOrBullet(text)) continue;
    if (!skippedModelLabel && /^model\s*$/i.test(text)) {
      skippedModelLabel = true;
      continue;
    }
    if (headingBreak) {
      if (out && !out.endsWith("\n")) out += "\n";
      headingBreak = false;
    }
    if (out && !out.endsWith("\n")) {
      if (/^[\x00-\x7F]/.test(text) && /[\x00-\x7F]$/.test(out) && !/^[，。；：、,.!?)\]]/.test(text)) {
        out += " ";
      }
    }
    out += text;
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 从快照中提取最新的助手回答。
 *
 * 主策略（已在真实的 AI Studio 无障碍树上验证）：
 *  - 定位开始助手轮次的最后一个 `heading "Model •<time>"`，
 *  - 在其后的 `toolbar "Response actions"` 处停止，
 *  - 拼接行内 StaticText / strong / paragraph / heading 节点，丢弃
 *    时间戳、“Thought”及其他界面杂项。
 *
 * 回退策略（流式生成中或 UI 变化时）：找到我们提示词的最后回显，
 * 并取其之后、输入框之前的文本类节点。
 */
export function extractAnswer(view: ParsedSnapshot, options: { prompt?: string } = {}): string {
  const nodes = view.nodes;
  if (nodes.length === 0) return "";

  // 已验证的锚点：最后一个 `toolbar "Prompt actions"` 结束用户轮次，
  // 其后的 `toolbar "Response actions"` 结束助手轮次。
  // 有些快照还会在助手轮次开头包含 `heading "Model •<time>"`；
  // 取两者中靠后的起始锚点。
  const modelIndex = findLastIndex(
    nodes,
    (node) => node.role === "heading" && matchesAny(node.name, AISTUDIO.modelHeadingNames),
  );
  const promptActionsIndex = findLastIndex(
    nodes,
    (node) => node.role === "toolbar" && /^prompt actions$/i.test(node.name ?? ""),
  );
  const startAnchor = Math.max(modelIndex, promptActionsIndex);
  if (startAnchor >= 0) {
    const responseActionsIndex = findLastIndex(
      nodes,
      (node) => node.role === "toolbar" && matchesAny(node.name, AISTUDIO.responseActionsToolbarNames),
    );
    let end = responseActionsIndex > startAnchor ? responseActionsIndex : nodes.length;
    for (let i = startAnchor + 1; i < end; i += 1) {
      const node = nodes[i];
      if (node?.role === "textbox" || node?.role === "sectionfooter") {
        end = i;
        break;
      }
    }
    const answer = collectAnswerText(nodes.slice(startAnchor + 1, end));
    if (answer) return answer;
  }

  let startIndex = -1;
  const needle = normalizeForMatch(options.prompt ?? "").slice(0, 80);
  if (needle.length >= 12) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      if (!node?.name) continue;
      const normalized = normalizeForMatch(node.name);
      if (normalized.length >= 12 && needle.includes(normalized)) {
        startIndex = i;
        break;
      }
    }
  }

  let endIndex = nodes.length;
  const composer = findComposer(view);
  if (composer) {
    const composerIndex = nodes.indexOf(composer);
    if (composerIndex >= 0) endIndex = composerIndex;
  }

  const from = startIndex >= 0 ? startIndex + 1 : 0;
  return collectAnswerText(nodes.slice(from, endIndex));
}
