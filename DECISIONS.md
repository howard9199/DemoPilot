# DemoPilot 實作決定紀錄

本文件記錄實作時，設計文件沒有定義、由實作者自行決定的事項，以及實際採用的資料格式與設計文件的差異。需要使用者確認的項目集中在最後的「待使用者確認」區。

## M1

### 測試對象與執行環境

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| BadmintonGPT 的啟動方式 | 在原資料夾以 `docker compose -p demopilot-bgpt` 搭配 DemoPilot repo 內的 `fixtures/badmintongpt/compose.override.yml` 啟動 `gateway` 與 `badminton-db`，使用既有的 image（`--no-build`），WebUI 開在 `127.0.0.1:18771` | 依使用者指示不複製、不修改原資料夾。另起一個 compose project 與正式服務隔離（container 名稱、volume、網路都不同），不會改到正式環境的對話紀錄。override 檔放在 DemoPilot repo，原資料夾沒有任何寫入 |
| 原資料夾的保護 | M1 以 `git status --porcelain` 的雜湊在前後比對（M1 開始前為 `e84367a6…`，結束後相同） | M1 不含 agent；自動比對留到 M2 實作 |
| Playwright 版本 | 固定為 1.62.0 | 本機是 Ubuntu 20.04，新版 Playwright 拒絕下載瀏覽器；1.62.0 對應的 Chromium（revision 1234）已安裝在本機 |
| Remotion 的執行環境 | Remotion render 在 Docker container（`docker/render.Dockerfile`，Debian bookworm）內執行，repo 以相同路徑掛載、以本機使用者身分執行 | Remotion 的 compositor 需要 glibc 2.35 以上，本機只有 2.31。合成仍然完全由 Remotion 完成，符合設計文件的選型 |
| `demopilot` 指令 | 由 `bin/demopilot.mjs` 啟動（透過 tsx 執行 TypeScript），可用 `./bin/demopilot.mjs run fixtures/badmintongpt` 或 `pnpm demopilot run …` | 不需要額外的 build 步驟 |
| 輸出影片 | `out/` 與 `.demopilot/` 不納入版控 | 影片檔大；依第 11 章，影片留在 `out/m<n>/` 供檢核 |

### Fixture 的功能挑選

先實際操作 BadmintonGPT（WebUI 為英文介面，不需要切換語系），比較了五個功能後挑選三個：

| Scene | 功能 | 挑選理由 |
| --- | --- | --- |
| s01 | 以英文詢問比賽資料庫（「哪位選手的比賽場數最多」） | 展示核心能力：從資料庫回答；回應約 10 秒，結果穩定 |
| s02 | 戰術建議（「戴資穎該如何準備對上陳雨菲」，README 的第一個範例問題） | 回應約 4 秒，畫面出現結構化的條列，變化明顯 |
| s03 | 要求畫長條圖比較兩位選手的殺球數 | 畫面變化最大（圖表），約 30 秒完成，結果穩定 |

未採用的功能：

- **影片片段檢索**（「找周天成的斜線殺球」）：畫面最吸睛，但回應需要約 60 秒，且第一次完整執行時連續三次回傳「This video could not be played」，結果不穩定。
- **精華影片生成**：依賴遠端服務，耗時數分鐘。
- **Apps 面板**：是 nanobot 的通用功能，不是 BadmintonGPT 的特色。

### 錄影與對齊

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| AI 回應的等待時間 | `waitFor` 新增 `maxShownMs`：等待超過這個長度時，後製把等待區間加速播放成剛好 `maxShownMs`，畫面右上角顯示「▶▶ N.Nx」。click log 新增 `speedSegments` 記錄加速區間 | AI 回應時間 4–60 秒不等，不加速無法讓 scene 長度以旁白為準，也無法讓三次執行的長度一致 |
| 等待元素消失 | `waitFor` 新增 `state: "visible" \| "hidden"` | 部分產品以元素消失表示完成 |
| 打字速度 | `type` 新增 `charDelayMs`（預設 35 ms） | 讓打字在畫面上看得到 |
| 游標與點擊提示 | 錄影時在頁面注入繪製的游標（headless 不會畫出游標）與點擊時的紅色脈衝圓點 | 觀眾需要看到點擊位置；脈衝圓點也用來以像素驗證 click log 的時間。M3 改為後製的向量游標時再移除頁面內的游標 |
| 時間基準 | 同步標記結束與點擊時間都用頁面內的 `performance.now()` 記錄 | 同一個時鐘，避免 Node 與瀏覽器之間的延遲 |
| 錄影開始前的穩定判斷 | 找到第一個操作目標後，等 DOM 800 ms 沒有變動，再等連續 3 張截圖完全相同，才顯示同步標記 | BadmintonGPT 首次出現輸入框後還會以淡入動畫切換一次載入畫面，只看 DOM 會讓影片開頭出現載入畫面 |
| 元素位置 | 移動游標前等元素的位置穩定，移動後再確認一次，位置改變就跟過去 | 回應串流結束時版面會位移，第一次執行時曾點到影片下方的空白處 |
| 可見名稱的比對順序 | role（button、link、textbox…，先完全相符再部分相符）→ label → placeholder → 純文字；`/regex/` 為正規表示式；`css:` 前綴是沒有可見名稱的元素的退路 | 依設計文件 §6 的原則；`css:` 只在找不到可見名稱時使用，並記錄在 `matchedBy` |
| 輸出 frame rate | 錄影轉為 30 fps 固定 frame rate（ffmpeg `fps=30:round=down` 並指定輸出 `-r 30`） | Playwright 錄出的是 25 fps。預設的四捨五入會讓點擊畫面晚 1 到 2 個 frame 出現 |
| 錄影失敗 | 每個 scene 最多重錄 3 次，仍失敗時 scene 轉為 `needs_user`，pipeline 停止 | 依設計文件 §8 |

### 續跑與驗收工具

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| Run id | 預設為 `<fixture 名稱>-<時間>`；以 `--run-id` 指定同一個 id 即續跑 | 設計文件只說「重新執行同一個 run」 |
| 續跑的粒度 | 步驟層級，加上旁白與錄影的 scene 層級；當機時停在 `running` 的步驟在下次啟動時重做，已完成的 scene 跳過 | 已完成的 scene 不重做 |
| 中斷測試 | `--stop-after <step>[:<scene>]` 讓測試可以在指定位置乾淨地中斷；另外以 `kill -9` 測試當機 | 可重複的驗收測試 |
| state.json 寫入 | 先寫暫存檔再 rename | 當機時不會留下寫到一半的 state.json |
| 點擊同步的驗收 | `demopilot verify` 在 final.mp4 中找出點擊脈衝圓點第一次出現的 frame，與 click log 比較 | 以像素驗證，不依賴 click log 本身 |

### Scene 狀態在 M1 的推進

M1 沒有使用者審核與 Reviewer，所以 fixture 的 scene 直接是 `approved`；錄影完成後轉為 `produced`（不經過 `rehearsed`，因為 M1 沒有演練），合成草稿後轉為 `composed`。

### TTS 與字幕

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 端點與模型 | `POST https://api.fish.audio/v1/tts/stream/with-timestamp`（SSE），model `s2.1-pro`，`temperature` 0.5 | 官方文件中唯一回傳 timestamps 的 HTTP 端點；較低的 temperature 讓每次的長度較一致 |
| 聲音 | Fish Audio 公開聲音「Adrian」（`bf322df2096a46f18c579d0baa36f41d`） | 英文、使用量最高的聲音之一 |
| 字詞對齊 | Fish 回傳的 segment 會去掉標點、可能合併字詞，所以以去掉標點的字元序列對應回原始旁白的每個字 | 字幕要保留原文的標點 |
| 零長度的 timestamps | Fish 對數字（例如年份）有時回傳長度為 0 的時間，後面接一段空白；把這些字平均分配到後面的空白 | 否則字幕會提早消失 |
| 字幕呈現 | 燒進影片（Remotion 繪製），同時輸出 `subtitles.vtt` 與 `subtitles.json` | 成品可以直接分享 |
| 斷句規則 | 句尾（. ! ?）一定換 cue；超過兩行時在 cue 後 2/3 範圍內最後一個逗號等標點處斷開；兩行之間優先在標點處斷行，其次讓兩行長度接近 | 依設計文件「每行最多 42 字元、最多兩行、標點處優先斷行」 |

### 品質量測

M1 的量測項目：解析度（草稿檢查長寬比）、總長 30 到 60 秒、有音軌、每個 scene 錄影長度不超過旁白的 1.2 倍、旁白不超過 scene 長度、字幕不重疊、每行不超過 42 字元、不超過兩行、字幕不超出影片。

### 資料格式與設計文件的差異

| 型別 | 差異 |
| --- | --- |
| `ActionStep` | `type` 多了 `charDelayMs?`；`waitFor` 多了 `state?` 與 `maxShownMs?`；`target` 支援 `/regex/` 與 `css:` 前綴 |
| `ClickLog` | 多了 `speedSegments: { startMs, endMs, speed }[]`（輸出時間軸上被加速的區間） |
| `Storyboard` / `Scene` | 與設計文件相同；另外驗證旁白字數不超過 `narrationWordLimit`、scene id 與 order 不重複 |
| 執行目錄 | 與設計文件相同，另外多了 `run.log`、`preflight.json`、`measure.json`、`measure-final.json`、`subtitles.json`、各 scene 的 `fish-segments.json`（Fish 原始的 timestamps） |
| `state.json` | `steps` 記錄八個步驟的狀態；`scenes` 記錄每個 scene 的狀態與旁白、錄影是否完成，續跑時以此跳過已完成的 scene |

## M2

### Agent 的執行方式

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 啟動方式 | 每個 agent 呼叫是一個獨立的 Claude Agent SDK `query()` session（`src/agents/runAgent.ts`），由 state machine 在對應步驟啟動 | 依設計文件 §4，agent 之間沒有上下層關係 |
| 模型 | `claude-opus-5-5`，effort `high`，可用 `DEMOPILOT_MODEL` 覆寫 | 預設使用最新、能力最強的模型 |
| Prompt 與 skill | `agents/<name>/prompt.md` 為 system prompt；`agents/<name>/skills/*/SKILL.md` 以 SDK 的 local plugin 載入，只開放該 agent 自己的 skill | 每個 agent 有專屬 skill |
| 隔離 | `settingSources: []`、`permissionMode: "dontAsk"`，只開放明列的工具；以環境變數關閉 Claude Code 的 auto-memory 與內建 skill | 第一次執行時發現 agent 讀到開發機上的 Claude Code 記憶（因為工作目錄在 DemoPilot repo 內），關閉後重跑該步驟 |
| 輸出 | SDK 的 structured output（JSON schema 由 zod 產生），系統再以 zod 驗證，不通過時在同一個 session 要求修正，最多 3 次 | 交接一律透過結構化產出 |
| 成本上限 | 每次呼叫設 `maxBudgetUsd`（Analyst 6、Deployer 10、Director 10、Operator 6 美元）與 `maxTurns` | 控制成本 |
| 訊息紀錄 | 每次呼叫寫入 `.demopilot/<run>/agents/<name>-<n>.jsonl` | 事後檢查 agent 做了什麼（例如 Director 是否實際探索產品） |
| Operator 的粒度 | 每個 scene 一個 Operator session；系統在 Operator 回傳後自己再演練一次，通過才接受 | 產出與檢查分開，不只相信 agent 的回報 |
| 錄影失敗的處理 | 錄影失敗或錄影比旁白長 20% 以上時，把錯誤交給 Operator 修正該 scene 的腳本後重錄，每個 scene 最多 3 次 | 依設計文件 §3 的重試規則 |
| 審核點 | M2 沒有網站，分鏡由系統自動核准（`planned` → `approved`） | 審核點在 M4 |

### 專案資料夾與 secrets 的保護

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 原始碼快照 | git repo：記錄限於專案路徑的 `git status --porcelain -uall`，並備份已修改與未追蹤的檔案；非 git 資料夾：記錄所有檔案的雜湊（略過 node_modules 等）。被 git ignore 的檔案不在比對範圍 | 資料庫、cache 不算程式；專案可能是某個 repo 的子資料夾 |
| 比對時機 | 每個 agent 步驟前後、整個 run 結束時，結果寫入 `source-checks.log` | 依設計文件 §2 |
| 還原 | git repo 可還原（乾淨的追蹤檔從 HEAD、原本已修改的檔案從備份、新增的檔案刪除）；非 git 資料夾只停止並列出差異 | 非 git 資料夾若要還原，必須完整備份，等同複製專案 |
| `.env` 與金鑰 | 以 PreToolUse hook 拒絕 Read 讀取 `.env`、`.pem` 等檔案；Grep 沒有指定 glob 時自動排除這些檔案；Analyst 改用 `env_names` 工具只看變數名稱 | 測試發現 SDK 的路徑權限規則擋不住工作目錄以外的絕對路徑，directory-wide Grep 也會讀到 `.env` |
| Shell 防護 | 擋下 git 寫入、tunnel（cloudflared、ngrok）、sudo、刪除 docker image/volume；會改變狀態的 `docker compose` 必須使用 `-p demopilot-*`，`docker stop/rm/kill` 只能作用於 `demopilot-*` 容器；輸出遮蔽專案與 DemoPilot `.env` 中的值 | BadmintonGPT 的 compose 檔含 cloudflared 與固定的 container 名稱，誤用會改到正式環境 |
| Deployer 的檔案 | 只能寫入 `.demopilot/<run>/deploy/`（compose override、log） | 不寫入專案資料夾 |

### BadmintonGPT 的部署結果

Deployer 自行決定以 compose project `demopilot-badmintongpt` 啟動 `gateway` 與 `badminton-db`，override 檔放在 run 目錄，重用既有的 image（`--no-build`），WebUI 綁在 `127.0.0.1` 的空閒 port，沒有啟動 cloudflared。部署後服務保持執行，之後的 run 不會自動關閉。

### 登入流程的驗證對象

BadmintonGPT 的正式設定（`NANOBOT_WEBUI_TRUST_PROXY=1`）不需要登入，無法驗證「處理需要登入的專案」。因此在 DemoPilot repo 內加入一個需要註冊與登入的小型筆記 app `test-apps/notes-app`（Jotter，無相依套件、資料存在記憶體），用它驗證 Deployer 透過產品的註冊流程建立 demo 帳號、保存登入狀態，以及演練與錄影重用登入狀態。

### 分鏡規則（由程式檢查）

3 或 4 個 scene、全部是 `screen` 類型、id 為 `s01` 起的連號、每個 scene 預估 8 到 16 秒、總長 30 到 60 秒、旁白字數上限 = floor(預估秒數 × 2.4)，旁白不超過上限。預設目標長度 45 秒，可用 `--duration` 調整。

### 完整執行的計算方式

以 `--stop-after` 分段執行同一個 run id 並在中間檢查產出，算作一次完整執行。

### 資料格式與設計文件的差異（M2）

- 新增 `brief.json`、`assets.json`、`deployment.json`（格式見 `docs/M2-spec.md`），以及 `source-snapshot.json`、`source-checks.log`、`agents/*.jsonl`、`scenes/<id>/rehearsal.json`。
- `state.json` 增加 `kind`（`fixture` 或 `auto`）與 `stepOrder`。
- 素材清單的品牌配色與字體在 M2 留空，M3 填入。

## M3

### 鏡頭、游標與畫面

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 錄影解析度 | 維持 1080p（DPR 1）；click log 記錄 `deviceScaleFactor` 供日後使用 | 原本計畫以 DPR 2 錄影，但 Playwright 錄影與 CDP screencast 都只以 CSS 像素擷取（DPR 2 只會補灰邊），第一次執行時因此找不到同步標記。M1 的對應結論已在 REPORT.md 更正 |
| 頁面內游標 | M3 錄影不再於頁面內畫游標與點擊脈衝（`cursor: "none"`），改在後製畫向量游標與點擊圓圈；M1 的 fixture 流程維持頁面內游標 | 避免兩個游標；M1 的點擊同步驗收依賴頁面內脈衝 |
| 游標路徑 | click log 新增 `moveStartMs` 與 `cursorStart`，後製以與錄影相同的 ease-in-out 曲線插值 | 後製游標與實際操作一致 |
| 鏡頭位置 | 推近作用在產品視窗內（視窗框與背景不動） | 字幕與視窗位置固定，鏡頭不會超出畫面 |
| 鏡頭參數 | 開場 1.2 秒原始比例；每組操作前 0.7 秒開始推近，動作 0.6 秒；推近比例 1.25–1.5（因錄影是 1080p，比規格原訂的 1.35–1.8 保守），依元素範圍加 80 px 邊界計算；操作結束後停留 1.0 秒再拉回；加速播放的等待區間一律原始比例；兩組操作間隔太近時直接平移 | 參考 programatic-demo 的節奏 |
| 視窗配置 | 產品視窗寬度為畫面的 `window.scale`（Motion Designer 決定，0.8–0.92），置中靠上，下方留給字幕 | M2 的字幕會蓋住產品的輸入框 |

### Motion Designer 與範本

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 「寫 render 程式碼」的形式 | Motion Designer 不直接寫 React 程式碼，而是填寫參數化範本（title、transition、image、screen 的 super）與整體視覺風格 | 最簡單且可驗證；範本程式碼由實作者寫好（`src/remotion/SceneClip.tsx`）。若需要更自由的動畫，之後可以讓 agent 產生元件 |
| 字體 | 只能從 render 映像檔已安裝的字體中選（Inter、Roboto、Lato、Open Sans、Noto Sans、Noto Serif、DejaVu Sans） | Debian bookworm 沒有 Montserrat、IBM Plex 的套件；render 時不依賴網路下載字體 |
| 預覽 | Motion Designer 必須呼叫 `preview` 至少一次，以 Remotion 的 still render 自我檢查 | 先看便宜的預覽 |
| 步驟位置 | 視覺風格與各 scene 的動畫參數在分鏡之後一次產生（`style` 步驟），審核不通過時只修改該 scene 的參數 | 設計文件：風格與分鏡一起審核 |
| 品牌擷取 | Analyst 用 `extract_colors` 從 logo 與樣式檔取色，從 CSS/Tailwind 設定找字體 | 依設計文件 |
| 圖片素材 | 從專案複製（不建立 hard link）到 run 目錄的 `public/media/` 後 render | 不改動、不連結專案的檔案 |

### 檢查與 Reviewer

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 畫面凍結門檻 | 長於 2 秒的靜止區間 ≤ 75%、最長 ≤ 8 秒 | 以 M2 的三段錄影校準：正常的 scene 有 59–62% 是在展示結果的靜止畫面，原本規劃的 60% 會誤判 |
| 演練的兩層檢查 | 第一層：系統重新演練，全部步驟成功且預估長度 ≤ 預估時長 × 1.15；第二層：Reviewer 看每一步的截圖 | 依設計文件步驟 5 |
| Scene 的兩層檢查 | 第一層：凍結、鏡頭邊界、點擊目標是否在鏡頭內、旁白長度；第二層：Reviewer 看 contact sheet 與點擊瞬間的 frame | 依設計文件步驟 6 |
| Rough cut 的兩層檢查 | 第一層：M1 的量測；第二層：Reviewer 看每個 scene 的代表 frame、字幕清單與時間軸。Reviewer 以 `[sXX]` 標註問題所屬的 scene，系統把問題退回該 scene 的產出者，最多 2 輪 | 依設計文件步驟 7 |
| Reviewer 的模型設定 | `claude-opus-5-5`，effort `medium` | 檢查的 token 量大但判斷單純 |
| 已知限制的處理 | 演練留在產品中的資料（例如聊天紀錄）列為已知限制，Reviewer 記錄但不判定失敗 | 產出者（Operator）無法清除；第一次執行時 Reviewer 曾因此退回 |
| 演練時的頁面穩定 | 演練也採用錄影時的穩定判斷（DOM 靜止 + 截圖不變） | 第一次執行時 Reviewer 因演練第一張截圖仍是載入畫面而退回 |

### Render 快取

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 位置 | `.demopilot/cache/scenes/<雜湊>-<品質>.mp4`，跨 run 共用 | 依設計文件 |
| 雜湊內容 | 片段的 Remotion props（含鏡頭關鍵影格、游標路徑、視覺風格、動畫參數、長度）加上引用檔案的內容雜湊；JSON 以排序後的鍵計算 | 規格不變就不重新 render |
| 檔名 | 素材以內容雜湊命名（`media/<hash>.<ext>`） | 同樣的錄影在不同 run 得到同樣的 props，可以命中快取 |
| 一次 bundle 多個 render | render 工作改為一個 bundle 處理多個輸出（影片或 still） | Remotion 的 bundle 需要數秒，逐一 bundle 太慢 |

### 資料格式與設計文件的差異（M3）

- `ClickEvent.moveStartMs`、`ClickLog.deviceScaleFactor`、`ClickLog.cursorStart`（新增）。
- 新增 `style.json`（`VisualStyle`）、`scenes/<id>/motion.json`（`MotionSpec`）、`checks.json`、`checks-rehearsal.json`、`review-rehearsal.json`、`review-scene.json`、`checks-roughcut.json`、`review-roughcut.json`。
- `state.json` 的 scene 新增 `approvedClip`（通過兩層檢查的片段雜湊）。
- 分鏡規則改為 5–8 個 scene、以 title 開場、至少一個 transition；各類型的預估時長範圍見 `src/pipeline/auto.ts`。

## M4

### 網站與 API

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 技術 | Node 內建 `http` 伺服器加上純 HTML／JavaScript 模組，不使用前端框架與建置工具 | 功能優先的第一版；之後會重新設計介面 |
| 溝通層 | 網頁只呼叫 `src/server/api.ts` 提供的 JSON API（`web/api.js` 是唯一的呼叫點）；媒體檔以 `/media/<run>/<path>` 提供並支援 Range | 依第 11 章：網站與 pipeline 的溝通集中在一層 API |
| 位址 | 只綁 `127.0.0.1:4317`，沒有登入 | 只在使用者自己的機器上執行 |
| 執行方式 | pipeline 在伺服器的程序內執行，每個 run 同時只有一個；執行中拒絕修改（HTTP 409） | 避免同時寫入 `state.json` |
| 審核點 | 五個審核點是 pipeline 的步驟（`review-brief`、`review-storyboard`、`review-rehearsal`、`review-roughcut`、`review-final`）；網站建立的 run 在審核點暫停，CLI 的 `demopilot auto` 自動通過 | 一套流程兩種用法，M3 的行為不變 |
| 審核點 2 的設定 | 功能勾選、目標觀眾、長度、備註存在 `state.json` 的 `preferences`，交給 Director | 依設計文件第 7 章 |
| 自訂功能 | 使用者可以在 Review 1 用自己的話新增要展示的功能（最多 10 個，存在 `preferences.customFeatures`）。Director 必須在執行中的產品找到它們；找不到或無法展示時不放進影片，而不是自行編造 | 使用者試用後的回饋：Analyst 列出的功能不一定涵蓋使用者想展示的 |
| repo URL | 以 `git clone --depth 1` 複製到 `.demopilot/imports/` | 依設計文件 §2；只接受 `https://` 或 `git@` 開頭的網址 |
| 上傳圖片 | 存在 run 目錄的 `uploads/`，素材清單的 `source` 為 `user`；替換既有素材時改寫該素材的路徑 | 不寫入專案資料夾 |

### 修改與重做範圍

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 修改的套用 | API 收到修改（直接編輯或 Orchestrator 的結果）後立即套用到分鏡與 `state.json`，退回受影響的步驟，再重新啟動 pipeline | 實作最簡單；`pendingChanges` 欄位保留但目前不使用 |
| 只重做受影響的 scene | 不另外追蹤依賴關係，而是靠既有的逐 scene 進度：旁白與錄影逐 scene 記錄完成狀態，片段以規格雜湊快取並記錄 `approvedClip`；退回步驟時只有輸入改變的 scene 會重新產生與重新檢查 | 規則少、可測試（`tests/changes.test.ts`） |
| 審核點之後的修改 | 修改會把之後的審核點退回待確認；例如在最終影片給意見，run 會回到 rough cut 審核點 | 修改後的內容都要重新給使用者看 |
| 已通過的審核點再修改 | 在已通過的頁面「儲存修改」、上傳圖片後儲存或送出意見時，該審核點也退回待確認，run 重做受影響的部分後回到這一頁；按 Approve 時則直接套用並繼續 | 使用者試用時發現：原本修改會套用，但 run 不會回到這一頁，預覽也不會更新 |
| Review 1 在分鏡完成後再修改 | 功能、自訂功能、觀眾、長度或備註有變動且分鏡已存在時，Approve 會自動加上 `replan`（從分鏡開始重做，保留部署），頁面會先提示並要求確認 | 使用者試用時發現：原本新設定只被存起來，`direct` 已完成而被跳過，設定不會生效 |
| 尚未到達的審核點 | 不能核准，也不能編輯或送出意見（HTTP 409） | 原本提早核准會讓 run 之後直接通過該審核點，使用者看不到內容 |
| Review 1 是否重新規劃的比較基準 | 與「目前分鏡規劃時用的選擇」（`plannedPreferences`，`direct` 步驟寫入）比較，不是與上次存檔的選擇比較；「未設定」與預設值（長度 45 秒、空清單、空字串）視為相同；沒動過的功能勾選不送出（`featureIds` 未設定表示由 Director 決定） | `docs/ISSUES.md` 第 1、3 項：選擇存了卻沒重新規劃後，之後永遠比不出差異；什麼都沒改也可能觸發重新規劃 |
| 同一個 run 的請求 | 每個 run 一把鎖，在第一個 `await` 前取得，涵蓋 Approve、編輯、意見、上傳、續跑、停止部署；Orchestrator 處理期間狀態為 `thinking` | `docs/ISSUES.md` 第 4 項：處理意見期間可以啟動第二條 pipeline |
| 本機 API 的來源檢查 | 只接受 Host 為 `127.0.0.1` 或 `localhost`；POST 必須是 `application/json`，有 Origin 時必須是本站；`/media` 不提供 `auth/`、`deploy/`、`source-backup/`、`work/`、`agents/` | `docs/ISSUES.md` 第 5 項：其他網頁可以對本機 API 發請求，DNS rebinding 可讀登入狀態 |
| 審核點的顯示狀態 | API 由 `state.json` 推導 run 狀態（running、thinking、waiting、failed、done、stopped）與每個審核點的狀態（waiting、approved、updating、outdated、not-reached）；過期的頁面變淡並停用按鈕，導覽列標示每個審核點的狀態 | `docs/ISSUES.md` 第 2、6 項 |
| 重新規劃時的舊 scene 檔案 | 在 `direct` 步驟寫出新分鏡時才移到 `scenes-replaced-*` | Director 失敗時，舊分鏡與它的檔案保持一致 |
| 分鏡長度 | Director 的分鏡總長必須在使用者選擇的長度 ±15% 內，否則退回 Director | 原本只檢查 30–60 秒 |
| 部署的 app 中途停止 | 每次演練與錄影前、以及錄影失敗後都檢查部署網址；app 不在時讓 run 停下並說明，不消耗 scene 的重試次數、不交給 Operator。續跑時若 app 不在，自動重新執行 Deployer（要求盡量用同一個網址），網址改變時同步改寫所有操作腳本的 `startUrl` | 使用者的 run 中，demo 實例的 gateway 在錄影途中被外部停止，s05 的三次錄影全部失敗，其中一次還把「app 不在」當成腳本問題交給 Operator |
| 停止部署 | Run 頁的「Stop the deployed app」依 `deployment.json` 記錄的停止指令執行，指令同樣經過 shell 防護 | Deployer 的背景程式只記在記憶體，server 重啟後無法停止 |
| 旁白修改後是否重錄 | 新旁白加 0.5 秒超過錄影長度，或長度變化超過 20% 才重錄 | 依設計文件 §7 |
| 演練階段的錄影意見 | `rerecord` 在還沒有錄影時改為重新演練該 scene | 審核點 5 只有演練截圖 |
| Reviewer 與使用者修改的衝突 | 使用者修改過的 scene，Reviewer 會收到修改內容，並以修改取代分鏡中引用舊內容的驗收條件 | 開發測試時 Reviewer 因驗收條件仍寫著舊的過場文字而退回使用者的修改 |

### Orchestrator

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 工具 | 沒有工具；分鏡、scene 狀態、未解決的檢查與 Reviewer 問題、視覺風格都放在任務內容中 | 需要的資料量小，一次給齊最簡單 |
| 輸出 | 給使用者看的說明（使用者的語言）與修改清單（9 種修改，見 `docs/M4-spec.md`） | 依設計文件 §4 |
| 模型設定 | `claude-opus-5-5`，effort `medium`，每次 2 美元上限 | 判斷單純 |
| 需要 agent 的修改 | 由 pipeline 在下次執行時處理：畫面文字與動畫意見交給 Motion Designer 只改該 scene、錄影意見交給 Operator、風格意見重跑 style 步驟、重新規劃交給 Director | 修改的套用不需要等 agent，網頁可以立即回應 |

## 可靠度與 OpenAI（docs/RELIABILITY-AND-OPENAI.md）

| 項目 | 決定 | 理由 |
| --- | --- | --- |
| 同樣輸入不重試 | 只用在 rough cut 量測：失敗時記下 draft 與 scene 時間的 hash，輸入沒變就不重跑並沿用原錯誤 | 量測是確定性的；agent 與錄影不是，仍照常重試 |
| 中斷不算失敗 | agent 子程序以訊號結束（code 130/137/143、SIGTERM 等）時，step 回到 pending，run 顯示為「已中斷」 | server 重啟不是任務本身的問題 |
| 錄影失敗的判定 | 第一次在某一步失敗時用同一份腳本重錄；同一步連續兩次失敗才交給 Operator。錄影嘗試上限由 3 次改為 4 次 | 產品某一次沒正常回應時，腳本本身沒有錯 |
| 演練兩次 | Operator 的最終腳本由程式連續演練 2 次，兩次都要成功；`waitFor` 逾時設為兩次中最長等待的 3 倍，介於 10 秒到 5 分鐘 | 文件 1.4 第 2 點；下限避免很快出現的元素被設成過短的逾時 |
| 自動重啟 app | 每次執行 pipeline 最多重啟 2 次，用服務的 `start` 指令；compose 服務沒有 `start` 時，把停止指令的 `down`/`stop` 換成 `up -d --no-build` | `deployment.json` 原本只記停止指令 |
| 殘留 tooltip | 最後一個動作不是 hover 時，錄影器在最後停留前把（看不見的）滑鼠移到不會觸發 hover 的位置 | 文件寫「每個 hover 步驟之後」，但那會讓刻意展示的 hover 效果消失，所以只在最後停留前做 |
| Reviewer 分級 | 每個問題要標出違反的驗收條件（A1…）或 checklist 項目（C1…C15）與 blocker/minor；只有引用有效規則的 blocker 會退回，其餘列為 minor 顯示在 rough cut 頁 | 文件 1.6 第 2、3 點；checklist v2 標出哪些項目可以是 blocker |
| 審查快取 | key 包含影格與影片的內容 hash、驗收條件、程式檢查結果、使用者修改、Reviewer 的 prompt 與 skill；存在 run 的 `review-cache/` | Reviewer 的 prompt 或 checklist 一改，舊結果自動失效 |
| logo 對比 | logo 在背景（漸層取兩端）或底板上，對比低於 2:1 的面積超過 20% 就退回 Motion Designer。用 Chromium 畫出 logo 後統計像素 | 以 BadmintonGPT 的 logo 校準：stacked 版在 `#102019` 上是 57%，深色背景用的 horizontal-dark 是 0% |
| title 範本 | `title` 改為選填；新增 `logoPlate`（none/light/dark）；只有 logo 的卡片 logo 放大、不畫底線 | 文件 1.2 第 2 點 |
| 使用者的畫面文字 | 由程式直接寫進 spec，放不下（超過範本長度上限）才交給 Motion Designer；程式檢查 spec 的文字必須與使用者的一致 | 文件 1.4 第 4 點 |
| 驗收條件更新 | 使用者改旁白或畫面文字時，移除引用舊文字（整句或引號內 6 字以上的片段）的條件；畫面文字另外加一條「畫面文字完全是 …」。Orchestrator 可以在變更中給新的完整條件 | 文件 1.2 第 7 點 |
| 空白畫面 | 錄影抽樣 10 fps、縮成 64×36，單一顏色佔 97% 以上的影格連續超過 0.4 秒就不通過 | 以 35 支既有錄影校準：只有 M1 修正載入畫面前的錄影超過 0.4 秒 |
| 總長度 | 旁白合成後先算最短可能長度，超過 60 秒就停下；算圖前依序縮短卡片（title 2.5 秒、transition 0.8 秒、image 3 秒，且不短於旁白加 0.5 秒）與錄影結尾（最後一個動作後至少 1.5 秒） | 文件 1.3 第 1、2 點 |
| 模型設定 | `DEMOPILOT_MODEL` 設定全部，`DEMOPILOT_MODEL_<AGENT>`（例如 `DEMOPILOT_MODEL_REVIEWER=openai:gpt-6-luna`）設定單一 agent；每次執行的模型寫進 run.log 與 `state.json` 的 `models` | 文件 2.3 第 3 點 |
| OpenAI 的工具 | 自製 `Read`/`Glob`/`Grep`，只能讀 agent 的工作目錄與額外目錄，拒絕機密檔案；圖片以圖片形式回傳給模型 | 文件 2.2；沒有 hook 可用 |
| OpenAI 的 skill | 接在 system prompt 之後 | 文件 2.2 建議的最簡單做法 |
| OpenAI 的費用 | 以 token 數乘 `src/agents/pricing.ts` 的單價計算，並在每次工具呼叫時檢查預算；不在表上的模型費用記為 0 | SDK 不回報金額 |

## 待使用者確認

1. **影片片段檢索沒有放進 demo。** 這是 BadmintonGPT 最有畫面的功能，但在本機實例上回應約 60 秒且多次回傳無法播放的影片。若希望 demo 包含它，需要先確認遠端的 video retrieval 服務是否穩定。
2. **本機實例的對話紀錄會累積。** 每次錄影都會在左側欄新增一筆對話，所以三次執行的側欄內容不同。若希望畫面完全一致，可以在每次錄影前重建 `demopilot-bgpt` 的 volume（M2 的 Deployer 可以處理）。
3. **旁白聲音** 目前使用 Fish Audio 公開聲音「Adrian」，可改成其他聲音或自己的聲音模型。
4. **Remotion 在 Docker 中 render。** 若使用者的機器 glibc 夠新，可以改成直接在本機 render。
5. **登入流程以 DemoPilot 自帶的測試 app 驗證。** BadmintonGPT 在正式設定下不需要登入；若希望以 BadmintonGPT 驗證登入（例如關閉 `NANOBOT_WEBUI_TRUST_PROXY` 的 token 登入），需要使用者提供登入方式。
6. **Deployer 啟動的服務在 run 結束後保持執行**（`deployment.json` 有停止指令）。是否要在 run 結束時自動關閉，待使用者決定。
7. **Agent 探索產品時會在 demo 實例留下對話紀錄**，錄影畫面的側欄會看到這些對話。可在錄影前重建 demo 實例的 volume 來清空。
8. **Motion Designer 填寫參數化範本，而不是寫 render 程式碼。** 若希望 agent 能做出範本以外的動畫，需要另外設計程式碼產生與檢查的流程。
9. **字體限於 render 映像檔內的七種。** 若品牌字體不在其中（例如 BadmintonGPT 的 Noto Sans TC），以最接近的字體代替。
10. **網站沒有登入，只綁 127.0.0.1。** 若要讓其他裝置連線，需要另外加上驗證。
11. **審核點之後的修改一律退回之後所有的審核點。** 若希望小修改（例如只改一個過場的文字）在最終影片審核點直接重新輸出，可以改成只退回最終影片。
12. **Deployer 的 shell 指令篩選是黑名單。** 專案資料夾靠事後比對與還原保護，資料夾以外的檔案沒有保護（`docs/ISSUES.md` 第 8 項）。若要更嚴格，可讓 Deployer 的 shell 在容器或 `bwrap` 中執行並唯讀掛載專案資料夾；這會讓部署更容易失敗，所以先維持設計文件的取捨。
13. **預設模型維持 Claude。** Reviewer 重放（41 個案例）的結果：gpt-6-luna 沒有放過任何已知不通過的案例，費用約是 Opus 的 1/50，但把 30 個原本通過的案例中的 8 個判成不通過（Opus 是 1 個）。每多一次退回就多一輪製作，所以沒有改預設。要不要用 Luna 當 Reviewer，或改試 `gpt-6-sol`，待使用者決定（見 `docs/RELIABILITY-AND-OPENAI.md` 2.8）。
14. **gpt-6-luna 的單價（每百萬 token 輸入 0.10、輸出 0.50 美元）來自網路搜尋，未在 OpenAI 官方頁面確認。** 預算與費用報告依這個單價計算。
15. **Reviewer 的 blocker/minor 分級表**（`agents/reviewer/skills/review-checklist/SKILL.md`）是實作者的判斷，例如鏡頭沒有完全拉回、游標、節奏都列為 minor。若希望某些項目更嚴格，改這份 checklist 即可。
16. **影片超長時程式會自動縮短卡片與錄影結尾**，不會先問使用者。若希望這種調整也要經過確認，需要另外在審核頁加上提示。
