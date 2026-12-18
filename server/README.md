# Macau GP — 联机服务器

一个零依赖的 Node 服务器，为《澳门 GT 杯》加上多人联机。

## 它是怎么工作的

**服务器权威（server authoritative）**：服务器跑全部车辆的物理，每 50 毫秒
广播一次权威快照；客户端只发送自己的输入，并对自己的车做本地预测再被服务器
校正。这样没有人能改速度，也没有人能靠延迟作弊。

关键的一点：**服务器用的就是客户端那份物理代码**。构建时它从游戏包里把赛道
几何和车辆物理原样抽出来，在一个沙箱里跑（`lib/sim.js`）。所以两边对
"这辆车该怎么动"的判断完全一致——这是联机游戏最容易出错、也最难调试的
地方，这里从根上避免了。

## 跑起来

```bash
node server.js
```

然后打开 <http://localhost:8080/multiplayer.html>，给两个浏览器窗口填**同一个
房间码**，各自点「進入比賽」。

## 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `GAME_ROOT` | 上级目录 | 游戏文件所在目录 |
| `LAPS` | `3` | 每场圈数 |

## 目录

```
server.js          HTTP 静态服务 + WebSocket 接入 + 房间管理
lib/sim.js         从游戏包抽取赛道与物理，在 vm 沙箱里跑
lib/extract.js     代码抽取工具
lib/room.js        房间、权威游戏循环、车辆与 AI
lib/ws.js          零依赖 WebSocket 实现（RFC 6455）
public/            联机大厅页面
test/parity.js     验证服务端物理与客户端物理一致
test/wsclient.js   命令行 WebSocket 客户端
test/browser_mp.js 两个真实浏览器同时加入一个房间的端到端测试
```

## 部署

服务器只依赖 Node 内置模块，不需要 `npm install`。丢到任何能跑 Node 18+
的机器上就行：

```bash
GAME_ROOT=/var/www/macau-gp PORT=8080 node server.js
```

用 nginx 反代并配上 wss 就能上公网。**注意**：`GAME_ROOT` 必须指向部署机上
的游戏文件目录，服务器每次启动都会从那里的 `index.html` 读取当前使用的
游戏包版本，所以更新游戏后重启服务器即可。

## 协议

客户端 → 服务器：

```json
{"t":"i","s":0.3,"g":1,"b":0,"hb":false,"ers":false,"rv":false}
```

`s` 转向、`g` 油门、`b` 刹车、`hb` 手刹、`ers` 氮气、`rv` 倒车意图。

服务器 → 客户端：

```json
{"t":"w","id":1,"room":"gp01","lapTotal":3}
{"t":"s","ts":1700000000000,"tk":1234,"cars":[[id,d,x,heading,v,yaw,steer,lap,number],...]}
```

`cars` 是紧凑数组格式（省带宽）。每台车的 `id` 是数字（真人）或字符串（AI）。
