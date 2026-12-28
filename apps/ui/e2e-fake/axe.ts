import Axe from "@axe-core/playwright";
import type { Page } from "@playwright/test";

/**
 * Axe that reads the page at rest. A control that fades (a button enabled again after a save) has a
 * colour of its own on the way, which nobody needs to read: what is moving finishes first, and
 * what changes during the check changes at once.
 */
export default class AxeBuilder extends Axe {
  readonly #page: Page;

  constructor(options: ConstructorParameters<typeof Axe>[0]) {
    super(options);
    this.#page = options.page;
  }

  override async analyze() {
    await this.#page.emulateMedia({ reducedMotion: "reduce" });
    try {
      await this.#page.evaluate(async () => {
        // Not the endless ones, such as a spinner.
        const moving = () => document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
        for (let left = moving(); left.length > 0; left = moving()) await Promise.allSettled(left.map((a) => a.finished));
      });
      return await super.analyze();
    } finally {
      await this.#page.emulateMedia({ reducedMotion: null });
    }
  }
}
