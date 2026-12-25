import fs from "node:fs/promises";
import path from "node:path";
import type { Logger } from "../logger.js";
import { errorMessage } from "../util/sleep.js";

export interface ConsultationRecord {
  timestamp: string;
  question: string;
  context?: string;
  prompt: string;
  attachments: string[];
  systemPrompt?: string;
  temporaryChat: boolean;
  mediaResolution?: string;
  answer?: string;
  elapsedMs: number;
  pageUrl?: string;
  error?: string;
}

/**
 * Rolling local archive of consultations. This file store is strictly local:
 * nothing here is ever uploaded or exposed to the web page.
 */
export class ConsultationLog {
  private sequence = 0;

  constructor(
    private readonly dir: string,
    private readonly retention: number,
    private readonly log: Logger,
  ) {}

  async save(record: ConsultationRecord): Promise<string | undefined> {
    try {
      await fs.mkdir(this.dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      this.sequence += 1;
      const file = path.join(this.dir, `${stamp}-${String(this.sequence).padStart(3, "0")}.json`);
      await fs.writeFile(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
      await this.prune();
      return file;
    } catch (error) {
      this.log.warn("failed to save local consultation log", errorMessage(error));
      return undefined;
    }
  }

  private async prune(): Promise<void> {
    let entries: string[];
    try {
      entries = (await fs.readdir(this.dir)).filter((name) => name.endsWith(".json")).sort();
    } catch {
      return;
    }
    const extra = entries.length - this.retention;
    for (const name of entries.slice(0, Math.max(0, extra))) {
      await fs.unlink(path.join(this.dir, name)).catch(() => undefined);
    }
  }
}
