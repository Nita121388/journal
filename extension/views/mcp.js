/**
 * mcp.js — 本机 MCP 配置概况（views 层，右上角身份区之一）
 *
 * 从 host 拉取 /api/mcp（host/lib/identity.mjs 只读解析各客户端配置文本，
 * 绝不执行其中的 command、绝不连接 url），渲染到右上角弹窗（#mcp-popover）。
 *
 * 口径：
 *   - 坏配置文件 host 侧只记 error 不崩，弹窗里以「解析失败」行展示；
 *   - 四个客户端入口恒全列（含未创建的），给「还没配 MCP」的引导；
 *   - 0 个 server 时给引导文案（把条目加进任一文件后刷新）；
 *   - host 未连接 → 灰色徽标 + 标题写明原因，不弹错、不阻塞其它功能。
 */

import { els } from '../components/dom-refs.js';
import { showToast } from '../features/toast.js';
import { popLayer, pushLayer } from '../features/layer-stack.js';
import { anchorPopover } from '../features/popover.js';
import { getPort } from '../platform/index.js';
import { ROUTES } from '../shared/protocol.js';

const POP_ID = 'mcp-popover';
/** 缓存有效期：过期后打开弹窗自动重拉（一次 GET + 几次读文件，代价很低） */
const CACHE_TTL_MS = 5 * 60 * 1000;

export let mcpCache = null;
let mcpLoadedAt = 0;
let mcpError = null;
let anchorEl = null;

/* ---------- 纯逻辑（无 DOM，便于单测） ---------- */

/** 缓存是否仍然新鲜。 @param {number} [now] */
export function hasFreshMcpCache(now = Date.now()) {
  return Boolean(mcpCache) && (now - mcpLoadedAt) < CACHE_TTL_MS;
}

/**
 * host 回包 → 渲染用的稳定结构（缺失字段归一，避免渲染层到处判空）。
 * @param {any} s
 */
export function normalizeMcp(s) {
  if (!s) return null;
  const servers = Array.isArray(s.servers) ? s.servers : [];
  const clients = Array.isArray(s.clients) ? s.clients : [];
  const errors = Array.isArray(s.errors) ? s.errors : [];
  const stats = {
    total: servers.length,
    clients: new Set(servers.flatMap((x) => (Array.isArray(x.sources) ? x.sources : []).map((src) => src.client))).size,
    stdio: servers.filter((x) => x.transport === 'stdio').length,
    http: servers.filter((x) => x.transport === 'http').length,
  };
  return { servers, clients, errors, stats };
}

/**
 * 顶部结论行。tone: ok / warn / bad / unknown —— 同时决定徽标状态点颜色。
 * 有 server 且无解析错误 → ok；有 server 但有坏文件 → warn；
 * 一个都没有 → bad（引导安装态）；host 不可达 → unknown。
 * @param {ReturnType<typeof normalizeMcp>} s
 * @param {string|null} err host 检测失败原因（null = 成功或还没试过）
 * @returns {{text: string, tone: 'ok'|'warn'|'bad'|'unknown'}}
 */
export function mcpSummary(s, err) {
  if (err) return { text: `⚠️ MCP 检测失败（${err}）`, tone: 'unknown' };
  if (!s) return { text: '检测中…', tone: 'unknown' };
  if (s.stats.total === 0) return { text: '本机还没有配置任何 MCP server', tone: 'bad' };
  const base = `${s.stats.total} 个 server · ${s.stats.clients} 个客户端在用（stdio ${s.stats.stdio} · http ${s.stats.http}）`;
  if (s.errors.length > 0) return { text: `${base} · ${s.errors.length} 个配置文件解析失败`, tone: 'warn' };
  return { text: base, tone: 'ok' };
}

/** platform/transport 徽标文案：stdio / http / unknown */
export function transportText(t) {
  return t === 'http' || t === 'stdio' ? t : 'unknown';
}

/* ---------- 渲染 ---------- */

/** 徽标状态点（tone → class） */
function setHeaderTone(tone) {
  const btn = els.mcpBtn;
  if (!btn) return;
  btn.classList.remove('is-ok', 'is-warn', 'is-bad', 'is-unknown');
  btn.classList.add(`is-${tone}`);
  const label = { ok: '已配置', warn: '有坏配置', bad: '未配置', unknown: '检测中' }[tone] ?? '检测中';
  btn.title = `MCP 状态：${label}（点击查看各客户端的 MCP server 配置）`;
}

/** 复制小按钮（就地反馈，路径本身就在界面上） */
function copyButton(text, okMsg) {
  const btn = document.createElement('button');
  btn.className = 'skills-copy-btn';
  btn.type = 'button';
  btn.textContent = '复制';
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`✅ 已复制${okMsg}`, 'success');
    } catch {
      showToast('复制失败，请手动复制', 'error');
    }
  });
  return btn;
}

export function renderMcp() {
  const s = normalizeMcp(mcpCache);
  const sum = mcpSummary(s, mcpError);
  setHeaderTone(sum.tone);
  if (els.mcpOverall) {
    els.mcpOverall.textContent = sum.text;
    els.mcpOverall.dataset.tone = sum.tone;
  }
  els.mcpServerList?.replaceChildren();
  els.mcpClientList?.replaceChildren();
  if (!s || !els.mcpServerList || !els.mcpClientList) return;

  // server 列表：名称 + transport 徽标 + command/url（只展示，绝不执行/连接）
  for (const sv of s.servers) {
    const li = document.createElement('li');
    li.className = 'skills-item';

    const info = document.createElement('div');
    info.className = 'skills-item-info';

    const top = document.createElement('div');
    top.className = 'skills-item-top';
    const name = document.createElement('span');
    name.className = 'skills-item-name';
    name.textContent = sv.name;
    const badge = document.createElement('span');
    badge.className = `mcp-transport is-${transportText(sv.transport)}`;
    badge.textContent = transportText(sv.transport);
    top.append(name, badge);
    info.append(top);

    const endpoint = document.createElement('div');
    endpoint.className = 'skills-item-desc';
    endpoint.textContent = sv.url || sv.command || '—';
    endpoint.title = endpoint.textContent;
    info.append(endpoint);

    const sources = document.createElement('div');
    sources.className = 'mcp-sources';
    for (const src of Array.isArray(sv.sources) ? sv.sources : []) {
      const chip = document.createElement('span');
      chip.className = 'mcp-source-chip';
      chip.textContent = src.client;
      chip.title = `${src.file}${src.scope ? `（${src.scope}）` : ''}`;
      sources.append(chip);
    }
    info.append(sources);
    li.append(info);
    els.mcpServerList.append(li);
  }

  // 解析失败的客户端：只记一行，不崩也不打断其它客户端的展示
  for (const e of s.errors) {
    const li = document.createElement('li');
    li.className = 'skills-item';
    const info = document.createElement('div');
    info.className = 'skills-item-info';
    const top = document.createElement('div');
    top.className = 'skills-item-top';
    const name = document.createElement('span');
    name.className = 'skills-item-name';
    name.textContent = `${e.client} · 解析失败`;
    top.append(name);
    info.append(top);
    const desc = document.createElement('div');
    desc.className = 'skills-item-desc';
    desc.textContent = e.error;
    desc.title = `${e.file}：${e.error}`;
    info.append(desc);
    li.append(info, copyButton(e.file, `${e.client} 配置路径`));
    els.mcpServerList.append(li);
  }

  // 四个客户端配置文件入口（未创建也列出，供引导安装）
  for (const c of s.clients) {
    const li = document.createElement('li');
    li.className = 'mcp-client-item' + (c.exists ? '' : ' is-missing');
    const name = document.createElement('span');
    name.className = 'mcp-client-name';
    name.textContent = c.client;
    const path = document.createElement('span');
    path.className = 'mcp-client-path';
    path.textContent = c.exists ? c.file : `${c.file}（未创建）`;
    path.title = c.file;
    li.append(name, path, copyButton(c.file, `${c.client} 配置路径`));
    els.mcpClientList.append(li);
  }

  // 0 server 引导：把条目加进任一文件后刷新
  if (s.stats.total === 0 && els.mcpGuide) {
    els.mcpGuide.classList.remove('hidden');
  } else if (els.mcpGuide) {
    els.mcpGuide.classList.add('hidden');
  }
}

/* ---------- 加载 ---------- */

export async function loadMcp() {
  try {
    const res = await getPort().hostFetch('GET', ROUTES.mcp);
    if (res && res.ok === false) {
      mcpCache = null;
      mcpError = String(res.error?.message ?? res.error?.code ?? 'host 不可达');
    } else {
      mcpCache = res?.data ?? null;
      mcpError = mcpCache ? null : 'host 返回为空';
    }
  } catch (e) {
    mcpCache = null;
    mcpError = String(e?.message ?? e);
  }
  mcpLoadedAt = Date.now();
  renderMcp();
}

/* ---------- 弹窗生命周期（与 skills 弹窗同一套模式） ---------- */

export function closeMcpPopover() {
  popLayer(POP_ID);
  els.mcpPopover?.classList.add('hidden');
  anchorEl?.setAttribute('aria-expanded', 'false');
  anchorEl = null;
}

/**
 * 打开/切换 MCP 弹窗（锚定在 header 按钮下方，右对齐）。
 * 同锚点重复点击 = 关闭。
 * @param {HTMLElement|null} anchor
 */
export async function openMcpPopover(anchor) {
  const pop = els.mcpPopover;
  if (!pop || !anchor) return;
  if (anchorEl === anchor && !pop.classList.contains('hidden')) { closeMcpPopover(); return; }
  closeMcpPopover();

  anchorEl = anchor;
  pop.classList.remove('hidden');
  anchor.setAttribute('aria-expanded', 'true');

  // 固定定位在按钮下方、右缘对齐（两轴都夹在视口内）
  anchorPopover(pop, anchor);

  pushLayer({ id: POP_ID, el: pop, close: closeMcpPopover, ignore: [anchor] });

  if (hasFreshMcpCache()) renderMcp();
  else await loadMcp();
}
