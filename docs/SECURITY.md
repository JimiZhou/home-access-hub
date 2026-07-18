# 安全模型

## 信任边界

Portal 是授权中心，Gateway 是数据面。Gateway 不相信主机名本身，每次请求都通过内部密钥调用 Portal 校验临时 Cookie。内网服务仍应保留自己的账号、权限和审计机制。

## 已实现的防护

- 密码使用 PBKDF2-SHA256 哈希，配合 TOTP
- Passkey 要求用户验证
- 登录和分享验证码有限速
- 临时别名包含 128 位随机量
- launch token 一次性使用
- access Cookie 为 `HttpOnly`、`Secure`、`SameSite=Lax`
- 临时入口具有最长时间与空闲失效
- Nginx 在进入 Portal 审计前过滤不符合格式的域名
- 服务目标只允许 HTTP/HTTPS RFC1918 私网地址
- 重要事件写入本地审计日志，可推送 Webhook

## 必须由部署者完成

- 给 Portal 主机、路由器和 Cloudflare 账号启用强认证
- 限制 `.env`、证书私钥、状态文件和日志权限
- 定期轮换 Cloudflare Token 与 Lucky OpenToken
- 只开放 `10443`、STUN 动态端口及明确启用的游戏端口
- 保持 Node、Docker、Nginx、cloudflared、OpenWrt 和 Lucky 更新
- 为 NAS 和 Web 服务本身启用认证
- 将 Webhook 发送到可信 HTTPS 地址

## Cloudflare Access

可以为 `home.example.com` 增加 Cloudflare Access 作为 Portal 外层认证。不要默认保护根域通配入口，否则：

- 随机 Tunnel fallback 会要求再次交互认证
- 分享接收者无法仅凭分享验证码访问
- 某些 WebSocket 或原生客户端可能失败

Portal 自带登录是所有路径统一的基础认证。

## STUN 风险

STUN 映射会把家庭公网 IPv4 端口暴露到互联网。攻击者即使知道 IP 与端口，仍需通过随机主机格式、一次性 token 和 Cookie，但 Nginx、TLS 与 Portal 必须持续运行。不要把 Gateway 改为按固定域名直接代理。

## IPv6 风险

公网 IPv6 不经过 NAT。安全依赖路由器防火墙和 Gateway 授权。只允许 Gateway 所需端口，不要对整个家庭网段放行入站。

## 游戏串流风险

游戏协议不是 HTTP，无法使用 Gateway 鉴权。临时转发开放期间，安全依赖 Steam、Sunshine、PS5 等协议自身的配对与认证。建议：

- 最短开放时间
- 使用后立即关闭
- 不复用弱 PIN
- 查看 Lucky 日志和 Portal Webhook

## 日志隐私

日志可能包含客户端 IP、User-Agent、服务 ID、域名和流量统计。不要提交日志，不要公开 Webhook payload，按实际需要制定保留周期。

## 事件响应

1. 停止 Gateway：`docker compose -f gateway/docker-compose.yml down`
2. 停止 Portal：`systemctl --user stop home-access-hub`
3. 删除路由器临时转发
4. 轮换 Lucky、Cloudflare、Gateway 和 Session 密钥
5. 检查 `security-audit.jsonl` 与 `gateway/logs/access.jsonl`
6. 重新运行 `npm run render` 后再启动
