import { appendFile, readFile, writeFile } from "node:fs/promises";

export class AuditLog {
  constructor({ logPath, configPath, brandName = "Home Access Hub" }) {
    this.logPath = logPath;
    this.configPath = configPath;
    this.config = { enabled: false, url: "" };
    this.brandName = brandName;
    this.throttle = new Map();
  }

  async init() {
    try {
      this.config = { ...this.config, ...JSON.parse(await readFile(this.configPath, "utf8")) };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.saveConfig(this.config);
    }
  }

  publicConfig() {
    return { enabled: Boolean(this.config.enabled), url: this.config.url || "" };
  }

  async saveConfig(input) {
    const url = String(input.url || "").trim();
    if (url && !/^https?:\/\//i.test(url)) throw new Error("Webhook 必须是 HTTP 或 HTTPS 地址");
    this.config = { enabled: Boolean(input.enabled && url), url };
    await writeFile(this.configPath, `${JSON.stringify(this.config, null, 2)}\n`, { mode: 0o600 });
    return this.publicConfig();
  }

  client(request) {
    return String(request.headers["cf-connecting-ip"] || request.headers["x-forwarded-for"] || request.socket.remoteAddress || "unknown").split(",")[0].trim().slice(0, 100);
  }

  async record(request, event, details = {}, { severity = "info", notify = true, throttleKey = "", throttleMs = 0 } = {}) {
    const timestamp = new Date().toISOString();
    const entry = {
      timestamp,
      event,
      severity,
      client: this.client(request),
      host: String(request.headers["x-original-host"] || request.headers.host || "").slice(0, 180),
      userAgent: String(request.headers["user-agent"] || "").slice(0, 240),
      details
    };
    await appendFile(this.logPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    if (!notify || !this.config.enabled || !this.config.url) return entry;
    if (throttleKey && throttleMs) {
      const key = `${event}:${throttleKey}`;
      if ((this.throttle.get(key) || 0) > Date.now()) return entry;
      this.throttle.set(key, Date.now() + throttleMs);
    }
    void this.send(entry);
    return entry;
  }

  async send(entry) {
    try {
      const response = await fetch(this.config.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `${this.brandName} ${entry.severity === "warning" ? "安全警告" : "通知"}`,
          ...entry
        }),
        signal: AbortSignal.timeout(8000)
      });
      await appendFile(this.logPath, `${JSON.stringify({ timestamp: new Date().toISOString(), event: "webhook_delivery", severity: response.ok ? "info" : "warning", status: response.status, sourceEvent: entry.event })}\n`, { mode: 0o600 });
    } catch (error) {
      await appendFile(this.logPath, `${JSON.stringify({ timestamp: new Date().toISOString(), event: "webhook_delivery", severity: "warning", error: error.message, sourceEvent: entry.event })}\n`, { mode: 0o600 });
    }
  }

  async test(request) {
    if (!this.config.enabled || !this.config.url) throw new Error("请先保存并启用 Webhook");
    const entry = await this.record(request, "webhook_test", { message: `${this.brandName} Webhook 测试成功` }, { notify: false });
    await this.send(entry);
  }
}
