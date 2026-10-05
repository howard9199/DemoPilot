import { api } from "./api.js";
import { h, header } from "./common.js";

header("projects");
const app = document.getElementById("app");
const folder = h("input", { placeholder: "/path/to/your/project", id: "project-dir" });
const repo = h("input", { placeholder: "https://github.com/owner/repo.git", id: "repo-url" });
const duration = h("input", { type: "number", min: 30, max: 60, value: 45, id: "duration" });
const out = h("div", { class: "note" });
const start = async (body) => {
  out.textContent = "Starting…";
  try {
    const r = await api.createRun({ ...body, targetDurationS: Number(duration.value) });
    location.href = `run.html?id=${r.runId}`;
  } catch (e) {
    out.textContent = `Error: ${e.message}`;
  }
};
app.append(
  h("section", { class: "card" },
    h("h2", {}, "New demo video"),
    h("p", { class: "note" }, "DemoPilot reads the project, runs it on this machine without changing its files, and records an English demo video. You review the result at five points."),
    h("label", {}, "Local project folder"), h("div", { class: "row" }, folder, h("button", { class: "primary", id: "start-folder", onclick: () => start({ projectDir: folder.value }) }, "Start")),
    h("label", {}, "…or a repository URL (cloned into DemoPilot's own folder)"), h("div", { class: "row" }, repo, h("button", { onclick: () => start({ repoUrl: repo.value }) }, "Clone and start")),
    h("div", { class: "row" }, h("label", {}, "Video length (seconds)"), duration),
    out,
  ),
);
const list = h("section", { class: "card" }, h("h2", {}, "Runs"));
app.append(list);
const runs = await api.listRuns();
if (!runs.length) list.append(h("p", { class: "note" }, "No runs yet."));
else
  list.append(
    h("table", {},
      h("tr", {}, h("th", {}, "Run"), h("th", {}, "Project"), h("th", {}, "State"), h("th", {}, "Updated")),
      ...runs.map((r) => h("tr", {}, h("td", {}, h("a", { href: `run.html?id=${r.runId}` }, r.runId)), h("td", {}, r.project), h("td", {}, r.waiting ? `waiting at ${r.waiting}` : r.runner ?? (r.hasFinal ? "finished" : "stopped")), h("td", {}, new Date(r.updatedAt).toLocaleString()))),
    ),
  );
