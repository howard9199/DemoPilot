# DemoPilot Design Doc

Oct 5, 2026 · @呂昊謙

## 1. 背景與目標

DemoPilot 讓 agent 自己閱讀專案、完成部署，並錄製出一支可以直接對外展示的 demo video。使用者做完專案後，只需要選擇資料夾並在幾個審核點給意見。

### 要解決的問題

手動錄 demo video 需要寫腳本、反覆錄製操作、配旁白、上字幕、做片頭與過場，一支幾分鐘的影片常常要花上半天。這些工作大多可以由 agent 完成，但全自動產生的影片很容易不符合作者的期待，所以流程中必須讓使用者能及早介入。

### Goals

- **自動完成整條流程**：從閱讀專案、部署、規劃內容、錄製到合成，都由 agent 與工具執行。
- **影片包含三種 modality**：聲音（旁白）、字幕、畫面。畫面包含螢幕錄影、文字（title card、super）、過場動畫與圖片（例如 logo、架構圖）。旁白、字幕與畫面文字一律是英文。
- **使用者能在每個階段修改**：透過網站審核每一步的產出，在修改成本變高之前提出意見。
- **修改只重做受影響的部分**：以 scene 為最小單位，使用者改一個 scene 不會導致整支影片重跑。

### Non-goals（第一版）

- 不支援沒有 web UI 的專案，例如純 CLI 工具或 library。
- 不做多語言，所有影片內容都是英文。
- 不做雲端託管與多人協作，DemoPilot 只在使用者自己的機器上執行。
- 不由 agent 產生 logo，找不到 logo 時以專案名稱的文字標題代替。

## 2. 系統架構

DemoPilot 是一個在使用者機器上啟動的 web app，由四層組成：網站、pipeline state machine、agent、MCP 工具。步驟順序由程式控制，agent 只負責需要判斷力的工作。

&#91;embedded content: 系統架構 · 四層與六個 subagent\]

網站把文字意見交給 Orchestrator、把審核結果交給 state machine。State machine 依步驟啟動 subagent，並直接呼叫 TTS、字幕與合成工具。

### 各層職責

| 層 | 職責 | 實作方式 |
| --- | --- | --- |
| 網站 | 選擇專案、顯示每一步的產出、收集使用者的意見與上傳的素材 | 本機啟動，開在 localhost |
| Pipeline state machine | 依固定順序推進八個步驟、持久化狀態、呼叫確定性的工具、控制重試次數 | 程式碼，不是 agent |
| Agent | Orchestrator 處理使用者意見與重做範圍；六個 subagent 各自負責一種需要判斷力的工作 | 以 Claude Agent SDK 預先定義的 agent，各有自己的 skill 與 MCP |
| MCP 工具 | 提供螢幕錄影、瀏覽器自動化、render、TTS、合成等能力 | 預先寫好的程式，以 MCP 形式提供 |

### 設計原則

1. **固定流程用程式控制。** 八個步驟的順序不會變，寫成 state machine 比交給 agent 判斷可靠，也能在中斷後從原處續跑。
2. **只有需要判斷力或 context 隔離的工作才設 agent。** TTS、字幕、合成是確定性的工作，由 state machine 直接呼叫工具，不設 agent。
3. **Subagent 之間不直接溝通。** 交接一律透過結構化的產出（brief、分鏡、action script），不靠對話紀錄。
4. **產出與檢查分開。** 製作素材的 agent 不評估自己的成果，由獨立的 Reviewer 依事先寫好的驗收條件檢查。
5. **元件要容易合併或移除。** 每個 agent 都隱含一個「模型自己做不到」的假設，模型進步後這些假設會過時。

### 執行環境

- **專案來源**：預設是選擇本機資料夾，也可以輸入 repo URL 匯入。本機資料夾不複製，直接在原地操作；repo URL 則 clone 到 DemoPilot 自己的目錄。
- **原資料夾的保護**：agent 直接在原資料夾讀取與執行專案，但不能修改其中的程式。Agent 沒有寫入專案資料夾的檔案工具，每個步驟前後會比對原始碼，發現變動就停止並還原。DemoPilot 的所有產出都寫在專案資料夾之外。
- **狀態儲存**：專案狀態、scene 產出與影片檔都存在本機，state machine 的狀態用檔案或 SQLite 持久化。
- **API key**：Claude 可以用訂閱方案登入（用量計入訂閱方案本身的用量上限），也可以用 API key；Fish Audio 使用 API key。設定存在本機。

## 3. 流程

從選擇專案到輸出影片共八個步驟，其中三個步驟有 Reviewer 檢查，五個步驟有固定的使用者審核。使用者審核點都放在修改成本變高之前。

| # | 步驟 | 執行者 | 產出 | 檢查 | 使用者審核 |
| --- | --- | --- | --- | --- | --- |
| 1 | 選擇專案 | 系統 | 專案路徑、原始碼快照、preflight 檢查結果 | Preflight：必要軟體與 API key 是否齊全 | 選擇本機資料夾，或輸入 repo URL；依提示修正環境問題 |
| 2 | 理解專案 | Analyst | project brief、素材清單（含品牌的配色、字體、logo） |  | 確認 demo 重點、目標觀眾、影片長度 |
| 3 | 部署 | Deployer | 可操作的 URL 或環境、demo 用的登入狀態 | 程式執行 health check | 僅在缺 secrets 或部署失敗時介入 |
| 4 | 分鏡與視覺風格 | Director、Motion Designer | 分鏡（每個 scene 附驗收條件與旁白字數上限）、整支影片共用的視覺風格 |  | 修改分鏡、旁白、風格；確認、上傳或替換圖片素材 |
| 5 | 操作演練 | Operator | action script 與各 scene 截圖 | Reviewer 依驗收條件逐 scene 檢查截圖 | 看 contact sheet 確認畫面內容 |
| 6 | 產生素材 | Operator、Motion Designer、系統 | 螢幕錄影與 click log、title card 與過場、旁白音檔、字幕 | 程式化檢查通過後，Reviewer 逐 scene 檢查錄影與動畫 |  |
| 7 | 對齊與合成 | 系統 | 草稿品質的 rough cut，螢幕錄影已依 click log 加上鏡頭運動 | 程式化檢查通過後，Reviewer 檢查整支影片：字幕同步、節奏、secrets 入鏡 | 逐 scene 給意見 |
| 8 | 輸出 | 系統 | 完整品質的最終影片 |  | 最終確認 |

步驟 6 分兩段進行。系統先呼叫 TTS 與字幕工具，取得每個 scene 旁白的實際長度。之後 Operator 錄影與 Motion Designer 製作動畫才平行進行，兩者都以旁白長度決定 scene 的節奏。

### 錄影與鏡頭

螢幕錄影不直接放進成品，而是分成錄製與後製兩段，中間以 click log 銜接。

1. **錄製**：Operator 重播 action script 時，錄影工具記錄每次點擊的位置、元素範圍與時間，產生 click log。
2. **同步**：錄影開始時先顯示一個全螢幕色塊作為同步標記，後製時偵測這個色塊來決定裁切點，讓錄影與 click log 的時間軸精確對齊。
3. **後製**：合成工具依 click log 自動推導鏡頭運動（點擊時推近、互動期間停留、之後平移或拉回），把游標重畫成向量圖，並把產品視窗放在視覺風格指定的背景上。

鏡頭運動完全由 click log 推導，不需要 agent 逐格設定。Director 只需要在分鏡中標註哪些操作屬於同一個重點。

### 順序安排的理由

- **先部署再寫分鏡**：分鏡必須根據實際跑得起來的功能來寫，否則 Director 會依 README 寫出無法 demo 的內容。
- **先演練再錄影**：演練把操作固化成可重播的 action script，使用者先看截圖確認畫面，之後的錄影只是重播，不會每次錄出不同結果。
- **先產旁白再錄影**：音檔長度確定後，錄影時就能讓操作節奏配合旁白，比事後剪接對齊容易。
- **風格與分鏡一起審核**：使用者在步驟 4 就確認視覺風格，避免到 rough cut 才發現風格不對。

### Reviewer 迴圈

檢查分兩層。可以量測的項目先由程式檢查：畫面凍結的比例、內容是否超出鏡頭範圍、旁白是否超過 scene 時長、字幕時間是否重疊。程式化檢查通過後才交給 Reviewer，由它依驗收條件判斷需要理解畫面的項目。

任一層不通過，都會把具體問題退回給產出該 scene 的 agent 重做。同一個 scene 重試超過 3 次就停下來，由 Orchestrator 整理問題後交給使用者決定。

## 4. Agent 設計

系統有一個 Orchestrator 與六個 subagent，全部預先定義，各自有專屬的 skill 與 MCP。Orchestrator 不決定步驟順序，只處理需要判斷的事。

### 職責與能力

| Agent | 職責 | Skill | MCP |
| --- | --- | --- | --- |
| **Orchestrator** | 解讀使用者意見、決定要重做哪些 scene 與從哪個步驟重跑、處理重試超過上限的情況 | 意見解讀、重做範圍判斷 | 專案狀態讀寫 |
| **Analyst** | 閱讀專案，找出值得 demo 的功能與啟動方式，整理專案內的圖片素材，從樣式設定擷取品牌的配色與字體 | 讀程式碼、整理 project brief、辨識品牌素材 | Git、檔案系統 |
| **Deployer** | 以專案既有的環境啟動服務，失敗時讀 log 找出原因，但不修改專案的程式；專案需要登入時取得登入狀態並保存 | 各類框架的部署知識、讀 log 除錯 | Shell、container、瀏覽器自動化 |
| **Director** | 規劃敘事，在每個 scene 的字數上限內以英文寫旁白與畫面文字，並寫出分鏡與驗收條件；決定畫面上出現什麼文字與圖片、在哪個時間點 | demo 敘事結構、文案撰寫 | 瀏覽器（唯讀探索已部署的產品） |
| **Operator** | 演練階段把操作固化成 action script，以畫面上看得到的名稱指定元素；錄影階段重播並錄製 | 寫瀏覽器自動化腳本、控制操作節奏 | 瀏覽器自動化、螢幕錄影 |
| **Motion Designer** | 先依品牌資訊定出整支影片的視覺風格，再製作各 scene 的 title card、super、過場與說明用的圖；決定文字與圖片長什麼樣子、怎麼動 | 版面與動態設計、寫 render 程式碼 | 程式化影片 render、frame 預覽 |
| **Reviewer** | 在步驟 5、6、7 的程式化檢查通過後，依驗收條件檢查產出，不通過時給出具體修改意見 | 影片品質檢查清單、視覺品質評分標準 | 影片抽 frame、contact sheet、視覺檢查 |

### Input 與 output

| Agent | Input | Output |
| --- | --- | --- |
| Orchestrator | 使用者意見、專案目前狀態、檢查的失敗紀錄 | 重做指令：要重做的 scene、起始步驟、給對應 agent 的修改說明 |
| Analyst | 專案資料夾（唯讀） | project brief、素材清單（含品牌資訊） |
| Deployer | project brief 的啟動方式、專案資料夾 | 可操作的 URL、登入狀態、部署紀錄 |
| Director | project brief、素材清單、已部署的產品、使用者確認的 demo 重點 | 分鏡 |
| Operator | 分鏡中螢幕錄影類型的 scene、已部署的產品、登入狀態、旁白音檔長度 | action script、截圖、螢幕錄影、click log |
| Motion Designer | 分鏡中文字、過場與圖片類型的 scene、素材清單、產品截圖 | 視覺風格、各 scene 的動畫影片 |
| Reviewer | scene 的驗收條件、該 scene 的截圖、contact sheet 或影片 | 通過或不通過，不通過時附具體問題 |

### 為什麼是這六個 subagent

保留為 agent 的條件是需要判斷力、需要隔離 context，或需要看結果再修正。

- **Analyst 與 Deployer** 會讀進大量程式碼與 log，獨立成 agent 可以避免這些內容佔用其他 agent 的 context。
- **Director 與 Motion Designer** 做的是設計決策。兩者分工明確：Director 決定內容與時間點，Motion Designer 決定視覺呈現。
- **Operator** 需要邊操作邊觀察產品的反應，並在操作失敗時調整腳本。
- **Reviewer** 必須獨立於產出者，因為 agent 容易高估自己的成果，在視覺品質這類主觀項目上尤其明顯。

旁白合成、字幕與影片合成沒有設計決策，旁白的文字已由 Director 負責，所以這三項由 state machine 直接呼叫工具。

### 以 Claude Agent SDK 實作

Claude Agent SDK 的 agent 定義可以各自指定 prompt、可用的工具、預先載入的 skill 與 MCP server，所以「每個 agent 有專屬的 skill 與 MCP」可以照本章的設計實作（依據[官方文件的 subagent 說明](https://platform.claude.com/docs/en/agent-sdk/subagents)，2026 年 10 月查證）。

有一點和 SDK 的預設用法不同。SDK 的 subagent 是由主 agent 依描述自行決定何時呼叫，但 DemoPilot 的步驟順序由 state machine 控制。因此六個 agent 與 Orchestrator 都由 state machine 在對應的步驟各自啟動為獨立的 session，彼此之間沒有上下層的呼叫關係。「subagent」在本文件中指的是角色分工，不是 SDK 的呼叫階層。

## 5. 資料模型

Agent 與工具之間透過六種結構化產出交接，核心是 scene：分鏡、素材、審核、重做與快取都以 scene 為單位。所有產出都以 JSON 檔存在專案的工作目錄。

### 六種產出

| 產出 | 產生者 | 主要欄位 |
| --- | --- | --- |
| Project brief | Analyst | 專案用途、功能清單（每項附 demo 價值的判斷）、tech stack、啟動方式、所需的 env 與 secrets、是否需要登入 |
| 素材清單 | Analyst，使用者可增修 | 每張圖片的路徑、來源（專案內、使用者上傳、Motion Designer 製作）、用途（例如主要 logo）；品牌的配色與字體 |
| 視覺風格 | Motion Designer | 配色、字體、動畫語彙、title card 版型、錄影視窗的背景；以素材清單的品牌資訊為基礎 |
| 分鏡 | Director | 目標長度、scene 的有序清單；語言固定為英文 |
| Action script | Operator | 每個螢幕錄影 scene 的可重播操作步驟，以畫面上看得到的名稱指定元素，含每步的等待條件與停頓時間 |
| Click log | 螢幕錄影工具 | 每次點擊的位置、元素範圍、時間、所屬的重點分組；同步標記的時間點 |

### Scene 的欄位

| 欄位 | 說明 |
| --- | --- |
| id、順序 | scene 的識別碼與在影片中的位置 |
| 類型 | 螢幕錄影、title card、過場、圖片 |
| 旁白文字 | 這個 scene 要唸的內容，可以為空 |
| 旁白字數上限 | 由預估時長換算成英文單字數，Director 寫旁白時不能超過，避免旁白比畫面長 |
| 畫面文字 | super 或 title card 上的文字 |
| 引用的素材 | 指向素材清單的項目，或標註需要 Motion Designer 製作的圖 |
| 操作步驟 | 螢幕錄影類型才有，以自然語言描述，由 Operator 轉成 action script；可標註哪些操作屬於同一個重點，供鏡頭分組 |
| 驗收條件 | Reviewer 檢查的依據，例如「畫面出現新建立的項目」「logo 完整且沒有變形」 |
| 預估時長 | 規劃用，實際時長以旁白音檔為準 |
| 規格雜湊 | 由上述欄位與視覺風格計算，作為 render 快取的鍵 |
| 狀態 | 見下方的狀態表 |

### Scene 的狀態

每個 scene 獨立推進，狀態由 state machine 維護。

| 狀態 | 意義 | 可轉移到 |
| --- | --- | --- |
| planned | 分鏡已寫好，等待使用者審核 | approved |
| approved | 使用者已確認分鏡 | rehearsed |
| rehearsed | 演練完成且 Reviewer 通過（非螢幕錄影的 scene 直接跳過） | produced |
| produced | 素材已產生且 Reviewer 通過 | composed |
| composed | 已合成進 rough cut | done、planned、approved |
| needs\_user | 重試超過上限，等待使用者決定 | planned、approved |
| done | 使用者已確認 |  |

使用者在 rough cut 提出意見時，Orchestrator 決定該 scene 退回哪個狀態：改旁白或操作內容退回 planned，只需重新錄製或重做動畫則退回 approved。任何產出階段的 scene 都可能進入 needs\_user。

### Render 快取

每個 scene 的錄影、動畫與合成結果都依規格雜湊快取。Scene 的規格沒有變動時直接使用快取，所以修改一個 scene 的文字只會重新 render 那一個 scene，重新合成整支影片的成本也很低。

## 6. MCP 工具

共有十二個 MCP 工具，七個給 agent 使用，五個由 state machine 直接呼叫。TTS、render 與合成的選型已定案，其餘是建議方案。

| 工具 | 提供的能力 | 使用者 | 建議方案 |
| --- | --- | --- | --- |
| 檔案系統與 Git | 讀取專案資料夾、搜尋程式碼、列出圖片檔 | Analyst | 既有的檔案系統 MCP |
| Shell 與 container | 執行指令、啟動服務、讀取 log | Deployer | Docker 或獨立 process |
| 瀏覽器自動化 | 開啟頁面、點擊、輸入、截圖、執行 action script；以可見名稱定位元素；保存與重用登入狀態 | Operator、Deployer、Director（唯讀） | Playwright |
| 螢幕錄影 | 以 headless 瀏覽器錄製畫面，同時輸出 click log，並在開頭插入同步標記 | Operator | Playwright 的錄影功能 |
| 影片 render | 把 render 程式碼輸出成影片片段，可預覽單一 frame，支援草稿與完整兩種品質，依規格雜湊快取 | Motion Designer | Remotion |
| 影片抽 frame 與 contact sheet | 取出指定時間點的畫面；把所有 scene 的代表畫面排成一張圖 | Reviewer | ffmpeg |
| 專案狀態 | 讀寫 brief、分鏡、scene 狀態 | Orchestrator | 本機檔案或 SQLite |
| Preflight | 檢查 Node、ffmpeg、瀏覽器、API key 是否齊全，每個失敗項目附上該平台的修正方式 | State machine | 自行實作 |
| TTS | 旁白文字轉音檔，回傳 word-level timestamps | State machine | Fish Audio 雲端 API（FishSpeech） |
| 字幕產生 | 由旁白文字與 timestamps 產生字幕檔 | State machine | 自行實作 |
| 影片合成 | 依 click log 為螢幕錄影加上鏡頭運動、向量游標與視窗背景；依時間軸合併錄影、動畫、音檔、字幕 | State machine | Remotion，ffmpeg 只負責轉檔 |
| 品質量測 | 量測畫面凍結比例、內容是否超出鏡頭、旁白與 scene 時長的差距、字幕時間重疊 | State machine | ffmpeg 加自行實作 |

### 介面設計的原則

- **工具回傳檔案路徑，不回傳內容。** 影片與音檔很大，agent 只需要知道檔案在哪裡，需要看畫面時再用抽 frame 或截圖工具。
- **錄影以 scene 為單位。** 每次呼叫只錄一個 scene，重做時不影響其他 scene。
- **字幕不做語音辨識。** 旁白文字是已知的，直接配上 TTS 回傳的 timestamps 即可，結果比辨識準確。
- **敏感資訊在工具層遮蔽。** Shell 工具回傳 log 前先遮蔽 `.env` 中出現的值，避免 secrets 進入 agent 的 context。
- **以可見名稱定位元素。** Action script 用畫面上讀得到的文字指定元素，例如「Save」按鈕。工具依序嘗試多種比對方式（按鈕名稱、標籤、placeholder、純文字），並記錄每次是哪一種成功，產品改版導致定位退化時可以從紀錄看出來。使用者審核 action script 時也讀得懂。
- **錄影預設 headless。** 可見的視窗一旦失去焦點，輸入框與動畫的行為會改變，錄影結果就不穩定；headless 同時避免佔用使用者的螢幕。
- **先看便宜的預覽。** 審核與檢查優先使用 contact sheet 和草稿品質的 render，完整品質只在步驟 8 輸出時 render 一次。

## 7. Human-in-the-loop

使用者在網站上有五個固定的審核點，每個審核點都可以直接編輯產出或用文字給意見。流程在審核點暫停，使用者確認後才繼續。

### 審核點

| 步驟 | 網站顯示的內容 | 使用者可以做的事 |
| --- | --- | --- |
| 2 理解專案 | 功能清單、建議的 demo 重點、素材清單 | 勾選要 demo 的功能，設定目標觀眾與影片長度 |
| 4 分鏡與視覺風格 | 每個 scene 的類型、旁白、畫面文字；視覺風格的樣張；素材清單 | 直接改旁白與文字、增刪或重排 scene、上傳或替換圖片、要求換風格 |
| 5 操作演練 | 所有 scene 排成一張的 contact sheet，以及每個螢幕錄影 scene 的截圖序列 | 確認畫面，或指出哪一步不對 |
| 7 Rough cut | 草稿品質的完整影片，可逐 scene 播放 | 對個別 scene 給意見 |
| 8 輸出 | 最終影片 | 確認或退回 |

步驟 3 部署沒有固定審核點，只有缺少 secrets 或部署失敗時才會請使用者介入。

### 兩種修改方式

- **直接編輯**：旁白、畫面文字、scene 順序這類內容，使用者直接在網站上修改，不需要經過 agent。修改後 state machine 把受影響的 scene 退回對應狀態。
- **文字意見**：例如「這段太快了」「開頭先講登入功能」。意見交給 Orchestrator 解讀，轉成給特定 agent 的修改說明。

### 重做範圍

Orchestrator 依修改的內容決定最小的重做範圍。

| 修改內容 | 重做的工作 | 不受影響 |
| --- | --- | --- |
| 某個 scene 的旁白文字 | 該 scene 的 TTS 與字幕；若時長變化大，重錄該 scene | 其他 scene |
| 某個 scene 的操作步驟 | 該 scene 的演練與錄影 | 其他 scene、旁白 |
| 某個 scene 的畫面文字或圖片 | 該 scene 的動畫 | 螢幕錄影、旁白 |
| 視覺風格 | 所有 title card、super、過場 | 螢幕錄影、旁白 |
| Scene 的順序 | 只重新合成 | 所有素材 |
| Demo 的重點功能 | 從分鏡開始重做 | 部署 |

每次重做後都要重新合成，但合成是確定性的工作，成本很低。

## 8. 風險與失敗處理

最大的風險是部署失敗與 secrets 外洩：前者會讓整條流程無法開始，後者會造成實際損害。下表列出十項風險與對應的處理方式。

| 風險 | 發生情境 | 處理方式 |
| --- | --- | --- |
| 環境不齊全 | 缺少 ffmpeg、瀏覽器或 API key，流程跑到一半才失敗 | 步驟 1 執行 preflight，每個失敗項目附上修正方式，通過後才開始 |
| 部署失敗 | 依賴裝不起來、缺少外部服務、啟動方式沒寫在文件裡 | Deployer 讀 log 自行除錯；重試超過上限後向使用者說明卡在哪裡，並請使用者提供啟動方式 |
| 專案需要登入 | 主要功能在登入之後，agent 沒有帳號 | Deployer 透過產品本身的註冊流程建立 demo 帳號並保存登入狀態，之後的演練與錄影重複使用；無法自動建立時，請使用者在開啟的瀏覽器視窗中登入一次 |
| Secrets 入鏡 | 使用本機真實的 `.env`，畫面上可能出現 API key、token 或真實的使用者資料 | Shell 工具遮蔽 log 中的 secrets；Reviewer 在步驟 7 檢查每個 scene；Director 寫分鏡時避開設定頁面 |
| 改動使用者的專案 | DemoPilot 直接在原資料夾操作，Deployer 除錯時可能想改設定或程式，指令也可能意外寫入檔案 | Agent 沒有寫入專案資料夾的檔案工具；每個步驟前後比對原始碼，發現變動就停止並還原；所有產出寫在專案資料夾之外 |
| 錄影結果不穩定 | 頁面載入時間不一、動畫未完成就操作、資料每次不同 | Action script 的每一步都等待元素出現，不用固定秒數等待；seed data 固定；headless 錄影；失敗時自動重錄 |
| 畫面與操作紀錄不同步 | 錄影實際開始的時間比預期晚，鏡頭運動與點擊對不上 | 以同步標記量測裁切點，不用估計值 |
| 本機資源衝突 | Port 被使用者自己的 dev server 佔用；多個瀏覽器同時錄影耗盡記憶體 | Deployer 自動改用其他 port；平行錄影的數量依記憶體設上限 |
| 檢查迴圈不收斂 | 驗收條件寫得太嚴或無法達成 | 每個 scene 最多重試 3 次，之後轉為 needs\_user |
| 成本與時間過高 | 多個 agent 加上反覆重做，token 用量與 render 時間累積 | 確定性工作不用 agent；可量測的項目先用程式檢查；render 依 scene 快取；審核用草稿品質 |

### 中斷與續跑

每個步驟完成後 state machine 都會寫入狀態，程式被關閉或當機後，重新啟動會從最後完成的步驟繼續。已經通過 Reviewer 的 scene 不會重做。

### 內容正確性

旁白可能描述產品實際上沒有的功能。防線有兩道：Director 寫分鏡前必須實際探索已部署的產品，以及使用者在步驟 4 審核所有旁白文字。

## 9. 決定事項與 milestones

原本的六個 open questions 都已決定。實作分四個階段，先做出沒有 agent 判斷也能跑完的最小 pipeline，再逐步加入 agent。

### 決定事項

| 項目 | 決定 | 說明 |
| --- | --- | --- |
| 影片語言 | 英文 | 旁白、字幕、畫面文字與示範資料都用英文；產品有語系設定時，錄影前切換為英文介面。專案文件與使用者的意見可以是任何語言 |
| Agent 框架 | Claude Agent SDK | 原生支援 subagent、skill 與 MCP，和本文件的 agent 設計直接對應 |
| TTS | FishSpeech，使用 Fish Audio 雲端 API | 使用可回傳 word-level timestamps 的端點，字幕直接由 timestamps 產生 |
| Render 與合成 | 以 Remotion 為主，ffmpeg 只負責轉檔 | 自動鏡頭、動畫與最終合成都在 Remotion 完成，避免兩套工具各自處理時間軸 |
| 專案資料夾 | 本機資料夾不複製，在原地操作 | Agent 不能修改專案的程式，以每個步驟前後的原始碼比對來確保。以 repo URL 匯入時才 clone 一份 |
| Reviewer 的視覺品質標準 | 先用檢查清單，之後再校準 | 第一版以檢查清單上線，累積實際產出的影片後再挑選樣本校準 |
| 影片預設規格 | 1080p（1920×1080）、16:9、30 到 60 秒 | 使用者可在步驟 2 調整長度 |

### M1 需要驗證

- [ ] Fish Audio 的 timestamps 在英文旁白下的精度，是否足以直接產生字幕。
- [ ] 以 1080p 錄影時，鏡頭推近後的畫面是否仍然清晰；不足時改用較高的裝置像素比錄製。

### Milestones

| 階段 | 目標 | 完成條件 |
| --- | --- | --- |
| M1 最小 pipeline | 手寫分鏡與 action script，由 state machine 串起 preflight、錄影（含 click log 與同步標記）、TTS、字幕、合成 | 給定一份手寫分鏡，能輸出一支有旁白與字幕、畫面與點擊對齊的螢幕錄影影片 |
| M2 內容自動化 | 加入 Analyst、Deployer、Director、Operator；處理需要登入的專案 | 給定一個本機資料夾，能自動產出 M1 所需的分鏡與 action script 並完成影片 |
| M3 視覺與品質 | 加入自動鏡頭、Motion Designer、品牌擷取、程式化檢查與 Reviewer、render 快取 | 影片有鏡頭運動、title card、過場與 logo，且每個 scene 通過兩層檢查 |
| M4 人機互動 | 加入網站的審核點、contact sheet 與 Orchestrator | 使用者能在五個審核點修改，且修改只重做受影響的 scene |

M1 先驗證最不確定的技術環節：錄影的穩定性，以及旁白、畫面、字幕的對齊。網站放在最後，是因為審核點的介面取決於前面各階段實際產出的資料格式；M1 到 M3 期間可以直接編輯 JSON 檔來代替網站。

### 第一版之後

- 配樂與音效。
- 社群平台用的多種長寬比，以及高解析度的靜態圖。
- 多語言旁白與字幕。
- 支援沒有 web UI 的專案。

## 10. M1 實作規格

M1 做出不含任何 agent 的最小 pipeline：輸入一份手寫的分鏡與 action script，輸出一支有英文旁白與字幕的 1080p 螢幕錄影影片。測試對象是實作機器上的 BadmintonGPT。

### 範圍

| 包含 | 不包含（留給後續階段） |
| --- | --- |
| Preflight | 所有 agent 與 Orchestrator |
| Pipeline state machine，含中斷後續跑 | 網站 |
| 以可見名稱定位元素的瀏覽器自動化 | 部署，測試對象由實作者手動啟動 |
| 螢幕錄影、click log、同步標記 | 自動鏡頭、向量游標、視窗背景 |
| TTS 與字幕 | Title card、過場、圖片 |
| 合成與輸出 | Reviewer 與 render 快取 |
| 品質量測中的時長與字幕檢查 | 畫面凍結與內容超出鏡頭的量測 |

### 技術與專案結構

使用 TypeScript、Node 20 以上與 pnpm，搭配 Playwright、Remotion、系統安裝的 ffmpeg 與 Fish Audio API。入口是一個指令：`demopilot run <fixture 目錄>`。

```text
demopilot/
  src/
    pipeline/      state machine 與步驟定義
    tools/         各工具的實作
      preflight/
      browser/     瀏覽器自動化、可見名稱定位
      recorder/    螢幕錄影、click log、同步標記
      tts/         Fish Audio API
      subtitles/
      compose/     合成與輸出
      measure/     品質量測
    schemas/       資料格式的 schema 與型別
    remotion/      Remotion composition
  fixtures/
    badmintongpt/  手寫的 storyboard.json 與各 scene 的 action script
  tests/
```

每個工具在 M1 是一般的 TypeScript 函式。M2 起再以相同的輸入輸出包成 MCP server，所以函式的參數與回傳值都必須是可序列化的 JSON。

API key 放在 repo 根目錄的 `.env`，由 DemoPilot 啟動時讀取。`.env` 不納入版控，preflight 要檢查兩個變數都存在且不是空值。

| 變數 | 用途 |
| --- | --- |
| `ANTHROPIC_API_KEY` | DemoPilot 的 agent 呼叫 Claude，M2 起使用 |
| `FISH_SPEECH_API_KEY` | 呼叫 Fish Audio 的 TTS |

每次執行的產出寫在 DemoPilot 自己的 repo 內，不寫入被 demo 的專案資料夾，路徑是 `.demopilot/<run-id>/`：

```text
.demopilot/<run-id>/
  state.json                 pipeline 與各 scene 的狀態
  storyboard.json
  scenes/<scene-id>/
    action-script.json
    narration.mp3
    timestamps.json
    recording.webm           原始錄影
    recording.mp4            依同步標記裁切後
    clicks.json
  subtitles.vtt
  out/draft.mp4
  out/final.mp4
```

### 資料格式

以下型別是第 5 章欄位說明的正式定義，實作時以 schema 驗證所有讀入的 JSON。

```ts
type Storyboard = {
  language: "en";
  targetDurationS: number;                 // 預設 30 到 60
  resolution: { width: 1920; height: 1080 };
  scenes: Scene[];
};

type Scene = {
  id: string;                              // 例如 "s01"
  order: number;
  type: "screen" | "title" | "transition" | "image";  // M1 只實作 "screen"
  narration: string;                       // 英文，可為空字串
  narrationWordLimit: number;
  onScreenText?: string;
  assets?: string[];                       // 素材清單的 id
  steps?: string[];                        // 自然語言的操作步驟
  acceptance: string[];
  estimatedDurationS: number;
  status: SceneStatus;
};

type SceneStatus =
  | "planned" | "approved" | "rehearsed" | "produced"
  | "composed" | "needs_user" | "done";

type ActionScript = {
  sceneId: string;
  startUrl: string;
  viewport: { width: 1920; height: 1080 };
  steps: ActionStep[];
};

// target 是畫面上看得到的名稱，例如 "Send"
// group 標註屬於同一個重點的操作，M3 的自動鏡頭會用到
type ActionStep =
  | { kind: "click"; target: string; group?: string; afterMs?: number }
  | { kind: "type"; target: string; text: string; group?: string; afterMs?: number }
  | { kind: "hover"; target: string; afterMs?: number }
  | { kind: "waitFor"; target: string; timeoutMs?: number }
  | { kind: "pause"; ms: number };

type ClickLog = {
  sceneId: string;
  syncMarkerMs: number;                    // 同步標記在原始錄影中的時間
  durationMs: number;                      // 裁切後的長度
  events: ClickEvent[];
};

type ClickEvent = {
  tMs: number;                             // 相對於裁切後影片的起點
  kind: "click" | "type" | "hover";
  x: number;                               // viewport 座標
  y: number;
  rect: { x: number; y: number; w: number; h: number };
  group?: string;
  typingEndMs?: number;
  matchedBy: string;                       // 定位元素時成功的比對方式
};

type NarrationTimestamps = {
  sceneId: string;
  audioPath: string;
  durationMs: number;
  words: { text: string; startMs: number; endMs: number }[];
};
```

### 工具介面

| 函式 | 輸入 | 輸出 |
| --- | --- | --- |
| `preflight` | 無 | 每個檢查項目的名稱、是否通過、未通過時的修正方式 |
| `synthesizeNarration` | 一個 scene 的旁白文字 | `NarrationTimestamps` |
| `recordScene` | `ActionScript`、該 scene 的旁白長度 | 裁切後的影片路徑、`ClickLog` |
| `buildSubtitles` | 所有 scene 的 `NarrationTimestamps` 與各 scene 在影片中的起始時間 | 字幕檔路徑 |
| `composeVideo` | `Storyboard`、各 scene 的素材路徑、品質（draft 或 final） | 影片路徑 |
| `measure` | 影片路徑、`Storyboard`、字幕檔 | 每個量測項目的名稱、數值、門檻、是否通過 |

### 執行順序

1. 執行 preflight，未通過就停止並顯示修正方式。
2. 讀取分鏡與 action script，以 schema 驗證。
3. 為每個 scene 產生旁白，取得實際長度。
4. 為每個 scene 錄影，操作節奏配合旁白長度。
5. 依各 scene 的最終長度計算起始時間，產生字幕。
6. 合成草稿品質的影片。
7. 執行品質量測，未通過就停止並列出項目。
8. 輸出完整品質的影片。

每一步完成後寫入 `state.json`。重新執行同一個 run 時，從最後完成的步驟繼續。

### 對齊規則

- **Scene 的長度以旁白為準。** 錄影比旁白短時，在最後一個操作之後停留補足，並在旁白結束後多留 0.5 秒。錄影比旁白長超過 20% 時，量測不通過。
- **同步標記。** 錄影開始時顯示約 160 毫秒的全螢幕純色畫面，之後才執行第一個操作。裁切時偵測這個畫面，以它之後的第一個 frame 作為影片起點，click log 的時間也以此為零點。
- **等待元素，不等待秒數。** `waitFor` 與每個操作都等到目標元素出現才繼續。`afterMs` 與 `pause` 只用來控制節奏，不用來等待頁面載入。
- **字幕切分。** 依 word timestamps 切分，每行最多 42 個字元、最多兩行，在標點處優先斷行。

### 測試對象：BadmintonGPT

BadmintonGPT 已經在實作機器上。M1 不含部署，所以由實作者手動啟動，並把啟動後的網址寫入 fixture。

Fixture 由實作者撰寫：先實際操作 BadmintonGPT 探索它的功能，挑選三個最適合展示的功能，寫成三個 scene 的分鏡與 action script，總長 30 到 60 秒。挑選時優先考慮畫面變化明顯、每次執行結果穩定、能在 20 秒內展示完的功能，並把挑選的功能與理由記錄在 DECISIONS.md。BadmintonGPT 是 AI 助理，有兩點要在 fixture 中處理：

- **回應時間與內容不固定。** Action script 用 `waitFor` 等待回應完成。驗收條件不依賴具體的回應文字，只檢查回應是否出現。
- **畫面語言。** 影片內容必須是英文，所以提問一律用英文。介面有語系設定時先切換為英文。介面只有中文時照常進行，並在 DECISIONS.md 標記為待使用者確認。

### 完成條件

- [ ] `demopilot run fixtures/badmintongpt` 一個指令輸出 1920×1080、30 到 60 秒、含英文旁白與字幕的 `final.mp4`。
- [ ] Click log 記錄的點擊時間與影片中實際點擊的畫面相差不超過 2 個 frame。
- [ ] 連續執行三次都成功，各 scene 的長度在三次之間相差小於 10%。
- [ ] 在任一步驟中斷後重新執行，會從最後完成的步驟繼續，已完成的 scene 不重做。
- [ ] Schema 驗證、字幕切分、對齊規則都有單元測試。
- [ ] 第 9 章「M1 需要驗證」的兩個項目都有書面結論。

### 交付時的指示

- 先完成本章的 M1。M1 的完成條件全部通過後，依第 11 章的規則繼續實作 M2 到 M4。
- 本章未定義的細節，選擇最簡單的做法，並把決定記錄在 `DECISIONS.md`。
- Fish Audio、Remotion、Playwright 的實際介面以官方文件為準。旁白使用 Fish Audio 可回傳 timestamps 的 TTS 端點。
- 錄影與同步標記的做法可以參考 programatic-demo，它採用 MIT 授權。
- 完成後把實際採用的資料格式與本章的差異寫入 DECISIONS.md。

## 11. 連續實作 M2 到 M4

實作者在無人監督的情況下依序完成 M1 到 M4，使用者事後檢核。以下規則讓每個階段都能獨立檢核，並確保前一階段沒通過時不會繼續往下做。

### 規則

1. **依序實作，每個階段獨立存檔。** 每個 milestone 完成後 commit 並加上 tag（`m1-done` 到 `m4-done`）。
2. **先寫規格再實作。** 開始 M2、M3、M4 之前，先把該階段的規格寫成 `docs/M<n>-spec.md`，內容比照第 10 章：範圍、資料格式的變更、工具介面、完成條件。完成條件以第 9 章 milestone 表格的內容為準。
3. **前一階段通過才進入下一階段。** 完成條件全部通過才繼續。未通過時最多修正 3 次，仍然失敗就停止，並在報告中寫明卡在哪裡。不在未通過的基礎上繼續實作。
4. **不停下來等使用者。** 需要使用者決定的事，選擇最簡單的預設做法繼續，並記錄在 `DECISIONS.md` 的「待使用者確認」區。
5. **每個階段留下影片與報告。** 以 BadmintonGPT 產生的影片存到 `out/m<n>/`。報告寫入 `REPORT.md`，包含完成條件的逐項結果、與本文件的差異、已知問題。
6. **控制成本。** 每個階段完整執行 pipeline 的次數以 10 次為上限，超過就停止並回報。
7. **限制寫入範圍。** 只寫入 DemoPilot 的 repo。BadmintonGPT 直接在原資料夾執行，不複製，但不修改其中的任何程式。不 push，不對外發布任何內容。

### 撰寫語言

`docs/` 資料夾內的文件、DECISIONS.md 與 REPORT.md 用中文撰寫，其餘所有內容一律用英文。

| 用英文 | 用中文 |
| --- | --- |
| 程式碼、註解、識別字、log 與錯誤訊息 | `docs/DESIGN.md` |
| `README.md` | `docs/M<n>-spec.md` |
| Commit 訊息與 tag 說明 | `DECISIONS.md` |
| 各 agent 的 prompt 與 skill | `REPORT.md` |
| Fixture、測試與設定檔 |  |
| 網站介面的文字 |  |

### 各階段的補充

| 階段 | 補充說明 |
| --- | --- |
| M2 | 各 agent 的 prompt 與 skill 由實作者撰寫，放在 repo 中。Deployer 以 BadmintonGPT 的原資料夾驗證，包含登入狀態的處理。完成後的影片內容由 agent 自行規劃，不再使用 M1 的手寫 fixture |
| M3 | 鏡頭運動的規則參考 programatic-demo 的節奏：開場先以原始比例靜止建立畫面，點擊前推近，互動期間保持靜止，結束時回到原始比例。Reviewer 的檢查清單由實作者擬定第一版，放在 repo 中 |
| M4 | 網站沒有事先設計，做功能優先的第一版：五個審核點各一個頁面，樣式從簡。使用者試用後會重新設計介面，所以網站與 pipeline 的溝通要集中在一層 API |

### 使用者的檢核順序

1. 讀 `REPORT.md`，確認做到哪個階段、哪些完成條件未通過。
2. 依 M1 到 M4 的順序看 `out/` 中的影片，找出第一個不滿意的階段。
3. 處理 `DECISIONS.md` 中待確認的項目。
4. 從第一個不滿意的階段回頭修正，該階段之後的成果視情況重做。

## 12. 參考的既有工具

有兩個開源工具處理錄製與後製這一段，DemoPilot 從中採用了八項做法。兩者都不處理部署，也沒有獨立的審核介面，這是 DemoPilot 的主要差異。

|  | [programatic-demo](https://github.com/ashrafchowdury/programatic-demo) | [openvidstudio](https://github.com/AnayDhawan/openvidstudio) | DemoPilot |
| --- | --- | --- | --- |
| 腳本誰寫 | 使用者手寫 flow 檔 | 使用者既有的 coding agent 透過 MCP 工具驅動 | 自己的 Director 與 Operator |
| 部署 | 不處理 | App 必須已在執行 | Deployer 負責 |
| 使用者審核 | 無，改程式碼重跑 | 在對話中確認一次完整計畫 | 網站上五個審核點，以 scene 為單位重做 |
| 旁白與字幕 | 無 | 旁白與配樂 | 旁白與字幕 |
| 品質檢查 | 程式量測畫面凍結等項目 | 程式檢查內容是否超出鏡頭 | 程式化檢查加上 Reviewer |
| 強項 | 鏡頭運動與畫面質感 | 工具齊全、安裝簡單 | 全流程自動化與人機協作 |

### 採用的做法

| 做法 | 來源 | 寫入的章節 |
| --- | --- | --- |
| Click log 與自動鏡頭、向量游標、視窗背景 | programatic-demo | 3、5、6 |
| 同步標記 | programatic-demo | 3、8 |
| 以可見名稱定位元素 | programatic-demo | 5、6 |
| 保存並重用登入狀態 | programatic-demo | 4、8 |
| 依規格雜湊的 render 快取 | programatic-demo | 5 |
| 每個 scene 的旁白字數上限 | openvidstudio | 5 |
| Contact sheet 與草稿品質 render | openvidstudio | 6、7 |
| Preflight 與品牌擷取 | openvidstudio | 3、4、6 |

程式化的品質檢查在兩個工具中都有，DemoPilot 把它放在 Reviewer 之前作為第一層檢查。openvidstudio 以生成影片補足螢幕拍不到的畫面，DemoPilot 不採用，因為 demo video 的目的是呈現真實的產品。以上比較依據兩個 repo 的 README，未檢視原始碼。
