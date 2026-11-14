/**
 * version.js — 版本身份徽标（views 层，右上角身份区之一）
 *
 * 存在理由（沿用 components/version-badge.js 的教训）：Chrome 加载的是**部署副本**，
 * 改了看不到时用户无法判断「我看到的是新包还是旧包」。徽标把「跑的是哪一版」
 * 摆在右上角，并用仓库 manifest 版本对比出「部署副本是否落后」。
 *
 * 分工：
 *   - 运行版本 = `chrome.runtime.getManifest()`（platform 端口注入，单一真值）；
 *   - 仓库版本 = host `GET /api/version`（读 <仓库>/extension/manifest.json）；
 *   - host 不可达 / 仓库读不到 → 落后与否 `?`（不知道），绝不冒充「已最新」。
 *
 * 标记：dev（manifest name 含 "(dev)"）· stale↑（仓库版本更新）· ?（无法判定）。
 */

import { els } from '../components/dom-refs.js';
import { showToast } from '../features/toast.js';
import { popLayer, pushLayer } from '../features/layer-stack.js';
import { anchorPopover } from '../features/popover.js';
import { getPort } from '../platform/index.js';
import { ROUTES } from '../shared/protocol.js';

const POP_ID = 'version-popover';
const CACHE_TTL_MS = 5 * 60 * 1000;

/** 仓库侧版本信息（{ repoVersion, repoName, projectDir }）；null = 还没取到 */
export let repoInfo = null;
let repoLoadedAt = 0;
let repoError = null;
let anchorEl = null;

/* ---------- 纯逻辑（无 DOM，便于单测） ---------- */

/**
 * 语义化版本比较（只比较数字段，忽略预发布后缀）。
 * @param {string} a
 * @param {string} b
 * @returns {number} a>b → 1；a<b → -1；相同 → 0
 */
export function cmpVersion(a, b) {
  const norm = (v) => String(v ?? '').trim().replace(/^v/i, '').split('-')[0].split('.');
  const pa = norm(a);
  const pb = norm(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = Number.parseInt(pa[i] ?? '0', 10) || 0;
    const y = Number.parseInt(pb[i] ?? '0', 10) || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/**
 * 徽标模型：展示文本 + 标记 + 悬停标题 + 可复制版本串。
 *
 * @param {{version?: string, version_name?: string, name?: string}|null|undefined} running 运行中的 manifest
 * @param {{repoVersion?: string|null, repoName?: string|null, projectDir?: string}|null} repo host 报告的仓库版本（null = host 不可达）
 * @returns {{label: string, dev: boolean, stale: boolean|null, title: string, copy: string}}
 */
export function versionChipModel(running, repo) {
  const version = String(running?.version ?? '').trim();
  const versionName = String(running?.version_name ?? '').trim();
  const name = String(running?.name ?? '').trim();
  const repoVersion = repo && typeof repo.repoVersion === 'string' ? repo.repoVersion.trim() : '';

  const label = version ? `v${version}` : 'v?';
  const dev = /\(dev\)/i.test(name);

  // 三态：仓库版本可读 → true/false；仓库不可达或版本缺失 → null（不知道）
  let stale = null;
  if (version && repoVersion && /^\d/.test(repoVersion)) {
    stale = cmpVersion(repoVersion, version) > 0;
  }

  const titleLines = [];
  titleLines.push([name, version ? `v${version}` : '', versionName].filter(Boolean).join(' · ') || '版本信息缺失');
  if (dev) titleLines.push('开发版（dev）');
  titleLines.push(
    stale === null
      ? '与仓库版本对比：不知道（host 不可达或仓库版本缺失）'
      : stale
        ? `⚠ 部署副本落后于仓库（仓库 v${repoVersion}，运行 v${version}）—— 需要重新部署`
        : `与仓库版本一致（v${version}）`,
  );
  if (repo?.projectDir) titleLines.push(`仓库：${repo.projectDir}`);

  const copy = [
    `${name || 'Journal'} v${version || '?'}${dev ? ' (dev)' : ''}`,
    `version_name ${versionName || '-'}`,
    `repo ${repoVersion || 'unknown'}`,
    `stale ${stale === null ? 'unknown' : String(stale)}`,
  ].join('  ');

  return { label, dev, stale, title: titleLines.join('\n'), copy };
}

/* ---------- 渲染 ---------- */

/**
 * 渲染头部版本徽标（标记：dev / stale↑ / ?）。
 * @param {{version?: string, version_name?: string, name?: string}|null|undefined} running
 * @param {{repoVersion?: string|null, repoName?: string|null, projectDir?: string}|null} repo
 */
export function renderVersionChip(running, repo) {
  const el = els.versionChip;
  if (!el) return;
  const m = versionChipModel(running, repo);
  el.replaceChildren();

  const text = document.createElement('span');
  text.className = 'version-chip-text';
  text.textContent = m.label;
  el.append(text);

  if (m.dev) {
    const dev = document.createElement('span');
    dev.className = 'version-chip-dev';
    dev.textContent = 'dev';
    el.append(dev);
  }
  if (m.stale === true) {
    const up = document.createElement('span');
    up.className = 'version-chip-stale';
    up.textContent = '↑';
    up.setAttribute('aria-hidden', 'true');
    el.append(up);
  } else if (m.stale === null) {
    const q = document.createElement('span');
    q.className = 'version-chip-unknown';
    q.textContent = '?';
    q.setAttribute('aria-hidden', 'true');
    el.append(q);
  }

  el.title = m.title;
  el.setAttribute('aria-label', `版本 ${m.label}（点击查看完整版本身份）`);
  el.classList.toggle('is-stale', m.stale === true);
  el.classList.toggle('is-unknown', m.stale === null);
  el.dataset.versionCopy = m.copy;
  el.hidden = false;
}

function line(label, value, { mono = false, tone = '' } = {}) {
  const row = document.createElement('div');
  row.className = 'version-line';
  const k = document.createElement('span');
  k.className = 'version-line-key';
  k.textContent = label;
  const v = document.createElement('span');
  v.className = 'version-line-val' + (mono ? ' is-mono' : '') + (tone ? ` is-${tone}` : '');
  v.textContent = value;
  v.title = value;
  row.append(k, v);
  return row;
}

export function renderVersionPopover(running, repo) {
  const body = els.versionBody;
  if (!body) return;
  const m = versionChipModel(running, repo);
  const version = String(running?.version ?? '').trim();
  const versionName = String(running?.version_name ?? '').trim();
  const name = String(running?.name ?? '').trim();
  const repoVersion = repo?.repoVersion ? String(repo.repoVersion) : '';

  body.replaceChildren();
  body.append(
    line('名称', name || '—'),
    line('运行版本', version ? `v${version}` : '—', { mono: true }),
    line('版本名', versionName || '—'),
    line('仓库版本', repoVersion || (repoError ? `读取失败（${repoError}）` : '未知'), { mono: true }),
    line(
      '部署副本',
      m.stale === null ? '无法判定（host 不可达或缺版本）' : m.stale ? '落后于仓库 —— 需重新部署' : '与仓库一致',
      { tone: m.stale === true ? 'warn' : m.stale === null ? 'muted' : 'ok' },
    ),
    line('发布类型', m.dev ? '开发版 (dev)' : '正式版', { tone: m.dev ? 'warn' : '' }),
  );
  if (repo?.projectDir) body.append(line('仓库位置', repo.projectDir, { mono: true }));
  if (repo?.repoName) body.append(line('仓库 manifest', repo.repoName));
}

/* ---------- 加载 ---------- */

/** 取仓库版本（失败静默：徽标退化为 `?`，不弹错、不阻塞页面） */
export async function loadVersion() {
  const running = getPort().getManifest?.();
  try {
    const res = await getPort().hostFetch('GET', ROUTES.version);
    if (res && res.ok === false) {
      repoInfo = null;
      repoError = String(res.error?.message ?? res.error?.code ?? 'host 不可达');
    } else {
      repoInfo = res?.data ?? null;
      repoError = repoInfo ? null : 'host 返回为空';
    }
  } catch (e) {
    repoInfo = null;
    repoError = String(e?.message ?? e);
  }
  repoLoadedAt = Date.now();
  renderVersionChip(running, repoInfo);
  return repoInfo;
}

/* ---------- 弹窗生命周期（与 skills / mcp 弹窗同一套模式） ---------- */

export function closeVersionPopover() {
  popLayer(POP_ID);
  els.versionPopover?.classList.add('hidden');
  anchorEl?.setAttribute('aria-expanded', 'false');
  anchorEl = null;
}

/**
 * 打开/切换版本弹窗。
 * @param {HTMLElement|null} anchor
 */
export async function openVersionPopover(anchor) {
  const pop = els.versionPopover;
  if (!pop || !anchor) return;
  if (anchorEl === anchor && !pop.classList.contains('hidden')) { closeVersionPopover(); return; }
  closeVersionPopover();

  anchorEl = anchor;
  pop.classList.remove('hidden');
  anchor.setAttribute('aria-expanded', 'true');

  // 固定定位在按钮下方、右缘对齐（两轴都夹在视口内）
  anchorPopover(pop, anchor);

  pushLayer({ id: POP_ID, el: pop, close: closeVersionPopover, ignore: [anchor] });

  const fresh = repoInfo !== null && (Date.now() - repoLoadedAt) < CACHE_TTL_MS;
  if (!fresh) await loadVersion();
  const running = getPort().getManifest?.();
  renderVersionPopover(running, repoInfo);

  const copyBtn = els.versionCopy;
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(els.versionChip?.dataset.versionCopy ?? '');
        showToast('✅ 已复制版本信息', 'success');
      } catch {
        showToast('复制失败，请手动复制', 'error');
      }
    };
  }
}
