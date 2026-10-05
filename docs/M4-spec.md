# M4 實作規格：人機互動

M4 加上本機網站，讓使用者在設計文件第 7 章的五個審核點檢視產出並修改；文字意見交給 Orchestrator 解讀成具體的修改；系統只重做受影響的 scene。網站是功能優先的第一版，樣式從簡，與 pipeline 的溝通全部集中在一層 HTTP API，之後重新設計介面時只需要換掉網頁。

## 範圍

| 包含 | 不包含 |
| --- | --- |
| 本機網站（`demopilot serve`，預設 `http://127.0.0.1:4317`） | 雲端託管、多人協作、登入 |
| 選擇專案：本機資料夾或 repo URL（clone 到 DemoPilot 的目錄） | 精緻的視覺設計 |
| 五個審核點各一個頁面 | 網站內的影片剪輯工具 |
| Orchestrator agent：文字意見 → 修改清單 |  |
| 修改後只重做受影響的 scene（依第 7 章的重做範圍表） |  |
| 所有 scene 的 contact sheet |  |
| 一層 HTTP API（`src/server/api.ts`），網頁只透過它溝通 |  |

## 流程與審核點

在 M3 的步驟之間加入五個審核步驟。以網站執行時，pipeline 到審核步驟就暫停（狀態為 `waiting`），使用者確認後繼續；以 CLI 執行（`demopilot auto`）時自動通過，行為與 M3 相同。

| 審核點 | 位置 | 頁面顯示 | 使用者可以做的事 |
| --- | --- | --- | --- |
| `review-brief`（步驟 2） | analyze 之後 | 功能清單與 demo 價值、素材清單 | 勾選要 demo 的功能、設定目標觀眾與影片長度、文字意見 |
| `review-storyboard`（步驟 4） | style 之後 | 每個 scene 的類型、旁白、畫面文字、操作步驟；視覺風格樣張；素材清單 | 直接改旁白與畫面文字、刪除或重排 scene、上傳或替換圖片、文字意見（例如換風格） |
| `review-rehearsal`（步驟 5） | rehearse 之後 | 所有 scene 的 contact sheet、每個螢幕錄影 scene 的截圖序列 | 確認，或對某個 scene 給意見 |
| `review-roughcut`（步驟 7） | measure 之後 | 草稿影片（可跳到任一 scene）、各 scene 的片段 | 對個別 scene 給意見 |
| `review-final`（步驟 8） | final 之後 | 最終影片 | 確認或退回 |

部署（步驟 3）沒有固定審核點；部署失敗或需要人工登入時，頁面顯示錯誤，使用者修正環境後按「重試」。

## 修改與重做範圍

所有修改都先記錄成「修改」（`Change`），由 pipeline 在下次執行時套用，並把受影響的步驟與 scene 退回。每個 scene 的產出本來就逐 scene 記錄完成狀態，片段又依規格雜湊快取，所以退回步驟不會重做未受影響的 scene。

| 修改 | 套用方式 | 重做 | 不受影響 |
| --- | --- | --- | --- |
| `narration`（某 scene 的旁白） | 改分鏡；刪除該 scene 的旁白 | 該 scene 的 TTS 與字幕；螢幕錄影 scene 的新旁白長度與舊的相差超過 20% 時重錄 | 其他 scene |
| `steps`（某 scene 的操作） | 改分鏡；該 scene 退回 `approved` | 該 scene 的演練與錄影 | 其他 scene、旁白 |
| `onScreenText`、`asset`、`motion`（畫面文字、圖片、動畫意見） | 改分鏡或素材；Motion Designer 只修改該 scene 的參數 | 該 scene 的動畫片段 | 螢幕錄影、旁白 |
| `style`（視覺風格） | Motion Designer 重新產生風格與所有參數 | 所有片段（螢幕錄影只重新合成畫面，不重錄） | 螢幕錄影、旁白 |
| `rerecord`（某螢幕錄影 scene 的錄影問題） | Operator 依意見修正腳本 | 該 scene 的錄影 | 其他 scene、旁白 |
| `order`、`remove`（順序、刪除） | 改分鏡 | 只重新合成 | 所有素材 |
| `replan`（demo 重點） | 清除分鏡 | 從分鏡開始 | 部署 |

每次修改後，之後的審核點都要重新確認；合成與輸出一律重做（成本低）。

## Orchestrator

- 以 Claude Agent SDK 啟動，沒有內建工具，只有 `state` 工具（讀取分鏡、scene 狀態、檢查與 Reviewer 的結果）。
- 輸入：審核點、使用者意見（可針對某個 scene）、目前狀態摘要。
- 輸出（structured output）：給使用者看的說明，以及修改清單：

```ts
type Change =
  | { type: "narration"; sceneId: string; text: string }
  | { type: "onScreenText"; sceneId: string; text: string }
  | { type: "steps"; sceneId: string; steps: string[]; note?: string }
  | { type: "motion"; sceneId: string; instructions: string }
  | { type: "rerecord"; sceneId: string; instructions: string }
  | { type: "style"; instructions: string }
  | { type: "order"; sceneIds: string[] }
  | { type: "remove"; sceneId: string }
  | { type: "replan"; instructions: string };
```

- 依修改內容選最小的重做範圍（skill：`redo-scope`）；旁白修改必須符合該 scene 的字數上限。
- 重試超過上限而進入 `needs_user` 的 scene，頁面顯示最後的問題，使用者給意見後同樣交給 Orchestrator。

## API

所有路徑以 `/api` 開頭，JSON 進出。

| 方法與路徑 | 用途 |
| --- | --- |
| `GET /runs` | 列出 run |
| `POST /runs` `{ projectDir \| repoUrl, targetDurationS? }` | 建立 run（repo URL 會 clone 到 `.demopilot/imports/`），開始執行 |
| `GET /runs/:id` | 狀態：步驟、scene、目前的審核點、是否在執行、錯誤 |
| `GET /runs/:id/review/:point` | 該審核點頁面需要的資料 |
| `POST /runs/:id/review/:point/approve` `{ edits? }` | 確認（可附帶直接編輯），並繼續執行 |
| `POST /runs/:id/feedback` `{ point, sceneId?, text }` | 文字意見 → Orchestrator → 修改清單，並繼續執行 |
| `POST /runs/:id/assets` `{ name, dataBase64, replaceAssetId? }` | 上傳或替換圖片 |
| `POST /runs/:id/resume` | 重試或繼續 |
| `GET /runs/:id/log` | 執行紀錄的最後幾行 |
| `GET /media/:id/<path>` | run 目錄內的影片、圖片（支援 Range） |

## 資料格式的變更

- `state.json` 新增 `reviews`（各審核點的狀態與時間）、`waiting`（目前等待的審核點）、`pendingChanges`（尚未套用的修改）、`changeLog`（已套用的修改與受影響的 scene）、`preferences`（審核點 2 的設定：功能、觀眾、長度）。
- 素材清單的圖片 `source` 可以是 `user`（使用者上傳，存在 run 目錄的 `uploads/`）。
- `review-rehearsal` 產生 `contact-sheet.png`。

## 完成條件

以第 9 章 milestone 表格「使用者能在五個審核點修改，且修改只重做受影響的 scene」為準：

- [ ] 網站可以選擇 BadmintonGPT 的資料夾建立 run，五個審核點各有一個頁面，並在每個審核點完成至少一次修改（直接編輯或文字意見）後產出最終影片，存到 `out/m4/`。
- [ ] 每次修改後，只有受影響的 scene 被重做：以執行紀錄與檔案時間確認未受影響的 scene 沒有重新 TTS、錄影或 render（快取命中）。
- [ ] 文字意見經 Orchestrator 轉成修改清單，修改清單與受影響的 scene 記錄在 `state.json` 的 `changeLog`。
- [ ] 網站與 pipeline 只透過 `src/server/api.ts` 的 HTTP API 溝通。
- [ ] 修改的套用與重做範圍判斷有單元測試。
- [ ] Orchestrator 的 prompt 與 skill 以英文放在 `agents/orchestrator/`。
