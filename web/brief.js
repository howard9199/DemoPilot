import { api } from "./api.js";
import { h, header, runId, statusBanner, approveButton } from "./common.js";

const POINT = "review-brief";
header(POINT);
const app = document.getElementById("app");
const load = async () => {
  const r = await api.getReview(runId, POINT);
  if (!r.brief) return app.replaceChildren(h("p", { class: "note" }, "The Analyst has not finished yet."));
  const chosen = new Set(r.preferences.featureIds ?? r.brief.features.filter((f) => f.demoValue === "high").map((f) => f.id));
  const boxes = r.brief.features.map((f) => h("input", { type: "checkbox", value: f.id, checked: chosen.has(f.id), class: "feature" }));
  const audience = h("input", { id: "audience", value: r.preferences.audience ?? "", placeholder: "e.g. badminton coaches" });
  const duration = h("input", { id: "duration", type: "number", min: 30, max: 60, value: r.preferences.targetDurationS ?? 45 });
  const notes = h("textarea", { id: "notes", rows: 2, placeholder: "Anything the Director should know (any language)" }, r.preferences.notes ?? "");
  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, r.brief.name), h("p", {}, r.brief.purpose), h("p", { class: "note" }, "Tech: ", r.brief.techStack.join(", ")), h("p", { class: "note" }, "Start-up: ", r.brief.startup.summary)),
    h("section", { class: "card" }, h("h2", {}, "Features — tick the ones to show"),
      h("table", {}, ...r.brief.features.map((f, i) => h("tr", {}, h("td", {}, boxes[i]), h("td", {}, h("b", {}, f.title), h("div", { class: "note" }, f.description)), h("td", {}, h("span", { class: `pill ${f.demoValue}` }, f.demoValue)), h("td", { class: "note" }, f.reason))))),
    h("section", { class: "card" }, h("h2", {}, "Audience and length"), h("label", {}, "Target audience"), audience, h("label", {}, "Video length (seconds, 30–60)"), duration, h("label", {}, "Notes"), notes),
    h("section", { class: "card" }, h("h2", {}, "Assets"), h("div", { class: "grid" }, ...(r.assets?.images ?? []).map((i) => h("div", {}, h("b", {}, i.id), h("div", { class: "note" }, `${i.purpose} — ${i.path}`))))),
    approveButton(POINT, () => ({
      preferences: {
        featureIds: boxes.filter((b) => b.checked).map((b) => b.value),
        audience: audience.value || undefined,
        targetDurationS: Number(duration.value),
        notes: notes.value || undefined,
      },
    })),
  );
};
await statusBanner(POINT, load);
await load();
