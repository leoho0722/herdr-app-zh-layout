# Herdr 正體中文版面（herdr-zh）

本版面從 [Herdr App 0.1.21](https://github.com/herdrdev/herdr-app/releases/tag/v0.1.21) 的預設版面 `main` 與內建模組衍生，使用台灣用語。版面沿用使用者的主題、字型與終端機設定。

## 介面

- **左側欄**顯示搜尋、空間與代理。空間可使用色點、首字母或表情符號作為標記，也能從右鍵選單更換顏色。代理清單支援優先順序、依空間分組、釘選及收合子代理。側欄底部的機器選單可切換或新增機器。
- **分頁列**與作用中的窗格共用背景，背景可隨執行中的程式改變。分頁超出可見範圍時，兩側的數字代表隱藏的分頁數，點擊可開啟對應清單。分頁列也能開啟新增選單和右側面板。
- **窗格標題**顯示程式、資料夾、Git 分支及代理狀態。滑鼠移到標題時可分割、放大或關閉窗格。使用者自訂的名稱優先顯示。
- **右側面板**顯示檔案樹與預覽，或目前窗格所在儲存庫的 Git 分支、遠端同步、暫存與差異。Git Graph 頁籤顯示分支和合併歷史，點選提交可查看詳細資訊。每個空間記住自己的面板選擇。
- **版面選項**位於 Settings › Look。窗格間距支援關閉或 4／8／12，側欄按鈕預設「隱藏側欄」，亦可選擇「收合為圖示列」。空間標記及子代理的初始顯示方式也可在此調整。

## 版面結構

```text
root
├─ sidebar
│  ├─ sidebar-top         → sheet-side-zh（part: top）
│  ├─ sidebar-lists
│  │  ├─ spaces           → sheet-side-zh（part: spaces）
│  │  └─ agents           → sheet-side-zh（part: agents）
│  └─ sidebar-footer     → sheet-side-zh（part: foot）
└─ work
   ├─ tabs                → sheet-tabs-zh
   ├─ work-body
   │  ├─ sheet-left-margin
   │  ├─ sheet
   │  │  ├─ main          → pane.header: sheet-pane-zh
   │  │  └─ panel         → panel-body: files-zh、changes-zh（bare: true）
   │  └─ sheet-right-margin
   └─ work-bottom
```

根節點的 `terminal_menu` 指向 `menu-zh`，`toast` 指向 `toast-zh`。版面選項的 `set` 依節點 ID 套用，版面與模組的 `cloned_from` 記錄基底名稱與版本。

## 模組

| 模組 | 用途 |
|---|---|
| `sheet-side-zh` | 側欄、空間和代理清單、空間右鍵選單與機器選單 |
| `sheet-tabs-zh` | 分頁列、隱藏分頁選單與面板切換 |
| `sheet-pane-zh` | 窗格標題 |
| `files-zh`、`changes-zh` | 檔案與 Git 面板 |
| `agents-zh` | 側欄開啟的代理排序選單 |
| `menu-zh`、`new-menu-zh` | 終端機與分頁右鍵選單、「＋」新增選單 |
| `worktree-zh` | 新增、開啟、移除工作樹對話框 |
| `machine-add-zh` | 新增機器與遠端連線提示 |
| `toast-zh` | 通知。將代理完成或需要使用者回應的通知標題轉為中文 |
| `picker-zh` | 正體中文快速切換，可用 `mod.open` 開啟 |

`sheet-side-zh` 的空間右鍵選單開啟 `worktree-zh`，機器選單及遠端機器警告開啟 `machine-add-zh`。代理排序開啟 `agents-zh`，並透過 `agents.sort` 共用排序設定。`sheet-tabs-zh` 開啟自己的隱藏分頁清單，並使用 `menu-zh` 與 `new-menu-zh`。這些選單也會開啟 `worktree-zh`。

圖示沿用 Herdr 內建資源，包含 `mods/workspace-chrome/`、`mods/pane/`、`mods/tabs/`、`icons/` 與 `frame/welcome/herdr.png`。模組沿用原版的程式呼叫，包含 `git`、`hc`、`sh`／`powershell` 與遠端 macOS 的 `open`。`machine-add-zh` 讀取 `~/.ssh/config` 來列出主機。

## 翻譯原則

| English | 正體中文 |
|---|---|
| Space / Tab / Pane / Terminal | 空間／分頁／窗格／終端機 |
| Agent / Helper / Machine | 代理／子代理／機器 |
| Worktree / Branch / Commit | 工作樹／分支／提交 |
| Working / Needs you / Done / Idle | 執行中／需要你／已完成／閒置 |
| Pin / Unpin | 釘選／取消釘選 |
| Split right / Split down | 向右分割／向下分割 |
| Rename / Zoom | 重新命名／放大窗格 |

中文句子用全形標點。中文與英文、數字之間加半形空格。分支、程式名稱、檔名、命令及按鍵原樣顯示。

狀態值、節點 ID、指令與參數、模組的 `props`、儲存鍵、圖示路徑和解析 Git／herdr-core 回應的正規表示式都影響程式行為。用顯示對照表翻譯機器狀態，用各語言共用的欄位識別選單項目。通知翻譯會比對 Herdr 傳入的英文標題，保留動態名稱。

## 升級方式

1. 確認目標 Herdr App 版本。以該版本的內建 `layouts/main.json` 和模組作為來源，比對版面結構、模組程式和跨模組參照。
2. 在測試設定目錄中使用 `layout.clone`／`mod.clone` 複製內建元件。用暫時名稱避開已安裝的中文版。複製版面的 `cloned_from` 與各項節點 ID，保留新增的設定值及行為。
3. 重新套用既有譯文、翻譯新增文字並更新 `-zh` 參照。模組複製只會改自己的資源與 overlay 名稱，跨模組參照須自行更新。模組的本機匯入檔與圖示應一起複製，略過自動產生的型別宣告和 `jsconfig.json`。
4. 在測試設定目錄驗證版面。設定目錄可用 `HERDR_APP_HOME` 指定，原本的中文版和個人設定可留在日常設定目錄中。
5. 更新 README 的版本、安裝檔案與預覽。用 `herdr-app shot` 從含示範資料的測試視窗擷取 `preview.png`。

## 驗證

- 12 個模組都通過 `herdr-app check`，切換到 `herdr-zh` 後 `herdr-app status` 顯示 `errors: []`。
- 點選側欄隱藏、展開按鈕，並確認可以在設定切換為圖示列。
- 建立多個分頁，點選分頁列兩側的數字並切換至清單中的分頁。檢查分割及放大時的窗格標題。
- 開啟檔案、Git 面板、代理排序、機器選單、工作樹對話框及新增選單，確認標題、空白狀態、按鈕和提示文字。
- 拖拉 Git 面板左緣的把手，確認面板與終端機會重新分配寬度。點兩下把手可恢復版面預設寬度。切換到 Git Graph 後，確認提交詳細資訊的分隔線仍可獨立調整高度。
- 在測試儲存庫中切換分支，確認同一檔案的已暫存和未暫存差異可各自預覽。暫存部分檔案後提交，確認剩餘變更仍在工作樹。用本機遠端測試發布、擷取、快轉拉取和推送。
- 在包含分支及合併提交的儲存庫中開啟 Git Graph，確認分支線、標籤、提交詳細資訊和載入更多記錄的行為。另確認空白儲存庫會顯示空白狀態。
- 點選一般提交、初始提交及合併提交的變更檔案，確認差異與該次提交相符。合併提交的檔案清單與差異都以第一個父提交為比較基準。
- 選取較早的提交，驗證同一筆提交可以管理多個標籤，並分別測試本機和遠端的建立、更名和刪除。確認同名標籤受到保護，以及同步失敗後可以重試。
- 檢查有代理回報狀態時的清單、子代理提示與通知。切回 `main` 驗證可恢復英文預設版面。
