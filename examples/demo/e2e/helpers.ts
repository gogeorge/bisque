import { expect, test as base, type Page } from "@playwright/test";

/** Every test fails on an uncaught exception or a console error, whatever else it checks. */
export const test = base.extend<{ expectedConsole: RegExp[]; cleanConsole: undefined }>({
  expectedConsole: [[], { option: true }],
  cleanConsole: [
    async ({ page, expectedConsole }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(`uncaught: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error" && !expectedConsole.some((re) => re.test(m.text()))) problems.push(`console: ${m.text()}`);
      });
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Fails if the element keeps changing on its own: a render loop that is slow enough not to hang the page. */
export async function expectSettled(page: Page, selector: string) {
  const changes = await page.evaluate(
    (sel) =>
      new Promise<number>((resolve) => {
        let n = 0;
        const target = document.querySelector(sel);
        if (!target) throw new Error(`nothing matches ${sel}`);
        const observer = new MutationObserver((list) => {
          n += list.length;
        });
        observer.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
        setTimeout(() => {
          observer.disconnect();
          resolve(n);
        }, 500);
      }),
    selector,
  );
  expect(changes).toBe(0);
}

export async function askComposer(page: Page, prompt: string) {
  await page.getByLabel("Describe a view or a tool…").fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
}
