# Herdr 正體中文版面（herdr-zh）

Herdr App 0.1.21 預設版面「Herdr」（`main`）的正體中文（台灣用語）版。側欄、分頁列、窗格標題、檔案與 Git 面板、選單、工作樹與新增機器對話框，以及代理通知都以中文顯示。

![Herdr 正體中文版面](preview.png)

## 需求

- [Herdr App 0.1.21](https://github.com/herdrdev/herdr-app/releases/tag/v0.1.21)。版面及模組取自這個版本。
- `herdr-app` 指令。macOS 版 Herdr 啟動時會建立 `~/.local/bin/herdr-app`。

## 安裝

### 交給 coding agent

在 Herdr 的 coding agent 輸入：

> 請依照 ~/.config/herdr-app/AGENTS.md 的說明，安裝這個 Herdr 版面：https://github.com/leoho0722/herdr-app-zh-layout

### 手動安裝（macOS／Linux）

```sh
git clone https://github.com/leoho0722/herdr-app-zh-layout.git
cd herdr-app-zh-layout

app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$app_home/layouts" "$app_home/mods"

# 首次安裝時，先檢查是否有同名檔案或模組；若有輸出，請先處理衝突。
ls "$app_home/layouts/herdr-zh.json" 2>/dev/null
for mod in mods/*-zh; do ls -d "$app_home/$mod" 2>/dev/null; done

cp -R mods/*-zh "$app_home/mods/"
cp layouts/herdr-zh.json "$app_home/layouts/"
herdr-app do layout.switch '{"name":"herdr-zh"}'
```

使用 Windows 或自訂設定目錄時，請將 `mods/` 下的 12 個資料夾和 `layouts/herdr-zh.json` 複製到 Herdr 設定目錄內的對應位置，再切換版面。

### 確認安裝

```sh
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
for mod in mods/*-zh; do herdr-app check "$app_home/$mod"; done
herdr-app status
```

每個模組應顯示 `check passed`，狀態中的 `layout` 應為 `herdr-zh`，`errors` 應為 `[]`。

## 更新

先將 Herdr App 更新到 0.1.21，然後在專案目錄執行：

```sh
git pull
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
cp -R mods/*-zh "$app_home/mods/"
cp layouts/herdr-zh.json "$app_home/layouts/"
herdr-app do layout.switch '{"name":"herdr-zh"}'
```

複製會覆蓋同名檔案。0.1.17 版中的 `spaces-zh`、`pane-zh`、`tabs-zh`、`workspace-chrome-zh`、`workspace-status-zh` 已由新版模組取代。若其他版面沒有引用這五個模組，可從設定目錄的 `mods/` 移除它們。

## 使用

- 左右拖拉左側欄右緣的把手可調整寬度，展開時最小為 160 px。點兩下把手可恢復 268 px 的預設寬度。
- 隱藏側欄後，點分頁列左側的「展開側欄」按鈕即可恢復。在 **Settings › Look** 選擇「Herdr 正體中文」，可將「側欄按鈕」改成「收合為圖示列」，也可以設定「窗格間距」、「空間標記」及「子代理」。
- 分頁超出可見範圍時，分頁列兩端會顯示隱藏分頁數。點數字可以從清單切換分頁。
- 點分頁列右側的「檔案」瀏覽目前窗格的工作資料夾。篩選欄會比對已載入項目的名稱與路徑，展開資料夾即可載入其中的項目。選取清單後可用方向鍵導覽，按 Enter 開啟預覽、按 Esc 返回。文字預覽預設自動換行，可從工具列切換。圖片預覽支援 PNG、JPEG、GIF、WebP、SVG、BMP、TIFF 和 ICO，並等比例縮放至面板內。圖片大小上限為本機 5 MiB、遠端 4 MiB。工具列可複製完整路徑。左右拖拉面板左緣的把手可調整寬度，點兩下可恢復預設寬度。
- 點分頁列右側的「Git」，可管理目前窗格所在的儲存庫。面板會顯示目前分支、上游及領先／落後的提交數，也能切換本機分支。左右拖拉 Git 面板左緣的把手可調整寬度，點兩下可恢復預設。
- 點檔名查看差異，預覽可上下左右捲動。用 `+` 暫存、`−` 取消暫存，或點「全部暫存」。輸入提交訊息後，按 Enter 或點「提交」，即可提交暫存區的變更。
- 用「擷取」更新遠端資訊，「拉取」會以快轉方式更新目前分支，「推送」會將目前分支推送至上游。尚未設定上游的分支可用「發布分支」選擇遠端。
- 在同一面板切換到「Git Graph」，可沿著彩色線條查看本機分支、遠端追蹤分支、標籤及合併歷史。點選提交可查看作者、時間、訊息與變更檔案。點檔名可在同一區塊查看該次提交的差異。上下拖拉詳細資訊上緣可調整高度，點兩下恢復預設。點「載入更多」可繼續瀏覽較早的提交。
- 在 Git Graph 點選提交，可直接從詳細資訊查看標籤、逐一更名或刪除，也可以新增。建立、更名或刪除時，可只處理本機，或選擇同步至指定遠端。同步失敗時可保留本機變更並重試。
- 「這台電腦」或目前機器名稱在側欄底部。點開選單可切換機器、新增機器或開啟機器設定。代理數量顯示在「代理」標題旁。
- 側欄的「搜尋或執行指令」會開啟 Herdr 指令面板。也可以用 `herdr-app do mod.open '{"name":"picker-zh"}'` 開啟正體中文快速切換。
- 按 `Ctrl+Shift+L` 在版面間循環切換，或用 `herdr-app do layout.switch '{"name":"main"}'` 切回英文預設版面。

## 移除

先切換到其他版面，再刪除設定目錄的 `layouts/herdr-zh.json`，以及與本專案 `mods/` 下同名的模組。若也要清除版面的側欄寬度等紀錄，可以刪除 `layouts/.state/herdr-zh.json`。

## 翻譯範圍

設定視窗的內建項目、指令面板、歡迎頁、更新說明、macOS 原生選單，以及由 Herdr 直接叫出的確認、輸入、說明與預覽仍顯示英文。程式名稱、使用者名稱與路徑沿用原文。Git、herdr-core 或 Herdr 回傳的錯誤也可能是英文。

[RECIPE.md](RECIPE.md) 說明版面結構、模組用途、升級方式和驗證步驟。版面及模組衍生自 Herdr App 的 0.1.21 版本，依 [Apache License 2.0](LICENSE) 授權。
