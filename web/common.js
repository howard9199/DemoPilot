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
const pageOf = (point) => POINTS.find((p) => p[0] === point);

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

// Header with navigation between the run page and the five review pages, a
// message area that survives page reloads, and a footer with server details.
export function header(active) {
  const nav = h("nav", {}, h("a", { href: "index.html" }, "Projects"));
  if (runId) {
    nav.append(h("a", { href: `run.html?id=${runId}`, class: active === "run" ? "active" : "" }, "Run"));
    for (const [point, page, label] of POINTS) nav.append(h("a", { href: `${page}?id=${runId}`, class: active === point ? "active" : "", "data-point": point }, label));
  }
  document.body.prepend(h("header", {}, h("div", { class: "brand" }, "DemoPilot"), nav, runId ? h("div", { class: "run-id" }, runId) : null));
  document.querySelector("main").prepend(h("div", { id: "flash", class: "flash", hidden: true }));
  document.body.append(h("footer", { id: "footer", class: "note" }));
}

// Messages next to the banner (not inside #app, which pages redraw).
export function flash(text, kind = "", extra = null) {
  const el = document.getElementById("flash");
  el.hidden = !text;
  el.className = `flash ${kind}`;
  el.replaceChildren(text ?? "", extra ? " " : "", extra ?? "");
}

const POINT_TEXT = {
  waiting: "Waiting for your review on this page.",
  approved: "You approved this review point.",
  updating: "DemoPilot is redoing the content of this page. What you see is from the previous round.",
  outdated: "This page's content is out of date and the run is stopped. Resume the run to update it.",
  "not-reached": "This review point has not been reached yet.",
};
const NAV_CLASSES = ["approved", "waiting", "updating", "outdated", "not-reached"];

let refresh = null;
export const refreshStatus = () => refresh?.();

// Banner with this page's review status. Calls onChange(run) whenever the run
// moves (status, waiting point, current step or this point's status), so the
// page can reload its data. Locks the page while its content is out of date.
export async function statusBanner(point, onChange) {
  const box = h("div", { class: "banner" });
  document.getElementById("flash").before(box);
  let last = "";
  let locked = false;
  const app = document.getElementById("app");
  const applyLock = () => {
    app.classList.toggle("stale", locked);
    for (const b of app.querySelectorAll("button[data-action]")) b.disabled = locked;
  };
  // Pages redraw #app on their own; keep the lock on whatever they draw.
  new MutationObserver(applyLock).observe(app, { childList: true, subtree: true });
  const tick = async () => {
    try {
      const run = await api.getRun(runId);
      for (const a of document.querySelectorAll("nav a[data-point]")) {
        a.classList.remove(...NAV_CLASSES);
        a.classList.add(run.points[a.dataset.point]);
        a.title = run.points[a.dataset.point];
      }
      const mine = point ? run.points[point] : null;
      const step = run.currentStep ? ` (current step: ${run.currentStep})` : "";
      let text = point ? POINT_TEXT[mine] : "";
      let cls = "banner";
      if (mine === "waiting") cls += " ok";
      if (mine === "updating") text += step;
      if (run.status === "thinking") text = "DemoPilot is reading your feedback…";
      else if (run.status === "failed") {
        text = `The run stopped with an error: ${run.runner?.error ?? "unknown error"}`;
        cls += " bad";
      } else if (run.status === "stopped") {
        text = "The run was interrupted (for example by a server restart). Resume it to continue where it stopped.";
        cls += " bad";
      } else if (mine !== "waiting" && mine !== "updating" && run.status === "running") text += ` DemoPilot is working${step}.`;
      else if (mine !== "waiting" && run.status === "waiting") {
        const [, page, label] = pageOf(run.waiting);
        box.className = cls;
        box.replaceChildren(text, " ", h("a", { href: `${page}?id=${runId}` }, `It is waiting for you at ${label} →`));
        text = null;
      }
      if (text !== null) {
        box.className = cls;
        box.textContent = text;
      }
      if (run.status === "stopped" || run.status === "failed") {
        box.append(" ", h("button", { onclick: async () => { try { await api.resume(runId); } catch (e) { flash(e.message, "bad"); } tick(); } }, "Resume"));
      }
      // Out-of-date content cannot be approved or edited.
      locked = !!point && (mine === "updating" || mine === "outdated" || mine === "not-reached" || run.status === "thinking");
      applyLock();
      document.getElementById("footer").textContent = `Server started ${new Date(run.server.startedAt).toLocaleString()} · code ${run.server.commit}`;
      const key = `${run.status}|${run.waiting}|${run.currentStep}|${mine}`;
      if (key !== last) {
        if (last && onChange) await onChange(run);
        last = key;
      }
    } catch (e) {
      box.className = "banner bad";
      box.textContent = `Cannot reach DemoPilot: ${e.message}`;
    }
  };
  refresh = tick;
  await tick();
  setInterval(tick, 3000);
}

// After an action: say what happens next and point to where the user is needed.
async function afterAction(r, doneText) {
  if (r.continues === false) {
    flash(`${doneText} Nothing needs to be redone.`, "ok");
  } else {
    flash(`${doneText} DemoPilot continues; this page updates on its own.`, "ok");
  }
  await refreshStatus();
}

export function feedbackForm(point, sceneIds = []) {
  const select = h("select", {}, h("option", { value: "" }, "Whole video"), ...sceneIds.map((id) => h("option", { value: id }, id)));
  const text = h("textarea", { rows: 3, placeholder: "Tell DemoPilot what to change, in your own words (any language)." });
  const button = h("button", {
    "data-action": "feedback",
    onclick: async () => {
      if (!text.value.trim()) return;
      button.disabled = true;
      flash("The Orchestrator is reading your feedback…");
      setTimeout(refreshStatus, 300);
      try {
        const r = await api.feedback(runId, { point, sceneId: select.value || undefined, text: text.value });
        text.value = "";
        await afterAction(r, `${r.summary} (redoing: ${[...new Set(r.applied.flatMap((a) => a.affectedScenes))].join(", ") || "assembly only"}).`);
      } catch (e) {
        flash(`Error: ${e.message}`, "bad");
      } finally {
        button.disabled = false;
      }
    },
  }, "Send feedback");
  return h("section", { class: "card feedback" }, h("h3", {}, "Feedback"), h("div", { class: "row" }, h("label", {}, "About ", select)), text, button);
}

export function approveButton(point, getBody, label = "Approve and continue") {
  const b = h("button", {
    class: "primary",
    "data-action": "approve",
    onclick: async () => {
      b.disabled = true;
      try {
        const body = getBody ? await getBody() : {};
        if (body === null) {
          flash("Not approved.");
          return;
        }
        const r = await api.approve(runId, point, body);
        const replanned = r.applied.some((a) => a.change.type === "replan");
        await afterAction(r, replanned ? "Approved. DemoPilot is planning the video again with your new choices." : r.applied.length ? `Approved with ${r.applied.length} edit(s).` : "Approved.");
      } catch (e) {
        flash(`Error: ${e.message}`, "bad");
      } finally {
        b.disabled = false;
      }
    },
  }, label);
  return h("div", { class: "actions" }, b);
}

export const words = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);
