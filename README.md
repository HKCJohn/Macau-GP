# Macau GP · 澳門東望洋 GT3 — HKCJohn Fork

基于 [Kasonkong/Macau-GP](https://github.com/Kasonkong/Macau-GP) 的浏览器赛车游戏，整合了社区的几个主要改动：

- [tinchak0207/Macau-GP](https://github.com/tinchak0207/Macau-GP)：环境细节与雨天路面渲染。
- [HKCJohn/Macau-GP](https://github.com/HKCJohn/Macau-GP)：操作手感、镜头与碰撞回馈。
- [Dinis0404/Macau-GP](https://github.com/Dinis0404/Macau-GP)：线上联机（房间、准备系统、时钟同步开赛、车内后视镜、画质与按键设置）。

本 Fork 没有合并 awa486-nekorin 的 Driving Foundation 物理模块与离线加载改造。

## 在线游玩

**[進入遊戲](https://HKCJohn.github.io/Macau-GP/)**　·　[試駕 911 號車的駕駛席](https://HKCJohn.github.io/Macau-GP/?car=911&view=driver)

游戏是纯静态网页，不需要安装或构建，GitHub Pages 直接托管。

## 多人联机

联机采用**公共 MQTT 消息中转 + 各浏览器本地模拟自己的车**，不需要自己部署 Node、WebSocket、数据库或服务器。

1. 打开在线版，进入车库后点击底部工具栏的 **聯機**。
2. **房主**点「🏠 我是房主」，生成 6 位数字房间码。
3. **玩家**点「🎮 我是玩家」，输入同一个房间码加入。
4. 双方按提示确认专属昵称。房主可以在房间卡片中设置快赛 / 正赛、AI 数量、天气、幽灵车或真实碰撞；玩家选车后点右下角「準備」。
5. 全员准备后，房主点「開始比賽」并确认发车。也可以复制带 `?room=房间码` 的邀请链接给朋友。

说明：

- 最多 8 名真人玩家，其余位置由 AI 补满。
- 通过公共 MQTT Broker 中转房间消息和车辆状态；依赖公共 MQTT 服务器及 CDN，网络不可用时单机模式不受影响。
- 每名玩家约 15Hz 广播位置、朝向、速度、圈数等状态，其他玩家的车辆通过插值平滑显示。
- 房间没有账号和密码，知道房间码的人都可以加入；房间状态不保存在服务器上。

## 操作

| 电脑按鍵 | 功能 |
| --- | --- |
| W／S | 加速／煞車，停定後按住倒車 |
| A／D | 左右轉向 |
| 方向鍵（按住） | 按住臨時查看側面／車頭／斜角，鬆開瞬間回正；按住相鄰方向時平滑過渡 |
| Space／Shift | 手煞漂移 |
| C／F／V | 切換駕駛視角（可在設定中改鍵）／駕駛席／追拍 |
| B／Shift+B | 切換天氣／返回上一種 |
| J／M | 車內手動掃雨刷／車內後視鏡 |
| P／Esc／R | 暫停或繼續／重置車輛並加時 3 秒 |
| E／Q | 手動變速箱模式下升檔／降檔 |

手機建議橫向遊玩：左邊控制方向，右邊控制油門和煞車。首次載入需要下載約 40 MB 遊戲資源。

## 設定入口

- 底部 **⚙ 設置**：畫質、視角／計分表／後視鏡快捷鍵。
- 底部 **輔助**：轉向、抓地、變速箱、ABS／TC 等駕駛與輔助設定。
- 底部 **聯機**：建立或加入多人房間。

## 本地運行

聯機需要 HTTP(S) 環境，請使用 GitHub Pages 在線地址，或在倉庫根目錄啟動任意靜態網頁伺服器：

```bash
python -m http.server 8080
```

然後打開 `http://localhost:8080/`。直接雙擊 `index.html` 的 `file://` 模式不在本 Fork 支援範圍內。

## 目錄

```text
index.html                  頁面、樣式、遊戲載入入口
assets/guia-9aa265adc620.js 遊戲主腳本
assets/macau-mp-r5.js       聯機插件（MQTT 房間、狀態同步、後視鏡等）
assets/*.json               車輛、賽道、音效等資源
environment/                環境與天氣渲染擴展
Macau-GP-QR.png             遊戲二維碼
```

## 說明

- 這是非官方模擬賽車遊戲；賽道、車輛和音效經過遊戲化處理，部分車款使用相近車型的錄音。模型及音效來源可在車庫的署名頁查看。
- 環境貼圖來自 Poly Haven（CC0）。
- 修改 `assets/guia-9aa265adc620.js` 後，需要同步更新 `index.html` 中它對應的 SRI 完整性哈希。
- 碰撞會產生方向性鏡頭衝擊、短暫 FOV 抖動、暖色邊緣閃光、車身凹痕、分層金屬撞擊聲與高溫火花；擦牆時會持續冒出火星並有摩擦聲。
