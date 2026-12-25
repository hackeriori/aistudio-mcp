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

/** Score-based lookup of the prompt composer; ties go to the last match (composer sits at the bottom). */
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

/** True while a just-uploaded attachment is still being processed by AI Studio. */
export function isMediaProcessing(view: ParsedSnapshot): boolean {
  return view.nodes.some(
    (node) =>
      node.role === "button" &&
      matchesAny(node.name, AISTUDIO.sendButtonNames) &&
      matchesAny(typeof node.attrs.description === "string" ? node.attrs.description : undefined, [AISTUDIO.mediaProcessingDescription]),
  );
}

/** True when at least one uploaded attachment chip is visible in the composer. */
export function hasAttachmentChip(view: ParsedSnapshot): boolean {
  return view.nodes.some(
    (node) => node.role === "button" && matchesAny(node.name, AISTUDIO.attachmentRemoveButtonNames),
  );
}

/**
 * True when the static text shown only in Temporary chat mode is present.
 * The bare "Temporary chat" label is intentionally not used because it also
 * appears as a menu item when more-actions is open in normal mode.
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
 * True when the latest assistant turn has its "Response actions" toolbar,
 * which only appears once generation has finished. A toolbar belonging to an
 * earlier turn is ignored by requiring it to come after the last Model heading.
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
  // Compact snapshots sometimes prune the toolbar; these buttons only appear
  // on a finished assistant turn.
  return view.nodes.some(
    (node) =>
      node.role === "button" &&
      matchesAny(node.name, [/^good response$/i, /^bad response$/i]),
  );
}

/** The combobox in the System instructions overlay showing the active preset name. */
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
      // Headings carry their text in a child StaticText node; skipping the
      // heading itself avoids duplicating it. Setting a break keeps sections
      // separated in the extracted markdown-like text.
      if (!matchesAny(node.name, AISTUDIO.modelHeadingNames)) headingBreak = true;
      continue;
    }
    // A paragraph node usually has no accessible name; its presence is a
    // boundary between inline StaticText/strong fragments.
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
 * Extract the latest assistant answer from a snapshot.
 *
 * Primary strategy (verified against the live AI Studio a11y tree):
 *  - locate the last `heading "Model •<time>"` that starts the assistant turn,
 *  - stop at the following `toolbar "Response actions"`,
 *  - join the inline StaticText / strong / paragraph / heading nodes, dropping
 *    timestamps, "Thought", and other UI chrome.
 *
 * Fallback (while streaming or if the UI changes): find the last echo of our
 * prompt and take text-like nodes after it before the composer.
 */
export function extractAnswer(view: ParsedSnapshot, options: { prompt?: string } = {}): string {
  const nodes = view.nodes;
  if (nodes.length === 0) return "";

  // Verified anchors: the last `toolbar "Prompt actions"` closes the user
  // turn, and the following `toolbar "Response actions"` closes the assistant
  // turn. Some snapshots also include a `heading "Model •<time>"` at the start
  // of the assistant turn; take whichever start anchor is later.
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
