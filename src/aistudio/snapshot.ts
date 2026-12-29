/**
 * chrome-devtools-mcp `take_snapshot` 输出的解析器。
 *
 * 快照是 Chrome 无障碍树的文本渲染，每行一个节点，例如：
 *
 *   uid=1_0 RootWebArea "Google AI Studio" url="https://aistudio.google.com/"
 *     uid=1_1 button "Send"
 *     uid=1_2 textbox "Type something"
 *       uid=1_3 "hello"
 *
 * StaticText 节点会省略角色。uid 是由 chrome-devtools-mcp 分配的不透明字符串，
 * 仅对采集快照时的页面状态有效。
 */

export type AxAttrValue = string | true;

export interface AxNode {
  depth: number;
  uid?: string;
  role?: string;
  name?: string;
  attrs: Record<string, AxAttrValue>;
  raw: string;
}

export interface ParsedSnapshot {
  nodes: AxNode[];
  /** RootWebArea 节点上报告文档 URL（如果存在）。 */
  url?: string;
  /** 文档标题（RootWebArea 的无障碍名称），如果存在。 */
  title?: string;
  raw: string;
}

const UID_PREFIX_RE = /^uid=(\S+)\s*/;
const ROLE_RE = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+|$)/;
const ATTR_RE = /([A-Za-z_][A-Za-z0-9_-]*)(?:="([^"]*)")?/g;

function takeName(rest: string): { name?: string; rest: string } {
  if (!rest.startsWith('"')) return { rest };
  // 扫描无障碍名称的结束引号。名称结束于第一个后跟空白或行尾的
  // 未转义引号；名称之后可能跟着诸如 `expandable`（没有 `=`）的属性，
  // 因此如果一直匹配到下一个 `key=`，会把该行剩余内容全部吞掉。
  let name = "";
  for (let i = 1; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === "\\" && i + 1 < rest.length) {
      name += rest[i + 1];
      i += 1;
      continue;
    }
    if (ch === '"') {
      const next = rest[i + 1];
      if (next === undefined || /\s/.test(next)) {
        return { name, rest: rest.slice(i + 1) };
      }
      name += ch;
      continue;
    }
    name += ch;
  }
  return { name, rest: "" };
}

export function parseSnapshotLine(line: string): AxNode | undefined {
  const indentMatch = /^(\s*)(.*)$/s.exec(line);
  if (!indentMatch) return undefined;
  const indent = (indentMatch[1] ?? "").length;
  let rest = (indentMatch[2] ?? "").trimEnd();
  if (!rest) return undefined;
  if (rest.startsWith("#")) return undefined; // Markdown 标题，例如 "## Latest page snapshot"

  let uid: string | undefined;
  let role: string | undefined;
  let name: string | undefined;
  const attrs: Record<string, AxAttrValue> = {};

  const uidMatch = UID_PREFIX_RE.exec(rest);
  if (uidMatch) {
    uid = uidMatch[1];
    rest = rest.slice(uidMatch[0].length);
  }

  if (rest.startsWith('"')) {
    const taken = takeName(rest);
    name = taken.name;
    rest = taken.rest;
  } else {
    const roleMatch = ROLE_RE.exec(rest);
    if (roleMatch) {
      role = roleMatch[1];
      rest = rest.slice(roleMatch[0].length);
    }
    if (rest.startsWith('"')) {
      const taken = takeName(rest);
      name = taken.name;
      rest = taken.rest;
    }
  }

  rest = rest.trim();
  if (rest) {
    ATTR_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ATTR_RE.exec(rest)) !== null) {
      const key = match[1];
      if (!key) continue;
      attrs[key] = match[2] === undefined ? true : match[2];
      if (match[0].length === 0) ATTR_RE.lastIndex += 1;
    }
  }

  if (uid === undefined && role === undefined && name === undefined) return undefined;
  return { depth: Math.floor(indent / 2), uid, role, name, attrs, raw: line };
}

export function parseSnapshot(text: string): ParsedSnapshot {
  const nodes: AxNode[] = [];
  for (const line of text.split(/\r?\n/)) {
    const node = parseSnapshotLine(line);
    if (node) nodes.push(node);
  }
  let url: string | undefined;
  let title: string | undefined;
  const root = nodes.find((node) => node.role === "RootWebArea");
  if (root) {
    title = root.name;
    if (typeof root.attrs.url === "string") url = root.attrs.url;
  }
  if (!url) {
    const withUrl = nodes.find((node) => typeof node.attrs.url === "string");
    if (withUrl && typeof withUrl.attrs.url === "string") url = withUrl.attrs.url;
  }
  return { nodes, url, title, raw: text };
}

/** 文本类内容节点：StaticText（无角色）以及结构化文本角色。 */
export function isTextLikeNode(node: AxNode): boolean {
  if (!node.name) return false;
  if (node.role === undefined || node.role === "StaticText") return true;
  return ["paragraph", "heading", "code", "listitem", "blockquote", "LabelText"].includes(node.role);
}
