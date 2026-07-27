# 配置参考

## 环境变量

### 域名与网络

| 变量 | 示例 | 说明 |
|---|---|---|
| `ROOT_DOMAIN` | `example.com` | 根域名 |
| `PORTAL_HOST` | `home.example.com` | 登录与导航页 |
| `SHARE_HOST` | `share.example.com` | 分享入口 |
| `DIRECT6_BASE` | `direct6.home.example.com` | IPv6 随机入口后缀 |
| `DIRECT4_BASE` | `direct4.home.example.com` | STUN 随机入口后缀 |
| `GAME_BASE` | `game.example.com` | 游戏串流后缀 |
| `HOST` | `192.168.1.20` | Portal 监听地址 |
| `PORT` | `8180` | Portal 端口 |
| `PORTAL_LAN_URL` | `http://192.168.1.20:8180` | Gateway 可访问的 Portal URL |
| `LAN_PREFIX` | `192.168.1` | 仅支持 `/24`，填写前三段 |
| `DIRECT6_PORT` | `10443` | IPv6 对外 HTTPS 端口 |

### 登录与内部鉴权

这些值由 `npm run init` 生成，不应手工复用：

- `AUTH_PASSWORD_SALT`
- `AUTH_PASSWORD_HASH`
- `AUTH_TOTP_SECRET`
- `AUTH_SESSION_SECRET`
- `HOME_GATEWAY_SECRET`

`PORTAL_HOST` 同时是 WebAuthn RP ID。部署后修改它会使已注册 Passkey 失效。

### 安全开关

| 变量 | 默认值 | 说明 |
|---|---|---|
| `AUTH_ENABLED` | `true` | **默认开启**。只有精确值 `false` 才会关闭认证，关闭后所有管理接口无鉴权暴露，且启动时会打印警告。 |
| `TRUSTED_PROXIES` | `127.0.0.1,::1` | 允许设置 `CF-Connecting-IP` / `X-Forwarded-For` 的对端地址（逗号分隔）。不在列表内的来源一律按真实 socket 地址限流。**填得过宽会让登录限流可被绕过。** |
| `COOKIE_SECURE` | `true` | 会话 Cookie 是否带 `Secure`。默认 `true`，浏览器只在 HTTPS 下保存；如果需要通过局域网 HTTP 直接访问门户，设为 `false`，否则会陷入登录跳转循环。 |
| `PASSKEY_USER_NAME` | `owner` | 注册 Passkey 时认证器上显示的账户名。 |

若 `AUTH_ENABLED` 未显式设为 `false`，而上述任一密钥为空或仍是 `GENERATE_ME`，服务会**拒绝启动**并提示运行 `npm run init`。这是为了避免空密钥仍能签出合法会话 Cookie。

### Cloudflare

| 变量 | 用途 |
|---|---|
| `CF_API_TOKEN` | endpoint 同步脚本修改 DNS |
| `CF_ZONE_ID` | 目标 Zone |
| `CLOUDFLARE_DNS_API_TOKEN` | lego DNS-01 证书签发 |
| `ACME_EMAIL` | ACME 联系邮箱 |

Portal 本身不修改 Tunnel 配置，也不为每个服务创建 DNS。只需预先配置一次通配 Tunnel。

### Lucky

| 变量 | 用途 |
|---|---|
| `LUCKY_BASE_URL` | 带 OpenToken 路径的 API 根地址 |
| `LUCKY_OPEN_TOKEN` | OpenToken 请求头内容 |
| `LUCKY_INTERFACE` | 获取公网 IPv6 的接口，常见为 `br-lan` |
| `LUCKY_STUN_RULE` | STUN 规则名称，默认 `HOMEHTTPS` |

如果不使用 STUN 和游戏串流，可以留空 Lucky Token，但 endpoint 同步脚本与游戏接口会不可用。

## Cloudflare DNS

手工创建：

| 名称 | 类型 | 内容 | Proxy |
|---|---|---|---|
| `home` | CNAME | `<UUID>.cfargotunnel.com` | 开启 |
| `share` | CNAME | `<UUID>.cfargotunnel.com` | 开启 |
| `*` | CNAME | `<UUID>.cfargotunnel.com` | 开启 |

同步脚本创建的 `direct4`、`direct6`、`game` 记录必须关闭 Proxy。

## Cloudflare Tunnel

使用 [config/cloudflared.yml.example](../config/cloudflared.yml.example)。精确域名必须排在通配域名前，否则 Portal 与分享页会错误进入 Gateway。

可以只在 `home.example.com` 前再叠加 Cloudflare Access；不要给整个 `*.example.com` 设置交互式 Access，否则随机 Tunnel 回退和对外分享会被阻断。

## Lucky

### Web 直连

- `HOMEHTTPS`：TCP STUN，目标 `PORTAL_IP:8444`
- IPv6 固定转发：外部 `10443` → `PORTAL_IP:8443`
- 开启对应 IPv6 防火墙规则

### 游戏串流

Portal 会按协议临时创建以下规则：

- Sunshine/Moonlight：TCP `47984,47989-47990,48010`；UDP `47998-48000,48002,48010`
- Steam Remote Play：TCP `27036-27037`；UDP `27031-27036`
- PS5：TCP `9295`；UDP `9296-9297,9302`

## 文件与权限

| 文件 | 建议权限 | 是否提交 |
|---|---:|---|
| `.env` | `600` | 否 |
| `services.json` | `600` | 否 |
| `security-state.json` | `600` | 否 |
| `gateway/nginx/nginx.conf` | `600` | 否，包含 Gateway 密钥 |
| `gateway/certs/direct.key` | `600` | 否 |
| `*.jsonl` | `600` | 否 |

## 运维命令

```bash
npm run check
npm run render
npm run doctor
systemctl --user status home-access-hub
docker compose -f gateway/docker-compose.yml ps
docker exec home-access-gateway nginx -t
./scripts/sync-endpoints.sh
```
