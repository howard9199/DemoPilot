// Small helpers shared by all pages.
import { api } from "./api.js";

export const params = new URLSearchParams(location.search);
export const runId = params.get("id");

export const POINTS = [
  ["review-brief", "brief.html", "1. Brief"],
  ["review-storyboard", "storyboard.html", "2. Storyboard"],
  ["review-rehearsal", "rehearsal.html", "3. Rehearsal"],
  ["review-roughcut", "roughcut.html", "4. Rough cut"],
  ["review-final", "final.html", "5. Final"],
];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// Header with navigation between the run page and the five review pages.
export function header(active) {
  const nav = h("nav", {}, h("a", { href: "index.html" }, "Projects"));
  if (runId) {
    nav.append(h("a", { href: `run.html?id=${runId}`, class: active === "run" ? "active" : "" }, "Run"));
    for (const [point, page, label] of POINTS) nav.append(h("a", { href: `${page}?id=${runId}`, class: active === point ? "active" : "", "data-point": point }, label));
  }
  document.body.prepend(h("header", {}, h("div", { class: "brand" }, "DemoPilot"), nav, runId ? h("div", { class: "run-id" }, runId) : null));
}

// Banner telling the user whether this review point is waiting for them.
export async function statusBanner(point, onChange) {
  const box = h("div", { class: "banner" });
  document.querySelector("main").prepend(box);
  let last = "";
  const tick = async () => {
    try {
      const run = await api.getRun(runId);
      for (const a of document.querySelectorAll("nav a[data-point]")) a.classList.toggle("waiting", run.waiting === a.dataset.point);
      const state = run.runner?.status ?? "idle";
      let text;
      let cls = "banner";
      if (run.waiting === point) {
        text = "Waiting for your review on this page.";
        cls += " ok";
      } else if (state === "running") text = `DemoPilot is working… (current step: ${run.steps.find((s) => s.status === "running")?.name ?? "starting"})`;
      else if (state === "failed") {
        text = `The run stopped: ${run.runner.error}`;
        cls += " bad";
      } else if (run.reviews[point]?.status === "approved") text = "You approved this review point.";
      else text = run.waiting ? `The run is waiting at another review point (${run.waiting}).` : "This review point has not been reached yet.";
      box.className = cls;
      box.textContent = text;
      if (state === "failed") box.append(" ", h("button", { onclick: async () => { await api.resume(runId); tick(); } }, "Retry"));
      const key = `${state}|${run.waiting}`;
      if (key !== last) {
        if (last && onChange) onChange(run);
        last = key;
      }
    } catch (e) {
      box.textContent = `Cannot reach DemoPilot: ${e.message}`;
    }
  };
  await tick();
  setInterval(tick, 3000);
}

export function feedbackForm(point, sceneIds = []) {
  const select = h("select", {}, h("option", { value: "" }, "Whole video"), ...sceneIds.map((id) => h("option", { value: id }, id)));
  const text = h("textarea", { rows: 3, placeholder: "Tell DemoPilot what to change, in your own words (any language)." });
  const out = h("div", { class: "note" });
  const button = h("button", {
    onclick: async () => {
      if (!text.value.trim()) return;
      button.disabled = true;
      out.textContent = "The Orchestrator is reading your feedback…";
      try {
        const r = await api.feedback(runId, { point, sceneId: select.value || undefined, text: text.value });
        out.textContent = `${r.summary} (${r.applied.length} change(s); redoing: ${[...new Set(r.applied.flatMap((a) => a.affectedScenes))].join(", ") || "assembly only"})`;
        text.value = "";
      } catch (e) {
        out.textContent = `Error: ${e.message}`;
      } finally {
        button.disabled = false;
      }
    },
  }, "Send feedback");
  return h("section", { class: "card feedback" }, h("h3", {}, "Feedback"), h("div", { class: "row" }, h("label", {}, "About ", select)), text, button, out);
}

export function approveButton(point, getBody, label = "Approve and continue") {
  const out = h("span", { class: "note" });
  const b = h("button", {
    class: "primary",
    onclick: async () => {
      b.disabled = true;
      try {
        const body = getBody ? await getBody() : {};
        if (body === null) return; // cancelled by the page
        const r = await api.approve(runId, point, body);
        const replanned = r.applied.some((a) => a.change.type === "replan");
        out.textContent = replanned
          ? "Approved. DemoPilot is planning the video again with your new choices."
          : r.applied.length
            ? `Approved with ${r.applied.length} edit(s). DemoPilot continues.`
            : "Approved. DemoPilot continues.";
      } catch (e) {
        out.textContent = `Error: ${e.message}`;
      } finally {
        b.disabled = false;
      }
    },
  }, label);
  return h("div", { class: "actions" }, b, out);
}

export const words = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);
