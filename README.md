# Home Access Hub

![Home Access Hub 路径测速、访问统计与内网服务导航界面](docs/assets/dashboard.png)

[English](README.en.md) · [架构说明](docs/ARCHITECTURE.md) · [配置参考](docs/CONFIGURATION.md) · [安全说明](docs/SECURITY.md)

一个面向家庭自托管环境的智能远程访问入口。浏览器会测量 **IPv6 直连、STUN IPv4 直连、Cloudflare Tunnel** 三条路径的实际延迟，并优先使用最快的可用路径访问 NAS、相册、媒体库、终端等内网 Web 服务。

它不是 VPN，也不要求客户端安装 Tailscale。入口使用随机域名、一次性启动令牌、短时访问 Cookie 和空闲失效机制，并保留访问审计日志。

## 功能

- IPv6 / STUN IPv4 / Cloudflare Tunnel 自动测速与回退
- 密码 + TOTP 登录，以及 iPhone / Android / 桌面 Passkey
- 自动扫描家庭 `/24` 网段，预览并分类添加 Web 服务
- 随机临时入口，不暴露固定服务域名
- 包装已有 NAS/Web 分享链接，提供验证码与次数限制
- Steam Remote Play、Sunshine/Moonlight、PS5 串流端口临时开放
- 访问次数、路径流量、安全日志与 Webhook 通知
- 明暗主题和移动端界面

## 网络结构

```mermaid
flowchart LR
  C["外网浏览器"] --> P["home.example.com\nCloudflare Tunnel"]
  P --> A["Portal :8180\n登录、测速、临时授权"]
  C -->|"IPv6 :10443"| R6["家庭路由器 IPv6"]
  C -->|"STUN 动态端口"| R4["运营商 NAT / Lucky STUN"]
  C -->|"Tunnel 回退"| T["*.example.com\nCloudflare Tunnel"]
  R6 --> G["Nginx Gateway"]
  R4 --> G
  T --> G
  G -->|"auth_request"| A
  G --> S["内网 Web 服务"]
```

详细数据流见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 软硬件依赖

### 必需

- 一个已托管到 Cloudflare DNS 的域名
- 一台家庭 Linux 主机或 VM：建议 2 核、512 MB 以上内存
- Node.js 22 或更高版本
- Docker 与 Docker Compose
- `cloudflared`
- 家庭路由器可将端口转发到上述主机

### 推荐

- OpenWrt 路由器
- Lucky 大吉，开启 OpenToken API
- 运营商公网 IPv6
- 能通过 STUN 建立稳定 TCP 映射的 IPv4 NAT

没有 IPv6 或 STUN 时仍可只使用 Cloudflare Tunnel，但大文件传输性能取决于 Tunnel 路径。

## 快速部署

### 1. 安装代码

```bash
git clone https://github.com/YOUR_NAME/home-access-hub.git
cd home-access-hub
npm ci
```

### 2. 初始化本地配置

不要把密码直接写进命令历史：

```bash
read -s ADMIN_PASSWORD
export ADMIN_PASSWORD
npm run init -- \
  --domain example.com \
  --portal-ip 192.168.1.20 \
  --lan-prefix 192.168.1
unset ADMIN_PASSWORD
```

脚本会生成 `.env`、密码哈希、TOTP 密钥、会话密钥、Gateway 密钥、运行数据文件和 Nginx 配置。请立即把终端输出的 TOTP URI 加入认证器。

### 3. 填写 Cloudflare 与 Lucky

编辑 `.env`：

```dotenv
CF_API_TOKEN=your_dns_token
CF_ZONE_ID=your_zone_id
LUCKY_BASE_URL=http://192.168.1.1:16601/your-open-path
LUCKY_OPEN_TOKEN=your_open_token
CLOUDFLARE_DNS_API_TOKEN=your_dns_challenge_token
```

Cloudflare API Token 最小权限建议为目标 Zone 的 `DNS:Edit` 与 `Zone:Read`。Lucky OpenToken 只保存在 `.env`，不要提交到 Git。

### 4. 配置 Cloudflare Tunnel

复制 [config/cloudflared.yml.example](config/cloudflared.yml.example)，替换 Tunnel UUID、域名和家庭主机 IP。Ingress 顺序必须是：

1. `home.example.com` → Portal `:8180`
2. `share.example.com` → Portal `:8180`
3. `*.example.com` → Gateway `:8181`
4. 最终 `http_status:404`

同时创建 `home`、`share` 和根域通配符的 proxied CNAME 到 Tunnel。不要把 `direct4`、`direct6` 记录设为 proxied。

### 5. 配置 Lucky 和路由器

- 创建名为 `HOMEHTTPS` 的 TCP STUN 转发：目标为家庭主机 `8444`
- 创建 IPv6 TCP 转发：公网 `10443` → 家庭主机 `8443`
- 确认 IPv6 防火墙仅开放所需端口
- 如果需要游戏串流，允许 Portal 通过 Lucky OpenToken 临时创建 IPv6 端口转发

不同 Lucky 版本的界面名称可能不同，关键是 STUN 规则能在 API 中返回 `PublicAddr`。

### 6. 申请直连证书并启动

```bash
chmod +x gateway/renew-cert.sh scripts/*.sh
./gateway/renew-cert.sh
docker compose -f gateway/docker-compose.yml up -d
./scripts/install-service.sh
./scripts/sync-endpoints.sh
npm run doctor
```

建议按 [config/cron.example](config/cron.example) 定时同步 IPv6/STUN 端点和续期证书。

## DNS 结果

同步脚本会维护以下未代理记录：

| 记录 | 用途 |
|---|---|
| `v6.example.com AAAA` | 当前家庭公网 IPv6 |
| `*.direct6.home.example.com AAAA` | IPv6 随机入口 |
| `*.game.example.com AAAA` | 游戏串流域名 |
| `*.direct4.home.example.com A` | STUN 公网 IPv4 |
| `_stun.home.example.com TXT` | STUN 动态端口和探测主机 |

## 安全提示

- 随机域名不是唯一安全边界；Gateway 还会校验一次性令牌和访问 Cookie。
- 未匹配 `h` + 32 位十六进制格式的主机名会在 Nginx 直接返回 404。
- `.env`、运行状态、日志、证书和服务清单默认不会被 Git 跟踪。
- 游戏串流不是 HTTP，无法使用 Portal 的 Cookie 鉴权，应只短时开启并依赖协议自身认证。
- 不建议直接公开路由器后台、数据库或无认证管理接口。

部署前请完整阅读 [docs/SECURITY.md](docs/SECURITY.md)。

## Agent / LLM 部署

仓库提供 [AGENTS.md](AGENTS.md)、[llms.txt](llms.txt) 和 [docs/AGENT_DEPLOYMENT.md](docs/AGENT_DEPLOYMENT.md)。支持读取仓库的 Agent 应先读这些文件，再按可验证步骤部署，禁止读取或输出真实密钥。

## 开发

```bash
npm run check
npm run render
npm run doctor
```

## License

[MIT](LICENSE)

准备公开发布时请按 [docs/PUBLISHING.md](docs/PUBLISHING.md) 做最后检查。
