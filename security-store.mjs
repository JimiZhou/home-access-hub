import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { atomicWriteJson } from "./lib/atomic-write.mjs";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse
} from "@simplewebauthn/server";

const now = () => Date.now();
const token = (bytes = 24) => randomBytes(bytes).toString("hex");
const digest = (value) => createHash("sha256").update(String(value)).digest("hex");
const SHARE_RETENTION_MS = 7 * 24 * 3600000;

export class SecurityStore {
  constructor({ path, rpID, origin, brandName = "Home Access Hub", userName = "owner", aliasSuffixes = [] }) {
    this.path = path;
    this.rpID = rpID;
    this.origin = origin;
    this.brandName = brandName;
    this.userName = userName;
    this.aliasSuffixes = aliasSuffixes.map((suffix) => `.${suffix}`);
    this.state = { credentials: [], aliases: [], shares: [] };
    this.registrationFlows = new Map();
    this.authenticationFlows = new Map();
  }

  async init() {
    try {
      const stored = JSON.parse(await readFile(this.path, "utf8"));
      this.state = { credentials: [], aliases: [], shares: [], ...stored };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.save();
    }
    await this.cleanup();
  }

  async save() {
    await atomicWriteJson(this.path, this.state);
  }

  credentialCount() {
    return this.state.credentials.length;
  }

  async registrationOptions() {
    const options = await generateRegistrationOptions({
      rpName: this.brandName,
      rpID: this.rpID,
      userName: this.userName,
      userDisplayName: this.userName,
      attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      excludeCredentials: this.state.credentials.map((credential) => ({ id: credential.id, transports: credential.transports }))
    });
    const flowId = token(16);
    this.registrationFlows.set(flowId, { challenge: options.challenge, expiresAt: now() + 300000 });
    return { flowId, options };
  }

  async verifyRegistration(flowId, response, name = "iPhone Passkey") {
    const flow = this.registrationFlows.get(flowId);
    this.registrationFlows.delete(flowId);
    if (!flow || flow.expiresAt < now()) throw new Error("Passkey 注册请求已过期");
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true
    });
    if (!verification.verified || !verification.registrationInfo) throw new Error("Passkey 注册验证失败");
    const credential = verification.registrationInfo.credential;
    this.state.credentials.push({
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: response.response?.transports || [],
      deviceType: verification.registrationInfo.credentialDeviceType,
      backedUp: verification.registrationInfo.credentialBackedUp,
      name: String(name || "Passkey").slice(0, 60),
      createdAt: new Date().toISOString(),
      lastUsedAt: null
    });
    await this.save();
    return true;
  }

  async authenticationOptions() {
    if (!this.state.credentials.length) throw new Error("尚未注册 Passkey");
    const options = await generateAuthenticationOptions({
      rpID: this.rpID,
      userVerification: "required",
      allowCredentials: this.state.credentials.map((credential) => ({ id: credential.id, transports: credential.transports }))
    });
    const flowId = token(16);
    this.authenticationFlows.set(flowId, { challenge: options.challenge, expiresAt: now() + 300000 });
    return { flowId, options };
  }

  async verifyAuthentication(flowId, response) {
    const flow = this.authenticationFlows.get(flowId);
    this.authenticationFlows.delete(flowId);
    if (!flow || flow.expiresAt < now()) throw new Error("Passkey 登录请求已过期");
    const stored = this.state.credentials.find((credential) => credential.id === response.id);
    if (!stored) throw new Error("Passkey 未注册");
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: Buffer.from(stored.publicKey, "base64url"),
        counter: stored.counter,
        transports: stored.transports
      }
    });
    if (!verification.verified) throw new Error("Passkey 登录验证失败");
    stored.counter = verification.authenticationInfo.newCounter;
    stored.lastUsedAt = new Date().toISOString();
    await this.save();
    return true;
  }

  listCredentials() {
    return this.state.credentials.map(({ publicKey: _, counter: __, ...credential }) => credential);
  }

  async removeCredential(id) {
    if (this.state.credentials.length <= 1) throw new Error("必须至少保留一个 Passkey");
    this.state.credentials = this.state.credentials.filter((credential) => credential.id !== id);
    await this.save();
  }

  async createAlias({ serviceId, target, redirectPath = "/", kind = "service", idleMinutes = 30, maxHours = 12, launchCount = 1, shareId = null }) {
    const alias = `h${token(16)}`;
    const launchTokens = Array.from({ length: launchCount }, () => token(24));
    this.state.aliases.push({
      alias,
      serviceId,
      target,
      redirectPath,
      kind,
      shareId,
      launchHashes: launchTokens.map(digest),
      accessHash: null,
      createdAt: now(),
      lastAccessAt: now(),
      idleMs: Math.max(5, idleMinutes) * 60000,
      expiresAt: now() + Math.max(1, maxHours) * 3600000,
      revoked: false
    });
    await this.save();
    return { alias, launchTokens };
  }

  aliasFromHost(host) {
    const normalized = String(host || "").split(":")[0].toLowerCase();
    const suffix = this.aliasSuffixes.find((candidate) => normalized.endsWith(candidate));
    return suffix ? normalized.slice(0, -suffix.length) : "";
  }

  async consumeLaunch(host, launchToken) {
    await this.cleanup();
    const aliasName = this.aliasFromHost(host);
    const alias = this.state.aliases.find((entry) => entry.alias === aliasName && !entry.revoked);
    if (!alias) throw new Error("临时入口不存在或已失效");
    const launchHash = digest(launchToken);
    const index = alias.launchHashes.findIndex((value) => safeEqual(value, launchHash));
    if (index < 0) throw new Error("临时入口令牌无效或已使用");
    alias.launchHashes.splice(index, 1);
    const accessToken = token(24);
    alias.accessHash = digest(accessToken);
    alias.lastAccessAt = now();
    await this.save();
    return { accessToken, redirectPath: alias.redirectPath };
  }

  async authorize(host, accessToken) {
    await this.cleanup(false);
    const aliasName = this.aliasFromHost(host);
    const alias = this.state.aliases.find((entry) => entry.alias === aliasName && !entry.revoked);
    if (!alias || !accessToken || !alias.accessHash || !safeEqual(alias.accessHash, digest(accessToken))) return null;
    const previous = alias.lastAccessAt;
    alias.lastAccessAt = now();
    // Persist at most once a minute: every proxied request lands here, but an
    // in-memory-only update means idle expiry resets on restart.
    if (alias.lastAccessAt - previous > 60000) await this.save();
    return { target: alias.target, serviceId: alias.serviceId, kind: alias.kind };
  }

  async createShare({ serviceId, target, path, code, expiresHours = 24, idleMinutes = 30, maxSessions = 1 }) {
    const id = token(18);
    const generatedCode = code || String(randomInt(10000000, 100000000));
    const salt = token(16);
    this.state.shares.push({
      id,
      serviceId,
      target,
      path,
      codeSalt: salt,
      codeHash: scryptSync(generatedCode, salt, 32).toString("hex"),
      createdAt: now(),
      expiresAt: now() + Math.max(1, expiresHours) * 3600000,
      idleMinutes: Math.max(5, idleMinutes),
      maxSessions: Math.max(1, maxSessions),
      sessions: 0,
      revoked: false,
      lastAccessAt: null
    });
    await this.save();
    return { id, code: generatedCode };
  }

  getShare(id) {
    const share = this.state.shares.find((entry) => entry.id === id);
    if (!share || share.revoked || share.expiresAt < now()) return null;
    return share;
  }

  async unlockShare(id, code) {
    const share = this.getShare(id);
    if (!share) throw new Error("分享不存在或已过期");
    if (share.sessions >= share.maxSessions) throw new Error("分享可用次数已耗尽");
    const candidate = scryptSync(String(code || ""), share.codeSalt, 32);
    const expected = Buffer.from(share.codeHash, "hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) throw new Error("验证码不正确");
    share.sessions += 1;
    share.lastAccessAt = now();
    const alias = await this.createAlias({
      serviceId: share.serviceId,
      target: share.target,
      redirectPath: share.path,
      kind: "share",
      idleMinutes: share.idleMinutes,
      maxHours: Math.max(1, Math.ceil((share.expiresAt - now()) / 3600000)),
      launchCount: 3,
      shareId: share.id
    });
    await this.save();
    return alias;
  }

  listShares() {
    return this.state.shares.map(({ codeHash: _, codeSalt: __, target: ___, ...share }) => ({ ...share, active: !share.revoked && share.expiresAt > now() }));
  }

  async revokeShare(id) {
    const share = this.state.shares.find((entry) => entry.id === id);
    if (!share) throw new Error("分享不存在");
    share.revoked = true;
    for (const alias of this.state.aliases) if (alias.shareId === id) alias.revoked = true;
    await this.save();
  }

  async removeService(serviceId) {
    for (const alias of this.state.aliases) {
      if (alias.serviceId === serviceId) alias.revoked = true;
    }
    for (const share of this.state.shares) {
      if (share.serviceId === serviceId) share.revoked = true;
    }
    await this.save();
  }

  async cleanup(save = true) {
    const before = this.state.aliases.length + this.state.shares.length;
    this.state.aliases = this.state.aliases.filter((alias) => !alias.revoked && alias.expiresAt > now() && alias.lastAccessAt + alias.idleMs > now());
    // Expired shares were never pruned, so the state file grew without bound.
    // Keep revoked/expired shares briefly so the UI can still show them.
    this.state.shares = this.state.shares.filter((share) => share.expiresAt + SHARE_RETENTION_MS > now());
    for (const [id, flow] of this.registrationFlows) if (flow.expiresAt < now()) this.registrationFlows.delete(id);
    for (const [id, flow] of this.authenticationFlows) if (flow.expiresAt < now()) this.authenticationFlows.delete(id);
    if (save && before !== this.state.aliases.length + this.state.shares.length) await this.save();
  }
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
