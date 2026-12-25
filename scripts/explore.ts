/**
 * Exploration CLI for studying the Google AI Studio page through the same
 * hardened bridge used by the MCP server (allowlisted tools only, human pacing,
 * no page JavaScript execution).
 *
 * Usage:
 *   npm run explore -- pages
 *   npm run explore -- open [url]
 *   npm run explore -- goto <pageId> <url>
 *   npm run explore -- state <pageId>
 *   npm run explore -- snap <pageId> [--verbose] [--quiet]
 *   npm run explore -- shot <pageId> [file.png]
 *   npm run explore -- click <pageId> <uid>
 *   npm run explore -- type <pageId> <text...>
 *   npm run explore -- key <pageId> <keyChord>
 *   npm run explore -- stop <pageId>
 *   npm run explore -- close <pageId>
 *   npm run explore -- raw <tool> [jsonArgs]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { classifyPage, findComposer, findNewChatButton, findSendButton, findStopButton } from "../src/aistudio/page-model.js";
import { parseSnapshot } from "../src/aistudio/snapshot.js";
import { ChromeDevtoolsBridge } from "../src/bridge/chrome-devtools-client.js";
import { loadConfig } from "../src/config.js";
import { createLogger } from "../src/logger.js";
import {
  ALLOWED_BRIDGE_TOOLS,
  type BridgeToolName,
} from "../src/safety/policy.js";

const HELP = `AI Studio exploration CLI (through chrome-devtools-mcp, allowlisted tools only)

  pages                                  list open pages
  open [url]                             open a new tab (default: AISTUDIO_URL)
  goto <pageId> <url>                    navigate an existing tab
  state <pageId>                         snapshot + classify page state + UI summary
  snap <pageId> [--verbose] [--quiet]    full snapshot (saved to .debug/explore/)
  shot <pageId> [file.png]               screenshot (default: .debug/explore/<ts>.png)
  click <pageId> <uid>                   click an element from the latest snapshot
  type <pageId> <text...>                type text into the focused element
  key <pageId> <chord>                   press a key / chord (e.g. Enter, Shift+Enter)
  stop <pageId>                          click the Stop button if generating
  close <pageId>                         close a tab
  raw <tool> [jsonArgs]                  call an allowlisted bridge tool directly
`;

function requirePageId(value: string | undefined, usage: string): number {
  const id = Number(value);
  if (!value || !Number.isInteger(id) || id < 0) throw new Error(`Expected <pageId>. Usage: ${usage}`);
  return id;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.logLevel === "debug" ? "debug" : "warn", "explore");
  const bridge = new ChromeDevtoolsBridge(config, log);
  const [command, ...rest] = process.argv.slice(2);

  const call = async (tool: BridgeToolName, args: Record<string, unknown> = {}): Promise<string> => {
    const result = await bridge.callTool(tool, args);
    if (result.isError) throw new Error(`${tool} failed: ${result.text}`);
    return result.text;
  };

  const outDir = path.join(config.debug.dir, "explore");

  const run = async (command: string | undefined, rest: string[]): Promise<void> => {
    switch (command) {
      case undefined:
      case "help":
        process.stdout.write(HELP);
        return;

      case "pages": {
        process.stdout.write(`${await call("list_pages")}\n`);
        return;
      }

      case "open": {
        const url = rest[0] ?? config.aistudio.url;
        process.stdout.write(`${await call("new_page", { url, timeout: config.timing.navTimeoutMs })}\n`);
        return;
      }

      case "goto": {
        const pageId = requirePageId(rest[0], "goto <pageId> <url>");
        const url = rest[1];
        if (!url) throw new Error("Usage: goto <pageId> <url>");
        process.stdout.write(`${await call("navigate_page", { pageId, type: "url", url, timeout: config.timing.navTimeoutMs })}\n`);
        return;
      }

      case "click": {
        const pageId = requirePageId(rest[0], "click <pageId> <uid>");
        const uid = rest[1];
        if (!uid) throw new Error("Usage: click <pageId> <uid>");
        process.stdout.write(`${await call("click", { pageId, uid })}\n`);
        return;
      }

      case "clicktext": {
        // Snapshot + locate by accessible-name substring + click in one process,
        // so exploration scripts do not depend on unstable snapshot uid numbers.
        // Add --verbose to include options/nodes a compact snapshot prunes.
        const pageId = requirePageId(rest[0], "clicktext <pageId> [--verbose] <name substring...>");
        const verbose = rest.includes("--verbose");
        const needle = rest.slice(1).filter((w) => w !== "--verbose").join(" ").toLowerCase();
        if (!needle) throw new Error("Usage: clicktext <pageId> [--verbose] <name substring...>");
        const raw = await call("take_snapshot", { pageId, verbose });
        const view = parseSnapshot(raw);
        const roles = new Set(["button", "menuitem", "link", "option", "tab", "radio", "checkbox", "combobox", "textbox", "switch"]);
        const matches = view.nodes.filter(
          (node) =>
            node.uid !== undefined &&
            node.role !== undefined &&
            roles.has(node.role) &&
            node.attrs.disabled !== true &&
            (node.name ?? "").toLowerCase().includes(needle),
        );
        const picked = matches[matches.length - 1];
        process.stdout.write(
          `matches(${matches.length}): ${matches.map((m) => `${m.uid}=${JSON.stringify(m.name ?? "")}<${m.role}>`).join(", ") || "(none)"}\n`,
        );
        if (!picked?.uid) throw new Error(`No clickable node matching ${JSON.stringify(needle)}`);
        process.stdout.write(`clicking ${picked.uid} ${JSON.stringify(picked.name ?? "")}\n`);
        process.stdout.write(`${await call("click", { pageId, uid: picked.uid })}\n`);
        return;
      }

      case "type": {
        const pageId = requirePageId(rest[0], "type <pageId> <text...>");
        const text = rest.slice(1).join(" ");
        if (!text) throw new Error("Usage: type <pageId> <text...>");
        process.stdout.write(`${await call("type_text", { pageId, text })}\n`);
        return;
      }

      case "upload": {
        const pageId = requirePageId(rest[0], "upload <pageId> <uid> <file> [file...]");
        const uid = rest[1];
        const filePaths = rest.slice(2);
        if (!uid || filePaths.length === 0) throw new Error("Usage: upload <pageId> <uid> <file> [file...]");
        process.stdout.write(`${await call("upload_file", { pageId, uid, filePaths })}\n`);
        return;
      }

      case "uploadtext": {
        // Snapshot + locate by accessible-name substring + upload in one process.
        const pageId = requirePageId(rest[0], "uploadtext <pageId> <name substring> <file> [file...]");
        const needle = rest[1]?.toLowerCase();
        const filePaths = rest.slice(2);
        if (!needle || filePaths.length === 0) throw new Error("Usage: uploadtext <pageId> <name substring> <file> [file...]");
        const raw = await call("take_snapshot", { pageId, verbose: true });
        const view = parseSnapshot(raw);
        const roles = new Set(["menuitem", "button", "textbox"]);
        const matches = view.nodes.filter(
          (node) =>
            node.uid !== undefined &&
            node.role !== undefined &&
            roles.has(node.role) &&
            node.attrs.disabled !== true &&
            (node.name ?? "").toLowerCase().includes(needle),
        );
        const picked = matches[matches.length - 1];
        process.stdout.write(
          `matches(${matches.length}): ${matches.map((m) => `${m.uid}=${JSON.stringify(m.name ?? "")}<${m.role}>`).join(", ") || "(none)"}\n`,
        );
        if (!picked?.uid) throw new Error(`No uploadable node matching ${JSON.stringify(needle)}`);
        process.stdout.write(`${await call("upload_file", { pageId, uid: picked.uid, filePaths })}\n`);
        return;
      }

      case "sleep": {
        const ms = Number(rest[0]);
        if (!Number.isFinite(ms) || ms < 0) throw new Error("Usage: sleep <ms>");
        await new Promise((resolve) => setTimeout(resolve, ms));
        process.stdout.write(`# slept ${ms}ms\n`);
        return;
      }

      case "key": {
        const pageId = requirePageId(rest[0], "key <pageId> <chord>");
        const chord = rest[1];
        if (!chord) throw new Error("Usage: key <pageId> <chord>");
        process.stdout.write(`${await call("press_key", { pageId, key: chord })}\n`);
        return;
      }

      case "close": {
        const pageId = requirePageId(rest[0], "close <pageId>");
        process.stdout.write(`${await call("close_page", { pageId })}\n`);
        return;
      }

      case "stop": {
        const pageId = requirePageId(rest[0], "stop <pageId>");
        const view = parseSnapshot(await call("take_snapshot", { pageId }));
        const stop = findStopButton(view);
        process.stdout.write(stop ? `state=${classifyPage(view)}\n` : `No Stop button found. state=${classifyPage(view)}\n`);
        if (stop?.uid) process.stdout.write(`${await call("click", { pageId, uid: stop.uid })}\n`);
        return;
      }

      case "snap": {
        const pageId = requirePageId(rest[0], "snap <pageId> [--verbose] [--quiet]");
        const verbose = rest.includes("--verbose");
        const quiet = rest.includes("--quiet");
        const raw = await call("take_snapshot", { pageId, verbose });
        const view = parseSnapshot(raw);
        await fs.mkdir(outDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const file = path.join(outDir, `${stamp}.snapshot.txt`);
        await fs.writeFile(file, raw, "utf8");
        process.stdout.write(`# saved snapshot: ${file}\n# url=${view.url ?? ""}\n# title=${view.title ?? ""}\n# state=${classifyPage(view)} nodes=${view.nodes.length}\n`);
        if (!quiet) process.stdout.write(`${raw}\n`);
        return;
      }

      case "shot": {
        const pageId = requirePageId(rest[0], "shot <pageId> [file.png]");
        const result = await bridge.callTool("take_screenshot", { pageId, format: "png" });
        if (result.isError) throw new Error(`take_screenshot failed: ${result.text}`);
        const image = result.images[0];
        if (!image) throw new Error("take_screenshot returned no image");
        let file = rest[1];
        if (!file) {
          await fs.mkdir(outDir, { recursive: true });
          file = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
        }
        await fs.writeFile(file, Buffer.from(image.data, "base64"));
        process.stdout.write(`# screenshot saved: ${path.resolve(file)}\n`);
        return;
      }

      case "state": {
        const pageId = requirePageId(rest[0], "state <pageId> [--verbose]");
        const verbose = rest.includes("--verbose");
        const raw = await call("take_snapshot", { pageId, verbose });
        const view = parseSnapshot(raw);
        const state = classifyPage(view);
        const composer = findComposer(view);
        const send = findSendButton(view);
        const stop = findStopButton(view);
        const newChat = findNewChatButton(view);
        const lines: string[] = [
          `state=${state}`,
          `url=${view.url ?? ""}`,
          `title=${view.title ?? ""}`,
          `nodes=${view.nodes.length}`,
          `composer=${composer ? `${composer.uid} role=${composer.role} name=${JSON.stringify(composer.name ?? "")}` : "(none)"}`,
          `send=${send ? `${send.uid} ${JSON.stringify(send.name ?? "")}` : "(none)"}`,
          `stop=${stop ? `${stop.uid} ${JSON.stringify(stop.name ?? "")}` : "(none)"}`,
          `newChat=${newChat ? `${newChat.uid} ${JSON.stringify(newChat.name ?? "")}` : "(none)"}`,
          "",
          "interactive elements:",
        ];
        const interactiveRoles = new Set(["button", "link", "textbox", "combobox", "menuitem", "tab", "checkbox", "switch"]);
        for (const node of view.nodes) {
          if (!node.role || !interactiveRoles.has(node.role)) continue;
          const attrs = Object.entries(node.attrs)
            .filter(([key]) => ["disabled", "focused", "expanded", "selected", "checked"].includes(key))
            .map(([key, value]) => (value === true ? key : `${key}=${value}`))
            .join(",");
          lines.push(`  ${node.uid ?? "-"} ${node.role} ${JSON.stringify(node.name ?? "")}${attrs ? ` [${attrs}]` : ""}`);
        }
        process.stdout.write(`${lines.join("\n")}\n`);
        return;
      }

      case "raw": {
        const tool = rest[0];
        if (!tool) throw new Error(`Usage: raw <tool> [jsonArgs]. Allowed tools: ${ALLOWED_BRIDGE_TOOLS.join(", ")}`);
        const args = rest[1] ? (JSON.parse(rest.slice(1).join(" ")) as Record<string, unknown>) : {};
        const result = await bridge.callTool(tool as BridgeToolName, args);
        process.stdout.write(`isError=${result.isError}${result.images.length ? ` images=${result.images.length}` : ""}\n${result.text}\n`);
        return;
      }

      case "batch": {
        // Run a list of commands in one chrome-devtools-mcp process so uids from
        // a snapshot stay valid for click/type and pageIds do not get renumbered.
        const scriptFile = rest[0];
        if (!scriptFile) throw new Error("Usage: batch <scriptFile>");
        const content = await fs.readFile(scriptFile, "utf8");
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = (lines[i] ?? "").trim();
          if (!line || line.startsWith("#")) continue;
          process.stdout.write(`\n>>> ${line}\n`);
          const parts = line.match(/"[^"]*"|'[^']*'|\S+/g)?.map((part) => {
            if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))) {
              return part.slice(1, -1);
            }
            return part;
          }) ?? [];
          await run(parts[0], parts.slice(1));
        }
        return;
      }

      default:
        throw new Error(`Unknown command "${command}"\n\n${HELP}`);
    }
  };

  try {
    await run(command, rest);
  } finally {
    await bridge.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`explore failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
