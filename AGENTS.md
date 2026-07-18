# Agent Instructions

本仓库用于部署会暴露家庭网络入口的安全敏感服务。Agent 必须遵循以下规则。

## 阅读顺序

1. `README.md`
2. `docs/ARCHITECTURE.md`
3. `docs/SECURITY.md`
4. `docs/CONFIGURATION.md`
5. `docs/AGENT_DEPLOYMENT.md`
6. `.env.example`

## 安全约束

- 永远不要输出、提交、复制或总结 `.env`、OpenToken、Cloudflare Token、TOTP、Cookie、证书私钥和运行状态。
- 不读取 `.gitignore` 已排除的日志、证书、状态或备份，除非用户明确要求诊断对应文件。
- 不把真实域名、IP、邮箱、Token 或 Tunnel UUID写入受 Git 跟踪的文件。
- 不关闭 Nginx 动态别名格式过滤，不把固定服务域名直接代理到内网服务。
- 不自动开放游戏串流端口进行测试。
- 不执行 Cloudflare、Lucky、DNS、端口转发或防火墙写操作，除非用户明确授权部署。
- 验证输出只报告字段是否配置，不回显字段值。

## 修改要求

- 网络相关值必须来自环境变量或运行时配置 API。
- 新增状态文件时同步加入 `.gitignore`，权限应为 `0600`。
- 新增外部入口时必须记录审计事件、说明过期机制并更新 `docs/SECURITY.md`。
- UI 修改必须支持明暗主题、键盘操作和移动端。
- 不加入与核心功能无关的框架或依赖。

## 验证

至少执行：

```bash
npm run check
npm run render
npm run doctor
docker compose -f gateway/docker-compose.yml config
docker run --rm -v "$PWD/gateway/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" -v "$PWD/gateway/certs:/certs:ro" nginx:1.29-alpine nginx -t
```

证书尚未配置时，最后一步可以标记为“等待证书”，但不能伪造成功。

## 部署完成条件

只有在 `docs/AGENT_DEPLOYMENT.md` 的阶段检查全部通过后，才能告知用户部署完成。涉及 DNS、Cloudflare Tunnel、Lucky 或防火墙的人工步骤必须明确列为未完成项。
