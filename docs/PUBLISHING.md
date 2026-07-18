# 发布到 GitHub

发布前在干净目录执行：

```bash
npm ci
npm run check
```

确认以下命令没有输出真实配置：

```bash
find . -maxdepth 3 -type f \( -name '.env' -o -name '*.jsonl' -o -name '*.key' -o -name '*.crt' \)
rg -n '你的真实域名|你的真实公网IP|你的OpenToken' . --glob '!node_modules/**'
```

然后由仓库所有者执行：

```bash
git init
git add .
git status --short
git commit -m "Initial open-source release"
git remote add origin git@github.com:YOUR_NAME/home-access-hub.git
git push -u origin main
```

如果 `git status` 中出现以下文件，立即停止：

- `.env`
- `services.json`
- `security-state.json`
- `*.jsonl`
- `gateway/nginx/nginx.conf`
- `gateway/certs/direct.key`
- Cloudflare 或 Lucky 导出的 JSON

建议在 GitHub 仓库启用 Secret scanning、Dependabot 和分支保护。首次发布前应自行确认 MIT License 是否符合你的发布意图。
