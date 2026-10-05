# DemoPilot 實作報告

本報告依 `docs/DESIGN.md` 第 11 章的要求，記錄每個 milestone 的完成條件逐項結果、與設計文件的差異、已知問題。決定的細節與待使用者確認的事項見 `DECISIONS.md`。

## 總覽

四個 milestone 都完成，所有完成條件都通過，沒有因為修正 3 次仍失敗而停止的階段。

| 階段 | 狀態 | Tag | 影片 | 完整執行次數 | Claude 花費（約） |
| --- | --- | --- | --- | --- | --- |
| M1 最小 pipeline | 完成 | `m1-done` | `out/m1/` | 7 / 10 | 0（M1 沒有 agent） |
| M2 內容自動化 | 完成 | `m2-done` | `out/m2/` | 2 / 10 | 5.4 美元 |
| M3 視覺與品質 | 完成 | `m3-done` | `out/m3/` | 1 / 10 | 9.2 美元 |
| M4 人機互動 | 完成 | `m4-done` | `out/m4/` | 1 / 10 | 8.9 美元 |

建議的檢核重點：

- **M1 的「推近清晰度」結論已在 M3 更正**（見 M1 一節），M3 因此把推近倍率降到 1.5 倍。
- **登入流程以 DemoPilot 自帶的測試 app 驗證**，不是 BadmintonGPT（見 DECISIONS.md 待確認第 5 項）。
- **`DECISIONS.md` 的「待使用者確認」共 11 項。**
- 本機上仍在執行的服務：Deployer 啟動的 `demopilot-badmintongpt`（BadmintonGPT 的獨立實例，127.0.0.1:18870）。正式環境的 BadmintonGPT 容器從未被改動，原資料夾的 `git status` 從頭到尾一致。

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

**2. 以 1080p 錄影時，推近後的畫面會變軟；但提高裝置像素比無法取得更高解析度的錄影，所以改為限制推近倍率。**（M3 期間更正）

M1 原本的結論是「改用 DPR 2、3840×2160 錄製即可」，M3 實作時發現這個實驗有錯：Playwright 的錄影在 DPR 2 時仍然以 CSS 像素（1920×1080）擷取畫面，其餘部分以灰色補滿 3840×2160。M1 的比較裁切了 4K 影片的左上 1920×1080，等於拿原尺寸的整個畫面和放大 2 倍的畫面比較，結論無效。M3 另外確認了 CDP 的 `Page.startScreencast`（含 `Emulation.setDeviceMetricsOverride` 的 `scale`）同樣只輸出 1920×1080。

更正後的量測（同一個 1080p 畫面的左上區域，Laplacian 變異數）：

| 畫面 | 清晰度 |
| --- | --- |
| 原尺寸 | 932 |
| 推近 1.5 倍 | 229 |
| 推近 2 倍 | 116 |

結論：**以 Chromium 的錄影工具無法取得高於 CSS 像素的錄影；M3 以 1080p 錄影，並把推近倍率限制在 1.25 到 1.5 倍**（原規劃 1.35 到 1.8 倍），文字在 1.5 倍時仍可閱讀。若要更清晰的推近，需要以較大的 viewport 加 CSS zoom 錄製，或改用逐張截圖，列為已知問題。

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

## M2 內容自動化

規格：`docs/M2-spec.md`。指令：`./bin/demopilot.mjs auto <專案資料夾>`。

### 完成條件

| # | 完成條件 | 結果 | 證據 |
| --- | --- | --- | --- |
| 1 | `demopilot auto ~/ssd1/badmintonGPT` 在沒有手寫 fixture、沒有預先啟動服務的情況下，產出通過 schema 驗證的 brief、分鏡與 action script，並輸出通過量測的 `final.mp4` | 通過 | 執行 `m2-r1`：開始前先關閉 M1 手動啟動的實例。Analyst 列出 8 個功能，Director 規劃 3 個 scene（資料庫查詢、兩位選手的擊球比較圖、網路搜尋世界排名），Operator 產出 3 份腳本。影片 `out/m2/m2-r1.mp4`：1920×1080、45.7 秒、英文旁白與字幕，`measure-final.json` 全部通過，每個 scene 都在第一次錄影就成功 |
| 2 | Deployer 從原資料夾啟動 BadmintonGPT，health check 通過，原資料夾的原始碼快照前後一致 | 通過 | Deployer 以 `docker compose -p demopilot-badmintongpt`、run 目錄內的 override 檔、既有 image 啟動 `gateway` 與 `badminton-db`，綁在 `127.0.0.1:18870`，沒有啟動 cloudflared，正式環境的容器沒有變動。`source-checks.log` 的 9 次比對全部為 unchanged；BadmintonGPT 的 `git status` 雜湊與 M1 開始前相同 |
| 3 | 處理需要登入的專案 | 通過 | 執行 `m2-r2-jotter`（`test-apps/notes-app`）：Analyst 判斷需要登入；Deployer 以背景程序啟動 app，透過產品自己的「Create account」頁面建立 `demo@example.com`，再以 `browser_save_login` 保存登入狀態。Director、Operator 的瀏覽器、演練與錄影都重用登入狀態，影片 `out/m2/m2-r2-jotter.mp4`（34.2 秒）每個畫面右上角都是「Signed in as Demo User」 |
| 4 | Director 的旁白只描述實際探索過的功能 | 通過 | 系統從訊息紀錄檢查 Director 的瀏覽器操作次數（BadmintonGPT 19 次、Jotter 14 次），為 0 時會停止。每個 scene 的腳本都由系統重新演練成功後才接受 |
| 5 | Shell 防護、原始碼快照比對與還原、新資料格式的 schema 都有單元測試 | 通過 | `pnpm test`：57 個測試全部通過（新增 `tests/guards.test.ts`、`tests/m2-schemas.test.ts`） |
| 6 | 各 agent 的 prompt 與 skill 以英文放在 repo 的 `agents/` | 通過 | `agents/{analyst,deployer,director,operator}/`：4 份 prompt、10 個 skill |

### 完整執行 pipeline 的次數與花費

共 2 次（上限 10 次）：

| 次 | 對象 | 結果 | Claude 花費 |
| --- | --- | --- | --- |
| 1 | BadmintonGPT | 成功。以 `--stop-after` 分段執行並檢查每個 agent 的產出；途中修正兩個問題後續跑：專案路徑經過 symlink（`~/ssd1` → `/mnt/ssd1`）導致快照失敗、agent 讀到開發機的 Claude Code 記憶（重跑 analyze） | 約 3.98 美元 |
| 2 | Jotter（登入測試 app） | 成功 | 約 1.39 美元 |

另外，在完整執行之前以小型測試確認了 SDK 的工具、skill、structured output，以及 `.env` 的讀取防護（第一版的路徑規則擋不住，改用 hook，見 DECISIONS.md）。

### 與設計文件的差異

- 登入流程以 DemoPilot 自帶的測試 app 驗證，不是 BadmintonGPT（BadmintonGPT 的正式設定不需要登入）。
- Director 在 M2 只產生 `screen` 類型的 scene，title card 等留到 M3。
- 分鏡沒有使用者審核，由系統自動核准（審核點在 M4）。
- 錄影仍由系統的錄影工具重播腳本；Operator 負責演練與在錄影失敗時修正腳本。

### 已知問題

- **有狀態的 app 會累積演練資料。** Jotter 的筆記在 Operator 演練與錄影之間累積，影片中出現重複的筆記。設計文件要求固定的 seed data；目前 Deployer 不會在錄影前重設資料。可在 M3 之後讓 Deployer 提供「重設資料」的指令，在每個 scene 錄影前執行。
- **Agent 探索會在 demo 實例留下對話。** BadmintonGPT 影片的側欄可以看到 Director、Operator 探索時建立的對話。
- **AI 產品的回答內容每次不同。** BadmintonGPT 第二個 scene 的圖表在演練與錄影時不同，但都符合驗收條件。
- **部署後的服務不會自動關閉。** `deployment.json` 記錄了停止指令。
- **Operator 的每個 scene 約需 2 到 9 分鐘**（主要是等待 AI 回應與反覆演練）。

## M3 視覺與品質

規格：`docs/M3-spec.md`。指令不變：`./bin/demopilot.mjs auto <專案資料夾>`。

### 完成條件

| # | 完成條件 | 結果 | 證據 |
| --- | --- | --- | --- |
| 1 | 影片有 title card、過場、專案 logo，每個螢幕錄影 scene 都有推近與拉回、向量游標與視窗背景 | 通過 | `out/m3/m3-r1.mp4`（1920×1080、45.8 秒）：開頭與結尾是帶 BadmintonGPT logo 的 title card（s01、s07），兩個過場（s03、s05），三個螢幕錄影 scene 的鏡頭最大 1.5 倍並在結束前回到原始比例。`scripts/verify-m3.ts` 的結果在 `.demopilot/m3-r1/m3-verification.json`，16 項全部通過 |
| 2 | 每個 scene 都通過程式化檢查與 Reviewer，rough cut 也通過兩層檢查 | 通過 | 7 個 scene 都有通過的 `checks.json` 與 `review-scene.json`；`checks-roughcut.json` 與 `review-roughcut.json` 都通過 |
| 3 | 視覺風格以品牌為基礎 | 通過 | Analyst 從 logo 與 WebUI 的樣式擷取 `#3fc168`、`#178a57` 等品牌色；Motion Designer 的主色 `#147a4d` 與品牌色 `#178a57` 色相相差 0.1° |
| 4 | Render 快取有效 | 通過 | `scripts/test-render-cache.ts m3-r1`：只改 s01 的標題文字後重新 render 7 個 scene，只有 s01 重新 render，其他 6 個命中快取（8.8 秒，結果在 `render-cache-test.json`） |
| 5 | 鏡頭規則、游標插值、快取雜湊、程式化檢查有單元測試 | 通過 | `pnpm test`：79 個測試全部通過（新增 `tests/camera.test.ts`、`tests/m3-checks.test.ts`，並更新分鏡規則的測試） |
| 6 | Reviewer 的檢查清單與 Motion Designer 的 prompt、skill 以英文放在 `agents/` | 通過 | `agents/reviewer/skills/review-checklist/SKILL.md`、`agents/motion-designer/`（prompt 與 2 個 skill） |

### 兩層檢查實際發揮的作用

執行 1 中 Reviewer 共檢查 17 次，退回 6 次，全部由產出者修正後通過：

| 階段 | Scene | Reviewer 指出的問題 | 處理 |
| --- | --- | --- | --- |
| 演練 | s02 | 第一張截圖還是載入畫面 | Operator 重寫腳本；之後把演練的頁面穩定判斷改成與錄影相同 |
| 演練 | s02 | 展開的工具步驟面板被捲動，切掉的那一行顯示本機路徑 | Operator 修正 |
| 演練 | s04 | 圖表上下被切掉，看不到圖例 | Operator 改為限制圖表的項目數並調整捲動 |
| Scene | s02 | 送出後有約 0.8 秒的空白頁 | Operator 修正後重錄 |
| Scene | s04 | 滑鼠停在圖表上留下 tooltip，遮住長條 | Operator 修正後重錄 |
| Scene | s06 | 片段結束時鏡頭沒有拉回 | 這是鏡頭演算法的錯誤（最後一個操作太接近結尾時，拉回排在片段結束之後）；Operator 調整腳本後通過，演算法也已修正並加上測試 |

### 完整執行 pipeline 的次數與花費

共 1 次（上限 10 次），Claude 花費約 9.17 美元（7 個 agent 角色、17 次 Reviewer 檢查）。執行中途停止並續跑兩次：

1. 以 `--stop-after style` 檢查 Director 與 Motion Designer 的產出。
2. 錄影時發現 DPR 2 的錄影找不到同步標記，停止後查明原因（見下方），改回 1080p 錄影後以同一個 run 續跑。錄影失敗的原因如果不是腳本的問題，現在直接重試，不再交給 Operator。

### 與設計文件的差異

- **錄影維持 1080p，推近倍率改為 1.25–1.5。** Chromium 的錄影（Playwright 的 `recordVideo` 與 CDP 的 screencast）都以 CSS 像素擷取，DPR 2 只會補灰邊。M1 對推近清晰度的結論因此更正（見 M1 一節）。
- **Motion Designer 填寫參數化範本**，而不是自行撰寫 render 程式碼。
- **鏡頭推近作用在產品視窗內**，視窗與背景不動。
- 素材清單的品牌字體（Noto Sans TC）不在 render 環境中，以 Noto Sans 代替。

### 已知問題

- **推近後的文字略軟。** 1.5 倍推近時仍可閱讀，但比原尺寸模糊；需要更清晰時，必須改用其他擷取方式。
- **游標停留處可能出現 tooltip。** 後製游標的位置與實際滑鼠位置相同，停在圖表上時會觸發產品的 tooltip。Reviewer 能抓到，但不是每次都抓到（`m3-r1` 的 s04 最後仍有短暫的 tooltip）。
- **頁面切換時可能有一瞬間的空白或未繪製完成的畫面**，例如 s02 送出問題後切換到對話頁的 0.5 秒。
- **演練資料累積**（同 M2）：側欄的對話紀錄越來越多，Reviewer 依檢查清單記為已知限制。
- **每次執行的時間較長。** 執行 1 從分析到輸出約 80 分鐘，其中 Operator 的演練與修正佔大部分。

## M4 人機互動

規格：`docs/M4-spec.md`。指令：`./bin/demopilot.mjs serve`，網站在 `http://127.0.0.1:4317/`。

### 完成條件

| # | 完成條件 | 結果 | 證據 |
| --- | --- | --- | --- |
| 1 | 網站可以選擇 BadmintonGPT 的資料夾建立 run，五個審核點各有一個頁面，每個審核點至少修改一次後產出最終影片 | 通過 | `scripts/m4-e2e.ts` 以 Playwright 操作網站（在首頁輸入資料夾、在各審核頁面填表與送出意見），run `badmintongpt-20261005-000929`。五個審核點的修改：(1) 勾選 3 個功能並填寫目標觀眾；(2) 直接改開場 title card 的文字；(3) 對 s02 的演練給意見；(4) 以中文要求縮短 s03 過場的文字；(5) 在最終影片審核點要求修改結尾卡片。最終影片 `out/m4/badmintongpt-20261005-000929.mp4`（1920×1080、40.9 秒），`measure-final.json` 全部通過 |
| 2 | 每次修改只重做受影響的 scene | 通過 | `m4-e2e-report.json` 比對每次修改前後各 scene 的旁白、錄影、腳本、動畫參數、片段的檔案時間與通過檢查的片段雜湊：演練意見只改了 s02 的腳本與演練結果；rough cut 意見與最終影片意見各只重新 render 一個 scene（s03、s05），其他 scene 都是快取命中且沒有重新 TTS、錄影 |
| 3 | 文字意見經 Orchestrator 轉成修改清單，並記錄在 `changeLog` | 通過 | `state.json` 的 `changeLog`：s02 `rerecord`（演練階段改為重新演練）、s03 `onScreenText`、s05 `onScreenText`，加上審核點 2 的直接編輯 s01 `onScreenText`；每筆記錄了受影響的 scene 與退回的步驟。Orchestrator 以使用者的語言回覆說明（例如中文意見得到中文說明） |
| 4 | 網站與 pipeline 只透過 HTTP API 溝通 | 通過 | `web/` 的頁面只經由 `web/api.js` 呼叫 `/api/*`；所有讀寫 run 的邏輯在 `src/server/api.ts` |
| 5 | 修改的套用與重做範圍判斷有單元測試 | 通過 | `pnpm test`：96 個測試全部通過（新增 `tests/changes.test.ts`、`tests/api.test.ts`） |
| 6 | Orchestrator 的 prompt 與 skill 以英文放在 `agents/orchestrator/` | 通過 | `prompt.md` 與 `skills/redo-scope/SKILL.md` |

此外，`verify-m3.ts` 對這個 run 也全部通過（title、過場、logo、鏡頭、每個 scene 與 rough cut 的兩層檢查、品牌主色），整個流程中 BadmintonGPT 原資料夾的原始碼快照前後一致。

### 開發期間的測試

完整執行前，先複製 M3 的 run（`m4-dev`）並設為互動模式，在 rough cut 審核點測試：直接修改 s07 的旁白後，只有 s07 重新 TTS、render 與檢查，其他 6 個 scene 都是快取命中；以中文意見修改 s05 過場時，發現 Reviewer 以分鏡中仍寫著舊文字的驗收條件退回使用者的修改，因此讓 Reviewer 收到該 scene 的使用者修改並以它為準。

### 完整執行 pipeline 的次數與花費

共 1 次（上限 10 次），以網站完整走過五個審核點，Claude 花費約 8.08 美元。另外 `m4-dev` 的局部重做測試花費約 0.8 美元（不算完整執行）。

### 與設計文件的差異

- 修改由 API 立即套用到分鏡與狀態，需要 agent 的部分（Motion Designer、Operator、Director）在 pipeline 下次執行時處理。
- 審核點之後的修改會退回之後所有的審核點，所以在最終影片審核點給意見後，會先回到 rough cut 審核點。
- 網站沒有獨立的 contact sheet 頁面，contact sheet 顯示在審核點 3 的頁面上。

### 已知問題

- **畫面文字的修改粒度。** 分鏡的 `onScreenText` 只有一個欄位，Motion Designer 再決定放在標題或副標題。測試中要求修改結尾卡片的「subtitle line」，結果改成了標題，且標題重複了 logo 中的產品名稱。
- **網站沒有即時進度。** 頁面每 3 到 4 秒輪詢一次狀態；長時間的步驟（Operator 演練、render）只顯示目前的步驟名稱。
- **伺服器重新啟動會中斷執行中的 run。** run 的狀態已寫入 `state.json`，在 Run 頁面按「Retry / continue」即可續跑。
- **Deployer 啟動的 BadmintonGPT 實例（compose project `demopilot-badmintongpt`）在測試結束後仍在執行**，停止指令記錄在各 run 的 `deployment.json`。
