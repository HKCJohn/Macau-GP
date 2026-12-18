# Macau GP · 澳門東望洋 GT3

**[進入遊戲](https://HKCJohn.github.io/Macau-GP/)**　·　[試駕 911 號車的駕駛席](https://HKCJohn.github.io/Macau-GP/?car=911&view=driver)

优化了操作手感（参考极限竞速地平线），增加手动挡、转向辅助等设定

## 聯機

服务端权威的多人竞速：服务器跑全部车辆的物理，20 Hz 广播权威状态，客户端
本地预测再被服务器校正——没有人能改速度，也没有人能靠延迟作弊。

**线上地址：<https://web-production-d09b1c20.up.railway.app/>**

打开就是联机大厅，填同一个房间码就能和朋友同场跑。点「進入比賽」之后把
网址栏里的 `?room=…` 分享出去，对方直接打开就能进同一场比赛。

- 部署方式见 **[DEPLOY.md](DEPLOY.md)**（Railway / Render / Fly.io / 自己的 VPS）
- 服务器代码在 [`server/`](server/)，零 npm 依赖，`node server/server.js` 就能跑
- 整个 18 台车的比赛约占 4.7% 单核

## 目录

```
index.html      游戏本体（单机能玩，也能作为联机入口）
assets/         游戏资源与当前版本的游戏包
server/         联机服务器（Node，零依赖）
Dockerfile      一体化镜像：游戏 + 服务器同源部署
```
