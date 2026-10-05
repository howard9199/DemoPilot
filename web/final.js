import { api } from "./api.js";
import { h, header, runId, statusBanner, approveButton, feedbackForm } from "./common.js";

const POINT = "review-final";
header(POINT);
const app = document.getElementById("app");
const load = async () => {
  const r = await api.getReview(runId, POINT);
  const run = await api.getRun(runId);
  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, "Final video"),
      r.final ? [h("video", { src: `${r.final}?t=${Date.now()}`, controls: true }), h("p", {}, h("a", { href: r.final, download: "demo.mp4" }, "Download"))] : h("p", { class: "note" }, "The final video is not ready yet."),
      r.measure ? h("p", { class: "note" }, `Checks: ${r.measure.pass ? "all passed" : "failed: " + r.measure.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`) : null),
    approveButton(POINT, null, "Confirm the final video"),
    feedbackForm(POINT, run.scenes.map((s) => s.sceneId)),
  );
};
await statusBanner(POINT, load);
await load();
