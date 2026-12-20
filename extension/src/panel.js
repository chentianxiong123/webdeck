const $ = (id) => document.getElementById(id);
const DAEMON_KEY = "webdeck_daemon";
const TOKEN_KEY = "webdeck_token";
let currentCfg = null;

function daemon() {
  return ($("daemon").value || "http://127.0.0.1:8787").replace(/\/+$/, "");
}

function setErr(msg) {
  $("errLine").textContent = msg || "";
}

function token() {
  return ($("panelToken").value || "").trim();
}

async function api(path, opts = {}) {
  const res = await fetch(daemon() + path, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json", "X-Webdeck-Token": token() },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderStatus(s) {
  const badge = $("badge");
  badge.textContent = s.running ? "运行中" : "已连接";
  badge.className = "badge " + (s.running ? "on" : "off");
  const targets = Array.isArray(s.targets) && s.targets.length
    ? s.targets.map((t) => `${t.id}（calls=${t.calls}${t.cid ? "，已续接" : ""}${t.error ? "，错误: " + t.error : ""}）`).join("\n  ")
    : "（启动后显示多个 web chat 页面）";
  $("statusLine").textContent =
    `模式: ${s.mode} | agents: ${(s.agents || []).join(", ")}\n` +
    `CDP: ${s.cdp_url}\n` +
    `web chat 目标:\n  ${targets}\n` +
    (Array.isArray(s.missing_targets) && s.missing_targets.length ? `未打开: ${s.missing_targets.join(", ")}\n` : "") +
    (s.cooldowns && Object.keys(s.cooldowns).length ? `冷却中: ${Object.entries(s.cooldowns).map(([k, v]) => `${k}(${v}s)`).join(", ")}\n` : "") +
    `最近轮次: ${s.last_round}${s.started_at ? " | 启动: " + s.started_at : ""}`;
  $("errLine").textContent = s.last_error || "";
  renderTargets(s);
}

function renderTargets(s) {
  const box = $("targetsBox");
  if (!box) return;
  box.textContent = "";
  const paused = new Set(s.paused_targets || []);
  const rows = [...(s.targets || []), ...(s.paused_targets || []).filter((id) => !(s.targets || []).some((t) => t.id === id)).map((id) => ({ id, pausedOnly: true }))];
  for (const t of rows) {
    const row = document.createElement("div");
    row.className = "target-row" + (paused.has(t.id) ? " paused" : "");
    const name = document.createElement("span");
    name.className = "tname";
    name.textContent = t.pausedOnly ? `${t.id}（已暂停）` : `${t.id} · calls=${t.calls}${t.cid ? " · 已续接" : ""}${t.error ? " · " + t.error : ""}`;
    const btn = document.createElement("button");
    btn.className = "ghost small";
    btn.textContent = paused.has(t.id) ? "恢复" : "暂停";
    btn.onclick = async () => {
      try {
        await api(paused.has(t.id) ? "/api/target/resume" : "/api/target/pause", { method: "POST", body: { id: t.id } });
        await refresh();
      } catch (e) {
        setErr(String(e.message || e));
      }
    };
    row.append(name, btn);
    box.append(row);
  }
}

async function refresh() {
  try {
    const s = await api("/api/status");
    renderStatus(s);
    $("badge").className = "badge " + (s.running ? "on" : "off");
  } catch (e) {
    $("badge").textContent = "未连接";
    $("badge").className = "badge off";
    $("statusLine").textContent = "无法连接本地服务，请先运行: node src/cli.ts serve --config config.toml";
    setErr(String(e.message || e));
  }
}

function fillConfig(cfg) {
  currentCfg = cfg;
  const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ""; };
  set("agent_mode", cfg.agent.mode);
  set("agent_model", cfg.agent.model);
  set("model_base_url", cfg.model.base_url);
  set("model_model", cfg.model.model);
  $("model_api_key").value = "";
  set("model_timeout_s", cfg.model.timeout_s);
  set("sched_max_rounds", cfg.scheduler.max_rounds);
  set("sched_timeout_s", cfg.scheduler.timeout_s);
  set("sched_max_retries", cfg.scheduler.max_retries);
  set("browser_cdp_url", cfg.browser.cdp_url);
  set("browser_page_url_contains", cfg.browser.page_url_contains);
  set("browser_assistant_selector", cfg.browser.assistant_selector);
  set("browser_user_message_selector", cfg.browser.user_message_selector);
  set("browser_input_selector", cfg.browser.input_selector);
  set("browser_send_selector", cfg.browser.send_selector);
  set("browser_generating_selector", cfg.browser.generating_selector);
  set("browser_code_block_selector", cfg.browser.code_block_selector);
  set("browser_platforms_data_path", cfg.browser.platforms_data_path);
  set("browser_platform_key", cfg.browser.platform_key);
}

async function loadConfig() {
  try {
    const r = await api("/api/config");
    fillConfig(r.config);
    setErr("");
  } catch (e) {
    setErr(String(e.message || e));
  }
}

function num(id) { return Number($(id).value); }

async function saveConfig() {
  try {
    const existing = currentCfg;
    const payload = {
      agent: {
        mode: $("agent_mode").value,
        model: $("agent_model").value,
      },
      model: {
        base_url: $("model_base_url").value,
        model: $("model_model").value,
        timeout_s: num("model_timeout_s"),
      },
      scheduler: {
        max_rounds: num("sched_max_rounds"),
        timeout_s: num("sched_timeout_s"),
        max_retries: num("sched_max_retries"),
      },
      browser: {
        cdp_url: $("browser_cdp_url").value,
        page_url_contains: $("browser_page_url_contains").value,
        assistant_selector: $("browser_assistant_selector").value,
        user_message_selector: $("browser_user_message_selector").value,
        input_selector: $("browser_input_selector").value,
        send_selector: $("browser_send_selector").value,
        generating_selector: $("browser_generating_selector").value,
        code_block_selector: $("browser_code_block_selector").value,
        platforms_data_path: $("browser_platforms_data_path").value,
        platform_key: $("browser_platform_key").value,
      },
    };
    const key = $("model_api_key").value;
    if (key && key !== "••••••" && existing) payload.model.api_key = key;
    const r = await api("/api/config", { method: "POST", body: payload });
    fillConfig(r.config);
    setErr(r.note || "已保存");
    await refresh();
  } catch (e) {
    setErr(String(e.message || e));
  }
}

async function scanActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error("没有活动标签页");
    const result = await chrome.tabs.sendMessage(tab.id, { type: "webdeck_scan" });
    if (!result || !result.ok) throw new Error(result?.error || "扫描失败");
    $("scanInfo").textContent = `${result.title || ""} — ${result.url || ""} — 找到 ${result.count} 个块`;
    const box = $("blocks");
    box.innerHTML = "";
    for (const b of result.blocks) {
      const div = document.createElement("div");
      div.className = "block";
      const head = document.createElement("div");
      head.className = "block-head";
      const lang = document.createElement("span");
      lang.textContent = `${b.lang} · ${b.source}`;
      const copy = document.createElement("button");
      copy.className = "ghost small";
      copy.textContent = "复制";
      copy.onclick = () => navigator.clipboard.writeText(b.text);
      head.append(lang, copy);
      const pre = document.createElement("pre");
      pre.textContent = b.text;
      div.append(head, pre);
      box.append(div);
    }
    if (!result.blocks.length) box.textContent = "当前页没有找到 agentjob / agentresult 块";
    setErr("");
  } catch (e) {
    setErr("扫描失败: " + String(e.message || e));
  }
}

async function init() {
  const stored = await chrome.storage.local.get([DAEMON_KEY, TOKEN_KEY]);
  if (stored[DAEMON_KEY]) $("daemon").value = stored[DAEMON_KEY];
  if (stored[TOKEN_KEY]) $("panelToken").value = stored[TOKEN_KEY];
  $("daemon").addEventListener("change", async () => {
    await chrome.storage.local.set({ [DAEMON_KEY]: daemon() });
    await refresh();
    await loadConfig();
  });
  $("panelToken").addEventListener("change", async () => {
    await chrome.storage.local.set({ [TOKEN_KEY]: token() });
    await refresh();
    await loadConfig();
  });
  $("reconnect").onclick = async () => { await refresh(); await loadConfig(); };
  $("startBtn").onclick = async () => {
    try { await api("/api/start", { method: "POST" }); await refresh(); } catch (e) { setErr(String(e.message || e)); }
  };
  $("stopBtn").onclick = async () => {
    try { await api("/api/stop", { method: "POST" }); await refresh(); } catch (e) { setErr(String(e.message || e)); }
  };
  $("saveCfg").onclick = saveConfig;
  $("scanBtn").onclick = scanActiveTab;
  await refresh();
  await loadConfig();
  setInterval(refresh, 3000);
}

init();
