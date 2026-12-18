# 把《澳门 GT 杯》联机版部署到公网

服务器是**自包含**的：一个 Node 进程同时提供游戏页面和 WebSocket，所以两者
永远同源——不用配 CORS，不用操心 `wss://` 混用问题。

```
用户浏览器 ──https──> /multiplayer.html   (大厅)
          ──https──> /index.html?room=X  (游戏)
          ──wss────> /ws?room=X          (权威状态 20Hz)
```

容器镜像里只装两样东西：游戏文件（`index.html` + `assets/`）和服务器
（`server/`）。镜像约 40 MB。

---

## 一、Railway（推荐，5 分钟）

1. 打开 <https://railway.app>，用 GitHub 账号登录
2. 点 **New Project → Deploy from GitHub Repo**，选 `HKCJohn/Macau-GP`
3. Railway 读到仓库根目录的 `railway.json`，会自动用 `Dockerfile` 构建
4. 部署完成后，点 **Networking → Generate Domain**，拿到 `https://xxx.up.railway.app`
5. 打开 `https://xxx.up.railway.app/` 就是大厅，把这个链接发给朋友

不需要设置任何环境变量，`Dockerfile` 里已经写好了。

> 免费额度用完后 Railway 会要求绑卡。若不想绑卡，用下面的 Render。

## 二、Render（不绑卡）

1. 打开 <https://render.com>，用 GitHub 账号登录
2. **New → Blueprint**，选 `HKCJohn/Macau-GP`
3. Render 读到 `render.yaml`，直接建服务
4. 部署完给你 `https://xxx.onrender.com`

**注意**：Render 免费版闲置 15 分钟会休眠，第一个访问的人要等约 30 秒唤醒。
比赛开始前让一个人先打开链接把服务叫醒。

## 三、Fly.io（有 VPS 味的一档）

```bash
fly launch --no-deploy --copy-config     # 用仓库里的 fly.toml
fly deploy
fly ips allocate 2                       # 分配公网 IP
fly ips attach <ip>                      # 绑到服务
```

`fly.toml` 里 `auto_stop_machines = "stop"`，闲时自动停机省费用。

## 四、自己的 VPS（最稳）

```bash
# 把仓库 clone 下来
git clone https://github.com/HKCJohn/Macau-GP.git
cd Macau-GP

# 用 Docker
docker build -t macau-gp .
docker run -d --name macau-gp -p 8080:8080 --restart always macau-gp

# 或者不用 Docker（只要 Node 18+）
GAME_ROOT=$PWD PORT=8080 node server/server.js
```

再用 nginx 反代并配好 `wss`：

```nginx
server {
    listen 443 ssl http2;
    server_name gp.example.com;

    ssl_certificate     /etc/letsencrypt/live/gp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gp.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;      # WebSocket 必需
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 600s;
    }
}
```

想让它开机自启，把 Node 那条写成 systemd 服务：

```ini
# /etc/systemd/system/macau-gp.service
[Unit]
Description=Macau GP multiplayer
After=network.target

[Service]
WorkingDirectory=/opt/Macau-GP
Environment=GAME_ROOT=/opt/Macau-GP
Environment=PORT=8080
ExecStart=/usr/bin/node server/server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now macau-gp
```

## 五、临时公网地址（零账号，1 分钟）

不想注册任何平台？在本机跑：

```bash
cd server
node tunnel.js
```

它会启动服务器并通过 Cloudflare 隧道给出一个 `https://xxx.trycloudflare.com`
地址，谁都能打开。**代价**：服务器跑在这台电脑上，电脑关了就没了，而且每次
重启地址都会变。当临时联机很好用，长期开赛请用上面的方案。

---

## 部署完怎么验证

```bash
# 1) 服务活着吗
curl https://你的地址/health
# {"ok":true,"rooms":0,"uptime":42}

# 2) 现在有哪些房间在跑
curl https://你的地址/api/rooms

# 3) 真的能联机吗（开两个浏览器，同一房间码）
node server/test/browser_mp.js https://你的地址
```

第三条会拉起两个真实浏览器进同一个房间，检查双方是否互相看得见对方的车、
有没有 JS 报错。

## 需要注意的

- **更新游戏后**：服务器每次启动都从 `GAME_ROOT/index.html` 读取当前游戏包
  版本，所以更新游戏后**重启服务器**即可，不用改任何配置。
- **CPU**：一整场 18 台车的比赛约占 **4.7% 单核**，免费的小机器同时开十几个
  房间没问题。
- **房间码**：不区分大小写，最多 16 个字符。房间空了会自动回收。
- **服务器关停**：收到 SIGTERM 会给所有客户端发一条 `x` 消息，让它们提示
  「伺服器關閉」而不是默默卡住。
