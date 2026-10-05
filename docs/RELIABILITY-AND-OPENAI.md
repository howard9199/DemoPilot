# 減少失敗與重試，以及改用 OpenAI gpt-6-luna

檢查日期：2026-10-05，對象是 `main` 的 `0ad5375`。

資料來源：`.demopilot/*/run.log`（12 個 run），主要是 `badmintongpt-20261005-000929`（765 行 log）；`src/pipeline/produce3.ts`、`src/pipeline/auto.ts`、`src/agents/runAgent.ts`、`src/mcp/index.ts`、`agents/` 底下的 prompt 與 skill。第二部分另外用 `.env` 裡的 `OPENAI_API_KEY` 對 OpenAI API 做了兩次呼叫來確認模型可用。

本文件列分析與建議做法。實作狀況：1.8 與 1.9（第一部分），2.7 與 2.8（第二部分）。

---

# 第一部分：減少「did not pass the checks after 3 attempts」與其他失敗、重試

## 1.1 目前的狀況

`badmintongpt-20261005-000929` 這一個 run 到目前為止的 agent 呼叫次數：

| Agent | 呼叫次數 | 沒有任何重試時的次數 |
|-------|---------|---------------------|
| Reviewer | 40（30 次通過、10 次不通過） | 約 12 |
| Operator | 20 | 4 |
| Motion Designer | 11 | 1 |
| Director | 2 | 1 |

所有 run 的 log 裡，造成 step 失敗或重試的原因有六類：

| 類別 | log 裡的訊息 | 次數 | 現況 |
|------|-------------|------|------|
| A | `scene s01: did not pass the checks after 3 attempts` | 2 次 step 失敗（6 輪審查） | **未解決**，見 1.2 |
| B | `rough cut measurement failed: total_duration_s`（62.5 秒，上限 60） | 3 次 | `b73f816` 讓 Director 規劃時留餘量；失敗後的處理仍未解決，見 1.3 |
| C | 錄影步驟逾時（`waitFor "Copy reply"` 300 秒、`css:video` 等） | 7 次 | 未解決，見 1.4 |
| D | `ERR_CONNECTION_REFUSED`（部署的 app 停了） | 3 次 | `a6f99c9` 已改成不消耗場景的嘗試次數；不會自動重啟 |
| E | `Claude Code process exited with code 143`（server 重啟時 agent 被終止） | 3 次 | 被記成 step 失敗，見 1.5 |
| F | Reviewer 退回畫面問題（鏡頭沒拉回、殘留 tooltip、送出後空白頁、字卡文字不符） | 約 8 次 | 鏡頭已由 `70b472e` 修正；其餘見 1.4、1.6 |

## 1.2 類別 A：s01 連續 6 輪都不通過

### 經過

使用者在 Review 5 要求 s01 只放 `logo-lockup-stacked`，不要標題、標語，並「保留現有背景」。之後兩次執行的每一輪如下：

| 輪 | clip | Reviewer 的理由 |
|----|------|----------------|
| 1 | `523e7ae6` | stacked logo 的「Badminton」是深色字，背景也是深綠，看不見 |
| 2 | `952b27c0` | 改成了橫式 logo 加標語，違反使用者的要求 |
| 3 | `523e7ae6`（cache） | 跟第 1 輪同一支 clip，同樣理由 |
| 重試 1 | `523e7ae6`（cache） | 同上 |
| 重試 2 | `f4e835e9` | 橫式 logo 加標語 |
| 重試 3 | `523e7ae6`（cache） | 同上 |

同一支 clip `523e7ae6` 被審了 4 次，Motion Designer 在兩個都不合格的設計之間來回。

### 原因

這個要求在現有的模板與素材下沒有合格的解，而流程裡沒有任何一處能發現這件事：

1. **素材本身衝突**。`assets.json` 裡 `logo-lockup-stacked` 只有深色字的版本，適合深色背景的只有 `logo-lockup-horizontal-dark`。背景是 `#102019`。「用 stacked logo」加「保留背景」必然對比不足。
2. **Motion Designer 被禁止改背景**。`reviseMotion`（`src/pipeline/auto.ts:514`）寫明「Keep the visual style exactly as it is」。title 模板（`src/schemas/index.ts` 的 `MotionSpecSchema`）沒有「logo 底板」或「這一張卡換背景」的欄位，`title` 還是必填（目前的 spec 用 `" "` 繞過）。Reviewer 建議的「把 logo 放在對比的底板上」做不出來。
3. **修改的人看不到之前試過什麼**。`sendBack`（`produce3.ts:218`）只把最後一輪的問題交給 `reviseMotion`。第 3 輪的 Motion Designer 不知道第 1 輪的設計已經被退過，所以改回去。
4. **已經被退過的 clip 會再審一次**。`processScene`（`produce3.ts:250`）只記「通過的 clip hash」，沒有記「不通過的 clip hash」。算出同樣的 hash 仍然呼叫 Reviewer。
5. **重試不帶任何新資訊**。step 失敗後按 Retry，場景的嘗試次數歸零，用同樣的輸入再跑 3 輪。
6. **storyboard 的驗收條件沒有跟著使用者的修改更新**。s01 的 `acceptance` 仍然寫「The text 'BadmintonGPT — Match analysis in plain English' is fully readable」，而使用者已經要求不要任何文字。目前靠 `userChangesNote` 請 Reviewer 自行取捨。
7. **Motion Designer 自己的預覽沒有擋下來**。每一輪它都做了 2 到 3 次預覽（prompt 第 4 點要求檢查對比），仍然交出對比不足的設計。

### 解決方式

依效果排序：

1. **套用使用者的修改前先做可行性檢查，不可行就直接問使用者**。
   在 `applyChanges` 之後、`start()` 之前，對 `motion`、`onScreenText`、`style` 類的變更做程式檢查。這一次的情況可以完全用程式判斷：讀 logo SVG 的主要填色，跟 `style.palette.background` 算 WCAG 對比，低於 3:1 就不要開跑，在審核頁回覆「stacked logo 是深色字，在目前的深色背景上看不清楚。要改用淺色版 logo、給 logo 加淺色底板，還是把這張卡改成淺色背景？」
   這項檢查同樣放進 `motionOutputIssues()`（`auto.ts:98`），讓 Motion Designer 的輸出在算圖之前就被退回。

2. **讓模板做得出合格的解**。`MotionSpecSchema` 的 title 模板加兩個欄位，`SceneClip.tsx:132` 對應實作：
   - `title` 改成選填（只放 logo 的卡片是合理需求）
   - `logoPlate: "none" | "light" | "dark"`，在 logo 後面畫一塊圓角底板

3. **把之前每一輪的 spec 與退回理由都交給修改的人**。在 `scenes/<id>/attempts.json` 累積 `{ clipHash, spec, issues }`，`reviseMotion` 與 `repairScript` 的 task 加上「以下設計已經試過並被退回，不要再交出相同的設計」。這個檔案在重試之間保留，使用者對該場景送出新的修改時才清空。

4. **不重審已經被退過的 clip**。`processScene` 算出 hash 後先查 `attempts.json`。hash 相同就不呼叫 Reviewer，直接沿用上次的理由，並且把這一輪算作「沒有進展」。

5. **連續兩輪沒有進展就停止，改成問使用者**。「沒有進展」的定義是 clip hash 回到已退過的值，或退回理由與前面某一輪相同。此時不要丟出 `did not pass the checks after 3 attempts` 讓 step 失敗，改成場景狀態 `needs_user` 並讓 run 停在審核點，頁面列出每一輪的畫面與理由，給使用者三個選擇：改要求、接受某一輪的結果（見第 6 點）、移除這個場景。

6. **允許使用者接受一支沒通過審查的 clip**。新增一種變更 `{ type: "accept", sceneId, clipHash }`，把 `approvedClip` 設成該 hash。Reviewer 是品質把關，最後決定權應該在使用者。

7. **使用者改了內容時，同步改寫驗收條件**。`applyChange` 的 `onScreenText`、`motion`、`narration` 分支把引用舊文字的 `acceptance` 項目移除或改寫（由 Orchestrator 在產生變更時一併輸出新的 `acceptance`），不要留給 Reviewer 判斷哪一條已經失效。

## 1.3 類別 B：總長度超過 60 秒

### 原因

rough cut 量到 62.5 秒，`measure` step 直接失敗（`produce3.ts:357`）。按 Retry 會用同樣的 clip 再量一次，結果必然相同，log 裡連續失敗了 3 次。`b73f816` 讓 Director 規劃時保留餘量，降低發生機率，但旁白被使用者改長、或錄影比預估長時仍會發生。

### 解決方式

1. **在便宜的地方提早檢查**。旁白合成後（`narration` step 結束時）就能算出每個場景的最短長度（旁白長度加尾端停留）。此時總長已超過上限就立刻停下來，不要等錄影、算圖、組裝都做完。
2. **超長時由程式自動處理，不要失敗**。依序嘗試：縮短 transition 與 title 場景到模板下限；縮短 screen 場景尾端的停留；仍然超過就把超出的秒數與最長的幾個場景回報給使用者，請他縮短旁白或移除場景。
3. **同樣輸入不重試**。step 失敗時記下輸入的 hash（這裡是 draft 的 hash）。Retry 時輸入沒變就不重跑，直接顯示原來的錯誤與可以採取的動作。這條規則適用所有確定性的 step。

## 1.4 類別 C、F：錄影逾時與畫面問題

### 原因

1. **被示範的產品本身不穩定**。BadmintonGPT 是 AI 產品，回答時間與內容每次不同。`waitFor "Copy reply"` 等了 300 秒、`css:video` 沒出現，都是產品那一次沒有產生預期結果，腳本本身沒有錯。但 `produce3.ts` 把所有 `step N` 開頭的錯誤都當成腳本問題，交給 Operator 改腳本（`scriptProblem = /^step \d+/`），Operator 於是改掉一份原本正確的腳本。log 裡「action script repaired by the Operator」共 17 次。
2. **演練通過不代表錄影會通過**。演練跑一次成功就接受，沒有量這個腳本的成功率。
3. **Reviewer 抓到的畫面問題多數可以用程式先抓**。殘留的 hover tooltip、送出後的空白頁、字卡文字與使用者指定的不一致，都是固定型態。

### 解決方式

1. **區分「腳本錯」與「產品這次沒回應」**。錄影步驟失敗時，先用同一份腳本原樣重錄一次。第二次仍在同一步失敗才交給 Operator。`waitFor` 逾時而目標元素在演練時出現過的，一律先當成產品不穩定。
2. **演練時量穩定度**。Operator 的腳本被接受前，由程式連續演練 2 次。兩次都成功才接受，並記下每個 `waitFor` 實際等了多久，把 `timeoutMs` 設成觀察值的 3 倍（目前由 Operator 自己估）。
3. **降低產品的變動**。在 `agents/operator/skills/action-scripts/SKILL.md` 的 Reliability rules 加上：提示詞要指定輸出形式與長度；同一個提示詞在演練中得到過不同型態的結果（例如一次有圖表、一次沒有）就換提示詞。若產品有固定 seed 或 temperature 的設定，Deployer 部署時設定它。
4. **把固定型態的畫面問題改成程式檢查**（加在 `src/tools/measure/sceneChecks.ts`，在 Reviewer 之前執行）：
   - 空白畫面：抽樣影格，畫面超過 90% 是單一顏色且持續超過 0.4 秒就不通過
   - 字卡文字：`motion.json` 的文字必須與 `storyboard.json` 的 `onScreenText` 完全相同（使用者指定文字時，由程式直接寫入 spec，不經過 Motion Designer）
   - 殘留 tooltip：錄影器在每個 `hover` 步驟之後、最後的停留之前，把滑鼠移到不觸發 hover 的位置
5. **部署的 app 停了就自動重啟一次**。`ensureApp`（`auto.ts:312`）目前只會讓 run 停下來。`deployment.json` 已經記錄啟動指令，先用它重啟並等健康檢查通過，失敗才停。

## 1.5 類別 E：server 重啟被記成失敗

`code 143` 是 SIGTERM。`e82c974` 之後 server 會在收到訊號時結束，但執行中的 agent 被終止仍然記成 `step FAILED`，畫面上顯示成錯誤。

解決方式：`runAgent` 把「子程序被訊號終止」轉成 `StopRequested`。`makeRunContext` 的 `step()`（`produce.ts:64`）已經會把這種例外處理成 step 回到 `pending`，不算失敗。server 啟動時，對上次被中斷的 run 在頁面顯示「已中斷，可繼續」。

## 1.6 讓 Reviewer 的判斷更穩定

1. **審查結果依輸入快取**。key 是 clip hash、驗收條件、checklist 版本、使用者修改的 hash。同一支 clip 在重試、重新組裝後不再重審。這一項同時涵蓋 1.2 的第 4 點（通過與不通過都快取）。
2. **分級**。`ReviewResultSchema` 的 `issues` 改成 `{ severity: "blocker" | "minor", text }`。只有 blocker 會退回；minor 記錄下來，在審核頁顯示給使用者。checklist 裡哪幾條是 blocker 寫在 `review-checklist` skill。
3. **Reviewer 的退回必須指出違反的是哪一條**（驗收條件編號或 checklist 編號）。指不出來的不算退回。這能擋掉每次審查各自發明新標準的情況。

## 1.7 建議的修正順序

| 順序 | 項目 | 預期效果 |
|------|------|---------|
| 1 | 1.2 的第 3、4、5 點（記住試過的、不重審、沒進展就問使用者） | 消除「3 attempts」這種無效循環，範圍小 |
| 2 | 1.3 的第 3 點與 1.5（同樣輸入不重試、中斷不算失敗） | 消除必然重複的失敗 |
| 3 | 1.4 的第 1、2 點（原樣重錄、演練兩次） | Operator 呼叫次數最多，這裡省最多 |
| 4 | 1.2 的第 1、2 點（可行性檢查、模板加底板） | 解決 s01 這一類的根本原因 |
| 5 | 1.6、1.4 的第 4 點、1.3 的第 1、2 點、1.2 的第 6、7 點 | 進一步降低 Reviewer 退回率 |

## 1.8 已實作的通用修法（2026-10-05）

1.2 的第 3、4、5、6 點已經寫進程式，做法不針對 logo 或任何特定檢查項目，對所有場景類型（title、transition、image、screen）與兩種製作者（Motion Designer、Operator）都適用：

| 機制 | 位置 | 行為 |
|------|------|------|
| 記住被退回的版本 | `src/pipeline/attempts.ts`，存在 `scenes/<id>/attempts.json` | 每個被退回的版本記下 clip hash、當時的 spec 或腳本、退回理由、contact sheet。Retry 之後仍然保留；場景內容或使用者對該場景的修改一變就重新開始 |
| 把歷史交給修改的人 | `produce3.ts` 的 `sendBack`、`auto.ts` 的 `reviseMotion` 與 `operate` | 修改時附上所有已退回的版本與理由，並說明不可以再交出其中任何一版 |
| 不重審已退回的版本 | `produce3.ts` 的 `processScene` | 算出的 clip hash 已在紀錄裡就沿用原判定，不呼叫 Reviewer |
| 沒有進展就停 | 同上 | 修改後又回到已退回的版本時立刻停止，場景標成 `needs_user`，不再用完剩下的次數 |
| 製作者可以回報做不到 | Motion Designer 與 Operator 的輸出多一個選填欄位 `blocker`，兩份 `prompt.md` 有說明 | 要求彼此矛盾、或現有模板與素材做不出來時，agent 用一兩句話告訴使用者哪裡做不到、有哪些選擇。流程停下來並把這段話顯示為錯誤訊息 |
| 使用者可以直接採用某一版 | 新的變更類型 `accept`（`schemas`、`changes.ts`、`api.ts`），Run 頁新增「needs your decision」區塊 | 列出每一版的畫面與退回理由，按「Use version N anyway」就採用。採用的版本之後不會再被 rough cut 審查退回 |

測試：`tests/attempts.test.ts`（3 個）與 `tests/changes.test.ts` 的 accept 案例；`pnpm test` 118 個通過，`pnpm typecheck` 通過。場景迴圈本身（算圖加審查）沒有自動測試，也還沒有用實際的 run 跑過。

套用到 `badmintongpt-20261005-000929`：重啟 server 後按 Retry。第一輪會把目前的版本記成已退回，Motion Designer 接著拿到完整歷史。它若交出新的合格版本就通過；若回報做不到或又回到舊版本，流程會停下來，Run 頁出現各版本供選擇。

1.2 其餘各點與 1.3 到 1.6 見 1.9。

## 1.9 其餘項目的實作（2026-10-05）

| 文件項目 | 做法 | 位置 |
|---------|------|------|
| 1.2 第 1 點 可行性檢查 | 改成在 Motion Designer 的輸出上檢查：用 Chromium 畫出 logo，統計它在背景（或底板）上對比低於 2:1 的面積，超過 20% 就當成驗證錯誤退回給 agent，算圖前就擋下。agent 判斷做不到時用 `blocker` 回報，流程停下讓使用者決定。使用者的修改是自然語言，要等 Motion Designer 解讀後才知道具體設計，所以沒有在 `applyChanges` 之前檢查 | `src/tools/review/contrast.ts`、`auto.ts` 的 `motionOutputIssues` |
| 1.2 第 2 點 模板 | `title` 改為選填，新增 `logoPlate: "none" \| "light" \| "dark"`；只有 logo 的卡片 logo 放大、不畫底線 | `schemas`、`SceneClip.tsx` |
| 1.2 第 7 點 驗收條件 | 改旁白或畫面文字時，程式移除引用舊文字的條件；變更可以帶新的 `acceptance`，Orchestrator 在變更讓條件失效時提供 | `changes.ts` 的 `dropStaleAcceptance`、Orchestrator prompt |
| 1.3 第 1、2 點 | 旁白合成後算出最短可能長度，超過 60 秒就停下並列出最長的旁白；算圖前依序縮短卡片與錄影結尾 | `src/pipeline/fit.ts`、`produce3.ts` |
| 1.3 第 3 點 | step 可以提供輸入的 key；確定性的失敗（`DeterministicFailure`）記下 key，輸入沒變就不重跑。目前用在 rough cut 量測 | `produce.ts` 的 `step()` |
| 1.4 第 1 點 | 同一步第一次失敗時原樣重錄，同一步連續失敗才交給 Operator；錄影嘗試上限 4 次 | `produce3.ts` 的 `takeVerdict` |
| 1.4 第 2 點 | 最終腳本由程式演練 2 次，都通過才接受；`waitFor` 逾時設為最長等待的 3 倍（10 秒到 5 分鐘） | `auto.ts` 的 `tuneWaits` |
| 1.4 第 3 點 | Operator 的 skill 加上穩定度規則；Deployer 若能在不改檔案的情況下設定固定 seed 或 temperature 就設定 | `action-scripts/SKILL.md`、Deployer prompt |
| 1.4 第 4 點 | 空白畫面檢查（97% 單色超過 0.4 秒）；使用者的畫面文字由程式寫入 spec 並檢查一致；最後停留前把滑鼠移開 | `sceneChecks.ts`、`produce3.ts`、`recorder` 的 `parkMouse` |
| 1.4 第 5 點 | app 停止時先用服務的啟動指令重啟（compose 由停止指令推得），每次執行 pipeline 最多 2 次，失敗才停 | `auto.ts` 的 `ensureApp`、`startCommands` |
| 1.5 | agent 子程序被訊號終止時轉成 `StopRequested`，step 回到 pending；頁面顯示「已中斷，可繼續」 | `src/agents/claude.ts`、`api.ts`、`web/common.js` |
| 1.6 第 1 點 | 審查結果依輸入快取（影格與影片內容、驗收條件、檢查結果、使用者修改、Reviewer 的 prompt 與 skill） | `auto.ts` 的 `review` |
| 1.6 第 2、3 點 | 問題分 blocker/minor 並引用 A 或 C 編號；只有引用有效規則的 blocker 會退回，minor 顯示在 rough cut 頁 | `reviewVerdict`、checklist v2、`web/roughcut.js` |

實際驗證：以新程式續跑 `badmintongpt-20261005-000929`。s01 先前連續 6 輪不通過，這次 Motion Designer 一輪就改成 `logoPlate: "light"` 的純 logo 卡片並通過審查；其餘 6 個場景直接沿用已通過的 clip；rough cut 審查通過，留下一則 minor（開場卡片上有字幕），run 停在 Review 4。錄影與演練相關的修改（1.4 第 1、2、5 點）這次沒有被觸發，只有單元測試。

測試：`pnpm test` 136 個通過，`pnpm typecheck` 通過。

---

# 第二部分：改用 OpenAI gpt-6-luna

## 2.1 已確認的事實

- **模型存在，目前的 key 可以用**。用 `.env` 的 `OPENAI_API_KEY` 呼叫 `GET /v1/models`，清單裡有 `gpt-6-luna`（同一代還有 `gpt-6-sol`、`gpt-6-astra`、`gpt-6.1-sol`）。
- **圖片輸入與結構化輸出可以用**。用 Responses API 送了 s01 被退回的影格（`scenes/s01/review/s01-001972ms.png`），要求 JSON Schema 輸出、`reasoning.effort: "medium"`。3.6 秒回應，1188 個輸入 token、95 個輸出 token，結果：

  ```json
  {"pass":false,"issues":["The logo is very small in the frame.","“Badminton” is extremely low-contrast against the background and difficult to read; the wordmark as a whole is not clearly readable."]}
  ```

  它抓到了 Claude Reviewer 退回的同一個問題（對比不足）。這只是一張圖的測試，不能代表整體品質。

- **來自網路搜尋、我沒有另外驗證的資訊**：2026-09-22 發布；每百萬 token 輸入 0.10 美元、輸出 0.50 美元；context 約 105 萬 token；支援 reasoning effort `none` 到 `max`。價格請以 OpenAI 官方頁面為準。

- **Luna 在這一代裡的定位我沒有確認**。依照價格，它應該是較小、較便宜的那一級，`gpt-6-sol` 是較大的。這會影響 2.4 的建議。

## 2.2 為什麼不能只改模型名稱

`DEMOPILOT_MODEL` 環境變數（`runAgent.ts:88`）只能換成另一個 Claude 模型。所有 agent 都是透過 `@anthropic-ai/claude-agent-sdk` 的 `query()` 執行，它啟動的是 Claude Code。DemoPilot 用到的下列功能都是這個 SDK 提供的，換到 OpenAI 要各自找替代：

| 目前用到的功能 | 位置 | 換到 OpenAI 的做法 |
|---------------|------|-------------------|
| agent 迴圈（`query()`、`maxTurns`） | `runAgent.ts:85` | `@openai/agents` 的 `Agent` 與 `run()`，有 `maxTurns` |
| 結構化輸出（`outputFormat: json_schema`） | `runAgent.ts:122` | `Agent` 的 `outputType` 直接接受 zod schema。現有「zod 再驗證一次、不合格就帶錯誤訊息再問」的迴圈保留 |
| 內建工具 `Read`、`Glob`、`Grep` | 各 agent 的 `builtinTools` | 沒有對應的內建工具，要自己寫三個 function tool。`Read` 必須能把圖片回傳給模型（Reviewer、Motion Designer、Operator 都靠它看截圖） |
| 行程內 MCP server（`createSdkMcpServer`、`tool`） | `src/mcp/index.ts`，約 25 個工具 | 這是 Claude SDK 專用的 API。工具的實作（`src/tools/*`）與 zod 參數可以原樣保留，外層改用 `@openai/agents` 的 `tool()` 包一次 |
| Skill 與 plugin（`agents/<name>/skills/*/SKILL.md`） | `runAgent.ts:115-116` | 沒有對應功能。做法是提供一個 `read_skill` 工具，或把 SKILL.md 直接接在 system prompt 後面。每個 agent 只有 1 到 3 份 skill，直接接上去最簡單 |
| `PreToolUse` hook（禁止讀 `.env`、金鑰） | `runAgent.ts:94-113` | 沒有 hook。把 `secretAccessReason()` 的檢查直接寫進自製的 `Read`、`Grep` 工具裡 |
| `maxBudgetUsd` 與 `total_cost_usd` | `runAgent.ts:120`、`143` | SDK 不會算金額。用回傳的 token 用量乘以單價自己算，超過就中止 |
| `effort` | `runAgent.ts:121` | `modelSettings.reasoning.effort`，名稱對得上 |
| session 續接（`resume`） | `runAgent.ts:124` | 驗證不通過時把先前的對話歷史再傳一次即可 |
| 逐則訊息寫入 transcript、`toolsUsed()` | `runAgent.ts:138`、`157` | 改成記錄 `run()` 結果裡的項目。`toolsUsed()` 讀的格式要跟著改（`auto.ts` 用它確認 Director 有實際操作瀏覽器） |
| preflight 檢查 `ANTHROPIC_API_KEY` | `src/tools/preflight/index.ts:70` | 依設定的供應商檢查對應的 key |

`@openai/agents` 目前不在 `node_modules` 裡。專案用 zod 4.6，安裝前要確認該套件支援的 zod 版本。圖片型的工具回傳在 `@openai/agents` 裡的確切寫法我沒有實測。

## 2.3 建議的做法

在 `runAgent` 底下加一層供應商，兩邊並存，以 agent 為單位切換。

1. **`src/agents/runAgent.ts` 拆成介面與兩個實作**。`RunAgentOptions` 與 `AgentResult` 不變，`src/pipeline` 不需要修改。

   ```
   src/agents/runAgent.ts        依設定選擇實作；共用 zod 驗證與重問迴圈
   src/agents/claude.ts          現有的 query() 呼叫
   src/agents/openai.ts          @openai/agents 的實作
   src/agents/tools.ts           Read / Glob / Grep 的自製版本（含讀取機密檔案的檢查）
   ```

2. **工具定義與 SDK 分開**。`src/mcp/index.ts` 改成輸出與 SDK 無關的定義（名稱、說明、zod 參數、handler），再各用一個小轉接函式變成 Claude 的 MCP server 或 OpenAI 的 function tool。工具名稱在兩邊保持一致，prompt 與 skill 不用改。

3. **以 agent 為單位設定模型**：

   ```
   DEMOPILOT_MODEL=claude-opus-5-5              # 預設
   DEMOPILOT_MODEL_REVIEWER=openai:gpt-6-luna   # 單一 agent 覆寫
   DEMOPILOT_MODEL_ORCHESTRATOR=openai:gpt-6-luna
   ```

   每個 run 用到的模型寫進 `state.json` 與 `run.log`，之後才能比較。

4. **費用**。`src/agents/pricing.ts` 放每個模型的單價，`openai.ts` 每一輪累加，超過 `maxBudgetUsd` 就中止。

## 2.4 切換順序

不建議一次全部換掉。七個 agent 的難度差很多，Luna 看起來是小模型，而第一部分顯示目前用 Opus 都還有 25% 的審查退回率與大量 Operator 重試。小模型在長流程的 agent 上更容易出錯，會讓第一部分的問題變嚴重。這一點是推測，要用下面的方式量出來。

| 階段 | Agent | 理由 | 驗證方式 |
|------|-------|------|---------|
| 1 | Orchestrator | 沒有工具，單次呼叫，輸入是文字，輸出是變更清單 | 重放 `agents/orchestrator-*.jsonl` 的 4 筆輸入，比對產生的變更 |
| 1 | Reviewer | 呼叫次數最多（40 次），只需要讀圖片與一個抽影格工具。換成另一家的模型，審查者與製作者不同源，也是好處 | 現有 40 筆審查的輸入與判定都在 `agents/reviewer-*.jsonl` 與 `scenes/*/review*`，重放後算一致率。特別看 10 筆不通過的有沒有被放過 |
| 2 | Analyst | 只讀檔案，不操作任何東西 | 對 `badmintonGPT` 與 `test-apps/notes-app` 各跑一次，比對 `brief.json` 的功能清單 |
| 2 | Motion Designer | 要看預覽圖並修改，中等難度 | 用 1.2 的 s01 當測試，加上一個新 run |
| 3 | Operator、Director | 多輪瀏覽器操作（上限 80 到 100 輪），最依賴模型能力 | 先在 `test-apps/notes-app` 跑完整 run，比較演練嘗試次數與 Operator 呼叫次數 |
| 最後 | Deployer | 有 shell 權限、上限 120 輪，出錯的代價最高 | 最後才換，或維持不換 |

每個階段的通過標準建議訂成：重試次數不高於目前的 Claude 設定，Reviewer 對已知不通過案例的漏放為 0。階段 3 若 Luna 不夠，同一套實作可以直接改設 `openai:gpt-6-sol`。

## 2.5 工作量與風險

| 項目 | 估計 |
|------|------|
| 供應商分層、工具定義抽離 | 1 天 |
| `openai.ts`、自製 `Read`/`Glob`/`Grep`、費用計算 | 1 到 2 天 |
| 階段 1 的重放測試工具與比對 | 0.5 天 |
| 階段 2、3 的實際 run | 每個 run 30 到 60 分鐘，視重試而定 |

風險：

- **Skill 改成直接接在 prompt 後面**，行為會跟 Claude 依需要載入 skill 略有不同。prompt 與 skill 是照 Claude 的習慣寫的，換模型後可能要調整措辭。
- **圖片用量**。Reviewer 每次看 7 到 15 張圖。測試中一張 1280×720 的圖約 1100 個 token，數量不是問題；要確認的是自製 `Read` 工具把圖片回傳給模型的寫法。
- **機密檔案保護**從 hook 變成寫在工具裡。`tests/guards.test.ts` 現有的案例要對新的 `Read`、`Grep` 再跑一次。
- **兩套實作並存**期間，工具或 prompt 的修改要兩邊都驗證。

## 2.6 與第一部分的關係

建議先做第一部分的 1.2（第 3、4、5 點）、1.3（第 3 點）、1.6（第 1 點），再開始換模型。原因有兩個：這幾項讓失敗能停下來而不是空轉，換成較弱的模型時損失有上限；審查結果快取與 `attempts.json` 剛好就是 2.4 重放比對需要的資料。

## 2.7 實作（2026-10-05）

依 2.3 的結構實作，預設仍是 Claude，以 agent 為單位切換：

| 文件項目 | 做法 | 位置 |
|---------|------|------|
| 供應商分層 | `runAgent` 負責選模型、zod 驗證與重問；`claude.ts` 是原本的 `query()`，`openai.ts` 用 `@openai/agents` 0.18.0（zod 4 相容） | `src/agents/` |
| 工具定義 | 與 SDK 無關的定義（名稱、說明、zod 參數、handler），再轉成 Claude 的 MCP server 或 OpenAI 的 function tool，名稱兩邊一致 | `src/mcp/define.ts` |
| Read/Glob/Grep | OpenAI 用自製版本：只能讀工作目錄與額外目錄、拒絕機密檔案、圖片以圖片回傳；`tests/guards.test.ts` 加了對應案例 | `src/agents/localTools.ts` |
| Skill | 接在 system prompt 之後 | `openai.ts` 的 `skillsText` |
| 費用與預算 | token 數乘以 `pricing.ts` 的單價；每次工具呼叫時檢查，超過預算就中止 | `src/agents/pricing.ts` |
| 模型設定與紀錄 | `DEMOPILOT_MODEL`、`DEMOPILOT_MODEL_<AGENT>`；每次執行寫進 run.log 與 `state.json` 的 `models`；preflight 依使用的供應商檢查 key | `runAgent.ts`、`auto.ts`、`preflight` |
| 可重放 | transcript 第一行記下任務內容與模型 | `runAgent.ts` |
| `toolsUsed()` | OpenAI 的工具呼叫以 Claude 的格式（`mcp__<server>__<tool>`）寫進 transcript，原本的讀法不用改 | `openai.ts` |

實作時發現：`@openai/agents` 不接受非 strict 模式的 zod 或 Standard Schema 參數，而 zod 4 的 `toJSONSchema` 輸出帶有 Standard Schema 標記，要先去掉（`plainSchema`）。圖片型的工具回傳用 `{ type: "image", image: { data, mediaType } }`，實測可用。

## 2.8 階段 1 的驗證結果

**Reviewer**：`scripts/replay-reviewer.ts` 從 3 個 run（`badmintongpt-20261005-000929`、`m3-r1`、`m4-dev`）重建 41 個案例：30 個先前通過、1 個先前不通過（s01），另外 10 個是把 screen 場景的影格配上同一個 run 另一個場景的驗收條件，必然不該通過。兩個模型都用新的 prompt 與 checklist v2：

| 模型 | 與預期一致 | 漏放已知不通過 | 把通過的判成不通過 | 費用 | 平均輪數 |
|------|-----------|---------------|------------------|------|---------|
| gpt-6-luna（effort medium） | 33 / 41 | 0 / 11 | 8 / 30 | $0.11 | 2.1 |
| claude-opus-5-5（effort medium） | 40 / 41 | 0 / 11 | 1 / 30 | $5.54 | 13.0 |

Luna 多判的 8 個不通過，有幾個不是誤判：其中 3 個指出送出訊息後畫面短暫空白（約 0.2 到 0.7 秒），Opus 這次也在其中一個抓到同樣問題；1 個指出開場卡片的標語與 `onScreenText` 不一致，是較嚴格但說得通的判斷。其餘是鏡頭裁到邊緣、圖表文字太小等較主觀的判斷。

依 2.4 的通過標準（漏放為 0、重試不高於現在），Luna 滿足第一條，第二條不滿足：每多一次退回就多一輪 Operator 或 Motion Designer（每輪約 0.1 到 0.6 美元與數分鐘），會抵消第一部分的效果。所以預設不換，改列入 `DECISIONS.md` 的待使用者確認。可以考慮的下一步：調整 checklist 的 blocker 定義後再重放，或試 `gpt-6-sol`。

**Orchestrator**：沒有重放。過去的 transcript 沒有記錄任務內容（使用者的回饋文字），無法重建輸入；從這次修改起 transcript 會記錄，之後可以重放。

**階段 2、3**（Analyst、Motion Designer、Operator、Director、Deployer）尚未進行。
