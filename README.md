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

- 左右拖拉左側欄右緣的把手可調整寬度。展開時的最小寬度與預設寬度皆為 268 px，點兩下把手可恢復預設寬度。
- 隱藏側欄後，點分頁列左側的「展開側欄」按鈕即可恢復。在 **Settings › Look** 選擇「Herdr 正體中文」，可將「側欄按鈕」改成「收合為圖示列」，也可以設定「窗格間距」、「空間標記」及「子代理」。
- 分頁超出可見範圍時，分頁列兩端會顯示隱藏分頁數。點數字可以從清單切換分頁。
- 點分頁列右側的「檔案」瀏覽目前窗格的工作資料夾。篩選欄會比對已載入項目的名稱與路徑，展開資料夾即可載入其中的項目。選取清單後可用方向鍵導覽，按 Enter 開啟預覽、按 Esc 返回。文字預覽預設自動換行，可從工具列切換。圖片預覽支援 PNG、JPEG、GIF、WebP、SVG、BMP、TIFF 和 ICO，並等比例縮放至面板內。圖片大小上限為本機 5 MiB、遠端 4 MiB。工具列可複製完整路徑。左右拖拉面板左緣的把手可調整寬度，點兩下可恢復預設寬度。
- 點分頁列右側的「Git」，可管理目前窗格所在的儲存庫。面板會顯示目前分支、上游及領先／落後的提交數，也能切換本機分支。左右拖拉 Git 面板左緣的把手可調整寬度，點兩下可恢復預設。
- 點檔名查看差異，預覽可上下左右捲動。用 `+` 暫存、`−` 取消暫存，或點「全部暫存」。輸入提交訊息後，按 Enter 或點「提交」，即可提交暫存區的變更。
- 用「擷取」更新遠端資訊，「拉取」會以快轉方式更新目前分支，「推送」會將目前分支推送至上游。尚未設定上游的分支可用「發布分支」選擇遠端。
- 在同一面板切換到「Git Graph」，可沿著彩色線條查看本機分支、遠端追蹤分支、標籤及合併歷史。點選提交可查看作者、時間、訊息與變更檔案。點檔名可在同一區塊查看該次提交的差異。上下拖拉詳細資訊上緣可調整高度，點兩下恢復預設。點「載入更多」可繼續瀏覽較早的提交。
- 在 Git Graph 點選提交，可直接從詳細資訊查看標籤、逐一更名或刪除，也可以新增。建立、更名或刪除時，可只處理本機，或選擇同步至指定遠端。同步失敗時可保留本機變更並重試。
- 在同一面板切換到「PR 審查」，可審查目前儲存庫在 GitHub、GitLab 或 Gitea 上開啟中的 PR（GitLab 為 MR）。面板會從遠端網址自動判斷儲存庫名稱，預設依序使用 `upstream`、`origin` 或第一個遠端。有多個遠端時，可用名稱旁的按鈕切換。目前分支的 PR 會排在最前面並加上「目前分支」標記。
- github.com、gitlab.com 與 gitea.com 不需設定即可使用。自架服務、GitHub Enterprise 或 SSH 別名，請點「設定」新增 Git Provider：選擇類型、輸入網址與存取權杖，必要時填入其他主機名稱，再用「測試連線」確認。
- 權杖來源有兩種，在 Provider 設定的「權杖來源」選擇：「鑰匙圈項目」直接讀取 macOS 鑰匙圈中既有的項目，例如自己存的權杖、`gh` 的 `gh:github.com`，或 Git 憑證存的網際網路密碼。按「搜尋鑰匙圈」會列出與這個網址相關的項目（只讀取名稱，不讀取內容），也可以直接輸入服務名稱與帳號。讀取其他 App 建立的項目時，macOS 會先詢問是否允許。「手動輸入」則是貼上權杖，存入鑰匙圈（服務名稱 `herdr-zh-pr-review`，帳號為 Provider 網址），不會寫入設定檔。PR 審查頁找不到權杖時，也可以直接點「從鑰匙圈選擇」或「輸入權杖」。刪除 Provider 只會移除手動輸入的權杖，不會刪除鑰匙圈中既有的項目。都沒有設定時，GitHub 改用 `gh auth token`，GitLab 改用 `glab` 的登入權杖。macOS 以外的系統只能手動輸入，權杖存在 Herdr 設定目錄的模組資料中。GitHub 權杖需要 Pull requests 讀寫權限，GitLab 需要 `api` 範圍，Gitea 需要 repository 讀寫與 user 讀取權限。
- 開啟 PR 後，標題下方顯示 PR 狀態、每位審查者最新的結果，以及還有幾段討論未解決。「概要」顯示 Markdown 說明與對話。每個審查底下列出它開啟的討論，附上留言所在的程式碼片段，標示還有幾段未解決，已解決的討論收合；GitLab 的討論不屬於任何審查，依時間單獨列出。可以直接在「概要」回覆或解決討論，按「檢視差異」會跳到檔案差異中的那段討論。「檔案」列出變更檔案，點檔名可查看差異。在差異中點選任一行即可留言，留言支援 Markdown，可切換「預覽」確認排版。按「加入審查」先保留留言，或按「立即留言」直接送出。
- 每段討論是獨立的卡片，開頭是第一則留言，回覆縮排列在下方。Gitea 依各自的審查分開同一行上的討論，與 Gitea 對話頁的分法相同。自己送出的留言（討論中的留言與 PR 對話中的留言）可以「編輯」或「刪除」，編輯會在原處開啟 Markdown 編輯框，刪除要再按一次「確認刪除」才會送出。討論可以回覆，也可以按「解決對話」標為已解決；已解決的討論會收合，點標題可展開或「重新開啟對話」。Gitea 1.27 以上才能回覆討論，較舊的版本改為「在這行留言」，在同一行另開一段討論；Gitea 1.26 以上才能解決對話。GitHub 需要權杖才能讀取與變更解決狀態。
- 討論是否結束只看有沒有被解決，PR 推送新提交不會讓討論或審查變成失效。Gitea 討論的行號會用本機 git 對應到目前的版本：內容沒變的行移到新行號並註明更新前的位置，被修改或刪除的行列在「不在目前差異中的留言」並說明原因。
- 按「提交審查…」可輸入審查摘要，再選擇「留言」、「要求變更」或「核准」，待送出的留言會一起送出。待送出的留言與摘要會保留到送出為止，重新開啟面板後仍在。PR 在加入留言後有新的提交時，會用本機 Git 比對新舊版本，把留言移到對應的行；本機缺少的提交會先從遠端擷取物件，不會更新任何本機分支。那一行已被修改或刪除時，留言會移到「不在目前差異中的留言」並說明原因，須先刪除或在正確的行重新加入才能送出。PR 作者無法核准或要求變更自己的 PR。GitLab 的「要求變更」會設定審查者狀態，較舊的 GitLab 可能只送出留言。
- 「這台電腦」或目前機器名稱在側欄底部。點開選單可切換機器、新增機器或開啟機器設定。代理數量顯示在「代理」標題旁。
- 側欄的「搜尋或執行指令」會開啟 Herdr 指令面板。也可以用 `herdr-app do mod.open '{"name":"picker-zh"}'` 開啟正體中文快速切換。
- 按 `Ctrl+Shift+L` 在版面間循環切換，或用 `herdr-app do layout.switch '{"name":"main"}'` 切回英文預設版面。

## 移除

先切換到其他版面，再刪除設定目錄的 `layouts/herdr-zh.json`，以及與本專案 `mods/` 下同名的模組。若也要清除版面的側欄寬度等紀錄，可以刪除 `layouts/.state/herdr-zh.json`。

## 翻譯範圍

設定視窗的內建項目、指令面板、歡迎頁、更新說明、macOS 原生選單，以及由 Herdr 直接叫出的確認、輸入、說明與預覽仍顯示英文。程式名稱、使用者名稱與路徑沿用原文。Git、herdr-core 或 Herdr 回傳的錯誤也可能是英文。

[RECIPE.md](RECIPE.md) 說明版面結構、模組用途、升級方式和驗證步驟。版面及模組衍生自 Herdr App 的 0.1.21 版本，依 [Apache License 2.0](LICENSE) 授權。
