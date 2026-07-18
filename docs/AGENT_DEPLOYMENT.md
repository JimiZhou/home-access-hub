# Agent 自动部署手册

本文给能够读取仓库并执行命令的 LLM/Agent 使用。每个阶段都包含输入、动作、验证和停止条件。

## 0. 前置确认

向用户确认但不要在聊天中要求 Token 明文：

- 根域名
- Portal 家庭主机 IPv4
- `/24` LAN 前三段
- Cloudflare Zone 与 Tunnel 已创建
- Lucky 是否已安装并启用 OpenToken
- 是否具有公网 IPv6
- 是否启用 STUN 和游戏串流

如果没有 Lucky，继续部署 Tunnel-only 模式，并把 STUN/游戏标记为禁用。

## 1. 本地初始化

```bash
npm ci
read -s ADMIN_PASSWORD
export ADMIN_PASSWORD
npm run init -- --domain DOMAIN --portal-ip PORTAL_IP --lan-prefix LAN_PREFIX
unset ADMIN_PASSWORD
```

验证：

- `.env` 存在且权限为 `600`
- `services.json`、状态文件存在且未被 Git 跟踪
- `gateway/nginx/nginx.conf` 已渲染
- `deploy/home-access-hub.service` 已渲染
- TOTP URI 已由用户安全保存

停止条件：密码短于 12 位、域名无效、目标文件已存在但用户未授权覆盖。

## 2. 配置外部凭据

让用户直接在主机上编辑 `.env`，Agent 只检查字段是否为空：

- `CF_API_TOKEN`
- `CF_ZONE_ID`
- `CLOUDFLARE_DNS_API_TOKEN`
- `LUCKY_BASE_URL`（可选）
- `LUCKY_OPEN_TOKEN`（可选）

运行 `npm run doctor`。不要用 `cat .env`，不要把失败值回显。

## 3. Cloudflare Tunnel

根据 `config/cloudflared.yml.example` 配置：

```text
PORTAL_HOST -> http://PORTAL_IP:8180
SHARE_HOST  -> http://PORTAL_IP:8180
*.ROOT_DOMAIN -> http://PORTAL_IP:8181
fallback -> http_status:404
```

确认 DNS 中 `home`、`share`、`*` 为 proxied CNAME。不要把 direct4/direct6 设为 proxied。

验证：`https://PORTAL_HOST/healthz` 返回 JSON，未知固定域名在 Gateway 返回 404。

## 4. Lucky 与路由器

如果启用 STUN：

1. 建立 TCP STUN 规则 `HOMEHTTPS`。
2. 内部目标为 `PORTAL_IP:8444`。
3. API `/api/stunrulelist` 中该规则必须含有效 `PublicAddr`。

如果启用 IPv6：

1. 外部 TCP `10443` 转发到 `PORTAL_IP:8443`。
2. 防火墙仅允许该端口。
3. Lucky 指定接口存在公网 IPv6。

不要为测试自动开启游戏端口。

## 5. 证书和 Gateway

```bash
./gateway/renew-cert.sh
npm run render
docker compose -f gateway/docker-compose.yml up -d
docker exec home-access-gateway nginx -t
```

验证：

- `gateway/certs/direct.crt` 与 `direct.key` 存在
- 私钥权限为 `600`
- Gateway 容器运行
- `8443` 与 `8444` 在家庭主机监听

## 6. Portal

```bash
./scripts/install-service.sh
systemctl --user status home-access-hub.service --no-pager
curl -fsS http://PORTAL_IP:8180/healthz
```

验证 Portal 为 active，健康检查为 200。

## 7. 同步端点

```bash
./scripts/sync-endpoints.sh
```

仅报告是否成功和变更记录数量，不输出公网地址。通过 DNS 查询确认：

- direct6 wildcard 有 AAAA
- direct4 wildcard 有 A
- STUN TXT 包含有效端口 JSON
- 以上记录未代理

## 8. 端到端验证

从外部网络完成：

1. Portal 登录
2. 注册 Passkey
3. 三路径延迟显示
4. 添加一个带认证的测试服务
5. 点击连接并确认生成随机入口
6. 未知固定域名返回 404
7. 安全日志记录成功连接但不会被未知域名扫描刷屏
8. 删除测试服务

不要使用路由器后台或数据库作为公开测试目标。

## 9. 定时任务

根据 `config/cron.example` 配置 endpoint 同步和证书续期。验证 cron 使用绝对路径，日志目录不被 Git 跟踪。

## 完成报告模板

```text
已完成：本地初始化 / Gateway / Portal / Tunnel / DNS 同步 / 健康检查
未启用：STUN（如适用）/ 游戏串流（如适用）
需要用户完成：外网登录、Passkey 注册、真实服务验证
安全检查：未输出密钥，Git 无敏感文件，未知域名返回 404
```
