import { type Locator, expect } from "@playwright/test";

// Unchanged code measured 16.6 to 20.3 ms on CI, depending on the runner; rows redrawn on every
// step measured 24 ms and more.
const LIMIT_MS = 22;

/**
 * Scrolls `scroller` from top to end in 60 steps, one per frame, and expects frame rate. Other work
 * on the machine only adds time, so the best median of three passes counts. Ends at the end.
 */
export async function expectSmoothScroll(scroller: Locator, name: string) {
  const medians = await scroller.evaluate(async (el) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    const passes: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      el.scrollTop = 0;
      for (let i = 0; i < 5; i++) await frame();
      const times: number[] = [];
      const max = el.scrollHeight - el.clientHeight;
      let last = performance.now();
      for (let i = 1; i <= 60; i++) {
        el.scrollTop = (max * i) / 60;
        await frame();
        const t = performance.now();
        times.push(t - last);
        last = t;
      }
      passes.push(times.sort((a, b) => a - b)[30]);
    }
    return passes;
  });
  console.log(`${name} scroll: median frames ${medians.map((m) => m.toFixed(1)).join(", ")} ms`);
  expect(Math.min(...medians)).toBeLessThan(LIMIT_MS);
}
