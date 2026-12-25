import { randomInt, sleep } from "../util/sleep.js";

/**
 * Adds human-like, jittered pauses between browser UI actions so that
 * automation never fires actions back-to-back at machine speed.
 */
export class HumanPacer {
  private lastActionAt = 0;

  constructor(
    private readonly minDelayMs: number,
    private readonly maxDelayMs: number,
  ) {}

  /** Wait until at least a random human reaction delay has passed since the last action. */
  async waitTurn(): Promise<void> {
    const delay = randomInt(this.minDelayMs, this.maxDelayMs);
    const elapsed = this.lastActionAt === 0 ? delay : Date.now() - this.lastActionAt;
    const remaining = delay - elapsed;
    if (remaining > 0) await sleep(remaining);
  }

  mark(): void {
    this.lastActionAt = Date.now();
  }

  /** A one-off natural pause (e.g. after focusing an input before typing). */
  async pause(scale = 1): Promise<void> {
    await sleep(Math.round(randomInt(this.minDelayMs, this.maxDelayMs) * Math.max(0, scale)));
  }
}
