# DemoPilot 問題清單與解決方式

檢查日期：2026-10-05，對象是 `main` 的 `e4e5666`。

檢查方式：讀過 `src/server`、`src/pipeline`、`web/` 全部程式碼，以及 `src/tools/shell`、`src/agents/runAgent.ts`；對照正在執行的網站（127.0.0.1:4317）與 run `badmintongpt-20261005-000929` 的 `state.json`、`run.log`。`pnpm test`（101 個測試）與 `pnpm typecheck` 都通過，所以下面的問題目前沒有任何測試會抓到。`src/tools` 底下的錄影、合成、量測程式沒有逐行檢查。

本文件只列問題與建議做法，程式碼尚未修改。

| # | 問題 | 嚴重度 |
|---|------|--------|
| 1 | 按 Approve 後不會重做下一步（brief 的選擇已存檔，但沒有重新規劃） | 高 |
| 2 | 後面的審核頁不會顯示「正在更新」，一直顯示舊內容 | 高 |
| 3 | 沒動任何選項按 Approve，反而可能觸發整支影片重新規劃 | 中 |
| 4 | 回饋處理期間可以同時啟動第二條 pipeline，狀態會被互相覆蓋 | 高 |
| 5 | 本機 API 沒有檢查來源，任何網頁都能對它發 POST | 高 |
| 6 | 改了程式要手動重啟 server，重啟會中斷執行中的 run 且頁面看不出來 | 中 |
| 7 | 上傳圖片後不會自動重跑，之後的審核點會被自動略過 | 中 |
| 8 | 其他較小的問題 | 低 |

---

## 1. 按 Approve 後不會重做下一步

### 現象

在已經做完的 run 上，到 Review 1（brief）改了功能、對象、長度，按 Approve。頁面顯示「Approved. DemoPilot continues.」，但什麼都沒有重做。

實際紀錄：`badmintongpt-20261005-000929` 的 brief 在 12:45、12:46、12:46、13:03、13:21 被 Approve 了五次，`run.log` 每一次都是所有 step「already done, skipping」，`changeLog` 裡沒有任何 `replan`。

目前這個 run 的狀態互相矛盾：

- `state.json` 的 `preferences`：60 秒、4 個功能、對象「badminton coaches and analysts」
- `storyboard.json`：合計 44 秒，是用預設值（45 秒、沒有指定功能）規劃的

### 原因

`src/server/api.ts:281-288` 判斷要不要重新規劃的方式，是拿「這次送來的選擇」跟「`state.json` 裡上一次存的選擇」比較（`replanForBrief(before.preferences, b.preferences, …)`），然後不管有沒有重新規劃，都把新的選擇存進 `state.json`。

所以只要有一次「選擇存進去了，但重新規劃沒有發生」，之後再按幾次都比不出差異，永遠不會重新規劃。會造成這種情況的路徑有三條：

1. **舊版 server**：12:45 的三次 Approve 是在 `e4e5666`（12:59 commit）之前的程式上執行的，那一版只存選擇、不重新規劃。server 在 13:02 重啟後，選擇已經是新的，比較結果是「沒有改變」。這就是這個 run 遇到的情況。
2. **存檔與套用變更不是同一步**：選擇在 `api.ts:285-287` 先存檔，`applyChanges` 在 `api.ts:289` 才執行。`applyChanges` 只要丟出錯誤（例如同一個請求裡有一筆不合法的變更），選擇已存、重新規劃遺失。
3. **重新規劃失敗後**：`replanRequest` 還在，但比較的基準已經被覆蓋。

### 解決方式

把比較的基準改成「目前這份 storyboard 是用哪些選擇規劃的」，而不是「上一次存的選擇」。

1. `src/pipeline/state.ts` 的 `RunStateSchema` 加一個欄位：

   ```ts
   plannedPreferences: PreferencesSchema.optional(), // the choices the current storyboard was planned with
   ```

2. `src/pipeline/auto.ts` 的 `direct` step 成功寫出 `storyboard.json` 時（約 314-322 行，`delete store.state.replanRequest` 旁邊）記下來：

   ```ts
   store.state.plannedPreferences = { ...store.state.preferences };
   ```

3. `src/server/api.ts` 的 `approve()` 改成跟 `plannedPreferences` 比較，並且把存選擇與套用變更放進同一次 `StateStore` 寫入（把 `preferences` 傳進 `applyChanges`，在同一個 `store.save()` 之前設定），不要分兩次開檔存檔：

   ```ts
   const baseline = before.plannedPreferences ?? {};
   const replan = point === "review-brief" ? replanForBrief(baseline, { ...before.preferences, ...b.preferences }, await isPlanned(id)) : null;
   ```

   舊的 run 沒有 `plannedPreferences`，以 `{}` 當基準。對 `badmintongpt-20261005-000929` 來說這是正確的（它確實是用預設值規劃的），修好後再按一次 Approve 就會重新規劃。

4. `tests/changes.test.ts` 加一個測試：選擇已經存過、storyboard 還是舊的，再 Approve 一次仍然要得到 `replan`。

5. Approve 的回應加上「這次有沒有事情要做」，讓頁面不要在什麼都沒發生時顯示「DemoPilot continues」。例如 `approve()` 回傳 `{ applied, resetSteps }`，`web/common.js:108-113` 在兩者都是空的時候顯示「Approved. Nothing needs to be redone.」

### 修好之前的暫時做法

在 brief 頁再改動任何一個選項（例如取消再勾選另一個功能、把長度改成 59），再按 Approve。這次送出的選擇跟已存的不同，現行程式會重新規劃。注意重新規劃會重跑 Director、Motion Designer、Operator 與之後所有步驟。

---

## 2. 後面的審核頁不會顯示「正在更新」

### 現象

Approve 之後切到下一個審核頁（或重新規劃時切到 storyboard、rough cut、final 頁），頁面內容是上一輪的舊資料，看不出它已經過期、正在重做。唯一的線索是最上面一行橫幅文字「DemoPilot is working… (current step: direct)」。

### 原因

有四個地方加起來造成：

1. **API 不知道資料過期**。`getReview()`（`src/server/api.ts:150-219`）直接讀 run 資料夾裡現有的檔案。重新規劃後 `storyboard.json`、`out/draft.mp4`、`out/final.mp4` 都還是舊的，直到對應的 step 重新寫出。回應裡只有 `status` 和 `waiting`，沒有「這頁的資料已過期」的資訊。
2. **頁面只在 `runner 狀態|waiting` 改變時重新載入**（`web/common.js:62-66`）。pipeline 從 `deploy` 跑到 `direct` 再到 `style`，這個值一直是 `running|null`，所以頁面在整段期間都不會重新載入。例如 storyboard 已經寫好、正在做 style 時，storyboard 頁仍然顯示舊內容（或「The Director has not finished the storyboard yet」）。
3. **導覽列只標示「等你審核」的那一頁**（`web/common.js:46`）。看不出哪些頁已通過、哪些正在重做、pipeline 目前在哪兩頁之間。
4. **重新載入會清掉訊息與未存的編輯**。`load()` 用 `app.replaceChildren(...)` 重畫整頁，Approve 按鈕旁的「Approved…」訊息也在裡面，狀態一改變就消失；storyboard 頁使用者打到一半的旁白也會被清掉。

另外，過期頁面上的 Approve 按鈕仍然可以按，按了只會得到 409 錯誤訊息。

### 解決方式

1. **API 回傳每個審核點的明確狀態**。在 `getRun()` 與 `getReview()` 加一個由 `state.json` 推導的欄位，不需要新的儲存：

   | 狀態 | 條件 |
   |------|------|
   | `waiting` | `state.waiting === point` |
   | `approved` | `reviews[point].status === "approved"` 且該 step 是 `done` |
   | `updating` | 該 step 是 `pending`，但它之前已經到過（`reviews[point]` 存在，或頁面資料檔已存在），且 runner 正在執行 |
   | `not-reached` | 其餘 |
   | `stopped` | runner 不在執行、沒有在等審核、也還沒做完（見第 6 項） |

   同時回傳 `currentStep`（正在執行的 step 名稱）。

2. **頁面在 `updating` 時蓋上提示**。`statusBanner` 把狀態交給各頁的 `load()`；`updating` 時在舊內容上顯示「正在重做這一頁的內容（目前步驟：direct）」，內容變淡，並停用 Approve、Save、Send feedback 按鈕。

3. **重新載入的條件加上目前步驟**。`web/common.js:62` 的 key 改成 `` `${state}|${run.waiting}|${currentStep}` ``，或是比較該頁對應 step 的 `finishedAt`，step 完成就重新載入。

4. **導覽列顯示五個審核點的狀態**。`web/common.js:46` 改成依上面的狀態設定 class（已通過、等你審核、更新中、未到達），`web/style.css` 加對應樣式。

5. **訊息不要放在會被重畫的區域**。Approve 的結果訊息改寫到橫幅（`.banner`）或 `#app` 之外的固定元素。storyboard 頁在使用者有未存的編輯時不要自動重畫，改成顯示「有新資料，重新載入」的按鈕。

6. **Approve 成功後主動帶使用者往下**。Approve 回應後立刻執行一次 `tick()`（不要等 3 秒），並顯示下一個審核頁的連結與目前步驟。

---

## 3. 沒動任何選項按 Approve，可能觸發整支影片重新規劃

### 現象

對一個從未在 brief 頁存過選擇的已規劃 run（例如 `m4-dev`，`preferences` 是 `{}`），打開 brief 頁什麼都不改就按 Approve，會跳出「Plan the whole video again with these choices?」，確認後整支影片重新規劃。

### 原因

`web/brief.js:10` 在沒有已存選擇時，預設勾選所有 `demoValue === "high"` 的功能，長度預設 45。`web/brief.js:56-62` 送出時一律帶上這些值。`briefChoicesChanged()`（`src/pipeline/changes.ts:156-160`）把「未設定」和「等於預設值」視為不同：`featureIds` 從 `undefined` 變成陣列、`customFeatures` 從 `undefined` 變成 `[]`、`targetDurationS` 從 `undefined` 變成 45，三個都算改變。

### 解決方式

比較前先把兩邊正規化（放在 `briefChoicesChanged` 裡，前端 `brief.js:63-64` 用同一套規則）：

- `customFeatures`：`undefined` 等同 `[]`
- `targetDurationS`：`undefined` 等同 45（`auto.ts:149` 的預設值）
- `audience`、`notes`：`undefined` 等同空字串
- `featureIds`：`undefined` 表示「由 Director 決定」。頁面沒有已存選擇時預設勾選的那一組，使用者沒有動過就不要送出這個欄位（`brief.js` 記錄 checkbox 是否被改過）

這項與第 1 項的 `plannedPreferences` 一起修，比較基準與正規化規則放在同一個函式。

---

## 4. 回饋處理期間可以同時啟動第二條 pipeline

### 現象

送出文字回饋後，Orchestrator 需要一段時間（最多數分鐘）。這段期間按 Approve、Save edits 或上傳圖片都會被接受。結果是兩條 pipeline 同時跑同一個 run，或是回饋產生的變更被覆蓋而遺失。

### 原因

`assertIdle()`（`src/server/api.ts:66-68`）只檢查 runner 是不是 `running`，而 runner 要到 `start()` 才設成 `running`。`feedback()`（`api.ts:315-350`）在 `assertIdle` 與 `start` 之間 `await runAgent(...)`，這段時間 runner 狀態仍是閒置。

接下來的順序是：

1. 使用者按 Approve，`approve()` 通過 `assertIdle`，啟動 pipeline A。
2. Orchestrator 回來，`feedback()` 呼叫 `applyChanges`，直接改寫 `state.json`。
3. pipeline A 記憶體裡的 `StateStore` 不知道這次改寫，下一次 `store.save()` 把回饋的變更覆蓋掉。
4. `feedback()` 接著呼叫 `start()`，啟動 pipeline B，與 A 同時錄影、算圖、寫同一批檔案。

`approve()`、`edit()`、`uploadAsset()` 在 `assertIdle` 之後也都有 `await`，連續兩個請求同樣能各自通過檢查，只是時間窗較短。

### 解決方式

每個 run 一把鎖，在第一個 `await` 之前同步取得，涵蓋整個請求：

```ts
const busy = new Set<string>();
async function exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id) || runners.get(id)?.status === "running") throw new ApiError(409, "the pipeline is running; wait until it stops at a review point");
  busy.add(id);
  try { return await fn(); } finally { busy.delete(id); }
}
```

`approve`、`edit`、`feedback`、`uploadAsset`、`resume` 全部包在 `exclusive()` 裡，取代目前的 `assertIdle()`。`getRun()` 在 `busy` 時回傳 runner 狀態 `running`（或新的 `thinking`），讓第 2 項的頁面把按鈕停用。

`tests/api.test.ts` 加一個測試：`feedback` 還沒回來時呼叫 `approve` 要得到 409。

---

## 5. 本機 API 沒有檢查來源

### 現象

server 只綁在 127.0.0.1（`src/server/index.ts:107`），但使用者瀏覽器裡的任何網頁都能對 `http://127.0.0.1:4317` 發請求。

### 原因

- `readBody()`（`src/server/index.ts:33-43`）不看 `Content-Type`，任何內容都當 JSON 解析。瀏覽器的跨站 `fetch(..., { method: "POST", mode: "no-cors", body: "..." })` 是不需要預檢的「簡單請求」，會直接送達。
- 沒有檢查 `Origin` 或 `Host` 標頭。

後果：惡意網頁可以呼叫 `POST /api/runs`，指定 `projectDir` 為本機任何資料夾，或指定 `repoUrl` 讓 DemoPilot clone 一個外部 repo，然後由 Deployer 在本機執行它的啟動指令，同時花掉 API 額度。也可以對現有 run 發 Approve、回饋。沒有 `Host` 檢查還讓 DNS rebinding 能讀取 `/media/<run>/…`，其中包含 `auth/storage-state.json`（登入狀態）。

### 解決方式

在 `createServer()` 的 handler 最前面加兩個檢查：

```ts
const host = req.headers.host ?? "";
if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return sendJson(res, 403, { error: "forbidden host" });
if (req.method !== "GET") {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) return sendJson(res, 403, { error: "forbidden origin" });
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return sendJson(res, 415, { error: "application/json required" });
}
```

`web/api.js` 的 `approve` 已經固定送 `{}`；`resume` 目前沒有 body 也沒有 `Content-Type`，要改成送 `{}`。另外 `mediaPath()` 排除 `auth/` 與 `deploy/`，這兩個資料夾沒有任何頁面需要讀。

---

## 6. 改了程式要手動重啟 server，重啟會中斷執行中的 run

### 現象

- 修改 `src/` 後網站行為沒有變。第 1 項的 run 就是這樣：`e4e5666` 在 12:59 commit，server 到 13:02 才重啟，中間的操作跑的是舊程式。
- server 重啟（或當掉）時，執行中的 pipeline 跟著結束，因為 pipeline 是在 server 的 process 裡跑的（`api.ts:50-64`）。重啟後 `runners` 是空的，審核頁的橫幅顯示「This review point has not been reached yet」，看不出 run 已經停了。只有 Run 頁有「Retry / continue」按鈕。

### 原因

`demopilot serve` 用 `tsx` 執行，沒有監看檔案。runner 狀態只存在記憶體的 `runners` Map。

### 解決方式

1. `getRun()` 推導出 `stopped` 狀態：沒有 runner、`waiting` 是空的、最後一個 step 不是 `done`。`statusBanner`（`web/common.js:39-73`）在這個狀態顯示「The run is stopped」與 Resume 按鈕，條件跟 `web/run.js:14` 一致。
2. `getRun()` 回傳 server 啟動時間與目前的 git commit，顯示在頁尾。程式比 server 新的時候看得出來。
3. `package.json` 加開發用的 script：`"serve:dev": "tsx watch src/cli.ts serve"`。README 註明它會在存檔時重啟並中斷執行中的 run，正式使用仍用 `demopilot serve`。

---

## 7. 上傳圖片後不會自動重跑，之後的審核點會被略過

### 現象

在 rough cut 或 final 階段上傳或替換圖片後，要另外按「Save edits」或 Approve 才會重做。如果按的是 Approve，新的 rough cut 不會給使用者看就直接進入 final。

### 原因

`uploadAsset()`（`src/server/api.ts:361-391`）把 `scenes` 之後的 step 設回 `pending`，但沒有呼叫 `start()`，也沒有動 `state.waiting`。之後在目前等待的審核點按 Approve，`applyChanges` 把該點設為 `approved`，pipeline 重做 scenes 與 draft 後，遇到同一個審核點時因為已經是 `approved` 而直接通過（`auto.ts:160-164`）。

另外 `api.ts:387` 的 `n !== "review-storyboard"` 沒有作用，迴圈從 `scenes` 開始，不會走到 `review-storyboard`。

### 解決方式

讓上傳走跟其他變更相同的路徑：`uploadAsset()` 存檔後，用 `reopenReview()` 重開使用者目前所在的審核點（請求裡帶 `point`）再 `start()`，與 `edit()` 的行為一致。重設 step 改用 `changes.ts` 的 `resetFrom(state, "scenes")`，不要在 `api.ts` 另寫一份迴圈。storyboard 頁的提示文字「Save or approve to use it」（`web/storyboard.js:77`）隨之拿掉。

---

## 8. 其他較小的問題

| 位置 | 問題 | 解決方式 |
|------|------|----------|
| `src/server/api.ts:302-309` `edit()` | 沒有 `canApprove` 檢查。對還沒到達的審核點送編輯，`storyboard.json` 不存在時會回 500。 | 與 `approve()` 一樣先檢查，回 409。 |
| `src/server/api.ts:246-249` | 重新規劃時立刻把 `scenes/` 改名，但 `storyboard.json` 要等 Director 完成才更新。Director 失敗的話，storyboard 頁顯示舊分鏡，場景檔案卻已經不在。 | 改名移到 `direct` step 成功、寫出新 storyboard 的同一處。 |
| `src/pipeline/auto.ts:73-75` | Director 的 storyboard 只檢查總長 30–60 秒，沒有對照使用者選的 `targetDurationS`。選 60 秒拿到 35 秒也會通過。 | `direct` step 多一個檢查：總長與目標差距超過 15% 就退回給 Director。 |
| `web/run.js:6-29` | 每 4 秒整頁重畫，log 的捲動位置與選取的文字會被重設。 | 只更新有變的區塊，log 只在使用者停在最底端時自動捲動。 |
| `web/brief.js:65` | 用 `confirm()`，取消時 `approveButton` 回傳 `null`，按鈕旁沒有任何訊息。 | 取消時顯示「Not approved」。 |
| `src/tools/shell/index.ts:121-136` | Deployer 啟動的背景程式只記在記憶體。server 重啟後 `stop_background` 找不到它們，run 結束後部署的 app 也不會停。 | pid 與指令已寫在 `deployment.json`；Run 頁加一個「Stop the deployed app」按鈕讀它來停。 |
| `src/tools/shell/index.ts:16-53` | 指令篩選是黑名單，沒有擋 `rm`、`mv` 等。專案資料夾靠事後比對與還原保護（`auto.ts:622-629`），資料夾以外的檔案沒有保護。 | 這是 `DESIGN.md` 的既定取捨；要更嚴格的話讓 Deployer 的 shell 在容器或 `bwrap` 裡執行，專案資料夾唯讀掛載。 |

---

## 建議的修正順序

1. 第 1 項與第 3 項一起修（同一個函式），加測試。修完後 `badmintongpt-20261005-000929` 再按一次 Approve 就會依已存的選擇重新規劃。
2. 第 4 項。它會遺失使用者的變更，而且修法獨立、範圍小。
3. 第 2 項與第 6 項的第 1 點一起做，兩者都是「API 回傳每個審核點的明確狀態，頁面依狀態顯示」。
4. 第 5 項。
5. 第 7、8 項。

---

## 處理狀態

| # | 狀態 | 說明 |
|---|------|------|
| 1 | 已修正 | 新增 `plannedPreferences`，比較基準改為目前分鏡規劃時的選擇；選擇與變更在同一次寫入。Approve 回應帶 `continues`，沒有事情要做時頁面顯示「Nothing needs to be redone」。對 `badmintongpt-20261005-000929` 再按一次 Approve 就會重新規劃（已在副本上確認） |
| 2 | 已修正 | API 回傳 run 與每個審核點的狀態及 `currentStep`；過期頁面變淡並停用按鈕；導覽列顯示各審核點狀態；訊息移到 `#app` 之外；storyboard 頁有未存的編輯時改為提示重新載入；Approve 後立即更新狀態並提示下一頁 |
| 3 | 已修正 | `normalizeBrief()` 讓「未設定」等同預設值；沒動過的功能勾選不送出 |
| 4 | 已修正 | 每個 run 一把鎖（`exclusive()`）；處理意見期間狀態為 `thinking`，其他請求得到 409 |
| 5 | 已修正 | Host、Origin、Content-Type 檢查；`/media` 排除 `auth/` 等資料夾；`resume` 也送 JSON |
| 6 | 已修正 | 推導 `stopped` 狀態並在橫幅顯示 Resume；頁尾顯示 server 啟動時間與 commit；新增 `pnpm serve:dev` |
| 7 | 已修正 | 上傳後重設 `scenes` 之後的步驟、重開使用者所在的審核點並啟動 pipeline |
| 8 | 已修正（shell 黑名單除外） | `edit()`、`feedback()` 檢查是否已到達；舊 scene 檔案在新分鏡寫出時才移走；Director 的總長要在目標 ±15% 內；Run 頁只更新有變的區塊、log 停在底端才自動捲動；取消確認時顯示「Not approved」；新增「Stop the deployed app」。Shell 黑名單維持設計文件的取捨，記在 `DECISIONS.md` 待確認第 12 項 |
