import { api } from "./api.js";
import { h, header, runId, POINTS } from "./common.js";

header("run");
const app = document.getElementById("app");
const render = async () => {
  const run = await api.getRun(runId);
  const log = await api.getLog(runId);
  app.replaceChildren(
    h("section", { class: "card" },
      h("div", {}, h("b", {}, "Project: "), run.project),
      h("div", {}, h("b", {}, "State: "), run.waiting ? `waiting for you at ${run.waiting}` : run.runner?.status ?? "stopped"),
      run.runner?.error ? h("div", { class: "over" }, run.runner.error) : null,
      run.runner?.status === "failed" || (!run.runner && !run.waiting) ? h("button", { onclick: async () => { await api.resume(runId); render(); } }, "Retry / continue") : null,
      run.waiting ? h("p", {}, h("a", { href: `${POINTS.find((p) => p[0] === run.waiting)[1]}?id=${runId}` }, "Open the review page →")) : null,
      run.outputs.final ? h("p", {}, h("a", { href: run.outputs.final }, "Download the final video")) : null,
    ),
    h("section", { class: "card" }, h("h2", {}, "Steps"),
      h("table", {}, ...run.steps.map((s) => h("tr", {}, h("td", {}, s.name), h("td", {}, s.status), h("td", { class: "note" }, s.error ?? ""))))),
    h("section", { class: "card" }, h("h2", {}, "Scenes"),
      h("table", {}, h("tr", {}, h("th", {}, "Scene"), h("th", {}, "Status"), h("th", {}, "Narration"), h("th", {}, "Recording")),
        ...run.scenes.map((s) => h("tr", {}, h("td", {}, s.sceneId), h("td", { class: s.status === "needs_user" ? "over" : "" }, s.status), h("td", {}, s.narrationMs ? `${(s.narrationMs / 1000).toFixed(1)} s` : "–"), h("td", {}, s.recordingMs ? `${(s.recordingMs / 1000).toFixed(1)} s` : "–"))))),
    h("section", { class: "card" }, h("h2", {}, "Changes you made"),
      run.changeLog.length ? h("table", {}, ...run.changeLog.map((c) => h("tr", {}, h("td", {}, c.point), h("td", {}, c.change.type), h("td", {}, c.affectedScenes.join(", ") || "assembly only")))) : h("p", { class: "note" }, "None yet.")),
    h("section", { class: "card" }, h("h2", {}, "Log"), h("pre", { class: "log" }, log.lines.join("\n"))),
  );
};
await render();
setInterval(render, 4000);
