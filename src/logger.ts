export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function serializeMeta(meta: unknown): string {
  if (meta === undefined) return "";
  if (meta instanceof Error) return ` ${meta.name}: ${meta.message}`;
  try {
    return ` ${typeof meta === "string" ? meta : JSON.stringify(meta)}`;
  } catch {
    return " [unserializable-meta]";
  }
}

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  child(scope: string): Logger;
}

/**
 * 所有日志都输出到 stderr。stdout 保留用于 MCP JSON-RPC 消息帧。
 */
export function createLogger(level: LogLevel, scope = "aistudio-mcp"): Logger {
  const threshold = LEVEL_WEIGHT[level];
  const write = (lvl: LogLevel, message: string, meta?: unknown): void => {
    if (LEVEL_WEIGHT[lvl] < threshold) return;
    const line = `${new Date().toISOString()} [${lvl.toUpperCase()}] [${scope}] ${message}${serializeMeta(meta)}\n`;
    try {
      process.stderr.write(line);
    } catch {
      // 主机关闭期间 stderr 可能已关闭；绝不能因为记录日志而崩溃。
    }
  };
  const logger: Logger = {
    debug: (message, meta) => write("debug", message, meta),
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
    child: (childScope) => createLogger(level, `${scope}:${childScope}`),
  };
  return logger;
}
