import { api } from "./api.js";
import { h, header, runId, statusBanner, approveButton, feedbackForm } from "./common.js";

const POINT = "review-roughcut";
header(POINT);
const app = document.getElementById("app");
// The Reviewer's minor notes: not enough to redo anything, but worth a look.
const minorList = (review) =>
  review?.minor?.length ? h("details", { class: "note" }, h("summary", {}, `${review.minor.length} minor note(s) from the Reviewer`), h("ul", {}, ...review.minor.map((t) => h("li", {}, t)))) : null;
const load = async () => {
  const r = await api.getReview(runId, POINT);
  const video = r.draft ? h("video", { src: `${r.draft}?t=${Date.now()}`, controls: true, id: "draft" }) : h("p", { class: "note" }, "The rough cut is not ready yet.");
  app.replaceChildren(
    h("section", { class: "card" }, h("h2", {}, "Rough cut (draft quality)"), video,
      r.roughcutReview ? h("p", { class: "note" }, `Reviewer: ${r.roughcutReview.pass ? "passed" : "failed — " + r.roughcutReview.issues.join(" ")}`) : null,
      minorList(r.roughcutReview)),
    h("section", { class: "card" }, h("h2", {}, "Scenes"),
      h("table", {}, ...r.scenes.map((s) => h("tr", {},
        h("td", {}, h("b", {}, s.id), h("div", { class: "note" }, `${s.type} · ${s.startS.toFixed(1)}–${s.endS.toFixed(1)} s`), h("button", { onclick: () => { if (video.currentTime !== undefined) { video.currentTime = s.startS; video.play(); } } }, "Play")),
        h("td", {}, s.narration || h("span", { class: "note" }, "(no narration)"), s.onScreenText ? h("div", { class: "note" }, `On screen: ${s.onScreenText}`) : null, s.review ? h("div", { class: "note" }, `Reviewer: ${s.review.pass ? "passed" : "failed"}`) : null, minorList(s.review)),
        h("td", { style: "width:360px" }, s.clip ? h("video", { src: `${s.clip}?t=${Date.now()}`, controls: true, preload: "metadata" }) : null))))),
    approveButton(POINT, null, "Approve and render the final video"),
    feedbackForm(POINT, r.scenes.map((s) => s.id)),
  );
};
await statusBanner(POINT, load);
await load();
