import { api } from "./api.js";
import { h, header, runId, POINTS, statusBanner, flash } from "./common.js";

header("run");
const app = document.getElementById("app");

// Sections are built once and only redrawn when their data changes, so the log
// keeps its scroll position and selected text.
const summary = h("section", { class: "card" });
const steps = h("section", { class: "card" });
const scenes = h("section", { class: "card" });
const changes = h("section", { class: "card" });
// Scenes that could not be finished: the user picks a version or asks for something else.
const decisions = h("div", {});
const log = h("pre", { class: "log" });
app.append(summary, decisions, steps, scenes, changes, h("section", { class: "card" }, h("h2", {}, "Log"), log));

const last = {};
const update = (key, el, data, draw) => {
  const json = JSON.stringify(data);
  if (last[key] === json) return;
  last[key] = json;
  el.replaceChildren(...draw(data).filter(Boolean));
};

const stopDeployment = async () => {
  if (!confirm("Stop the app DemoPilot deployed for this run?")) return;
  try {
    const r = await api.stopDeployment(runId);
    flash(r.results.map((x) => `${x.ok ? "Stopped" : "Failed"}: ${x.command}`).join(" · "), r.results.every((x) => x.ok) ? "ok" : "bad");
  } catch (e) {
    flash(`Error: ${e.message}`, "bad");
  }
};

const accept = async (point, sceneId, clipHash) => {
  try {
    await api.edit(runId, point, { changes: [{ type: "accept", sceneId, clipHash }] });
    flash(`Using that version of ${sceneId}. DemoPilot continues.`, "ok");
    render();
  } catch (e) {
    flash(`Error: ${e.message}`, "bad");
  }
};

const render = async () => {
  const run = await api.getRun(runId);
  const point = run.waiting ?? "review-roughcut";
  update("decisions", decisions, { busy: run.status === "running", scenes: run.scenes.filter((s) => s.status === "needs_user" && s.attempts.length) }, (d) =>
    d.busy ? [] : d.scenes.map((s) =>
      h("section", { class: "card" }, h("h2", {}, `${s.sceneId} needs your decision`),
        h("p", { class: "note" }, "No version of this scene passed the checks. Use one of them anyway, or ask for something different with the feedback box on the ",
          h("a", { href: `${POINTS.find((p) => p[0] === point)[1]}?id=${runId}` }, "review page"), "."),
        ...s.attempts.map((a, i) => h("div", { class: "attempt" },
          a.sheet ? h("a", { href: a.sheet, target: "_blank" }, h("img", { src: a.sheet, style: "width:100%;max-width:720px" })) : null,
          h("ul", { class: "note" }, ...a.issues.map((t) => h("li", {}, t))),
          a.canAccept ? h("button", { onclick: () => accept(point, s.sceneId, a.clipHash) }, `Use version ${i + 1} anyway`) : null)))));
  const lines = (await api.getLog(runId)).lines;
  update("summary", summary, { project: run.project, status: run.status, waiting: run.waiting, error: run.runner?.error, final: run.outputs.final, deployment: run.deployment }, (d) => [
    h("div", {}, h("b", {}, "Project: "), d.project),
    h("div", {}, h("b", {}, "State: "), d.waiting ? `waiting for you at ${d.waiting}` : d.status),
    d.error ? h("div", { class: "over" }, d.error) : null,
    d.waiting ? h("p", {}, h("a", { href: `${POINTS.find((p) => p[0] === d.waiting)[1]}?id=${runId}` }, "Open the review page →")) : null,
    d.final ? h("p", {}, h("a", { href: d.final }, "Download the final video")) : null,
    d.deployment ? h("p", {}, "Deployed app: ", h("a", { href: d.deployment.url, target: "_blank" }, d.deployment.url), " ", h("button", { onclick: stopDeployment }, "Stop the deployed app")) : null,
  ]);
  update("steps", steps, run.steps, (d) => [h("h2", {}, "Steps"), h("table", {}, ...d.map((s) => h("tr", {}, h("td", {}, s.name), h("td", {}, s.status), h("td", { class: "note" }, s.error ?? ""))))]);
  update("scenes", scenes, run.scenes, (d) => [
    h("h2", {}, "Scenes"),
    h("table", {}, h("tr", {}, h("th", {}, "Scene"), h("th", {}, "Status"), h("th", {}, "Narration"), h("th", {}, "Recording")),
      ...d.map((s) => h("tr", {}, h("td", {}, s.sceneId), h("td", { class: s.status === "needs_user" ? "over" : "" }, s.status), h("td", {}, s.narrationMs ? `${(s.narrationMs / 1000).toFixed(1)} s` : "–"), h("td", {}, s.recordingMs ? `${(s.recordingMs / 1000).toFixed(1)} s` : "–")))),
  ]);
  update("changes", changes, run.changeLog, (d) => [
    h("h2", {}, "Changes you made"),
    d.length ? h("table", {}, ...d.map((c) => h("tr", {}, h("td", {}, c.point), h("td", {}, c.change.type), h("td", {}, c.affectedScenes.join(", ") || "assembly only")))) : h("p", { class: "note" }, "None yet."),
  ]);
  const text = lines.join("\n");
  if (log.textContent !== text) {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 20;
    log.textContent = text;
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
};
// The banner shows run-level status (stopped runs get a Resume button).
await statusBanner(null, render);
await render();
setInterval(render, 4000);
