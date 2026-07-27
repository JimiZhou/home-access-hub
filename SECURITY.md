# 安全策略 / Security Policy

## 报告漏洞 / Reporting a Vulnerability

请**不要**通过公开 Issue 报告安全漏洞。

请使用 GitHub 的 [Private vulnerability reporting](https://github.com/JimiZhou/home-access-hub/security/advisories/new) 提交。请尽量包含：

- 受影响的文件与代码路径
- 复现步骤或 PoC
- 影响评估（是否需要认证、是否可远程触发）

我会在 7 天内回复确认，并在修复后于 Release Notes 中致谢（可匿名）。

---

Please do **not** report security issues through public issues. Use
[private vulnerability reporting](https://github.com/JimiZhou/home-access-hub/security/advisories/new)
instead, including the affected code path, reproduction steps, and whether the
issue is remotely triggerable or requires authentication. Expect an
acknowledgement within 7 days.

## 支持范围 / Supported Versions

只有 `main` 分支的最新提交会收到安全修复。

Only the latest commit on `main` receives security fixes.

## 威胁模型 / Threat Model

本项目把内网 Web 服务暴露到公网，因此以下几点是设计上的**安全边界**，部署前请确认：

This project deliberately exposes LAN services to the public internet. The
following are load-bearing security boundaries:

| 边界 / Boundary | 说明 / Notes |
| --- | --- |
| `AUTH_ENABLED` | 默认开启。设为 `false` 会移除全部认证，仅限隔离网络使用。<br>Defaults to on. Setting `false` removes all authentication. |
| `AUTH_SESSION_SECRET` | 会话 Cookie 的签名密钥。为空或为占位符时服务拒绝启动。<br>Signs the session cookie; the server refuses to start if unset. |
| `HOME_GATEWAY_SECRET` | nginx 与门户之间的共享密钥，保护 `/api/gateway/authorize`。<br>Shared secret protecting the gateway authorize endpoint. |
| `TRUSTED_PROXIES` | 只有列表内的对端地址才会被采信 `CF-Connecting-IP` / `X-Forwarded-For`。设置过宽会让限流可被绕过。<br>Only these peers may set forwarding headers; too broad a list makes rate limits bypassable. |
| `ALLOWED_ORIGIN` | 所有写接口的 CSRF 防护依赖该值。<br>All write endpoints rely on this for CSRF protection. |
| 服务目标地址 / Service targets | 仅接受私网 IPv4 **字面量**（以及 `localhost`），主机名一律拒绝，以阻断 SSRF 与 DNS rebinding。<br>Only private IPv4 literals are accepted; hostnames are rejected to block SSRF and DNS rebinding. |

## 部署建议 / Hardening Checklist

- 用 `npm run init` 生成密钥，不要手写 `.env`。
- 保持 `.env`、`security-state.json`、`services.json` 权限为 `600`。
- 尽早注册 Passkey，减少对密码 + TOTP 的依赖。
- 启用 Webhook 通知，以便及时看到 `login_totp_failed`、`gateway_unauthorized` 等告警。
- 在 GitHub 仓库启用 Secret scanning、Dependabot alerts 与分支保护。
- 仅在确有需要时开启游戏串流端口，会话最长 12 小时且会自动关闭。
