const routes = {
  ipv6: {
    label: "IPv6 直连",
    detail: "直接连接家庭公网 IPv6，延迟最低、带宽最佳。",
    badge: "DIRECT V6"
  },
  stun: {
    label: "STUN IPv4 直连",
    detail: "通过中国移动 NAT 映射直接回家，不经过中转。",
    badge: "DIRECT V4"
  },
  tunnel: {
    label: "Cloudflare Tunnel",
    detail: "直连不可用，已切换到标准 HTTPS 443 回退入口。",
    badge: "FALLBACK"
  }
};

const serviceCategories = [
  { id: "storage", label: "存储与文件" },
  { id: "media", label: "影音媒体" },
  { id: "productivity", label: "办公与笔记" },
  { id: "security", label: "安全与认证" },
  { id: "smart-home", label: "智能家居" },
  { id: "tools", label: "开发与工具" },
  { id: "network", label: "网络设备" },
  { id: "games", label: "游戏" },
  { id: "other", label: "其他" }
];

const runtimeConfig = await fetch("/api/runtime-config", { cache: "no-store" }).then((response) => {
  // This endpoint sits behind the session gate, so an expired session yields
  // the login page rather than JSON. Send the user there instead of failing.
  if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json")) {
    window.location.href = "/login";
    throw new Error("无法读取运行时网络配置");
  }
  return response.json();
});

const state = {
  services: [],
  discovered: [],
  gameProfiles: [],
  addingFromDiscovery: false,
  selected: "tunnel",
  manual: sessionStorage.getItem("home-route") || "auto",
  category: "all",
  stunPort: null,
  probes: {}
};

const actionMenu = document.querySelector(".action-menu");
const themeToggle = document.querySelector("#theme-toggle");
const themeModes = ["system", "light", "dark"];
const themeLabels = { system: "◐ 系统", light: "☀ 明亮", dark: "☾ 深色" };

function currentTheme() {
  const saved = localStorage.getItem("home-theme");
  return themeModes.includes(saved) ? saved : "system";
}

function applyTheme(theme) {
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
    localStorage.removeItem("home-theme");
  } else {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("home-theme", theme);
  }
  themeToggle.textContent = themeLabels[theme];
  themeToggle.title = "点击切换为下一种显示模式";
}

applyTheme(currentTheme());
themeToggle.addEventListener("click", () => {
  const mode = currentTheme();
  applyTheme(themeModes[(themeModes.indexOf(mode) + 1) % themeModes.length]);
});

actionMenu.querySelectorAll("button").forEach((button) => {
  button.addEventListener("click", () => actionMenu.removeAttribute("open"));
});

const routeName = document.querySelector("#route-name");
const routeDetail = document.querySelector("#route-detail");
const serviceGrid = document.querySelector("#services");
const serviceCount = document.querySelector("#service-count");
const serviceFilters = document.querySelector("#service-filters");
const statsGrid = document.querySelector("#stats-grid");
const accessLog = document.querySelector("#access-log");
const connectDialog = document.querySelector("#connect-dialog");
const connectStatus = document.querySelector("#connect-status");
const confirmConnect = document.querySelector("#confirm-connect");
const manageServiceDialog = document.querySelector("#manage-service-dialog");
const manageServiceForm = document.querySelector("#manage-service-form");
const manageServiceStatus = document.querySelector("#manage-service-status");
const emojiOptions = ["🌐", "🗄️", "📁", "📷", "🎬", "🎵", "📺", "🔐", "🏠", "💻", "🖥️", "📊", "🤖", "🧰", "📝", "🚗", "☁️", "📡", "🧪", "🎮"];
let pendingConnection = null;
let managedService = null;

async function timedProbe(url, timeout = 1800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const startedAt = performance.now();

  try {
    const response = await fetch(`${url}?t=${Date.now()}`, {
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { ok: true, latency: Math.round(performance.now() - startedAt) };
  } catch (error) {
    return { ok: false, error: error.name === "AbortError" ? "请求超时" : (error.message || "连接失败") };
  } finally {
    clearTimeout(timer);
  }
}

async function sampleRoute(url, count = 3, onProgress = () => {}) {
  const samples = [];
  const errors = [];
  for (let index = 0; index < count; index += 1) {
    const result = await timedProbe(url, 3000);
    if (result.ok) samples.push(result.latency);
    else errors.push(result.error);
    onProgress({ pending: true, samples: [...samples], attempts: index + 1, total: count, errors: [...errors] });
  }
  if (!samples.length) return { ok: false, samples: [], error: errors.at(-1) || "连接失败" };
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    ok: true,
    latency: sorted[Math.floor(sorted.length / 2)],
    samples,
    attempts: count,
    successCount: samples.length
  };
}

function renderServices() {
  serviceGrid.replaceChildren();
  serviceCount.textContent = `${state.services.length} 项`;
  serviceFilters.replaceChildren();
  const available = serviceCategories.filter((category) => state.services.some((service) => (service.category || "other") === category.id));
  if (state.category !== "all" && !available.some((category) => category.id === state.category)) state.category = "all";

  for (const category of [{ id: "all", label: "全部" }, ...available]) {
    const count = category.id === "all" ? state.services.length : state.services.filter((service) => (service.category || "other") === category.id).length;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `category-filter${state.category === category.id ? " active" : ""}`;
    button.textContent = `${category.label} ${count}`;
    button.addEventListener("click", () => {
      state.category = category.id;
      renderServices();
    });
    serviceFilters.append(button);
  }

  const visibleServices = state.category === "all"
    ? state.services
    : state.services.filter((service) => (service.category || "other") === state.category);
  visibleServices.forEach((service) => serviceGrid.append(createServiceCard(service)));
}

function createServiceCard(service) {
  const card = document.createElement("article");
  card.className = "service-card";
  const main = document.createElement("div");
  main.className = "service-card-main";
  const icon = document.createElement("div");
  icon.className = "service-icon";
  icon.textContent = service.icon;
  const copy = document.createElement("div");
  copy.className = "service-copy";
  const name = document.createElement("strong");
  name.textContent = service.name;
  const description = document.createElement("span");
  description.textContent = service.description;
  const category = document.createElement("small");
  category.className = "service-category-tag";
  category.textContent = serviceCategories.find((entry) => entry.id === (service.category || "other"))?.label || "其他";
  copy.append(name, description, category);
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = routes[state.selected].badge;
  main.append(icon, copy, badge);
  const actions = document.createElement("div");
  actions.className = "service-card-actions";
  const connect = document.createElement("button");
  connect.type = "button";
  connect.className = "primary compact";
  connect.textContent = "连接";
  connect.addEventListener("click", () => openConnectionDialog(service));
  const manage = document.createElement("button");
  manage.type = "button";
  manage.className = "secondary compact";
  manage.textContent = "管理";
  manage.addEventListener("click", () => openManageServiceDialog(service));
  actions.append(connect, manage);
  card.append(main, actions);
  return card;
}

function openConnectionDialog(service) {
  pendingConnection = service;
  document.querySelector("#connect-service-name").textContent = service.name;
  document.querySelector("#connect-route-name").textContent = routes[state.selected].label;
  const latency = state.probes[state.selected]?.latency;
  document.querySelector("#connect-route-detail").textContent = latency ? `当前探测延迟 ${latency} ms` : routes[state.selected].detail;
  connectStatus.textContent = "";
  confirmConnect.disabled = false;
  confirmConnect.textContent = "确认创建并连接";
  connectDialog.showModal();
}

async function launchManagedService() {
  if (!pendingConnection) return;
  confirmConnect.disabled = true;
  confirmConnect.textContent = "正在创建…";
  connectStatus.textContent = "正在生成随机临时入口和一次性令牌…";
  try {
    const response = await fetch("/api/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ route: state.selected, service: pendingConnection.id })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "无法创建临时入口");
    navigator.sendBeacon("/api/access-events", new Blob([JSON.stringify({ route: state.selected, service: pendingConnection.id })], { type: "application/json" }));
    location.href = result.url;
  } catch (error) {
    connectStatus.textContent = error.message;
    confirmConnect.disabled = false;
    confirmConnect.textContent = "重试创建";
  }
}

function latencyLevel(latency) {
  if (latency < 100) return "fast";
  if (latency <= 500) return "medium";
  return "slow";
}

function renderLatencies() {
  for (const route of ["ipv6", "stun", "tunnel"]) {
    const card = document.querySelector(`[data-latency="${route}"]`);
    const result = state.probes[route];
    card.classList.toggle("selected", state.selected === route);
    card.classList.toggle("unavailable", result && !result.ok && !result.pending);
    card.classList.remove("latency-fast", "latency-medium", "latency-slow");
    const value = card.querySelector("strong");
    const detail = card.querySelector("small");
    if (!result) {
      value.textContent = "检测中";
      detail.textContent = "等待采样";
    } else if (result.pending) {
      value.textContent = result.samples.length ? `${result.samples.at(-1)} ms` : "探测中";
      detail.textContent = `${result.attempts}/${result.total} 次 · ${result.samples.length} 次成功`;
    } else if (!result.ok) {
      value.textContent = "不可用";
      detail.textContent = result.error || "连接超时或被拦截";
    } else {
      card.classList.add(`latency-${latencyLevel(result.latency)}`);
      value.textContent = `${result.latency} ms`;
      detail.textContent = `中位数 · ${result.samples.join(" / ")} ms${result.successCount < result.attempts ? ` · ${result.successCount}/${result.attempts} 成功` : ""}`;
    }
  }
}

function formatBytes(value) {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function renderStats(stats) {
  statsGrid.replaceChildren();
  const total = document.createElement("article");
  total.className = "stat-card total";
  total.innerHTML = `<span>服务打开次数</span><strong>${stats.totalAccesses}</strong><small>从 Home 导航发起</small>`;
  statsGrid.append(total);
  for (const route of ["ipv6", "stun", "tunnel"]) {
    const values = stats.routes[route];
    const card = document.createElement("article");
    card.className = `stat-card route-${route}`;
    const label = document.createElement("span");
    label.textContent = routes[route].label;
    const count = document.createElement("strong");
    count.textContent = `${values.accesses} 次`;
    const traffic = document.createElement("small");
    traffic.textContent = `↑ ${formatBytes(values.upload)} · ↓ ${formatBytes(values.download)} · ${values.requests} 请求`;
    card.append(label, count, traffic);
    statsGrid.append(card);
  }
  accessLog.replaceChildren();
  for (const entry of stats.recent) {
    const row = document.createElement("div");
    row.className = "log-row";
    const time = document.createElement("time");
    time.textContent = new Date(entry.timestamp).toLocaleString("zh-CN", { hour12: false });
    const service = document.createElement("strong");
    service.textContent = entry.service;
    const route = document.createElement("span");
    route.textContent = routes[entry.route]?.label || entry.route;
    const client = document.createElement("code");
    client.textContent = entry.client;
    row.append(time, service, route, client);
    accessLog.append(row);
  }
  if (!stats.recent.length) accessLog.textContent = "暂无访问记录。";
  document.querySelector("#stats-updated").textContent = `更新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
}

async function refreshStats() {
  try {
    const response = await fetch("/api/stats", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    renderStats(await response.json());
  } catch (error) {
    document.querySelector("#stats-updated").textContent = `统计读取失败：${error.message}`;
  }
}

function setRoute(route) {
  state.selected = route;
  routeName.textContent = routes[route].label;
  const latency = state.probes[route]?.latency;
  routeDetail.textContent = latency ? `${routes[route].detail} 探测延迟 ${latency} ms。` : routes[route].detail;

  document.querySelectorAll("[data-route]").forEach((button) => {
    button.classList.toggle("active", button.dataset.route === state.manual);
  });
  renderLatencies();
  renderServices();
}

function chooseRoute() {
  if (state.manual !== "auto") {
    const forcedAvailable = state.manual === "tunnel" || state.probes[state.manual]?.ok;
    setRoute(forcedAvailable ? state.manual : "tunnel");
    return;
  }

  const available = Object.entries(state.probes)
    .filter(([, result]) => result?.ok)
    .sort(([, left], [, right]) => left.latency - right.latency);
  setRoute(available[0]?.[0] || "tunnel");
}

async function detectRoutes() {
  routeName.textContent = "正在检测…";
  routeDetail.textContent = "正在并行采样，结果会逐项实时显示";
  state.probes = {
    ipv6: { pending: true, samples: [], attempts: 0, total: 3 },
    stun: { pending: true, samples: [], attempts: 0, total: 3 },
    tunnel: { pending: true, samples: [], attempts: 0, total: 3 }
  };
  renderLatencies();

  const probe = async (route, url) => {
    const result = await sampleRoute(url, 3, (progress) => {
      state.probes[route] = progress;
      renderLatencies();
    });
    state.probes[route] = result;
    renderLatencies();
    return result;
  };

  const stunTask = (async () => {
    try {
      const response = await fetch("/api/stun-endpoint", { cache: "no-store" });
      if (!response.ok) throw new Error(`端点接口 HTTP ${response.status}`);
      const endpoint = await response.json();
      state.stunPort = endpoint.port;
      return probe("stun", `https://${endpoint.host}:${endpoint.port}/healthz`);
    } catch (error) {
      state.stunPort = null;
      const result = { ok: false, samples: [], error: error.message || "无法获取 STUN 端点" };
      state.probes.stun = result;
      renderLatencies();
      return result;
    }
  })();

  const [ipv6, stun, tunnel] = await Promise.all([
    probe("ipv6", runtimeConfig.probeDirect6Url),
    stunTask,
    probe("tunnel", "/healthz")
  ]);

  state.probes = { ipv6, stun, tunnel };
  chooseRoute();
}

async function refreshServices() {
  const response = await fetch("/api/services", { cache: "no-store" });
  state.services = (await response.json()).services;
  renderServices();
  const select = document.querySelector('#share-form [name="service"]');
  if (select) {
    const selected = select.value;
    select.replaceChildren(...state.services.map((service) => {
      const option = document.createElement("option");
      option.value = service.id;
      option.textContent = `${service.icon} ${service.name}`;
      return option;
    }));
    if (state.services.some((service) => service.id === selected)) select.value = selected;
  }
}

document.querySelector("#recheck").addEventListener("click", detectRoutes);
document.querySelectorAll("[data-route]").forEach((button) => {
  button.addEventListener("click", () => {
    state.manual = button.dataset.route;
    sessionStorage.setItem("home-route", state.manual);
    chooseRoute();
  });
});

const dialog = document.querySelector("#service-dialog");
const form = document.querySelector("#service-form");
const formStatus = document.querySelector("#form-status");
const emojiPicker = document.querySelector("#emoji-picker");
const iconInput = form.querySelector('[name="icon"]');
function selectEmoji(emoji) {
  iconInput.value = emoji;
  emojiPicker.querySelectorAll("button").forEach((button) => button.classList.toggle("selected", button.textContent === emoji));
}
for (const emoji of emojiOptions) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = emoji;
  button.title = `使用 ${emoji}`;
  button.addEventListener("click", () => selectEmoji(emoji));
  emojiPicker.append(button);
}
selectEmoji("🌐");
document.querySelector("#add-service").addEventListener("click", () => {
  state.addingFromDiscovery = false;
  scanServices(false);
});
document.querySelector("#close-dialog").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const addedTarget = form.querySelector('[name="target"]').value;
  formStatus.textContent = "正在保存服务并准备三路径临时入口…";
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch("/api/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "添加失败");
    await refreshServices();
    state.discovered = state.discovered.map((service) => ({
      ...service,
      configured: service.url === addedTarget || new URL(service.url).origin === new URL(addedTarget).origin ? true : service.configured
    }));
    form.reset();
    selectEmoji("🌐");
    formStatus.textContent = `${result.service.name} 已添加完成。`;
    renderDiscovery(state.discovered);
    scanStatus.textContent = `${result.service.name} 已添加，可继续从扫描结果选择其他服务。`;
    state.addingFromDiscovery = false;
  } catch (error) {
    formStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#close-connect").addEventListener("click", () => connectDialog.close());
document.querySelector("#cancel-connect").addEventListener("click", () => connectDialog.close());
confirmConnect.addEventListener("click", launchManagedService);
connectDialog.addEventListener("click", (event) => { if (event.target === connectDialog) connectDialog.close(); });

const manageEmojiPicker = document.querySelector("#manage-emoji-picker");
const manageIconInput = manageServiceForm.querySelector('[name="icon"]');

function selectManageEmoji(emoji) {
  manageIconInput.value = emoji;
  manageEmojiPicker.querySelectorAll("button").forEach((button) => button.classList.toggle("selected", button.textContent === emoji));
}

for (const emoji of emojiOptions) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = emoji;
  button.title = `使用 ${emoji}`;
  button.addEventListener("click", () => selectManageEmoji(emoji));
  manageEmojiPicker.append(button);
}

function updateManagedAddressSummary() {
  try {
    const target = new URL(manageServiceForm.querySelector('[name="target"]').value);
    document.querySelector("#manage-service-host").textContent = target.hostname;
    document.querySelector("#manage-service-port").textContent = target.port || (target.protocol === "https:" ? "443" : "80");
  } catch {
    document.querySelector("#manage-service-host").textContent = "地址格式待完善";
    document.querySelector("#manage-service-port").textContent = "—";
  }
}

function openManageServiceDialog(service) {
  managedService = service;
  document.querySelector("#manage-service-id").textContent = service.id;
  manageServiceForm.querySelector('[name="name"]').value = service.name;
  manageServiceForm.querySelector('[name="target"]').value = service.target;
  manageServiceForm.querySelector('[name="category"]').value = service.category || "other";
  manageServiceForm.querySelector('[name="description"]').value = service.description;
  selectManageEmoji(service.icon || "🌐");
  updateManagedAddressSummary();
  manageServiceStatus.textContent = "";
  manageServiceDialog.showModal();
}

async function refreshDiscoveryConfiguration() {
  if (!state.discovered.length) return;
  const response = await fetch("/api/discovery/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const result = await response.json();
  if (response.ok) {
    state.discovered = result.services;
    renderDiscovery(state.discovered);
  }
}

async function deleteManagedService() {
  if (!managedService || !confirm(`删除「${managedService.name}」？\n\n将同步撤销相关临时入口和智能分享。此操作不可恢复。`)) return;
  const button = document.querySelector("#delete-managed-service");
  button.disabled = true;
  button.textContent = "正在删除…";
  manageServiceStatus.textContent = "正在撤销临时入口和相关分享…";
  try {
    const response = await fetch(`/api/services/${encodeURIComponent(managedService.id)}`, { method: "DELETE" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "删除失败");
    manageServiceDialog.close();
    await refreshServices();
    await refreshDiscoveryConfiguration();
  } catch (error) {
    manageServiceStatus.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "删除服务";
  }
}

manageServiceForm.querySelector('[name="target"]').addEventListener("input", updateManagedAddressSummary);
manageServiceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!managedService) return;
  const submit = manageServiceForm.querySelector('[type="submit"]');
  submit.disabled = true;
  manageServiceStatus.textContent = "正在保存修改…";
  try {
    const response = await fetch(`/api/services/${encodeURIComponent(managedService.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(manageServiceForm)))
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "保存失败");
    managedService = result.service;
    await refreshServices();
    await refreshDiscoveryConfiguration();
    manageServiceStatus.textContent = "修改已保存。";
    setTimeout(() => manageServiceDialog.close(), 500);
  } catch (error) {
    manageServiceStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
document.querySelector("#delete-managed-service").addEventListener("click", deleteManagedService);
document.querySelector("#close-manage-service").addEventListener("click", () => manageServiceDialog.close());
manageServiceDialog.addEventListener("click", (event) => { if (event.target === manageServiceDialog) manageServiceDialog.close(); });

const discoveryResults = document.querySelector("#discovery-results");
const scanStatus = document.querySelector("#scan-status");
const previewDialog = document.querySelector("#preview-dialog");
const previewStage = document.querySelector("#preview-stage");

function suggestedId(service) {
  const fromTitle = service.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
  return fromTitle || `service-${service.host.split(".").at(-1)}-${service.port}`;
}

function suggestedEmoji(service) {
  const text = `${service.title} ${service.server}`.toLowerCase();
  if (/synology|nas|storage/.test(text)) return "🗄️";
  if (/immich|photo|相册/.test(text)) return "📷";
  if (/jelly|plex|media|movie/.test(text)) return "🎬";
  if (/home assistant|smart home/.test(text)) return "🏠";
  if (/vault|password|auth/.test(text)) return "🔐";
  if (/couch|note|obsidian/.test(text)) return "📝";
  if (/tesla|car/.test(text)) return "🚗";
  if (/api|uvicorn|fastapi/.test(text)) return "🤖";
  if (/router|openwrt|lucky/.test(text)) return "📡";
  return "🌐";
}

function suggestedCategory(service) {
  const text = `${service.title} ${service.server} ${service.url}`.toLowerCase();
  if (/synology|nas|storage|file|photo|immich/.test(text)) return "storage";
  if (/jelly|plex|media|movie|music|video/.test(text)) return "media";
  if (/vault|password|auth|login/.test(text)) return "security";
  if (/home assistant|smart home|homebridge/.test(text)) return "smart-home";
  if (/steam|sunshine|moonlight|playstation|game/.test(text)) return "games";
  if (/router|openwrt|lucky|gateway|network/.test(text)) return "network";
  if (/couch|note|obsidian|office|document/.test(text)) return "productivity";
  if (/api|uvicorn|fastapi|terminal|code|tool/.test(text)) return "tools";
  return "other";
}

function useDiscoveredService(service) {
  form.querySelector('[name="id"]').value = suggestedId(service);
  form.querySelector('[name="name"]').value = service.title || `${service.host}:${service.port}`;
  form.querySelector('[name="target"]').value = service.url;
  form.querySelector('[name="category"]').value = suggestedCategory(service);
  form.querySelector('[name="description"]').value = [service.server, service.contentType].filter(Boolean).join(" · ").slice(0, 80) || "扫描发现的内网服务";
  selectEmoji(suggestedEmoji(service));
  state.addingFromDiscovery = true;
  formStatus.textContent = "已从扫描结果填写，请确认后添加。";
  form.scrollIntoView({ behavior: "smooth", block: "start" });
  form.querySelector('[name="name"]').focus();
}

async function previewService(service) {
  document.querySelector("#preview-title").textContent = service.title || `${service.host}:${service.port}`;
  document.querySelector("#preview-meta").textContent = `${service.url} · HTTP ${service.status || "未知"}${service.server ? ` · ${service.server}` : ""}`;
  previewStage.textContent = "正在由家庭 VM 读取服务首页…";
  previewDialog.showModal();
  try {
    const response = await fetch("/api/discovery/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: service.url })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "预览失败");
    const preview = document.createElement("article");
    preview.className = "content-preview";
    const heading = document.createElement("h3");
    heading.textContent = result.metadata.title || service.title || "未检测到页面标题";
    const badges = document.createElement("p");
    badges.textContent = [`HTTP ${result.metadata.status}`, result.metadata.server, result.metadata.contentType].filter(Boolean).join(" · ");
    const excerpt = document.createElement("p");
    excerpt.textContent = result.metadata.excerpt || "页面没有可读取的文本内容，可能是 API、认证页或纯前端应用。";
    preview.append(heading, badges, excerpt);
    previewStage.replaceChildren(preview);
  } catch (error) {
    previewStage.textContent = error.message;
  }
}

function renderDiscovery(services) {
  discoveryResults.replaceChildren();
  for (const service of services) {
    const card = document.createElement("article");
    card.className = `discovery-card${service.configured ? " configured" : ""}`;
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = service.title || `${service.host}:${service.port}`;
    const address = document.createElement("code");
    address.textContent = service.url;
    const metadata = document.createElement("small");
    metadata.textContent = `${service.status ? `HTTP ${service.status}` : "端口开放"}${service.server ? ` · ${service.server}` : ""}${service.configured ? " · 已添加" : ""}`;
    copy.append(title, address, metadata);
    const actions = document.createElement("div");
    actions.className = "discovery-actions";
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "secondary";
    preview.textContent = "预览";
    preview.addEventListener("click", () => previewService(service));
    const use = document.createElement("button");
    use.type = "button";
    use.className = "primary compact";
    use.textContent = service.configured ? "已添加" : "选择添加";
    use.disabled = service.configured;
    use.addEventListener("click", () => useDiscoveredService(service));
    actions.append(preview, use);
    card.append(copy, actions);
    discoveryResults.append(card);
  }
  if (!services.length) discoveryResults.textContent = "未发现常用 Web 服务，可继续使用手动添加。";
}

async function scanServices(force = false) {
  if (!dialog.open) dialog.showModal();
  if (!force && state.discovered.length) {
    scanStatus.textContent = `使用上次扫描的 ${state.discovered.length} 个结果，可连续选择添加；需要更新时点击“重新扫描”。`;
    renderDiscovery(state.discovered);
    return;
  }
  scanStatus.textContent = `正在扫描 ${runtimeConfig.lanCidr} 的常用 Web 端口，通常需要 10–20 秒…`;
  discoveryResults.replaceChildren();
  document.querySelector("#rescan").disabled = true;
  try {
    const response = await fetch(`/api/discovery/scan${force ? "?refresh=1" : ""}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "扫描失败");
    state.discovered = result.services;
    scanStatus.textContent = `发现 ${result.services.length} 个开放的常用服务端口。可先预览，再选择添加。`;
    renderDiscovery(result.services);
  } catch (error) {
    scanStatus.textContent = error.message;
  } finally {
    document.querySelector("#rescan").disabled = false;
  }
}

async function preloadDiscovery() {
  try {
    const response = await fetch("/api/discovery/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const result = await response.json();
    if (!response.ok) return;
    state.discovered = result.services;
    renderDiscovery(state.discovered);
    scanStatus.textContent = `已自动发现 ${result.services.length} 个常用服务，可直接选择添加。`;
  } catch {
    scanStatus.textContent = "自动扫描暂不可用，可点击重新扫描或手动添加。";
  }
}

document.querySelector("#scan-services").addEventListener("click", () => scanServices(false));
document.querySelector("#rescan").addEventListener("click", () => scanServices(true));
document.querySelector("#close-preview").addEventListener("click", () => previewDialog.close());
previewDialog.addEventListener("click", (event) => { if (event.target === previewDialog) previewDialog.close(); });

const passkeyDialog = document.querySelector("#passkey-dialog");
const passkeyList = document.querySelector("#passkey-list");
const passkeyStatus = document.querySelector("#passkey-status");

async function refreshPasskeys() {
  const response = await fetch("/api/passkey/credentials", { cache: "no-store" });
  const result = await response.json();
  passkeyList.replaceChildren();
  for (const credential of result.credentials) {
    const row = document.createElement("article");
    row.className = "credential-row";
    const copy = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = credential.name;
    const detail = document.createElement("small");
    detail.textContent = `${credential.deviceType === "multiDevice" ? "可同步 Passkey" : "单设备 Passkey"} · ${credential.lastUsedAt ? `最近使用 ${new Date(credential.lastUsedAt).toLocaleString("zh-CN")}` : "尚未使用"}`;
    copy.append(name, detail);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary compact";
    remove.textContent = "移除";
    remove.disabled = result.credentials.length <= 1;
    remove.addEventListener("click", async () => {
      if (!confirm(`移除 ${credential.name}？`)) return;
      const deleted = await fetch(`/api/passkey/credentials/${encodeURIComponent(credential.id)}`, { method: "DELETE" });
      const body = await deleted.json();
      if (!deleted.ok) passkeyStatus.textContent = body.error;
      else await refreshPasskeys();
    });
    row.append(copy, remove);
    passkeyList.append(row);
  }
  if (!result.credentials.length) passkeyList.textContent = "尚未注册 Passkey，请先注册 iPhone 或其他设备。";
}

document.querySelector("#manage-passkeys").addEventListener("click", async () => {
  passkeyStatus.textContent = "";
  passkeyDialog.showModal();
  await refreshPasskeys();
});
document.querySelector("#close-passkeys").addEventListener("click", () => passkeyDialog.close());
document.querySelector("#register-passkey").addEventListener("click", async () => {
  passkeyStatus.textContent = "正在调用系统 Passkey…";
  try {
    const optionsResponse = await fetch("/api/passkey/register/options", { method: "POST" });
    const options = await optionsResponse.json();
    if (!optionsResponse.ok) throw new Error(options.error || "无法开始注册");
    const credential = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options.options });
    const verifyResponse = await fetch("/api/passkey/register/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flowId: options.flowId, response: credential, name: document.querySelector("#passkey-name").value })
    });
    const result = await verifyResponse.json();
    if (!verifyResponse.ok) throw new Error(result.error || "注册失败");
    passkeyStatus.textContent = "Passkey 注册完成，下次可以直接使用 Face ID 或系统扫码登录。";
    await refreshPasskeys();
  } catch (error) {
    passkeyStatus.textContent = error.message;
  }
});
passkeyDialog.addEventListener("click", (event) => { if (event.target === passkeyDialog) passkeyDialog.close(); });

const shareDialog = document.querySelector("#share-dialog");
const shareForm = document.querySelector("#share-form");
const shareStatus = document.querySelector("#share-status");
const shareResult = document.querySelector("#share-result");
const shareList = document.querySelector("#share-list");

async function copyText(value, button) {
  await navigator.clipboard.writeText(value);
  const previous = button.textContent;
  button.textContent = "已复制";
  setTimeout(() => { button.textContent = previous; }, 1000);
}

async function refreshShares() {
  const response = await fetch("/api/shares", { cache: "no-store" });
  const result = await response.json();
  document.querySelector("#share-count").textContent = `${result.shares.length} 项`;
  shareList.replaceChildren();
  for (const share of result.shares.slice().reverse()) {
    const row = document.createElement("article");
    row.className = `share-row${share.active ? "" : " expired"}`;
    const copy = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = `${share.serviceId} · ${share.path}`;
    const detail = document.createElement("small");
    detail.textContent = `${share.sessions}/${share.maxSessions} 次 · ${share.active ? `${new Date(share.expiresAt).toLocaleString("zh-CN")} 到期` : "已失效"}`;
    copy.append(name, detail);
    const actions = document.createElement("div");
    actions.className = "share-actions";
    const copyLink = document.createElement("button");
    copyLink.type = "button";
    copyLink.className = "secondary compact";
    copyLink.textContent = "复制链接";
    copyLink.disabled = !share.active;
    copyLink.addEventListener("click", () => copyText(`${runtimeConfig.shareBaseUrl}/s/${share.id}`, copyLink));
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "secondary compact danger";
    revoke.textContent = "撤销";
    revoke.disabled = !share.active;
    revoke.addEventListener("click", async () => {
      if (!confirm("立即撤销这个分享？")) return;
      await fetch(`/api/shares/${encodeURIComponent(share.id)}`, { method: "DELETE" });
      await refreshShares();
    });
    actions.append(copyLink, revoke);
    row.append(copy, actions);
    shareList.append(row);
  }
  if (!result.shares.length) shareList.textContent = "还没有智能分享。";
}

document.querySelector("#manage-shares").addEventListener("click", async () => {
  shareStatus.textContent = "";
  shareResult.replaceChildren();
  shareDialog.showModal();
  await refreshShares();
});
document.querySelector("#close-shares").addEventListener("click", () => shareDialog.close());
shareDialog.addEventListener("click", (event) => { if (event.target === shareDialog) shareDialog.close(); });
shareForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  shareStatus.textContent = "正在创建临时智能入口…";
  const submit = shareForm.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch("/api/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(shareForm)))
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "创建失败");
    shareResult.replaceChildren();
    const card = document.createElement("article");
    card.className = "created-share";
    const title = document.createElement("strong");
    title.textContent = "智能分享已生成";
    const link = document.createElement("code");
    link.textContent = result.share.url;
    const code = document.createElement("code");
    code.textContent = `验证码：${result.share.code}`;
    const copyAll = document.createElement("button");
    copyAll.type = "button";
    copyAll.className = "primary compact";
    copyAll.textContent = "复制链接和验证码";
    copyAll.addEventListener("click", () => copyText(`${result.share.url}\n验证码：${result.share.code}`, copyAll));
    card.append(title, link, code, copyAll);
    shareResult.append(card);
    shareStatus.textContent = "请将链接与验证码通过不同消息发送更安全。";
    await refreshShares();
  } catch (error) {
    shareStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

const securityDialog = document.querySelector("#security-dialog");
const webhookForm = document.querySelector("#webhook-form");
const webhookStatus = document.querySelector("#webhook-status");
const securityLog = document.querySelector("#security-log");

async function refreshSecurity() {
  const [configResponse, auditResponse] = await Promise.all([
    fetch("/api/security/webhook", { cache: "no-store" }),
    fetch("/api/security/audit", { cache: "no-store" })
  ]);
  const config = await configResponse.json();
  const audit = await auditResponse.json();
  webhookForm.elements.enabled.checked = config.enabled;
  webhookForm.elements.url.value = config.url || "";
  securityLog.replaceChildren();
  for (const entry of audit.entries) {
    const row = document.createElement("article");
    row.className = `security-event ${entry.severity || "info"}`;
    const time = document.createElement("time");
    time.textContent = new Date(entry.timestamp).toLocaleString("zh-CN", { hour12: false });
    const event = document.createElement("strong");
    event.textContent = entry.event;
    const details = document.createElement("span");
    details.textContent = Object.entries(entry.details || {}).map(([key, value]) => `${key}=${value}`).join(" · ") || "—";
    const client = document.createElement("code");
    client.textContent = entry.client || `HTTP ${entry.status || ""}`;
    row.append(time, event, details, client);
    securityLog.append(row);
  }
  if (!audit.entries.length) securityLog.textContent = "暂无安全事件。";
}

document.querySelector("#security-settings").addEventListener("click", async () => {
  webhookStatus.textContent = "";
  securityDialog.showModal();
  await refreshSecurity();
});
document.querySelector("#close-security").addEventListener("click", () => securityDialog.close());
securityDialog.addEventListener("click", (event) => { if (event.target === securityDialog) securityDialog.close(); });
webhookForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  webhookStatus.textContent = "正在保存…";
  const response = await fetch("/api/security/webhook", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: webhookForm.elements.enabled.checked, url: webhookForm.elements.url.value })
  });
  const result = await response.json();
  webhookStatus.textContent = response.ok ? "Webhook 配置已保存。" : result.error;
  if (response.ok) await refreshSecurity();
});
document.querySelector("#test-webhook").addEventListener("click", async () => {
  webhookStatus.textContent = "正在发送测试通知…";
  const response = await fetch("/api/security/webhook/test", { method: "POST" });
  const result = await response.json();
  webhookStatus.textContent = response.ok ? "测试通知已发送，请检查接收端。" : result.error;
  if (response.ok) await refreshSecurity();
});

const gameDialog = document.querySelector("#game-dialog");
const gameForm = document.querySelector("#game-form");
const gameDevices = document.querySelector("#game-devices");
const gameSessions = document.querySelector("#game-sessions");
const gameStatus = document.querySelector("#game-status");

function profileById(id) {
  return state.gameProfiles.find((profile) => profile.id === id);
}

function renderGameSessions(sessions) {
  const active = sessions.filter((session) => session.active);
  document.querySelector("#game-count").textContent = `${active.length} 个启用`;
  gameSessions.replaceChildren();
  for (const session of sessions) {
    const row = document.createElement("article");
    row.className = `share-row${session.active ? "" : " expired"}`;
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${session.profileName} · ${session.host}`;
    const domain = document.createElement("code");
    domain.textContent = session.domain;
    const detail = document.createElement("small");
    detail.textContent = session.active ? `${new Date(session.expiresAt).toLocaleString("zh-CN")} 自动关闭 · ${session.rules.map((rule) => `${rule.protocol.toUpperCase()} ${rule.ports}`).join(" · ")}` : "已关闭";
    copy.append(title, domain, detail);
    const actions = document.createElement("div");
    actions.className = "share-actions";
    const copyDomain = document.createElement("button");
    copyDomain.type = "button";
    copyDomain.className = "secondary compact";
    copyDomain.textContent = "复制域名";
    copyDomain.disabled = !session.active;
    copyDomain.addEventListener("click", () => copyText(session.domain, copyDomain));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "secondary compact danger";
    close.textContent = "立即关闭";
    close.disabled = !session.active;
    close.addEventListener("click", async () => {
      if (!confirm(`关闭 ${session.domain} 的所有游戏端口？`)) return;
      await fetch(`/api/games/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      await refreshGames();
    });
    actions.append(copyDomain, close);
    row.append(copy, actions);
    gameSessions.append(row);
  }
  if (!sessions.length) gameSessions.textContent = "当前没有启用的游戏串流入口。";
}

async function refreshGames() {
  const response = await fetch("/api/games", { cache: "no-store" });
  const result = await response.json();
  state.gameProfiles = result.profiles;
  const select = gameForm.elements.profile;
  const selected = select.value;
  select.replaceChildren(...result.profiles.map((profile) => {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = `${profile.icon} ${profile.name}`;
    return option;
  }));
  if (result.profiles.some((profile) => profile.id === selected)) select.value = selected;
  renderGameSessions(result.sessions);
}

async function activateGame(profile, host, hours = 2) {
  gameStatus.textContent = "正在让 Lucky 创建 IPv6 固定端口和防火墙规则…";
  const response = await fetch("/api/games/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile, host, hours })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "启用失败");
  gameStatus.textContent = `${result.session.domain} 已启用，请在串流客户端中填写该域名。`;
  await refreshGames();
}

function renderGameDevices(devices) {
  gameDevices.replaceChildren();
  for (const device of devices) {
    const profile = profileById(device.profile);
    const card = document.createElement("article");
    card.className = "game-card";
    const header = document.createElement("header");
    const icon = document.createElement("span");
    icon.textContent = profile?.icon || "🎮";
    const title = document.createElement("strong");
    title.textContent = profile?.name || device.profile;
    header.append(icon, title);
    const host = document.createElement("code");
    host.textContent = device.host;
    const detail = document.createElement("small");
    detail.textContent = `检测到 TCP ${device.openPorts.join(", ")} · 将开放 ${profile?.ports.join(" · ")}`;
    const enable = document.createElement("button");
    enable.type = "button";
    enable.className = "primary";
    enable.textContent = "启用 2 小时";
    enable.addEventListener("click", async () => {
      try { await activateGame(device.profile, device.host, 2); } catch (error) { gameStatus.textContent = error.message; }
    });
    card.append(header, host, detail, enable);
    gameDevices.append(card);
  }
  if (!devices.length) gameDevices.textContent = "没有发现正在监听串流端口的设备。休眠中的 PS5 或尚未启动 Steam/Sunshine 的电脑可在下方手动填写 IP。";
}

document.querySelector("#manage-games").addEventListener("click", async () => {
  gameStatus.textContent = "";
  gameDialog.showModal();
  await refreshGames();
});
document.querySelector("#close-games").addEventListener("click", () => gameDialog.close());
gameDialog.addEventListener("click", (event) => { if (event.target === gameDialog) gameDialog.close(); });
document.querySelector("#scan-games").addEventListener("click", async () => {
  const status = document.querySelector("#game-scan-status");
  status.textContent = "正在扫描常用游戏串流端口…";
  gameDevices.replaceChildren();
  try {
    const response = await fetch("/api/games/scan?refresh=1", { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "扫描失败");
    state.gameProfiles = result.profiles;
    status.textContent = `发现 ${result.devices.length} 个设备/协议组合。`;
    renderGameDevices(result.devices);
  } catch (error) {
    status.textContent = error.message;
  }
});
gameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(gameForm));
  try { await activateGame(values.profile, values.host, values.hours); } catch (error) { gameStatus.textContent = error.message; }
});

await refreshServices();
preloadDiscovery();
await Promise.all([detectRoutes(), refreshStats()]);
setInterval(detectRoutes, 60000);
setInterval(refreshStats, 60000);
