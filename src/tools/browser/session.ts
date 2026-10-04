// An interactive browser for agents (DESIGN.md §6 "Browser automation").
// Elements are addressed by visible name, the same way action scripts do, so
// what an agent learns while exploring carries over to its scripts.
import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { tryLocate, waitForTarget } from "./locate.js";

export type SnapshotResult = {
  url: string;
  title: string;
  screenshot: string; // PNG path, readable with the Read tool
  accessibility: string; // ARIA snapshot (YAML), truncated
};

const MAX_ARIA = 9000;

export class BrowserSession {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private shot = 0;

  constructor(
    private readonly shotDir: string,
    private readonly opts: { storageStatePath?: string; viewport?: { width: number; height: number } } = {},
  ) {}

  private async ensurePage(): Promise<Page> {
    if (this.page) return this.page;
    this.browser = await chromium.launch({ headless: true });
    const storage = this.opts.storageStatePath && (await exists(this.opts.storageStatePath)) ? this.opts.storageStatePath : undefined;
    this.context = await this.browser.newContext({
      viewport: this.opts.viewport ?? { width: 1920, height: 1080 },
      locale: "en-US",
      colorScheme: "light",
      storageState: storage,
    });
    this.page = await this.context.newPage();
    return this.page;
  }

  async open(url: string): Promise<SnapshotResult> {
    const u = new URL(url);
    if (!["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(u.hostname)) {
      throw new Error("only local URLs (localhost / 127.0.0.1) can be opened");
    }
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: "load", timeout: 45000 });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(800);
    return this.snapshot();
  }

  async snapshot(): Promise<SnapshotResult> {
    const page = await this.ensurePage();
    await fs.mkdir(this.shotDir, { recursive: true });
    const file = path.join(this.shotDir, `shot-${String(++this.shot).padStart(3, "0")}.png`);
    await page.screenshot({ path: file });
    let aria = await page.locator("body").ariaSnapshot({ timeout: 5000 }).catch((e) => `(accessibility snapshot failed: ${e})`);
    if (aria.length > MAX_ARIA) aria = aria.slice(0, MAX_ARIA) + `\n…(truncated, ${aria.length - MAX_ARIA} more characters)`;
    return { url: page.url(), title: await page.title(), screenshot: file, accessibility: aria };
  }

  async click(target: string) {
    const page = await this.ensurePage();
    const found = await waitForTarget(page, target, { timeoutMs: 15000 });
    if (!found) throw new Error(`not found: ${target}`);
    await found.locator.click({ timeout: 10000 });
    await settle(page);
    return { matchedBy: found.matchedBy, ...(await this.snapshot()) };
  }

  async type(target: string, text: string, pressEnter = false) {
    const page = await this.ensurePage();
    const found = await waitForTarget(page, target, { timeoutMs: 15000 });
    if (!found) throw new Error(`not found: ${target}`);
    await found.locator.click({ timeout: 10000 });
    await page.keyboard.type(text, { delay: 10 });
    if (pressEnter) await page.keyboard.press("Enter");
    await settle(page);
    return { matchedBy: found.matchedBy, ...(await this.snapshot()) };
  }

  async press(key: string) {
    const page = await this.ensurePage();
    await page.keyboard.press(key);
    await settle(page);
    return this.snapshot();
  }

  async wait(target: string, state: "visible" | "hidden", timeoutMs: number) {
    const page = await this.ensurePage();
    const t0 = Date.now();
    await waitForTarget(page, target, { timeoutMs, state });
    return { waitedMs: Date.now() - t0, ...(await this.snapshot()) };
  }

  async scroll(direction: "up" | "down", pixels = 600) {
    const page = await this.ensurePage();
    await page.mouse.wheel(0, direction === "down" ? pixels : -pixels);
    await page.waitForTimeout(400);
    return this.snapshot();
  }

  async exists(target: string) {
    const page = await this.ensurePage();
    const f = await tryLocate(page, target);
    return { found: !!f, matchedBy: f?.matchedBy ?? null };
  }

  async saveLogin(storageStatePath: string) {
    if (!this.context) throw new Error("no open page");
    await fs.mkdir(path.dirname(storageStatePath), { recursive: true });
    await this.context.storageState({ path: storageStatePath });
    return { saved: storageStatePath };
  }

  async close() {
    await this.browser?.close().catch(() => {});
    this.browser = null;
    this.context = null;
    this.page = null;
  }
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(500);
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
