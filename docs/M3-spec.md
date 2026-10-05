# M3 實作規格：視覺與品質

M3 讓 M2 的影片從「螢幕錄影接起來」變成可以對外展示的成品：螢幕錄影依 click log 自動加上鏡頭運動、重畫向量游標並放在視窗背景上；Motion Designer 依品牌定出視覺風格，製作 title card、過場與圖片 scene；每個 scene 先經過程式化檢查、再由 Reviewer 依驗收條件檢查；scene 的 render 結果依規格雜湊快取。

## 範圍

| 包含 | 不包含（留給 M4） |
| --- | --- |
| 自動鏡頭（推近、停留、拉回）、向量游標與點擊提示、視窗背景 | 網站與使用者審核點 |
| 1080p 錄影（原訂以 2 倍裝置像素比錄影，實作時發現 Chromium 的錄影不支援，見 REPORT.md） | Orchestrator 與文字意見 |
| 品牌擷取：Analyst 從樣式檔與 logo 擷取配色與字體 | Contact sheet 的審核頁面（M3 只產生圖檔給 Reviewer） |
| Motion Designer：視覺風格與 title、transition、image scene |  |
| 程式化檢查：畫面凍結、內容超出鏡頭、旁白與 scene 長度、字幕 |  |
| Reviewer：步驟 5、6、7 的檢查，不通過時退回產出者重做，最多 3 次 |  |
| 依規格雜湊的 render 快取 |  |

## 流程

在 M2 的流程上增加與調整的步驟：

| 步驟 | 執行者 | 說明 |
| --- | --- | --- |
| analyze | Analyst | 素材清單的 `brand` 填入配色與字體；新增 `extract_colors` 工具 |
| direct | Director | 分鏡可以包含 `title`、`transition`、`image` 類型的 scene |
| style | Motion Designer | 產出整支影片共用的視覺風格 `style.json`，並以樣張自我檢查 |
| rehearse | Operator → 程式化檢查 → Reviewer | Reviewer 依驗收條件檢查演練截圖，不通過時退回 Operator |
| narration | 系統 | 不變 |
| record | Operator（修正）→ 程式化檢查 | 以 1080p 錄影，不在頁面內畫游標；檢查畫面凍結與點擊目標是否在畫面內 |
| motion | Motion Designer → Reviewer | 為 title、transition、image scene 產出動畫參數，系統 render，Reviewer 檢查 |
| scenes | 系統 → 程式化檢查 → Reviewer | 每個 scene render 成獨立片段（螢幕錄影加上鏡頭、游標、背景、super），依規格雜湊快取；Reviewer 逐 scene 檢查片段的代表 frame |
| subtitles、draft、measure | 系統 → Reviewer | 草稿合成後先做程式化量測，再由 Reviewer 檢查整支影片（字幕同步、節奏、secrets 入鏡） |
| final | 系統 | 完整品質 render |

任一層檢查不通過，系統把具體問題交回產出該 scene 的 agent（螢幕錄影 → Operator，其他 → Motion Designer）重做，同一個 scene 最多 3 次，之後轉為 `needs_user` 並停止。

## 自動鏡頭的規則

鏡頭完全由 click log 推導（`src/tools/camera`），參考 programatic-demo 的節奏：

1. **建立畫面**：scene 開始後至少 1.2 秒維持原始比例（scale 1）。
2. **推近**：每一組操作（相同 `group`，或間隔 1.5 秒以內的連續操作）在第一個操作前 0.7 秒開始推近，鏡頭中心移到這組操作的元素範圍中心，scale 依元素範圍決定（範圍越小推得越近），介於 1.25 到 1.5（原訂 1.35 到 1.8；因錄影只能是 1080p 而下修）。
3. **停留**：互動期間保持靜止，不跟隨游標。
4. **拉回**：這組操作結束後 1.0 秒開始回到原始比例；加速播放的等待區間一律在原始比例，讓觀眾看到完整的回應。
5. **邊界**：鏡頭的可視範圍不能超出畫面；鏡頭中心依 scale 夾在合法範圍內。
5a. **片尾**：片段結束前至少 0.5 秒回到原始比例；距離片尾太近、來不及推近再拉回的操作不推近。（使用者試用時新增：Reviewer 多次因片尾仍在推近狀態而退回 scene。）
6. 動作都用 ease-in-out，推近與拉回各 0.6 秒。

向量游標：依 click log 每個事件的 `moveStartMs`（新增欄位，游標開始移動的時間）與位置，在後製以曲線插值畫出游標移動；點擊時畫出擴散的圓圈。頁面內不再畫游標與點擊脈衝。

視窗背景：產品畫面縮放到畫面寬度的 86%、置中偏上，加圓角與陰影，背景依視覺風格（漸層或純色），下方留給字幕。

## 資料格式

### 視覺風格（`style.json`）

```ts
type VisualStyle = {
  palette: { background: string; backgroundAlt: string; surface: string; primary: string; accent: string; text: string; mutedText: string };
  fonts: { heading: FontName; body: FontName };       // 從 render 環境支援的字體清單中選
  background: { kind: "gradient" | "solid"; angle: number };
  window: { radius: number; shadow: number; scale: number };  // scale 0.8–0.92
  motion: { titleIn: "rise" | "fade" | "scale"; transition: "wipe" | "fade" | "slide"; speed: "calm" | "brisk" };
  titleLayout: "center" | "left";
  logoAssetId?: string;                                // 素材清單中的主要 logo
};
```

### 分鏡（擴充）

`Scene.type` 開放 `title`、`transition`、`image`。非螢幕錄影的 scene 用 `onScreenText` 放主要文字、`assets` 引用素材清單的圖片。

### Scene 的動畫參數（`scenes/<id>/motion.json`）

```ts
type MotionSpec =
  | { template: "title"; title: string; subtitle?: string; logo?: string; durationS: number }
  | { template: "transition"; text?: string; durationS: number }
  | { template: "image"; image: string; caption?: string; durationS: number }
  | { template: "screen"; super?: { text: string; fromS: number; toS: number } };
```

`logo` 與 `image` 是素材清單的 id，系統把圖片複製到 run 目錄的素材資料夾（不改動專案）。非螢幕錄影 scene 的長度是 max(旁白 + 0.5 秒, durationS)。

### Click log（擴充）

`ClickEvent` 新增 `moveStartMs?: number`（游標開始移向這個元素的時間）。`ClickLog` 新增 `deviceScaleFactor`。

### 檢查結果（`scenes/<id>/checks.json`、`review.json`）

```ts
type CheckResult = { stage: "rehearsal" | "scene" | "roughcut"; items: { name: string; value: number | string; threshold: string; pass: boolean }[]; pass: boolean };
type ReviewResult = { stage: "rehearsal" | "scene" | "roughcut"; sceneId?: string; pass: boolean; issues: string[]; checked: string[] };
```

### Render 快取

`.demopilot/cache/scenes/<hash>.mp4`。螢幕錄影 scene 的雜湊由錄影檔的內容雜湊、click log、視覺風格、動畫參數與品質（draft / final）計算；其他 scene 由動畫參數、引用的圖片內容、視覺風格與品質計算。快取命中時不 render。

## 程式化檢查

| 項目 | 對象 | 門檻 |
| --- | --- | --- |
| 畫面凍結比例 | 螢幕錄影（未加鏡頭前） | 長於 2 秒的靜止區間佔 scene 長度 ≤ 75%，最長的靜止 ≤ 8 秒（以 M2 的錄影校準） |
| 點擊目標在鏡頭內 | 螢幕錄影 | 每次點擊時，元素範圍完整落在鏡頭的可視範圍內 |
| 鏡頭不超出畫面 | 螢幕錄影 | 所有關鍵影格的可視範圍都在畫面內 |
| 旁白長度 | 每個 scene | 旁白 ≤ scene 長度；螢幕錄影 ≤ 旁白 × 1.2 |
| 字幕 | 整支影片 | 沿用 M1：不重疊、每行 ≤ 42 字元、≤ 2 行 |
| 總長與規格 | 整支影片 | 1920×1080、30 到 60 秒、有音軌 |

## Reviewer

- 以 Claude Agent SDK 啟動，只有 Read（看圖）與 `review` 工具（抽 frame、產生 contact sheet）。
- 檢查清單由實作者擬定第一版，放在 `agents/reviewer/skills/review-checklist/SKILL.md`：驗收條件逐條確認、畫面完整（沒有載入中、錯誤訊息、空白）、文字可讀、logo 沒有變形或裁切、沒有 secrets（API key、token、私人資料）、字幕沒有遮住關鍵內容、節奏（等待區間有加速、結果停留夠久）。
- 產出 `ReviewResult`，不通過時列出具體問題與建議。

## 工具介面（新增）

| 函式 | 輸入 | 輸出 |
| --- | --- | --- |
| `cameraKeyframes` | ClickLog、scene 長度、畫面尺寸 | 鏡頭關鍵影格 |
| `renderSceneClip` | scene、動畫參數、視覺風格、素材、品質 | 片段路徑（含快取） |
| `renderStill` | 同上加 frame | PNG 路徑（Motion Designer 預覽） |
| `checkScene` | scene 片段或錄影、click log | `CheckResult` |
| `extractFrames` | 影片、時間點 | PNG 路徑 |
| `contactSheet` | 多張圖片或影片 | 一張 PNG |
| `extract_colors` | 專案內的檔案路徑 | 出現次數最多的顏色 |

## 完成條件

以第 9 章 milestone 表格「影片有鏡頭運動、title card、過場與 logo，且每個 scene 通過兩層檢查」為準：

- [ ] `demopilot auto ~/ssd1/badmintonGPT` 輸出的 `final.mp4` 包含：至少一個 title card 與至少一個過場、出現專案的 logo、每個螢幕錄影 scene 都有推近與拉回的鏡頭運動（關鍵影格中 scale > 1）、向量游標與視窗背景。
- [ ] 每個 scene 都有通過的程式化檢查結果（`checks.json`）與 Reviewer 結果（`review.json`），整支影片的 rough cut 也通過兩層檢查。
- [ ] 視覺風格以專案的品牌為基礎：`style.json` 的主色取自 Analyst 擷取的品牌配色。
- [ ] Render 快取有效：同一個 run 只修改一個 scene 的畫面文字後重新合成，只有該 scene 重新 render，其他 scene 命中快取。
- [ ] 鏡頭規則、游標插值、快取雜湊、程式化檢查都有單元測試。
- [ ] Reviewer 的檢查清單與 Motion Designer 的 prompt、skill 以英文放在 `agents/` 中。
