# 架构与数据流

## 组件

| 组件 | 默认端口 | 作用 |
|---|---:|---|
| Portal (`server.mjs`) | `8180` | 登录、Passkey、服务管理、扫描、测速、分享、审计 |
| Nginx Gateway | `8443` | IPv6 HTTPS 入口 |
| Nginx Gateway | `8444` | STUN IPv4 HTTPS 内部目标 |
| Nginx Gateway | `8181` | Cloudflare Tunnel 回退源站 |
| Lucky | 路由器自定义 | STUN、端口转发、IPv6 游戏串流规则 |
| cloudflared | 出站连接 | Portal、分享页和随机 Tunnel 入口 |

## 三条访问路径

### IPv6 直连

1. `*.direct6.home.example.com` 解析到家庭公网 IPv6。
2. 客户端访问固定公网端口 `10443`。
3. 路由器转发到 Gateway `8443`。
4. Gateway 调用 Portal `/api/gateway/authorize` 校验随机别名和 Cookie。
5. 通过后 Gateway 代理到服务的私网 URL。

这是最适合大文件和低延迟访问的路径，但客户端网络必须支持 IPv6。

### STUN IPv4 直连

1. Lucky 维护 TCP NAT 映射，并从 API 暴露公网 IPv4 与动态端口。
2. 同步脚本将 IPv4 写入 `*.direct4.home.example.com`，将端口写入 TXT。
3. 客户端读取 Portal 的 STUN endpoint API，再访问动态公网端口。
4. NAT 映射将流量送到 Gateway `8444`，后续鉴权与 IPv6 相同。

公网端口可能变化，因此禁止把端口写死在客户端或 DNS A 记录中。

### Cloudflare Tunnel 回退

1. 随机入口为 `h<32-hex>.example.com`。
2. Cloudflare 通配 DNS 和 Tunnel ingress 将请求送到 Gateway `8181`。
3. Gateway 使用同一套 Portal 授权机制，再访问内网服务。

Tunnel 仅作为兼容性回退，不承担固定服务域名的直接暴露。

## 临时授权

1. 已登录用户点击连接。
2. Portal 创建 `h` + 32 位十六进制别名和一次性 launch token。
3. 浏览器访问 `/_home/open/<token>`。
4. Portal 消耗一次性 token，设置 `HttpOnly + Secure + SameSite=Lax` Cookie。
5. 后续请求由 Gateway `auth_request` 调用 Portal 校验。
6. 别名达到最长时间或空闲时间后失效。

Nginx 只允许严格匹配随机格式的主机进入授权流程，未知或历史域名直接 404，以避免扫描放大审计日志。

## 服务发现

Portal 并发探测 `LAN_PREFIX.1-254` 的常见 Web 端口，随后在家庭主机上读取有限长度的首页元数据。扫描只接受 RFC1918 IPv4 地址，不允许代理任意公网 URL。

## 智能分享

项目不复制文件。用户先在 NAS 或 Web 应用中生成原生分享路径，再由 Portal 包装为：

- 随机分享 ID
- 独立验证码
- 有效期、空闲期和最大验证次数
- 三路径测速和临时随机入口

原服务仍负责文件权限和实际下载。

## 游戏串流

Steam、Sunshine 和 PS5 使用非 HTTP 固定端口，无法复用 Gateway Cookie。Portal 通过 Lucky 临时创建 IPv6 TCP/UDP 转发，并在到期后删除。该路径应被视为独立高风险功能。
