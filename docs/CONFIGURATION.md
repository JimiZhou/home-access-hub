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
