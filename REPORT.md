# DemoPilot 實作報告

本報告依 `docs/DESIGN.md` 第 11 章的要求，記錄每個 milestone 的完成條件逐項結果、與設計文件的差異、已知問題。決定的細節與待使用者確認的事項見 `DECISIONS.md`。

## 總覽

| 階段 | 狀態 | Tag | 影片 |
| --- | --- | --- | --- |
| M1 最小 pipeline | 完成 | `m1-done` | `out/m1/` |

## M1 最小 pipeline

### 完成條件

| # | 完成條件 | 結果 | 證據 |
| --- | --- | --- | --- |
| 1 | `demopilot run fixtures/badmintongpt` 一個指令輸出 1920×1080、30 到 60 秒、含英文旁白與字幕的 `final.mp4` | 通過 | `./bin/demopilot.mjs run fixtures/badmintongpt` 輸出 1920×1080、34.4–35.5 秒、h264 + aac 的影片，字幕燒在畫面上並另存 `subtitles.vtt`。`measure-final.json` 全部通過 |
| 2 | Click log 記錄的點擊時間與影片中實際點擊的畫面相差不超過 2 個 frame | 通過 | `demopilot verify` 在 `final.mp4` 中逐一找出點擊脈衝圓點第一次出現的 frame，與 click log 比較。執行 3、4、5、7 的 24 次點擊，最大差距分別為 0.66、0.81、1.28、1.23 frame（30 fps） |
| 3 | 連續執行三次都成功，各 scene 的長度在三次之間相差小於 10% | 通過 | 執行 3、4、5 連續成功，每個 scene 都在第一次錄影就成功。scene 長度差距：s01 5.9%、s02 6.0%、s03 7.1% |
| 4 | 在任一步驟中斷後重新執行，會從最後完成的步驟繼續，已完成的 scene 不重做 | 通過 | `scripts/test-resume.sh`（執行 7）：在 s02 旁白後、s01 錄影後、s02 錄影中（`kill -9` 整個 process group）、草稿後共中斷 4 次，每次以同一個 run id 續跑。已完成的旁白、錄影、草稿檔案的修改時間都沒有改變，最後輸出 `final.mp4` |
| 5 | Schema 驗證、字幕切分、對齊規則都有單元測試 | 通過 | `pnpm test`：37 個測試全部通過（`tests/schemas.test.ts`、`tests/subtitles.test.ts`、`tests/alignment.test.ts`） |
| 6 | 第 9 章「M1 需要驗證」的兩個項目都有書面結論 | 通過 | 見下方「M1 需要驗證的結論」 |

### M1 需要驗證的結論

**1. Fish Audio 的 timestamps 在英文旁白下的精度，足以直接產生字幕。**

方法：把執行 3、4、5 的 9 段旁白音檔交給 Fish Audio 的語音辨識（`transcribe-1-pro`，word-level timestamps）重新轉錄，作為獨立的參考，和 TTS 回傳並對齊後的 timestamps 比較（`scripts/check-tts-timestamps.ts`）。

| 項目 | 結果 |
| --- | --- |
| 對得上的字 | 225 / 240（對不上的是 Fish 把 "BadmintonGPT" 辨識為 "Badminton GPT"、"Tai Tzu-ying" 斷字不同等） |
| 每個字開始時間的差距 | 中位數 80 ms、p90 80 ms、最大 160 ms |
| 字幕 cue 開始與結束時間的差距 | 中位數 80 ms、p90 80 ms、最大 80 ms |

兩者的 timestamps 都以 80 ms 為單位，差距幾乎都是一個單位，人眼看不出字幕不同步。結論：**可以直接用 TTS 的 timestamps 產生字幕，不需要語音辨識。**

需要處理的例外：Fish 對被正規化唸出的數字（例如 "2024" 唸成 "twenty twenty-four"）有時回傳長度為 0 的時間，後面接一段看似空白的時間。實作把這些字平均分配到後面的空白（`repairZeroLength`），並有單元測試。

**2. 以 1080p 錄影時，鏡頭推近後的畫面不夠清晰，需要用 2 倍的裝置像素比錄製。**

方法：同一個 BadmintonGPT 畫面分別以「viewport 1920×1080、DPR 1、錄影 1920×1080」與「viewport 1920×1080、DPR 2、錄影 3840×2160」錄製，各取左上 1/4 區域放大到 1920×1080（相當於 2 倍推近），以 Laplacian 變異數衡量清晰度。

| 錄製方式 | 2 倍推近後的清晰度（Laplacian 變異數） |
| --- | --- |
| DPR 1，1080p 錄影 | 117 |
| DPR 1，無損截圖（對照組） | 119 |
| DPR 2，4K 錄影 | 465 |

DPR 1 的錄影與無損截圖幾乎一樣模糊，代表問題在解析度本身，不是 VP8 壓縮。DPR 2 的畫面清晰度約為 4 倍，文字邊緣銳利。結論：**M3 加入推近鏡頭時，改用 DPR 2、3840×2160 錄製**；M1 沒有推近，維持 1080p。

### 完整執行 pipeline 的次數

共 7 次（上限 10 次），紀錄在 `.demopilot/run-budget.log`：

| 次 | 結果 | 說明 |
| --- | --- | --- |
| 1 | 失敗 | 原本的 s03（影片片段檢索）連續 3 次回傳無法播放的影片。改用其他功能（見 DECISIONS.md） |
| 2 | 成功 | 事後檢查發現兩個問題：每個 scene 開頭有約 0.5 秒的載入畫面、`recording.mp4` 實際是 25 fps。修正後這次不列入連續三次的計算，影片也已刪除 |
| 3、4、5 | 成功 | 連續三次的驗收 |
| 6 | 中斷 | 續跑測試的 script 錯誤地結束了自己，改正後重做 |
| 7 | 成功 | 續跑測試 |

（單一 scene 的錄影、TTS、render 測試不算完整執行。）

### 與設計文件的差異

- Remotion 的 render 在 Docker container 內執行（本機 glibc 太舊）。
- Action script 增加了 `waitFor.maxShownMs`（AI 回應的等待區間加速播放）、`waitFor.state`、`type.charDelayMs`；click log 增加 `speedSegments`。
- 錄影時在頁面內畫游標與點擊脈衝。設計文件把向量游標放在後製（M3），M1 先用頁面內的游標讓觀眾看得到操作。
- Fixture 的三個功能與設計文件預期不同：影片片段檢索因不穩定而改為戰術建議。
- 詳細見 `DECISIONS.md` 的「資料格式與設計文件的差異」。

### 已知問題

- **BadmintonGPT 的回答每次不同。** 例如長條圖的殺球數在不同次執行分別是 855/845、928/753。驗收條件只檢查回應出現，不檢查內容，符合設計文件的要求，但旁白不能提到具體數字。
- **左側欄的對話紀錄會累積。** 本機實例每次錄影都新增對話，三次執行的側欄內容不同。
- **字幕會蓋住產品畫面底部的輸入框。** M3 加入視窗背景與縮放後可以讓出字幕的位置。
- **加速的等待區間倍率較高**（s03 約 10 倍），畫面上的「Thinking」動畫會閃動。
- **Playwright 錄影是 25 fps、VP8 約 1 Mbps。** 1080p 靜態畫面清楚，但快速捲動時有壓縮痕跡。
