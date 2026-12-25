#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AIStudioSession } from "./aistudio/session.js";
import { ChromeDevtoolsBridge } from "./bridge/chrome-devtools-client.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { createMcpServer } from "./mcp/server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const bridge = new ChromeDevtoolsBridge(config, log.child("bridge"));
  const session = new AIStudioSession(bridge, config, log.child("aistudio"));
  const server = createMcpServer({ session, bridge, config, log: log.child("mcp") });
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`shutting down (${reason})`);
    try {
      await server.close();
    } catch {
      // ignore close errors during shutdown
    }
    try {
      await bridge.close();
    } catch {
      // ignore close errors during shutdown
    }
  };

  transport.onclose = () => {
    void shutdown("transport closed").then(() => process.exit(0));
  };
  process.on("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0));
  });

  await server.connect(transport);
  log.info("aistudio-mcp is running on stdio, waiting for tool calls", {
    connectMode: config.bridge.connectMode,
    cdpUrl: config.bridge.cdpUrl,
    aiStudioUrl: config.aistudio.url,
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`[aistudio-mcp] fatal: ${message}\n`);
  process.exit(1);
});
