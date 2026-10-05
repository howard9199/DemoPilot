import { api } from "./api.js";
import { h, header, runId, statusBanner, approveButton, feedbackForm, words, flash, refreshStatus } from "./common.js";

const POINT = "review-storyboard";
header(POINT);
const app = document.getElementById("app");

const load = async () => {
  const r = await api.getReview(runId, POINT);
  if (!r.scenes?.length) return app.replaceChildren(h("p", { class: "note" }, "The Director has not finished the storyboard yet."));
  // Editable copy; changes are computed against the original on approve.
  let order = r.scenes.map((s) => s.id);
  const removed = new Set();
  const fields = {};
  const tbody = h("tbody");
  const draw = () => {
    tbody.replaceChildren(
      ...order.filter((id) => !removed.has(id)).map((id, i, arr) => {
        const s = r.scenes.find((x) => x.id === id);
        const f = (fields[id] ??= {
          narration: h("textarea", { rows: 3, "data-scene": id, class: "narration" }, s.narration),
          onScreenText: s.type === "screen" ? null : h("input", { value: s.onScreenText ?? "", "data-scene": id, class: "onscreen" }),
          steps: s.type === "screen" ? h("textarea", { rows: Math.max(3, (s.steps ?? []).length), "data-scene": id, class: "steps" }, (s.steps ?? []).join("\n")) : null,
          count: h("div", { class: "note" }),
        });
        const updateCount = () => {
          const n = words(f.narration.value);
          f.count.textContent = `${n} / ${s.narrationWordLimit} words`;
          f.count.className = n > s.narrationWordLimit ? "over" : "note";
        };
        f.narration.oninput = updateCount;
        updateCount();
        return h("tr", {},
          h("td", {}, h("b", {}, id), h("div", { class: "note" }, `${s.type}, ~${s.estimatedDurationS} s`),
            h("div", {}, h("button", { disabled: i === 0, onclick: () => { const k = order.indexOf(id); [order[k - 1], order[k]] = [order[k], order[k - 1]]; draw(); } }, "↑"), h("button", { disabled: i === arr.length - 1, onclick: () => { const k = order.indexOf(id); [order[k + 1], order[k]] = [order[k], order[k + 1]]; draw(); } }, "↓"), h("button", { onclick: () => { removed.add(id); draw(); } }, "Remove"))),
          h("td", {}, h("label", {}, "Narration"), f.narration, f.count, f.onScreenText ? [h("label", {}, "On-screen text"), f.onScreenText] : null, f.steps ? [h("label", {}, "Steps (one per line)"), f.steps] : null, s.motion?.super ? h("div", { class: "note" }, `Super: ${s.motion.super.text}`) : null),
          h("td", { style: "width:320px" }, s.preview ? h("img", { src: s.preview, style: "width:100%" }) : h("span", { class: "note" }, s.type === "screen" ? "Screen recording (recorded after rehearsal)" : "")),
        );
      }),
    );
  };
  draw();

  const changes = () => {
    const out = [];
    for (const s of r.scenes) {
      if (removed.has(s.id)) {
        out.push({ type: "remove", sceneId: s.id });
        continue;
      }
      const f = fields[s.id];
      if (f.narration.value.trim() !== s.narration.trim()) out.push({ type: "narration", sceneId: s.id, text: f.narration.value.trim() });
      if (f.onScreenText && f.onScreenText.value.trim() !== (s.onScreenText ?? "").trim()) out.push({ type: "onScreenText", sceneId: s.id, text: f.onScreenText.value.trim() });
      if (f.steps) {
        const steps = f.steps.value.split("\n").map((x) => x.trim()).filter(Boolean);
        if (JSON.stringify(steps) !== JSON.stringify(s.steps ?? [])) out.push({ type: "steps", sceneId: s.id, steps });
      }
    }
    const kept = order.filter((id) => !removed.has(id));
    const original = r.scenes.map((s) => s.id).filter((id) => !removed.has(id));
    if (JSON.stringify(kept) !== JSON.stringify(original)) out.push({ type: "order", sceneIds: kept });
    return out;
  };

  const palette = r.style ? Object.entries(r.style.palette).map(([k, v]) => h("span", { title: `${k} ${v}` }, h("span", { class: "swatch", style: `background:${v}` }))) : [];
  const fileInput = h("input", { type: "file", accept: "image/png,image/jpeg,image/svg+xml,image/webp" });
  const replaceSel = h("select", {}, h("option", { value: "" }, "Add as a new image"), ...(r.assets?.images ?? []).map((i) => h("option", { value: i.id }, `Replace ${i.id}`)));
  const upload = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    const data = btoa(new Uint8Array(await file.arrayBuffer()).reduce((s, b) => s + String.fromCharCode(b), ""));
    try {
      const res = await api.uploadAsset(runId, { name: file.name.replace(/[^\w.-]/g, "_"), dataBase64: data, replaceAssetId: replaceSel.value || undefined, point: POINT });
      flash(`Uploaded as ${res.assetId}. DemoPilot re-renders the scenes that use it and comes back to this page.`, "ok");
      dirty = false;
      await refreshStatus();
    } catch (e) {
      flash(`Error: ${e.message}`, "bad");
    }
  };
  const save = async () => {
    try {
      const c = changes();
      if (!c.length) return flash("No edits to save.");
      const res = await api.edit(runId, POINT, { changes: c });
      dirty = false;
      flash(`Saved ${res.applied.length} edit(s). DemoPilot redoes what changed and comes back to this page with refreshed previews.`, "ok");
      await refreshStatus();
    } catch (e) {
      flash(`Error: ${e.message}`, "bad");
    }
  };

  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, "Scenes"), h("p", { class: "note" }, "Edit narration, on-screen text and steps directly; reorder or remove scenes. Only the scenes you change are redone."),
      h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Scene"), h("th", {}, "Content"), h("th", {}, "Preview"))), tbody)),
    h("section", { class: "card" }, h("h2", {}, "Visual style"), r.style ? h("div", {}, ...palette, h("span", { class: "note" }, ` Fonts: ${r.style.fonts.heading} / ${r.style.fonts.body} · transition: ${r.style.motion.transition} · titles: ${r.style.motion.titleIn}`)) : h("p", { class: "note" }, "Not designed yet."),
      h("p", { class: "note" }, "To change the style, describe it in the feedback box below (for example: “use a lighter background”).")),
    h("section", { class: "card" }, h("h2", {}, "Images"), h("div", { class: "grid" }, ...(r.assets?.images ?? []).map((i) => h("div", {}, h("b", {}, i.id), h("div", { class: "note" }, `${i.source}: ${i.purpose}`)))),
      h("div", { class: "row" }, fileInput, replaceSel, h("button", { "data-action": "upload", onclick: upload }, "Upload"))),
    h("div", { class: "actions" }, h("button", { "data-action": "save", onclick: save }, "Save edits and refresh previews")),
    approveButton(POINT, () => ({ changes: changes() }), "Approve (with my edits) and continue"),
    feedbackForm(POINT, r.scenes.map((s) => s.id)),
  );
};
// Unsaved edits are never thrown away by an automatic reload.
let dirty = false;
app.addEventListener("input", () => (dirty = true));
app.addEventListener("click", (e) => {
  if (e.target.closest("button")?.textContent.match(/^[↑↓]$|^Remove$/)) dirty = true;
});
const reload = async () => {
  dirty = false;
  flash("");
  await load();
};
await statusBanner(POINT, async () => {
  if (!dirty) return reload();
  flash("This page has new data. Reloading discards your unsaved edits.", "", h("button", { onclick: reload }, "Reload"));
});
await load();
