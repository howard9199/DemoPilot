import { api } from "./api.js";
import { h, header, runId, statusBanner, approveButton, feedbackForm } from "./common.js";

const POINT = "review-rehearsal";
header(POINT);
const app = document.getElementById("app");
const load = async () => {
  const r = await api.getReview(runId, POINT);
  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, "Contact sheet"),
      r.contactSheet ? [h("img", { src: `${r.contactSheet}?t=${Date.now()}`, style: "width:100%" }), h("p", { class: "note" }, `Tiles, left to right: ${r.contactSheetOrder.join(", ")}`)] : h("p", { class: "note" }, "Not ready yet.")),
    ...r.scenes.filter((s) => s.type === "screen").map((s) =>
      h("section", { class: "card" }, h("h2", {}, `${s.id} — ${s.status ?? ""}`), h("p", { class: "note" }, s.narration),
        h("div", { class: "strip" }, ...s.screenshots.map((x) => h("figure", {}, h("a", { href: x.url, target: "_blank" }, h("img", { src: x.url, style: "width:240px" })), h("figcaption", {}, x.label)))),
        s.review ? h("p", { class: "note" }, `Reviewer: ${s.review.pass ? "passed" : "failed — " + s.review.issues.join(" ")}`) : null)),
    approveButton(POINT),
    feedbackForm(POINT, r.scenes.map((s) => s.id)),
  );
};
await statusBanner(POINT, load);
await load();
