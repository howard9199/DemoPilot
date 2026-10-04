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

## 待使用者確認

1. **影片片段檢索沒有放進 demo。** 這是 BadmintonGPT 最有畫面的功能，但在本機實例上回應約 60 秒且多次回傳無法播放的影片。若希望 demo 包含它，需要先確認遠端的 video retrieval 服務是否穩定。
2. **本機實例的對話紀錄會累積。** 每次錄影都會在左側欄新增一筆對話，所以三次執行的側欄內容不同。若希望畫面完全一致，可以在每次錄影前重建 `demopilot-bgpt` 的 volume（M2 的 Deployer 可以處理）。
3. **旁白聲音** 目前使用 Fish Audio 公開聲音「Adrian」，可改成其他聲音或自己的聲音模型。
4. **Remotion 在 Docker 中 render。** 若使用者的機器 glibc 夠新，可以改成直接在本機 render。
