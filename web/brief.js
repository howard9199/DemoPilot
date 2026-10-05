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
  // Keep the page short: one line per feature, details on demand.
  const firstSentence = (t) => (t.match(/^.*?[.!?](\s|$)/)?.[0] ?? t).trim();
  const rank = { high: 0, medium: 1, low: 2 };
  const order = r.brief.features.map((f, i) => i).sort((x, y) => rank[r.brief.features[x].demoValue] - rank[r.brief.features[y].demoValue]);
  const images = r.assets?.images ?? [];
  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, r.brief.name), h("p", { class: "note" }, firstSentence(r.brief.purpose))),
    h("section", { class: "card" }, h("h2", {}, "Features to show"),
      h("ul", { class: "features" }, ...order.map((i) => {
        const f = r.brief.features[i];
        return h("li", {},
          h("label", { class: "row" }, boxes[i], h("span", {}, f.title), h("span", { class: `pill ${f.demoValue}` }, f.demoValue)),
          h("details", {}, h("summary", {}, "Details"), h("p", { class: "note" }, f.description), h("p", { class: "note" }, f.reason)));
      }))),
    h("section", { class: "card" }, h("h2", {}, "Video"),
      h("div", { class: "row" }, h("label", {}, "Audience"), audience, h("label", {}, "Length (s)"), duration),
      h("details", {}, h("summary", {}, "Notes for the Director"), notes)),
    images.length ? h("p", { class: "note" }, `${images.length} image(s) found in the project, including ${images.slice(0, 2).map((i) => i.id).join(", ")}. You can replace them on the storyboard page.`) : null,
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
