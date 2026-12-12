# Herdr 正體中文版面（herdr-zh）

Herdr App 0.1.21 預設版面「Herdr」（`main`）的正體中文（台灣用語）版。側欄、分頁列、窗格標題、檔案與變更面板、選單、工作樹與新增機器對話框，以及代理通知都以中文顯示。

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

- 隱藏側欄後，點分頁列左側的「展開側欄」按鈕即可恢復。在 **Settings › Look** 選擇「Herdr 正體中文」，可將「側欄按鈕」改成「收合為圖示列」，也可以設定「窗格間距」、「空間標記」及「子代理」。
- 分頁超出可見範圍時，分頁列兩端會顯示隱藏分頁數。點數字可以從清單切換分頁。
- 「這台電腦」或目前機器名稱在側欄底部。點開選單可切換機器、新增機器或開啟機器設定。代理數量顯示在「代理」標題旁。
- 側欄的「搜尋或執行指令」會開啟 Herdr 指令面板。也可以用 `herdr-app do mod.open '{"name":"picker-zh"}'` 開啟正體中文快速切換。
- 按 `Ctrl+Shift+L` 在版面間循環切換，或用 `herdr-app do layout.switch '{"name":"main"}'` 切回英文預設版面。

## 移除

先切換到其他版面，再刪除設定目錄的 `layouts/herdr-zh.json`，以及與本專案 `mods/` 下同名的模組。若也要清除版面的側欄寬度等紀錄，可以刪除 `layouts/.state/herdr-zh.json`。

## 翻譯範圍

設定視窗的內建項目、指令面板、歡迎頁、更新說明、macOS 原生選單，以及由 Herdr 直接叫出的確認、輸入、說明與預覽仍顯示英文。程式名稱、使用者名稱與路徑沿用原文。Git、herdr-core 或 Herdr 回傳的錯誤也可能是英文。

[RECIPE.md](RECIPE.md) 說明版面結構、模組用途、升級方式和驗證步驟。版面及模組衍生自 Herdr App 的 0.1.21 版本，依 [Apache License 2.0](LICENSE) 授權。
