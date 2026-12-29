import { randomInt, sleep } from "../util/sleep.js";

/**
 * 在浏览器 UI 操作之间添加类似人类的、带随机抖动的停顿，
 * 使自动化绝不会以机器速度连续触发操作。
 */
export class HumanPacer {
  private lastActionAt = 0;

  constructor(
    private readonly minDelayMs: number,
    private readonly maxDelayMs: number,
  ) {}

  /** 等待自上次操作起至少过去一段随机的人类反应延迟。 */
  async waitTurn(): Promise<void> {
    const delay = randomInt(this.minDelayMs, this.maxDelayMs);
    const elapsed = this.lastActionAt === 0 ? delay : Date.now() - this.lastActionAt;
    const remaining = delay - elapsed;
    if (remaining > 0) await sleep(remaining);
  }

  mark(): void {
    this.lastActionAt = Date.now();
  }

  /** 一次性的自然停顿（例如在输入框获得焦点后、开始输入之前）。 */
  async pause(scale = 1): Promise<void> {
    await sleep(Math.round(randomInt(this.minDelayMs, this.maxDelayMs) * Math.max(0, scale)));
  }
}
