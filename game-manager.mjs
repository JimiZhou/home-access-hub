import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { atomicWriteJson } from "./lib/atomic-write.mjs";
import { appendJsonLine } from "./lib/log-tail.mjs";
import { connect } from "node:net";

export const GAME_PROFILES = {
  sunshine: {
    id: "sunshine",
    name: "Sunshine / Moonlight",
    icon: "🌙",
    description: "推荐的 PC 游戏串流方案，Moonlight 客户端可手动添加域名。",
    detectTcp: [47984, 47989, 47990, 48010],
    rules: [
      { protocol: "tcp6", ports: "47984" },
      { protocol: "tcp6", ports: "47989-47990" },
      { protocol: "tcp6", ports: "48010" },
      { protocol: "udp6", ports: "47998-48000" },
      { protocol: "udp6", ports: "48002" },
      { protocol: "udp6", ports: "48010" }
    ]
  },
  steam: {
    id: "steam",
    name: "Steam Remote Play",
    icon: "🎮",
    description: "Steam Link / Remote Play 固定端口直连。",
    detectTcp: [27036, 27037],
    rules: [
      { protocol: "tcp6", ports: "27036-27037" },
      { protocol: "udp6", ports: "27031-27036" }
    ]
  },
  ps5: {
    id: "ps5",
    name: "PS5 Chiaki / PXPlay",
    icon: "🕹️",
    description: "适用于可手动填写主机地址的 Chiaki、PXPlay 等客户端。",
    detectTcp: [9295],
    rules: [
      { protocol: "tcp6", ports: "9295" },
      { protocol: "udp6", ports: "9296-9297" },
      { protocol: "udp6", ports: "9302" }
    ]
  }
};

const gameId = () => randomBytes(8).toString("hex");

function probePort(host, port, timeout = 320) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (open) => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function portsIn(specification) {
  const result = [];
  for (const part of specification.split(",")) {
    const [start, end = start] = part.split("-").map(Number);
    for (let port = start; port <= end; port += 1) result.push(port);
  }
  return result;
}

export class GameManager {
  constructor({ path, logPath, luckyBase, luckyToken, lanPrefix, gameBase }) {
    this.path = path;
    this.logPath = logPath;
    this.luckyBase = luckyBase;
    this.luckyToken = luckyToken;
    this.lanPrefix = lanPrefix;
    this.gameBase = gameBase;
    this.sessions = [];
    this.scanCache = { expiresAt: 0, devices: [] };
  }

  async init() {
    try {
      this.sessions = JSON.parse(await readFile(this.path, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.save();
    }
    await this.cleanup();
  }

  async save() {
    await atomicWriteJson(this.path, this.sessions);
  }

  async lucky(path, options = {}) {
    if (!this.luckyBase || !this.luckyToken) throw new Error("Lucky API 尚未配置");
    const response = await fetch(`${this.luckyBase}${path}`, {
      ...options,
      headers: { openToken: this.luckyToken, "Content-Type": "application/json", ...(options.headers || {}) },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Lucky API HTTP ${response.status}`);
    const result = await response.json();
    if (result.ret !== 0) throw new Error(result.msg || "Lucky API 调用失败");
    return result;
  }

  profiles() {
    return Object.values(GAME_PROFILES).map(({ detectTcp, rules, ...profile }) => ({
      ...profile,
      ports: rules.map((rule) => `${rule.protocol.startsWith("tcp") ? "TCP" : "UDP"} ${rule.ports}`)
    }));
  }

  async scan(force = false) {
    if (!force && this.scanCache.expiresAt > Date.now()) return this.scanCache.devices;
    const tasks = [];
    for (let host = 1; host <= 254; host += 1) {
      for (const profile of Object.values(GAME_PROFILES)) {
        for (const port of profile.detectTcp) tasks.push({ host: `${this.lanPrefix}.${host}`, profile: profile.id, port });
      }
    }
    const hits = new Map();
    let cursor = 0;
    await Promise.all(Array.from({ length: 220 }, async () => {
      while (cursor < tasks.length) {
        const task = tasks[cursor++];
        if (!await probePort(task.host, task.port)) continue;
        const key = `${task.host}:${task.profile}`;
        const current = hits.get(key) || { host: task.host, profile: task.profile, openPorts: [] };
        current.openPorts.push(task.port);
        hits.set(key, current);
      }
    }));
    const devices = [...hits.values()].sort((left, right) => left.host.localeCompare(right.host, undefined, { numeric: true }));
    this.scanCache = { expiresAt: Date.now() + 5 * 60 * 1000, devices };
    return devices;
  }

  conflict(profile) {
    const requested = new Set();
    for (const rule of profile.rules) for (const port of portsIn(rule.ports)) requested.add(`${rule.protocol}:${port}`);
    return this.sessions.find((session) => session.active && session.expiresAt > Date.now() && session.rules.some((rule) => portsIn(rule.ports).some((port) => requested.has(`${rule.protocol}:${port}`))));
  }

  rulePayload(name, host, rule) {
    return {
      Name: name,
      Key: "",
      DiaglogShowMode: "simple",
      ForwardTypes: [rule.protocol],
      ListenAddress: "",
      ListenPorts: rule.ports,
      TargetAddressList: [host],
      TargetPorts: rule.ports,
      Enable: true,
      LogLevel: 4,
      OpenFirewallPorts: true,
      LogOutputToConsole: false,
      AccessLogMaxNum: 2048,
      WebListShowLastLogMaxCount: 30,
      Options: {
        DisableSelfForwardingCheck: false,
        SingleProxyMaxUDPReadTargetDatagoroutineCount: 64,
        SingleProxyMaxTCPConnections: 256,
        UDPShortMode: false,
        SafeMode: "blacklist",
        SecurityGroupKeys: [],
        SecurityGroupAccessMode: "disabled",
        SecurityGroupRefreshOnTraffic: false,
        TCPListenTLS: false,
        TCPRelayTLS: false,
        TCPRelayTLSServerName: "",
        TCPRelayTLSInsecureSkipVerify: false,
        TCPAcceptProxyProtocolV2: false,
        TCPProxyProtocolV2: false,
        TCPStreamEncryptionSource: false,
        TCPStreamEncryptionAccept: false,
        TCPStreamEncryptionKey: "",
        SinglePortSpeedLimit: false,
        SinglePortSendSpeedLimit: 0,
        SinglePortReceSpeedLimit: 0,
        RuleSpeedLimit: false,
        RuleSendSpeedLimit: 0,
        RuleReceSpeedLimit: 0,
        UDPSessionTimeout: 30000,
        UDPPacketSourceEncryption: false,
        UDPPacketAcceptEncryption: false,
        UDPPacketEncryptionKey: "",
        UDPPacketSize: 1500
      }
    };
  }

  async activate({ profileId, host, hours = 2 }) {
    const profile = GAME_PROFILES[profileId];
    if (!profile) throw new Error("未知游戏串流配置");
    if (!new RegExp(`^${this.lanPrefix.replace(/\./g, "\\.")}\\.(?:[1-9]|\\d{2}|1\\d{2}|2[0-4]\\d|25[0-4])$`).test(host)) throw new Error(`设备必须位于 ${this.lanPrefix}.0/24`);
    const conflict = this.conflict(profile);
    if (conflict) throw new Error(`固定端口正被 ${conflict.domain} 使用，请先关闭该会话`);
    const id = gameId();
    const domain = `${profile.id}-${host.split(".").at(-1)}-${id.slice(0, 6)}.${this.gameBase}`;
    const createdRules = [];
    try {
      for (let index = 0; index < profile.rules.length; index += 1) {
        const rule = profile.rules[index];
        const name = `GAME-${profile.id.toUpperCase()}-${id.slice(0, 8)}-${index + 1}`;
        const result = await this.lucky("/api/portforward", { method: "POST", body: JSON.stringify(this.rulePayload(name, host, rule)) });
        createdRules.push({ key: result.key, name, protocol: rule.protocol, ports: rule.ports });
      }
    } catch (error) {
      for (const rule of createdRules) await this.lucky(`/api/portforward?key=${encodeURIComponent(rule.key)}`, { method: "DELETE" }).catch(() => {});
      throw error;
    }
    const session = {
      id,
      profileId,
      profileName: profile.name,
      host,
      domain,
      createdAt: Date.now(),
      expiresAt: Date.now() + Math.min(Math.max(Number(hours) || 2, 1), 12) * 3600000,
      active: true,
      rules: createdRules
    };
    this.sessions.push(session);
    await this.save();
    return session;
  }

  async deactivate(id) {
    const session = this.sessions.find((entry) => entry.id === id);
    if (!session) throw new Error("串流会话不存在");
    if (session.active) {
      await this.archiveLogs(session);
      for (const rule of session.rules) {
        await this.lucky(`/api/portforward?key=${encodeURIComponent(rule.key)}`, { method: "DELETE" }).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      const remaining = await this.lucky("/api/portforwards");
      const remainingKeys = new Set((remaining.list || []).map((rule) => rule.Key));
      for (const rule of session.rules.filter((entry) => remainingKeys.has(entry.key))) {
        await this.lucky(`/api/portforward?key=${encodeURIComponent(rule.key)}`, { method: "DELETE" });
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      session.active = false;
      session.closedAt = Date.now();
      await this.save();
    }
    return session;
  }

  async archiveLogs(session) {
    for (const rule of session.rules) {
      try {
        const result = await this.lucky(`/api/portforward/${encodeURIComponent(rule.key)}/logs?pageSize=1000&page=1`);
        for (const entry of result.logs || []) {
          await appendJsonLine(this.logPath, {
            archivedAt: new Date().toISOString(),
            sessionId: session.id,
            domain: session.domain,
            profile: session.profileId,
            device: session.host,
            protocol: rule.protocol,
            ports: rule.ports,
            ruleKey: rule.key,
            logTime: entry.LogTime,
            level: entry.Level,
            message: entry.LogContent
          });
        }
      } catch {
        // Rule cleanup must continue even when Lucky has no logs.
      }
    }
  }

  list() {
    return this.sessions.slice().reverse();
  }

  async cleanup() {
    const closed = [];
    for (const session of this.sessions.filter((entry) => entry.active && entry.expiresAt <= Date.now())) closed.push(await this.deactivate(session.id));
    return closed;
  }
}
