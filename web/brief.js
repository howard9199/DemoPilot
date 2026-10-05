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
  // Features the user adds in their own words.
  const custom = [...(r.preferences.customFeatures ?? [])];
  const customList = h("ul", { class: "features" });
  const drawCustom = () =>
    customList.replaceChildren(
      ...custom.map((c, i) =>
        h("li", {}, h("label", { class: "row" }, h("input", { type: "checkbox", checked: true, disabled: true }), h("span", {}, c), h("span", { class: "pill" }, "yours")),
          h("button", { class: "link", onclick: () => { custom.splice(i, 1); drawCustom(); } }, "Remove")),
      ),
    );
  drawCustom();
  const newFeature = h("input", { id: "custom-feature", placeholder: "Add a feature to show, in your own words" });
  const addFeature = () => {
    const v = newFeature.value.trim();
    if (v && !custom.includes(v) && custom.length < 10) custom.push(v);
    newFeature.value = "";
    drawCustom();
  };
  newFeature.addEventListener("keydown", (e) => { if (e.key === "Enter") addFeature(); });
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
      })),
      customList,
      h("div", { class: "row" }, newFeature, h("button", { onclick: addFeature }, "Add"))),
    h("section", { class: "card" }, h("h2", {}, "Video"),
      h("div", { class: "row" }, h("label", {}, "Audience"), audience, h("label", {}, "Length (s)"), duration),
      h("details", {}, h("summary", {}, "Notes for the Director"), notes)),
    images.length ? h("p", { class: "note" }, `${images.length} image(s) found in the project, including ${images.slice(0, 2).map((i) => i.id).join(", ")}. You can replace them on the storyboard page.`) : null,
    r.planned ? h("p", { class: "note warn" }, "The storyboard already exists. Approving changed choices plans the whole video again: the scenes, rehearsals, recordings and later reviews are redone. The deployment is kept.") : null,
    approveButton(POINT, () => {
      const preferences = {
        featureIds: boxes.filter((b) => b.checked).map((b) => b.value),
        customFeatures: custom,
        audience: audience.value || undefined,
        targetDurationS: Number(duration.value),
        notes: notes.value || undefined,
      };
      const same = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].sort() : (a ?? null)) === JSON.stringify(Array.isArray(b) ? [...b].sort() : (b ?? null));
      const changed = Object.keys(preferences).some((k) => !same(preferences[k], r.preferences[k]));
      if (r.planned && changed && !confirm("Plan the whole video again with these choices?")) return null;
      return { preferences };
    }),
  );
};
await statusBanner(POINT, load);
await load();
