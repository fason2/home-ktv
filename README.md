# 🎤 Home KTV

用 YouTube 做歌源嘅區網點歌系統：一部電腦駁 HDMI 播歌，大家用手機 scan 電視上嘅 QR code 點歌。

- 手機搜尋 YouTube（自動加「KTV」搵伴唱版），亦可以貼 YouTube 連結
- 點歌、⚡ 插隊、刪歌、上移／下移
- ⏸ 暫停、⏭ 切歌、⏹ 停唱（歌單保留，撳 ▶ 繼續）
- 切歌、刪歌、停唱之後 6 秒內可以「復原」
- 📻 自動播歌：一開就隨機播歌，冇人點歌都繼續播；有人點歌即刻讓位（由排行榜、已唱過嘅歌同預設歌單揀）
- 🎬 電視 MV 模式：全畫面 MV，頂部走馬燈顯示下一首，右上角長期有 QR code；可以轉返有歌單 bar 嘅側欄模式
- 🎲 隨機模式：隨機揀下一首，插隊嘅歌照樣最先播
- 👏🔥❤️ 手機撳 emoji，電視畫面會飄出嚟（連埋撳嘅人個名）
- 💬 彈幕：手機打一句（最多 30 字），電視由右飛去左；每部手機每 10 秒最多 3 句
- 🔍 搜尋建議：打字時彈出 YouTube 建議，一撳就搜；搵唔到 KTV 版會自動改搜一般結果
- 📜 搜尋結果碌到底自動載入更多（每次 20 首，最多大約 300 首）；結果會記住，轉分頁、重新開頁面、再搜同一樣嘢都即刻出
- 🌐 手機頁中英切換：撳「EN」／「中文」，每部手機自己記住；電視照舊用中文。文字全部喺 `public/i18n.js`
- 🥁 音效板：手機撳 🥁，揀掌聲、鼓聲、嘭嚓、氣笛、叮、錯、失望、Ta-da，或者「安哥！」「好嘢！」等人聲，電視即刻播兼彈出撳嘅人個名；播嘅時候首歌會細聲少少
- 🎤 唔知唱咩？搜尋頁一開就有歌手清單（廣東歌、新一代、樂隊、國語歌、經典），撳歌手就列出佢嘅 KTV 歌
- 🙋 記住名：第一次打完名，部手機會記住（localStorage + cookie + server 記住部手機），scan 第二次唔使再打；撳搜尋頁右上角個名可以改名
- 🔥 搜尋頁未打字時顯示熱門歌，一撳就點
- ⚠ 點歌前檢查片播唔播得到（年齡限制、唔俾嵌入、已刪除），播唔到嘅會標示出嚟同埋點唔到
- 🏆 排行榜（今晚／歷來，播咗 30 秒先計一次）、🕘 已唱（可以一撳重唱）
- 同一首歌唔可以重複點
- 唔使 API key，唔使裝 app

## 第一次設定（Windows 播歌電腦）

> 想俾 AI agent 幫手裝：將 [WINDOWS_SETUP.md](WINDOWS_SETUP.md) 交俾佢跟住做。之後要更新（KTV 開緊都得，歌單會保留）：將 [UPDATE_WINDOWS.md](UPDATE_WINDOWS.md) 交俾佢。

1. 裝 **Node.js**（LTS 版）：<https://nodejs.org>
2. 攞 code，揀其中一個方法：
   - 有裝 Git：`git clone https://github.com/fason2/home-ktv.git`
   - 冇裝 Git：喺 GitHub 撳 **Code → Download ZIP**，然後解壓
3. Wi-Fi 要設定做 **私人網絡**：設定 → 網路和網際網路 → Wi-Fi → 揀你個網絡 → 網路設定檔類型 → **私人**
4. Double-click **`開始KTV.bat`**
   - 第一次會自動裝套件，要等一陣
   - Windows 防火牆彈窗時撳 **允許**，記得剔「私人網路」

## 每次用

1. Double-click **`開始KTV.bat`**
2. Brave 會開一個電視播放頁視窗，即刻開始自動播歌，右上角有 QR code
3. 大家用手機（要連同一個 Wi-Fi）scan QR code 點歌，點咗即刻播
4. 完場：`Alt+F4` 閂 Brave，再閂黑色 server 視窗

電視頁控制（郁滑鼠會出現工具列，靜止 3 秒自動收埋）：

| 操作 | 快捷鍵 |
|---|---|
| 全螢幕／返視窗 | `F`，或者 double-click 畫面 |
| MV 模式／側欄模式 | `M`（手機「歌單」分頁亦可以轉） |

想一開就係全螢幕：`node server.js --open=fullscreen`（撳 `F11` 返視窗）。

> 如果電視畫面出「撳一下開始播放」，用滑鼠撳一下就得，原因係瀏覽器擋咗自動播放。

## Update

```
git pull
npm install
```

冇用 Git 嘅話，重新 Download ZIP，覆蓋舊檔案就得。`data/` 資料夾入面係排行榜同歌單，唔好刪佢。

## 喺 Mac 開發／測試

```
npm install
npm run dev        # 改 code 會自動重開
```

- 電視頁：<http://localhost:3000/tv>
- 手機：scan 電視頁上嘅 QR code
- Double-click `開始KTV.command` 就會好似 Windows 咁開 Brave 播放頁視窗

## 常見問題

| 問題 | 解決方法 |
|---|---|
| 手機開唔到網頁 | 確認手機同電腦連同一個 Wi-Fi；Windows 網絡要設做「私人」；防火牆要允許 Node.js。酒店或者 party room 嘅 Wi-Fi 可能禁止裝置之間互連，可以改用手機熱點 |
| QR code 個 IP 唔啱 | 抄 `config.example.json` 做 `config.json`，喺 `"host"` 填正確 IP（喺 cmd 打 `ipconfig` 睇） |
| 某首歌播唔到 | 嗰條片唔俾嵌入播放，系統會自動跳過，揀第二個版本就得 |
| 搜尋唔到嘢 | YouTube 可能改咗版，行 `npm update youtubei.js`；期間可以用「貼連結」頂住 |
| 播放頁開咗喺手提電腦個 mon，唔係電視 | 撳 `Win + Shift + ←/→` 將視窗搬去電視，或者將顯示設定改做「複製」 |
| Port 3000 被佔用 | `config.json` 改 `"port"`，例如 `3001` |

## 自動播歌嘅預設歌單

未有排行紀錄時，會由內置嘅熱門 KTV 歌單揀（喺 YouTube 搜「歌名 KTV」）。想用自己嘅歌單，喺 `config.json` 加：

```json
{ "autoplaySongs": ["陳奕迅 富士山下", "張學友 吻別", "Beyond 海闊天空"] }
```

自動播嘅歌唔會計入排行榜同「已唱」。

## 音效板

- 內置音效全部由電視頁即場合成，唔使聲音檔。
- 人聲（安哥、好嘢等）用電腦嘅語音讀。Windows 要有中文語音先讀到：**設定 → 時間與語言 → 語音 → 新增語音 → 中文（香港特別行政區）**，加完重開電視頁。冇中文語音嘅話會用「叮」聲代替。
- 想加自己錄嘅聲：將 mp3／m4a／wav 放入 `sounds` 資料夾，檔名就係掣嘅名（例如 `🙌 阿明口頭禪.mp3`），唔使重開 server。呢啲檔**唔會上 GitHub**，要自己 copy 去 Windows 機。
- 防止變噪音：每部手機 3 秒一次；全場同時最多 2 個聲；氣笛同鼓聲全場 10 秒一次。

## 歌手清單

搜尋頁嘅歌手清單可以喺 `config.json` 自訂：

```json
{ "artists": [
  { "group": "🔥 我哋最愛", "names": ["陳奕迅", "容祖兒", "Beyond"] },
  { "group": "🎤 國語", "groupEn": "🎤 Mandopop", "names": ["周杰倫", "五月天"] }
] }
```

## 技術

Node.js、Express、Socket.IO（即時同步）、YouTube IFrame Player API（播放）、[youtubei.js](https://github.com/LuanRT/YouTube.js)（搜尋）。資料存喺 `data/*.json`。
