// Locates elements by the name a viewer can read on screen (DESIGN.md §6).
// Strategies are tried in order and the winning one is reported as `matchedBy`,
// so locator drift after a product change shows up in the click log.
//
// Target syntax:
//   "Send message"     plain visible name (exact match first, then substring)
//   "/Used \d+ tools/" regular expression on the visible name
//   "css:video"        escape hatch for elements with no visible name
import type { Locator, Page } from "playwright";

const ROLES = [
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio",
  "tab", "menuitem", "option", "switch", "heading", "img",
] as const;

export type Located = { locator: Locator; matchedBy: string };

type Candidate = { name: string; make: (page: Page) => Locator };

export function parseTarget(target: string): { kind: "css"; css: string } | { kind: "name"; name: string | RegExp } {
  if (target.startsWith("css:")) return { kind: "css", css: target.slice(4).trim() };
  const m = target.match(/^\/(.+)\/([gimsuy]*)$/);
  if (m) return { kind: "name", name: new RegExp(m[1], m[2]) };
  return { kind: "name", name: target };
}

function candidates(target: string): Candidate[] {
  const t = parseTarget(target);
  if (t.kind === "css") return [{ name: "css", make: (p) => p.locator(t.css) }];
  const name = t.name;
  const list: Candidate[] = [];
  const exactModes = typeof name === "string" ? [true, false] : [false];
  for (const exact of exactModes) {
    const tag = exact ? "exact" : "partial";
    for (const role of ROLES) {
      list.push({ name: `role:${role}:${tag}`, make: (p) => p.getByRole(role, { name, exact }) });
    }
    list.push({ name: `label:${tag}`, make: (p) => p.getByLabel(name, { exact }) });
    list.push({ name: `placeholder:${tag}`, make: (p) => p.getByPlaceholder(name, { exact }) });
    list.push({ name: `text:${tag}`, make: (p) => p.getByText(name, { exact }) });
  }
  return list;
}

// First visible match of any strategy. Returns null if nothing matches right now.
export async function tryLocate(page: Page, target: string): Promise<Located | null> {
  for (const c of candidates(target)) {
    const loc = c.make(page);
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) return { locator: el, matchedBy: c.name };
    }
  }
  return null;
}

// Waits until the target is visible (or hidden), polling every strategy.
export async function waitForTarget(
  page: Page,
  target: string,
  opts: { timeoutMs?: number; state?: "visible" | "hidden" } = {},
): Promise<Located | null> {
  const timeout = opts.timeoutMs ?? 15000;
  const state = opts.state ?? "visible";
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = await tryLocate(page, target);
    if (state === "visible" && found) return found;
    if (state === "hidden" && !found) return null;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeout} ms waiting for "${target}" to be ${state}`);
    }
    await page.waitForTimeout(150);
  }
}
