# Home KTV — Windows 更新指引（俾 AI agent 跟住做）

> **俾 agent 嘅說明**
> 呢部 Windows 電腦已經裝咗「Home KTV」（安裝方法見 `WINDOWS_SETUP.md`），而家可能**有人用緊**：電視播緊歌，手機點咗一堆歌喺歌單。你要做嘅係將程式更新到 GitHub 最新版本，**唔可以冇咗歌單**。
>
> - 歌單、播緊邊首、播到第幾秒、排行同已唱，全部存喺 `data\` 資料夾，**唔關 git 事**。`git pull` 唔會掂佢；重開 server 會讀返，播緊嗰首會由停低之前 2 秒繼續播。
> - 更新期間電視會停大約 10 秒。
> - 由上到下逐步做。每一步做完都要跑嗰步嘅 **✅ 檢查**，通過咗先去下一步。
> - 用普通 PowerShell 就得，唔使系統管理員。**全部步驟要喺同一個 PowerShell 視窗做**，因為後面會用返前面記低嘅變數（`$App`、`$Port`、`$Old`、`$Before`、`$Backup`）。
> - 標住 **👤 要用戶做** 嘅步驟，你做唔到，要停低叫用戶做，等佢答你先繼續。
> - 最後用第 8 步嘅格式報告結果。

## 規矩（唔好做）

- 唔好改任何 code（`server.js`、`public/` 等），唔好 `git commit`，唔好 `git push`。
- **唔好刪除、搬走或者覆蓋 `data\` 資料夾**，入面係歌單同排行榜。
- 唔好用 `git stash`、`git clean`、`git checkout -- .`。`git reset --hard` 只可以喺第 7 步「還原舊版」用，而且只可以還原去 `$Old`。
- 唔好用 `Stop-Process -Name node` 或者 `Stop-Process -Name brave` 熄晒所有程式，用戶可能開緊其他嘢。只可以熄第 3 步指定嘅 KTV 程式。
- 唔好用 `npm audit fix`、`npm update`。
- 有一步失敗咗而本文件冇寫點處理，就停低，將完整錯誤訊息報告俾用戶。唔好自己諗辦法繞過。

---

## 第 1 步：搵程式資料夾

```powershell
$App = Join-Path ([Environment]::GetFolderPath('Desktop')) 'home-ktv'
Set-Location $App
$Port = 3000
$Cfg = Join-Path $App 'config.json'
if (Test-Path $Cfg) { $c = (Get-Content $Cfg -Raw -Encoding UTF8).TrimStart([char]0xFEFF) | ConvertFrom-Json; if ($c.port) { $Port = [int]$c.port } }
"資料夾：$App，port：$Port"

# 之後用嚟熄 KTV 嘅三個 function。只認程式名同指令列，唔會熄到用戶其他程式，亦唔會熄到你自己（$PID）
function Stop-KtvServer {
  Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object { Get-CimInstance Win32_Process -Filter "ProcessId=$_" } |
    Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*' } |
    ForEach-Object { "熄 server：$($_.ProcessId) $($_.CommandLine)"; Stop-Process -Id $_.ProcessId -Force }
}
function Stop-KtvConsole {
  Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*KTV.bat*' -and $_.CommandLine -notlike '*CimInstance*' -and $_.CommandLine -notlike '*powershell*' -and $_.CommandLine -notlike '*pwsh*' } |
    ForEach-Object { "閂黑色視窗：$($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force }
}
function Stop-KtvTv {
  Get-CimInstance Win32_Process |
    Where-Object { $_.Name -in @('brave.exe', 'chrome.exe') -and $_.CommandLine -like '*home-ktv*browser-profile*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  '已閂 KTV 電視視窗'
}
```

⚠️ 呢幾個 function 同變數淨係喺**呢個** PowerShell 視窗有效。如果中途開咗新視窗，要由第 1 步再行一次（第 2 步嘅 `$Old`、`$Before`、`$Backup` 都要重新記低之前嘅值）。

✅ 檢查（三個都要出 `True`）：

```powershell
Test-Path (Join-Path $App '.git')
Test-Path (Join-Path $App 'server.js')
Test-Path (Join-Path $App 'data\state.json')
```

- 頭兩個係 `False`：程式唔喺桌面。叫用戶話你知 `home-ktv` 資料夾喺邊，將 `$App` 改做嗰個路徑再做過。
- 第三個係 `False`：之前未開過 KTV，冇歌單要保留，照做落去就得。

---

## 第 2 步：睇吓有冇新版本，同埋記低而家嘅狀態

### 2a. 有冇新版本

```powershell
git fetch origin
$Old = (git rev-parse HEAD).Trim()
$Behind = [int](git rev-list --count HEAD..origin/main)
"而家版本：$Old，落後 $Behind 個 commit"
git log --oneline HEAD..origin/main
```

- `$Behind` 係 `0`：已經係最新版本，**唔使更新，唔好重開任何嘢**。直接跳去第 8 步報告「已經係最新」。
- `git fetch` 出錯：檢查有冇上網，再試一次。仍然唔得就報告。

### 2b. 有冇人改過 code

```powershell
git status --porcelain --untracked-files=no
```

✅ 檢查：要**乜都冇出**。如果有檔案列出嚟（即係有人喺呢部機改過 code），停低報告俾用戶，唔好繼續。

（`config.json`、`data\`、`node_modules\`、`.browser-profile\` 係 git 唔理嘅檔案，唔會喺度出現，亦唔會被更新影響。）

### 2c. 記低歌單，順手備份

```powershell
function Get-KtvState {
  $f = Join-Path $App 'data\state.json'
  if (-not (Test-Path $f)) { return $null }
  Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json
}
$Before = Get-KtvState
if ($Before) {
  "播緊：$($Before.nowPlaying.title)（自動播歌：$([bool]$Before.nowPlaying.auto)，播到第 $([int]$Before.nowPlaying.lastTime) 秒）"
  "歌單有 $(@($Before.queue).Count) 首："
  @($Before.queue) | ForEach-Object { " - $($_.title)（$($_.by)）" }
}

$Backup = Join-Path $env:TEMP ("home-ktv-data-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
if (Test-Path (Join-Path $App 'data')) { Copy-Item (Join-Path $App 'data') $Backup -Recurse; "備份咗去：$Backup" }
```

✅ 檢查：見到「備份咗去」，同埋歌單列表（歌單空都得）。將歌單列表記低，第 6 步要對返。

---

## 第 3 步：👤 問用戶而家可唔可以停 10 秒

將第 2c 步嘅「播緊」同歌單數量話俾用戶知，然後問：

> 「更新會令電視停大約 10 秒，歌單會保留，播緊嗰首會由原位繼續。而家可以做嗎？（最好等有人唱完一首先）」

**等用戶答「可以」先做第 4 步。**

---

## 第 4 步：熄舊 server 同電視視窗

```powershell
Stop-KtvServer    # 1. 熄 KTV server（只熄佔住 KTV port、行緊 server.js 嘅 node）
Stop-KtvConsole   # 2. 閂「Home KTV」黑色視窗（佢行緊 開始KTV.bat，server 熄咗之後會停喺「按任意鍵」）
Stop-KtvTv        # 3. 閂 KTV 電視視窗（只熄用 home-ktv 專用 profile 嘅 Brave／Chrome，用戶平時開嘅 Brave 唔受影響）
Start-Sleep -Seconds 2
```

✅ 檢查 1：KTV port 冇人用（要**乜都冇出**）：

```powershell
Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
```

如果仲有嘢出嚟：行 `Get-Process -Id (Get-NetTCPConnection -LocalPort $Port -State Listen).OwningProcess`，將結果報告俾用戶，唔好熄其他程式。

✅ 檢查 2：熄完之後歌單仲喺度（數量要同第 2c 步一樣）：

```powershell
@((Get-KtvState).queue).Count
```

---

## 第 5 步：攞新版本

```powershell
git pull --ff-only
$New = (git rev-parse HEAD).Trim()
$Changed = git diff --name-only $Old $New
"由 $Old 更新到 $New"
$Changed
```

- `git pull` 出錯：**唔好用 `--force`，唔好 reset**。去第 7 步「還原舊版」重開舊版本，然後報告錯誤原文。

只有 `package.json` 或者 `package-lock.json` 有改先要裝套件：

```powershell
if ($Changed -match '^package(-lock)?\.json$') { npm.cmd install } else { '套件冇變，唔使 npm install' }
```

✅ 檢查：`npm.cmd install` 冇出 `ERR!`。出錯就去第 7 步還原，然後報告。

---

## 第 6 步：開返 KTV，檢查歌單仲喺度

```powershell
Start-Process (Join-Path $App '開始KTV.bat') -WorkingDirectory $App
Start-Sleep -Seconds 8
```

✅ 檢查 1：server 開咗（要出網址）：

```powershell
(Invoke-RestMethod "http://localhost:$Port/api/info").url
```

唔得就等多 10 秒再試一次。仍然唔得，叫用戶睇「Home KTV」黑色視窗寫咩，報告錯誤原文，然後做第 7 步還原。

✅ 檢查 2：歌單同更新之前一樣：

```powershell
$After = Get-KtvState
$b = @($Before.queue | ForEach-Object { $_.videoId })
$a = @($After.queue | ForEach-Object { $_.videoId })
"之前 $($b.Count) 首，而家 $($a.Count) 首，一樣：$((($b -join ',') -eq ($a -join ',')))"
"而家播緊：$($After.nowPlaying.title)"
```

- 要出 `一樣：True`。
- 如果之前播緊嘅係**有人點嘅歌**（自動播歌 = False），「而家播緊」要係同一首。
- 如果之前係**自動播歌**，而家會揀過另一首，係正常。
- 如果唔一樣：**唔好再重開**，報告前後兩個列表俾用戶，同埋話俾佢知備份喺 `$Backup`。

✅ 檢查 3：電視視窗開咗：

```powershell
@(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('brave.exe', 'chrome.exe') -and $_.CommandLine -like '*home-ktv*browser-profile*' }).Count -gt 0
```

要出 `True`。

### 👤 要用戶做

叫用戶：

1. 睇吓電視：只有**一個** KTV 視窗嗎？歌有冇由原位繼續播？唔係全螢幕就撳 `F`。如果畫面出「▶ 撳一下開始播放」，用滑鼠撳一下。
2. 叫大家部手機 **refresh 一下點歌頁**（唔使再 scan），先會見到新功能。唔 refresh 都照樣點到歌。
3. 用手機點一首歌，睇吓電視有冇加入歌單。

等用戶答你結果，然後去第 8 步。

---

## 第 7 步（只係出事先做）：還原舊版

只喺第 5 步或者第 6 步失敗先做。`git reset --hard` 只會還原 code，`data\`、`config.json` 唔受影響。

```powershell
# 熄咗啱啱開嘅（如果有）
Stop-KtvServer; Stop-KtvConsole; Stop-KtvTv
Start-Sleep -Seconds 2

git reset --hard $Old
npm.cmd install
Start-Process (Join-Path $App '開始KTV.bat') -WorkingDirectory $App
```

然後照做第 6 步嘅 ✅ 檢查。

**只有**歌單真係唔見咗（第 6 步檢查 2 失敗），而用戶同意，先可以喺熄咗 server 之後還原備份：

```powershell
Copy-Item (Join-Path $Backup '*') (Join-Path $App 'data') -Recurse -Force
```

然後再開一次 `開始KTV.bat`。

---

## 第 8 步：報告格式

```
Home KTV 更新結果
- 結果：已更新 / 已經係最新 / 失敗並已還原 / 失敗未還原
- 舊版本（$Old）：
- 新版本（$New）：
- 更新咗咩（git log --oneline 嗰幾行）：
- 有冇行 npm install：有 / 冇
- 更新前歌單：X 首；更新後：X 首；一樣：True / False
- 更新前播緊：；更新後播緊：
- 備份位置（$Backup）：
- 用戶確認：電視只有一個視窗 ✅/❌、歌由原位繼續 ✅/❌、手機點歌正常 ✅/❌
- 錯誤訊息（原文）：
```
