# Macau GP · 澳門東望洋 GT3 — 整合版

基于 [Kasonkong/Macau-GP](https://github.com/Kasonkong/Macau-GP) 的整合版本，合并了几个 Fork 的改动：

- [tinchak0207/Macau-GP](https://github.com/tinchak0207/Macau-GP)：环境细节、灯光与雨天路面。
- [HKCJohn/Macau-GP](https://github.com/HKCJohn/Macau-GP)：操作手感、镜头与碰撞回馈。
- [Dinis0404/Macau-GP](https://github.com/Dinis0404/Macau-GP)：线上联机（房间、准备系统、时钟同步开赛、车内后视镜、画质设置）。
- [awa486-nekorin/Macau-GP](https://github.com/awa486-nekorin/Macau-GP)：Driving Foundation V1（240Hz 车辆动力学模块、验证套件、灯光升级、离线载入）。

## 在线游玩

**[進入遊戲](https://HKCJohn.github.io/Macau-GP/)**　·　[試駕 911 號車的駕駛席](https://HKCJohn.github.io/Macau-GP/?car=911&view=driver)

游戏是纯静态网页，不需要安装或构建，GitHub Pages 可以直接托管。

## 多人联机

主仓库的联机方案是**公共 MQTT 消息中转 + 各浏览器本地模拟自己的车**，不需要部署 Node、WebSocket、数据库或任何自己的服务器。

1. 打开在线版，进入车库后点击 **🌐 聯機**。
2. **房主**点「🏠 我是房主」，生成一个 6 位数字房间码。
3. **玩家**点「🎮 我是玩家」，输入同一个房间码加入。
4. 房主可以设置快赛 / 正赛、AI 数量、天气、幽灵车或真实碰撞；玩家选车后点「準備」。
5. 房主点「開始比賽」。已加入的玩家也可以复制带 `?room=房间码` 的邀请链接。

联机细节：

- 最多 8 名真人玩家，其余位置由 AI 补满。
- 通过公共 MQTT Broker 中转房间消息和车辆状态，玩法上不依赖中心物理服务器。
- 每名玩家大约以 15Hz 广播自己的位置、朝向、速度和圈数；其他玩家的车辆通过插值平滑显示。
- 依赖公共 MQTT 服务器和 CDN；没有网络、公共服务器不可用或校园/公司网络封锁时，联机可能不可用，单机不受影响。
- 房间无账号、无密码，知道房间码的人都可以加入；房间状态也不保存在服务器上。

## 操作

| 电脑按鍵 | 功能 |
| --- | --- |
| W 或 ↑ | 加速 |
| S 或 ↓ | 煞車，停定後按住倒車 |
| A、D 或 ←、→ | 左右轉向 |
| F ／ C ／ V | 駕駛席切換 ／ 輪換鏡頭 ／ 追拍 |
| B ／ J | 切換天氣 ／ 車內手動掃雨刷 |
| P ／ R | 暫停 ／ 重置車輛並加時 3 秒 |

手机建议横向游玩：左侧控制方向，右侧控制油门和刹车。首次载入需要下载约 40 MB 游戏资源。

联机模式中，房主可设置的部分按键见车库的设置面板；`Esc` 可暂停或关闭弹窗。

## 本地运行

- 直接双击 `index.html`：单机模式可用，使用 `assets/packs/` 中的离线资源包（必须保留 `assets/` 和 `assets/packs/` 文件夹）。
- 联机模式需要 HTTP(S) 环境和可访问的公共 MQTT Broker，建议使用上面的 GitHub Pages 在线地址，或在仓库根目录启动任意静态网页服务器后访问。

```bash
# 任选其一，在仓库根目录启动静态服务器
python -m http.server 8080
npx serve .
```

## 目录

```text
index.html                  页面入口、资源载入和 SRI 清单
assets/guia-*.js            游戏主脚本
assets/macau-mp-r5.js       联机插件（MQTT 房间、状态同步、后视镜等）
assets/driving/             240Hz 车辆动力学与驾驶反馈模块
assets/packs/               供 file:// 离线模式使用的资源包
assets/*.json               在线模式使用的原始资源
environment/                环境与天气渲染扩展
tests/                      物理与回归验证脚本
tools/                      离线资源包、SRI 同步与验证工具
```

## 说明

- 这是非官方模拟赛车游戏；赛道、车辆和音效经过游戏化处理，部分车款使用相近车型的录音。模型及音效来源可在车库的署名页查看。
- 环境贴图来自 Poly Haven（CC0）。
- 修改了被 SRI 覆盖的脚本后，运行 `node tools/sync-sri.mjs` 重新生成 `index.html` 中的完整性哈希。
