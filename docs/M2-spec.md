# M2 實作規格：內容自動化

M2 在 M1 的 pipeline 前面加上四個 agent：Analyst、Deployer、Director、Operator。給定一個本機資料夾，DemoPilot 自己閱讀專案、部署、規劃分鏡、把操作固化成 action script，再交給 M1 的錄影、TTS、字幕與合成完成影片。M1 的手寫 fixture 不再使用。

## 範圍

| 包含 | 不包含（留給後續階段） |
| --- | --- |
| 專案資料夾的原始碼保護（快照、比對、還原） | Motion Designer、title card、過場、圖片 |
| Analyst：project brief 與素材清單 | 品牌配色與字體擷取（M3） |
| Deployer：在原資料夾啟動服務、health check、登入狀態 | 自動鏡頭、向量游標、視窗背景（M3） |
| Director：探索已部署的產品後寫分鏡 | Reviewer 與程式化的畫面檢查（M3） |
| Operator：演練並產出 action script、錄影失敗時修正腳本 | 網站與使用者審核點、Orchestrator（M4） |
| 以 MCP 提供給 agent 的工具：專案唯讀、shell、瀏覽器、演練 | 以 repo URL 匯入專案 |
| 新指令 `demopilot auto <專案資料夾>` |  |

M2 沒有使用者審核，所有審核點自動通過（scene 由 `planned` 直接轉為 `approved`）。需要使用者決定的事一律採預設做法，記錄在 `DECISIONS.md`。

## 流程

`demopilot auto <專案資料夾>` 的步驟。每一步完成後寫入 `state.json`，可以續跑；每個 agent 步驟前後比對原始碼快照。

| # | 步驟 | 執行者 | 產出 |
| --- | --- | --- | --- |
| 1 | preflight | 系統 | `preflight.json` |
| 2 | snapshot | 系統 | `source-snapshot.json`（原始碼快照） |
| 3 | analyze | Analyst | `brief.json`、`assets.json` |
| 4 | deploy | Deployer，系統做 health check | `deployment.json`、登入狀態 `auth/storage-state.json`（需要登入時） |
| 5 | direct | Director | `storyboard.json` |
| 6 | rehearse | Operator | `scenes/<id>/action-script.json`、`scenes/<id>/rehearsal/*.png` |
| 7–12 | narration、record、subtitles、draft、measure、final | 系統（沿用 M1） | 與 M1 相同 |

錄影失敗或錄影長度超過旁白 1.2 倍時，系統把錯誤與截圖交給 Operator 修正該 scene 的 action script，再重錄；每個 scene 最多 3 次，之後轉為 `needs_user` 並停止。

## Agent 的實作方式

- 以 Claude Agent SDK（`@anthropic-ai/claude-agent-sdk`）的 `query()` 啟動，每個 agent 是一個獨立的 session，由 state machine 在對應步驟啟動。
- 模型預設 `claude-opus-5-5`，可用環境變數 `DEMOPILOT_MODEL` 覆寫。
- 每個 agent 的 prompt 與 skill 放在 `agents/<name>/`：`prompt.md` 是 system prompt，`skills/<skill>/SKILL.md` 是 skill，以 SDK 的 local plugin 載入（`agents/<name>/.claude-plugin/plugin.json`）。
- 不載入使用者或專案的設定檔（`settingSources: []`），權限模式 `dontAsk`：只有明列的工具可以使用。
- 最終輸出用 SDK 的 structured output（JSON schema），由系統再以 zod 驗證，不通過時把錯誤退回同一個 session 修正，最多 2 次。
- 每次呼叫記錄完整的訊息紀錄到 `agents/<name>-<n>.jsonl`，並記錄花費；每次呼叫設 `maxBudgetUsd` 上限。

| Agent | 內建工具 | DemoPilot MCP 工具 |
| --- | --- | --- |
| Analyst | Read、Glob、Grep（唯讀） | `project`：`list_images`、`git_summary` |
| Deployer | Read、Glob、Grep（唯讀） | `shell`、`browser`、`workspace`（只能寫入 DemoPilot 的部署工作目錄） |
| Director | Read（看截圖） | `browser` |
| Operator | Read（看截圖） | `browser`、`rehearse` |

Agent 沒有任何可以寫入專案資料夾的檔案工具。

## 原始碼保護

- 快照：git repo 記錄 `git status --porcelain -uall` 的結果，以及每個已修改或未追蹤（且未被 ignore）檔案的內容雜湊，並把這些檔案備份到 run 目錄。非 git 的資料夾記錄所有檔案（略過 `node_modules` 等可重建目錄）的雜湊。
- 比對：每個 agent 步驟前後各做一次。有差異時 pipeline 停止，並嘗試還原：原本乾淨的追蹤檔以 `git show HEAD:<path>` 寫回、原本已修改或未追蹤的檔案以備份寫回、新增的檔案刪除。非 git 資料夾只停止並列出差異。
- 被 git ignore 的檔案（資料庫、cache、build 產物）不算程式，不在比對範圍。

## Shell 工具的防護

`shell` 工具在執行前檢查指令，拒絕以下情況並回傳理由：

- 任何 git 的寫入操作（commit、push、checkout、reset、clean、stash、add、rm、merge、rebase）。
- 對外公開服務：`cloudflared`、`ngrok`、`tunnel` 相關指令。
- 會改動到非 DemoPilot 容器的 docker 操作：`docker compose` 的 `up`、`down`、`stop`、`restart`、`rm`、`kill`、`run`、`create`、`start` 必須以 `-p demopilot-…` 指定 project 名稱；`docker stop/rm/kill/restart` 只能作用於名稱以 `demopilot-` 開頭的容器。
- 輸出回傳前遮蔽專案 `.env` 與 DemoPilot `.env` 中出現的值。

## 資料格式

### Project brief（`brief.json`）

```ts
type ProjectBrief = {
  name: string;
  purpose: string;                      // 一兩句話，英文
  techStack: string[];
  hasWebUi: boolean;
  features: {
    id: string;
    title: string;
    description: string;
    demoValue: "high" | "medium" | "low";
    reason: string;                     // demo 價值的判斷理由
    evidence: string[];                 // 依據的檔案路徑
  }[];
  startup: {
    summary: string;                    // 啟動方式摘要
    commands: string[];                 // 文件或程式中找到的指令
    docs: string[];                     // 依據的文件路徑
    defaultUrl?: string;
  };
  envVars: { name: string; required: boolean; purpose: string; present: boolean }[];
  requiresLogin: "yes" | "no" | "unknown";
  loginNotes?: string;
  risks: string[];                      // 例如會影響正式環境的設定
};
```

### 素材清單（`assets.json`）

```ts
type AssetList = {
  images: { id: string; path: string; source: "project" | "user" | "generated"; purpose: string; width?: number; height?: number }[];
  brand: { colors: string[]; fonts: string[]; notes?: string };   // M2 先留空，M3 填入
};
```

### 部署紀錄（`deployment.json`）

```ts
type Deployment = {
  url: string;                          // 可操作的網址，必須是 localhost / 127.0.0.1
  healthy: boolean;                     // 由系統的 health check 填入
  method: string;                       // 例如 "docker compose (project demopilot-xxx)"
  services: { kind: "compose" | "process" | "external"; name: string; stop?: string }[];
  login: { required: boolean; storageStatePath?: string; account?: string; notes?: string };
  logs: string[];                       // 部署工作目錄內的 log 檔
  notes: string;
};
```

### 分鏡與 action script

沿用 M1 的 `Storyboard` 與 `ActionScript`，M2 只產生 `screen` 類型的 scene。Director 依每個 scene 的預估時長計算旁白字數上限（每秒 2.4 個英文單字，取整數），系統再檢查一次。

## 工具介面

以下是 M2 新增的工具函式，參數與回傳值都是可序列化的 JSON，並包成 in-process MCP server 提供給 agent。

| 函式 | 輸入 | 輸出 |
| --- | --- | --- |
| `snapshotSource` | 專案資料夾、備份目錄 | 快照 |
| `diffSource` | 專案資料夾、快照 | 差異清單 |
| `restoreSource` | 專案資料夾、快照、差異 | 還原結果 |
| `list_images` | 專案資料夾 | 圖片路徑、尺寸 |
| `git_summary` | 專案資料夾 | 最近的 commit、檔案數、主要目錄 |
| `run_command` | 指令、工作目錄、逾時 | exit code、遮蔽後的輸出 |
| `start_background` / `read_log` / `stop_background` | 名稱、指令 | log 檔路徑、遮蔽後的 log |
| `http_check` | 網址 | HTTP 狀態、標題 |
| `find_free_port` | 起始 port | 可用的 port |
| `write_workspace_file` | 相對路徑、內容 | 寫入 DemoPilot 部署工作目錄 |
| `browser_open` / `browser_snapshot` / `browser_click` / `browser_type` / `browser_press` / `browser_wait` / `browser_save_login` | 網址或可見名稱 | 截圖路徑、可見元素清單、操作結果 |
| `rehearse_action_script` | `ActionScript` | 每一步的結果、定位方式、截圖路徑、預估的輸出長度 |

## 測試對象

- **BadmintonGPT**（`~/ssd1/badmintonGPT`）：主要測試對象。M2 開始前先停掉 M1 手動啟動的 `demopilot-bgpt` 實例，由 Deployer 自己部署。
- **登入測試 app**（`test-apps/notes-app`）：BadmintonGPT 的 WebUI 在正式設定下不需要登入，無法驗證登入流程，所以在 DemoPilot repo 內放一個需要註冊與登入的小型筆記 app，驗證 Deployer 透過產品本身的註冊流程建立 demo 帳號並保存登入狀態，以及錄影時重用登入狀態。

## 完成條件

以第 9 章 milestone 表格「給定一個本機資料夾，能自動產出 M1 所需的分鏡與 action script 並完成影片」為準，拆成以下可檢查的項目：

- [ ] `demopilot auto ~/ssd1/badmintonGPT` 一個指令，在沒有手寫 fixture、沒有預先啟動服務的情況下，產出通過 schema 驗證的 `brief.json`、`storyboard.json` 與每個 scene 的 `action-script.json`，並輸出通過 M1 量測的 `final.mp4`（1920×1080、30 到 60 秒、英文旁白與字幕）。
- [ ] Deployer 從原資料夾啟動 BadmintonGPT，系統的 health check 通過；整個流程中 BadmintonGPT 原資料夾的原始碼快照前後一致。
- [ ] 處理需要登入的專案：`demopilot auto test-apps/notes-app` 中，Deployer 透過註冊流程建立 demo 帳號並保存登入狀態，錄影的每個 scene 都在登入後的畫面，並輸出影片。
- [ ] Director 的旁白只描述實際探索過的功能：每個 scene 的操作都由 Operator 演練成功，且 Director 的訊息紀錄中有實際使用瀏覽器探索產品。
- [ ] Shell 防護、原始碼快照比對與還原、新增資料格式的 schema 都有單元測試。
- [ ] 各 agent 的 prompt 與 skill 以英文寫在 repo 的 `agents/` 中。
