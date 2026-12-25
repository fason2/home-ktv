# Home KTV — Windows 安裝指引（俾 AI agent 跟住做）

> **俾 agent 嘅說明**
> 你喺一部 Windows 10/11 電腦度幫用戶安裝同測試「Home KTV」。呢個係一個區網 YouTube 點歌系統：呢部電腦行一個 Node.js server，用 Brave 播 YouTube（經 HDMI 投去電視），其他人用手機 scan QR code 點歌。
>
> - 由上到下逐步做。每一步做完都要跑嗰步嘅 **✅ 檢查**，通過咗先去下一步。
> - 所有指令都喺 **PowerShell（系統管理員）** 行。
> - 標住 **👤 要用戶做** 嘅步驟，你做唔到，要停低叫用戶做，等佢答你先繼續。
> - 最後用第 9 步嘅格式報告結果。

## 規矩（唔好做）

- 唔好改任何 code（`server.js`、`public/`），唔好 `git push`，唔好 `git commit`。
- 唔好熄成個 Windows 防火牆。只可以開放 TCP port 3000 俾私人網絡用。
- 唔好刪除 `data\` 資料夾，入面係歌單同排行榜。
- 唔好用 `npm audit fix`、`npm update`，只可以用 `npm.cmd install` 或者 `npm.cmd ci`。
- 有一步失敗咗而本文件冇寫點處理，就停低，將完整錯誤訊息報告俾用戶。唔好自己諗辦法繞過。

---

## 第 0 步：開管理員 PowerShell

👤 **要用戶做**：右鍵撳「開始」掣 → 揀「終端機（系統管理員）」或者「Windows PowerShell（系統管理員）」。

✅ 檢查（要出 `True`）：

```powershell
([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
```

---

## 第 1 步：裝 Node.js 同 Git（已經有就跳過）

先睇吓有冇裝：

```powershell
node -v; git --version
```

- `node -v` 出 `v20` 或以上，同埋 `git --version` 有版本號 → 跳去第 2 步。
- 未裝或者版本太舊，就裝：

```powershell
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
```

```powershell
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
```

裝完唔使閂 PowerShell，行呢句重新載入 PATH：

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
```

✅ 檢查：`node -v` 出 `v20` 或以上，`git --version` 有版本號。

> 如果搵唔到 `winget`：叫用戶喺 <https://nodejs.org> 下載 LTS installer，再喺 <https://git-scm.com/download/win> 下載 Git，全部撳「Next」裝完，然後重開管理員 PowerShell。

---

## 第 2 步：網絡設做「私人」

```powershell
Get-NetConnectionProfile | Set-NetConnectionProfile -NetworkCategory Private
```

✅ 檢查：用緊嘅網絡，`NetworkCategory` 要係 `Private`。

```powershell
Get-NetConnectionProfile | Select-Object Name, InterfaceAlias, NetworkCategory
```

> 如果出錯或者係 `DomainAuthenticated`（公司網絡），可以照樣繼續，但要喺報告度講明。

---

## 第 3 步：防火牆開放 port 3000

```powershell
if (-not (Get-NetFirewallRule -DisplayName 'Home KTV' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName 'Home KTV' -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private | Out-Null }
```

✅ 檢查（要出 `True`）：

```powershell
(Get-NetFirewallRule -DisplayName 'Home KTV').Enabled
```

---

## 第 4 步：下載 code 去桌面

Repo 係 public，唔使登入。

```powershell
$Desktop = [Environment]::GetFolderPath('Desktop'); $App = Join-Path $Desktop 'home-ktv'; $App
```

```powershell
if (Test-Path (Join-Path $App '.git')) { git -C $App pull } else { git clone https://github.com/fason2/home-ktv.git $App }
```

```powershell
Set-Location $App
```

✅ 檢查：見到 `server.js`、`package.json`、`開始KTV.bat` 呢幾個檔案。

```powershell
Get-ChildItem -Name
```

> 如果 clone 嗰陣彈出 GitHub 登入視窗，即係個 repo 未轉做 public，停低話俾用戶知。

---

## 第 5 步：裝套件

```powershell
npm.cmd install
```

> **一定要用 `npm.cmd`**，唔好打 `npm`。PowerShell 嘅執行原則會擋 `npm.ps1`，會出「running scripts is disabled on this system」錯誤。

✅ 檢查：最後一行冇 `ERR!`，同埋有 `node_modules` 資料夾。

```powershell
Test-Path .\node_modules
```

---

## 第 6 步：開 server 同電視播放頁

用新視窗開，咁 PowerShell 唔會被佔住：

```powershell
Start-Process -FilePath (Join-Path $App '開始KTV.bat') -WorkingDirectory $App
```

等 5 秒。會彈出一個叫「Home KTV」嘅黑色視窗，Brave（冇裝 Brave 就用 Chrome）會開一個電視播放頁視窗，即刻自動隨機播歌，右上角有 QR code。喺播放頁撳 `F` 或者 double-click 畫面就會轉全螢幕。

> 如果 Windows 彈防火牆窗問「允許 Node.js 存取」，👤 叫用戶剔「私人網路」再撳「允許」。

✅ 檢查 1：server 有冇行緊（要出包含 `"url":"http://` 嘅 JSON）：

```powershell
Invoke-RestMethod http://localhost:3000/api/info | Select-Object url
```

✅ 檢查 2：QR code 嘅 IP 係咪呢部電腦嘅 Wi-Fi／有線網絡 IP：

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object InterfaceAlias, IPAddress
```

`url` 入面嘅 IP 要同 Wi-Fi 或者 Ethernet 嘅 `IPAddress` 一樣。**如果唔一樣**（例如揀咗 `vEthernet`、WSL、VPN 嘅 IP），就要手動指定：

```powershell
'{ "port": 3000, "host": "請填正確嘅IP" }' | Set-Content -Encoding utf8 (Join-Path $App 'config.json')
```

將「請填正確嘅IP」換做正確 IP（例如 `192.168.1.50`）。然後閂咗「Home KTV」黑色視窗同 Brave（`Alt+F4`），再行一次第 6 步。

✅ 檢查 3：YouTube 搜尋用唔用到（`results` 數量要大過 0）：

```powershell
(Invoke-RestMethod 'http://localhost:3000/api/search?q=eason&ktv=1').results.Count
```

---

## 第 7 步：👤 要用戶喺手機同電視試

叫用戶逐項試，然後話你知每項結果：

1. 電視（或者電腦螢幕）有冇自動播歌？右上角見唔見到 QR code？撳 `F` 轉唔轉到全螢幕？
2. 手機連**同一個 Wi-Fi**，scan QR code，開唔開到點歌頁？
3. 搜一首歌點落去，電視有冇開始播？有冇聲？
   （畫面出「▶ 撳一下開始播放」就用滑鼠撳一下）
4. 手機底部撳 👏🔥❤️，電視有冇飄 emoji？
5. 「歌單」分頁開「🎲 隨機播放」，再試「⏭ 切歌」同「復原」。
6. 播放頁撳 `M`（或者手機「歌單」分頁嘅「電視 MV 模式」），會唔會喺 MV 模式同側欄模式之間轉？
7. 手機底部打彈幕，電視有冇飛字？
8. 閂咗手機瀏覽器再 scan 一次，仲記唔記得個名（唔使再打）？
9. 搜尋頁撳一個歌手，碌到底會唔會自動載入更多歌？
10. 手機搜尋頁撳「EN」，成頁有冇轉做英文？再撳「中文」轉唔轉得返？
11. 手機撳彈幕框旁邊嘅 🥁，揀「掌聲」同「安哥！」，電視有冇聲同彈出嘢？（「安哥！」淨係「叮」一聲 = 部電腦冇中文語音，睇 README「音效板」）

如果播放頁開咗喺電腦 mon，唔係電視，叫用戶撳 `Win + P` 揀「**複製**」，或者撳 `Win + Shift + →` 將視窗搬去電視。

---

## 第 8 步：出問題點處理

| 情況 | 處理方法 |
|---|---|
| 手機開唔到點歌頁 | 再做一次第 2、3 步；確認手機同電腦連緊同一個 Wi-Fi；用第 6 步檢查 2 核對 IP。如果用緊酒店或者公司 Wi-Fi，可能禁止裝置互連，叫用戶改用手機熱點 |
| `Port 3000 已經被佔用` | 之前已經有一個 server 開緊。閂咗舊嘅「Home KTV」視窗，或者行 `Stop-Process -Name node`，然後再行第 6 步 |
| 搜尋出錯（502） | 行 `npm.cmd install youtubei.js@latest`，再重開 server。仍然唔得就報告 |
| 搵唔到 Brave／Chrome | 叫用戶自己用瀏覽器開 `http://localhost:3000/tv`，然後撳 F11 全螢幕 |
| 電視冇聲 | 檢查 Windows 音效輸出係咪揀咗 HDMI／電視（工作列喇叭圖示 → 揀輸出裝置） |

閂 KTV：`Alt+F4` 閂 Brave，再閂「Home KTV」黑色視窗。

---

## 第 9 步：報告格式

用以下格式報告俾用戶：

```
Home KTV Windows 安裝結果
- Node 版本：
- 網絡類型（Private/Public/Domain）：
- 防火牆規則：已建立 / 失敗
- 安裝位置：
- 手機網址（api/info 嘅 url）：
- 搜尋測試結果數量：
- 用戶測試：自動播歌 ✅/❌、QR ✅/❌、全螢幕 ✅/❌、手機點歌 ✅/❌、電視播歌有聲 ✅/❌、emoji ✅/❌、隨機／切歌 ✅/❌、MV／側欄模式 ✅/❌、彈幕 ✅/❌、記住名 ✅/❌、歌手瀏覽同載入更多 ✅/❌、英文界面 ✅/❌、音效板 ✅/❌（人聲：廣東話／其他中文／只有叮）
- 改過嘅設定（例如 config.json）：
- 錯誤訊息（原文）：
```

---

## 之後 update（我喺 Mac 改完 push 之後）

跟 **`UPDATE_WINDOWS.md`** 做，佢會保留歌單同播緊嘅歌，KTV 開緊都可以更新。
