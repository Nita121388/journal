/**
 * skills.js — 本机 Skills 状态（views 层，右上角身份区之一）
 *
 * 从 host 拉取 skill-status，渲染到右上角弹窗（#skills-popover），同步 header 状态点。
 * 弹窗生命周期走 features/layer-stack（Esc / 外点关闭），与其它浮层同一套优先级；
 * 不再在左栏占区块（2026-11-12 改为右上角入口）。
 *
 * host 侧的 `install counts` 只反映「文件在不在」，本层额外用 `lines/sameAsSource`
 * 标出「装着但落后于项目源」的副本 —— 那是最常见的坏状态（文件存在 → 界面显示 ✅，
 * 但 agent 读到的是旧版 skill）。
 *
 * 三态口径（与 host/lib/identity.mjs 对齐，宁可说不知道、不冒充结论）：
 *   sameAsSource === false → ⚠️ 落后；=== true → ✅ 一致；=== null（源缺失/无法读）→ ❔ 已装但无法比对。
 * 未装或落后时弹窗里给「可复制的同步命令」——由人或 agent 执行，界面绝不代写用户目录。
 */

import { els } from '../components/dom-refs.js';
import { showToast } from '../features/toast.js';
import { popLayer, pushLayer } from '../features/layer-stack.js';
import { anchorPopover } from '../features/popover.js';
import { getPort } from '../platform/index.js';
import { ROUTES } from '../shared/protocol.js';

const POP_ID = 'skills-popover';
/** 缓存有效期：过期后打开弹窗自动重拉（一次 GET + 几次 stat，代价很低） */
const CACHE_TTL_MS = 5 * 60 * 1000;

export let skillsCache = null;
let skillsLoadedAt = 0;
let anchorEl = null;

/* ---------- 纯逻辑（无 DOM，便于单测） ---------- */

/**
 * 缓存是否仍然新鲜。
 * @param {number} [now]
 */
export function hasFreshCache(now = Date.now()) {
  return Boolean(skillsCache) && (now - skillsLoadedAt) < CACHE_TTL_MS;
}

/**
 * 顶部结论行。
 * tone: ok / stale / bad / unknown —— 同时决定 header 状态点颜色。
 * @param {ReturnType<typeof normalizeStatus>} s
 * @returns {{text: string, tone: 'ok'|'stale'|'bad'|'unknown', installed: boolean}}
 */
export function skillSummary(s) {
  if (!s) return { text: '⚠️ host 未连接，无法检测', tone: 'unknown', installed: false };
  const base = `journal skill：${s.installed ? '✅ 已安装' : '❌ 未安装'}（${s.installedCount}/${s.total}）`;
  if (s.staleCount > 0) {
    return { text: `${base} · ${s.staleCount} 处落后于项目源`, tone: 'stale', installed: s.installed };
  }
  if (s.installed && !s.sourceInstalled) {
    // 项目源读不到：副本还在，但「是否落后」没法说 —— 不冒充，也不吓唬
    return { text: `${base} · ❔ 项目源不可读，无法比对`, tone: 'unknown', installed: s.installed };
  }
  return { text: base, tone: s.installed ? 'ok' : 'bad', installed: s.installed };
}

/**
 * 单个位置的徽标（三态不冒充）：
 * 未安装 ❌；源明确不同 ⚠️；明确一致 ✅；无法比对（sameAsSource === null）❔。
 * @param {{installed?: boolean, sameAsSource?: boolean|null, lines?: number}} loc
 * @param {number|null} [sourceLines]
 * @returns {{text: string, title: string}}
 */
export function skillItemBadge(loc, sourceLines) {
  if (!loc?.installed) return { text: '❌', title: '未安装' };
  // 只有 host **明确**说“内容不同”才报落后；null（无法比对）不冒充成落后或一致
  if (loc.sameAsSource === false) {
    const lines = loc.lines ?? '?';
    const src = sourceLines ?? '?';
    return { text: '⚠️', title: `落后于项目源（${lines}/${src} 行）—— 需要重新同步` };
  }
  if (loc.sameAsSource === true) return { text: '✅', title: '与项目源一致' };
  return { text: '❔', title: '已安装（项目源不可读，无法比对）' };
}

/** platform key → 展示名（host 用稳定 key，展示词归前端） */
const PLATFORM_LABEL = {
  Pi: 'Pi (.agents)',
  Claude: 'Claude Code',
  Codex: 'Codex',
  skillshare: 'skillshare 正本',
};

/**
 * 入口行的展示名：junction 去重后一行可能挂多个入口，拼成「A / B」。
 * @param {string[]|string|undefined} platforms
 * @returns {string}
 */
export function platformLabel(platforms) {
  const arr = Array.isArray(platforms) ? platforms : (platforms ? [platforms] : []);
  return arr.map((p) => PLATFORM_LABEL[p] ?? p).join(' / ');
}

/**
 * 单个入口的目录：`…/journal/SKILL.md` → `…/journal`（同步命令用）。
 * @param {string} p
 * @returns {string}
 */
export function dirOfSkillMd(p) {
  return String(p ?? '').replace(/[\\/]SKILL\.md$/, '');
}

/**
 * 同步命令（可复制，交给人或 agent 执行；界面绝不代写用户目录）。
 * 源缺失时返回 null —— 没有源就没法同步，别给一条复制过来跑不了的命令。
 * @param {string|null|undefined} sourceFile 项目源 SKILL.md 路径
 * @param {string} dir 目标入口目录
 * @returns {string|null}
 */
export function syncCommand(sourceFile, dir) {
  if (!sourceFile || !dir) return null;
  return `mkdir -p "${dir}" && cp "${sourceFile}" "${dir}/SKILL.md"`;
}

/**
 * host 回包 → 渲染用的稳定结构（缺失字段归一，避免渲染层到处判空）。
 * 新版 host 的入口行带 `platforms` 数组（junction 去重后合并），旧版是单个 `platform` 字符串。
 * 项目源行不再混在 locations 里：`sourceFile`/`sourceInstalled`/`sourceLines` 是顶层字段。
 * @param {any} s
 */
export function normalizeStatus(s) {
  if (!s) return null;
  const locations = (Array.isArray(s.locations) ? s.locations : []).map((l) => ({
    ...l,
    platforms: Array.isArray(l.platforms) ? l.platforms : (l.platform ? [l.platform] : []),
  }));
  return {
    installed: Boolean(s.installed),
    installedCount: Number(s.installedCount ?? 0),
    total: Number(s.total ?? locations.length),
    staleCount: Number(s.staleCount ?? 0),
    sourceFile: typeof s.sourceFile === 'string' ? s.sourceFile : null,
    sourceInstalled: s.sourceInstalled === undefined ? null : Boolean(s.sourceInstalled),
    sourceLines: Number.isFinite(s.sourceLines) ? s.sourceLines : null,
    locations,
  };
}

/* ---------- 渲染 ---------- */

/** header 状态点（tone → class） */
function setHeaderTone(tone) {
  const btn = els.skillsBtn;
  if (!btn) return;
  btn.classList.remove('is-ok', 'is-stale', 'is-bad', 'is-unknown');
  btn.classList.add(`is-${tone}`);
  const label = { ok: '已安装', stale: '副本落后', bad: '未安装', unknown: '检测中' }[tone] ?? '检测中';
  btn.title = `AI Skill 状态：${label}（点击查看各 agent 的安装/同步情况）`;
}

export function renderSkillStatus() {
  const s = normalizeStatus(skillsCache);
  const sum = skillSummary(s);
  setHeaderTone(sum.tone);
  if (els.skillsOverall) {
    els.skillsOverall.textContent = sum.text;
    els.skillsOverall.dataset.tone = sum.tone;
  }
  els.skillsList?.replaceChildren();
  if (els.skillsSync) els.skillsSync.classList.add('hidden');
  if (!s || !els.skillsList) return;

  for (const loc of s.locations) {
    const label = platformLabel(loc.platforms);
    const li = document.createElement('li');
    li.className = 'skills-item';

    const info = document.createElement('div');
    info.className = 'skills-item-info';

    const top = document.createElement('div');
    top.className = 'skills-item-top';
    const badge = skillItemBadge(loc, s.sourceLines);
    const dot = document.createElement('span');
    dot.textContent = badge.text;
    dot.title = badge.title;
    dot.className = 'skills-item-dot';
    const name = document.createElement('span');
    name.className = 'skills-item-name';
    name.textContent = label;
    top.append(dot, name);
    info.append(top);

    const path = document.createElement('div');
    path.className = 'skills-item-desc';
    path.textContent = loc.path;
    path.title = loc.path;
    info.append(path);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'skills-copy-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(loc.path);
        showToast(`✅ 已复制 ${label} 路径`, 'success');
      } catch {
        showToast('复制失败，请手动复制', 'error');
      }
    });

    li.append(info, copyBtn);
    els.skillsList.append(li);
  }

  renderSyncCommands(s);
}

/**
 * 「未装 / 落后」入口的同步命令区：一条可直接执行的 mkdir + cp，
 * 只负责展示与复制，绝不代执行 —— 用户目录由人或 agent 自己改。
 * @param {ReturnType<typeof normalizeStatus>} s
 */
function renderSyncCommands(s) {
  const wrap = els.skillsSync;
  if (!wrap) return;
  wrap.replaceChildren();
  const need = s.locations.filter((l) => !l.installed || l.sameAsSource === false);
  const cmds = need
    .map((l) => ({ label: platformLabel(l.platforms), cmd: syncCommand(s.sourceFile, dirOfSkillMd(l.path)) }))
    .filter((x) => x.cmd);
  if (!cmds.length) { wrap.classList.add('hidden'); return; }

  const head = document.createElement('div');
  head.className = 'skills-sync-head';
  head.textContent = '同步命令（复制后交给人或 agent 执行）';
  wrap.append(head);

  for (const { label, cmd } of cmds) {
    const row = document.createElement('div');
    row.className = 'skills-sync-row';
    const code = document.createElement('code');
    code.className = 'skills-sync-cmd';
    code.textContent = cmd;
    code.title = `${label}：${cmd}`;
    const copyBtn = document.createElement('button');
    copyBtn.className = 'skills-copy-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(cmd);
        showToast(`✅ 已复制 ${label} 同步命令`, 'success');
      } catch {
        showToast('复制失败，请手动复制', 'error');
      }
    });
    row.append(code, copyBtn);
    wrap.append(row);
  }

  const tip = document.createElement('p');
  tip.className = 'skills-sync-tip';
  tip.textContent = '多个入口若是 junction 指向同一物理存储，同步一处即可全部生效。';
  wrap.append(tip);
  wrap.classList.remove('hidden');
}

/* ---------- 加载 ---------- */

export async function loadSkillStatus() {
  try {
    const data = await getPort().hostFetch('GET', ROUTES.skillStatus);
    skillsCache = data?.data ?? null;
  } catch {
    skillsCache = null;
  }
  skillsLoadedAt = Date.now();
  renderSkillStatus();
}

/* ---------- 弹窗生命周期（右上角入口） ---------- */

export function closeSkillsPopover() {
  popLayer(POP_ID);
  els.skillsPopover?.classList.add('hidden');
  anchorEl?.setAttribute('aria-expanded', 'false');
  anchorEl = null;
}

/**
 * 打开/切换 Skills 弹窗（锚定在 header 按钮下方，右对齐）。
 * 同锚点重复点击 = 关闭（点锚点不算外点，见 layer-stack 的 ignore）。
 * @param {HTMLElement|null} anchor
 */
export async function openSkillsPopover(anchor) {
  const pop = els.skillsPopover;
  if (!pop || !anchor) return;
  if (anchorEl === anchor && !pop.classList.contains('hidden')) { closeSkillsPopover(); return; }
  closeSkillsPopover();

  anchorEl = anchor;
  pop.classList.remove('hidden');
  anchor.setAttribute('aria-expanded', 'true');

  // 固定定位在按钮下方、右缘对齐（两轴都夹在视口内，窄侧栏不出界）
  anchorPopover(pop, anchor);

  pushLayer({ id: POP_ID, el: pop, close: closeSkillsPopover, ignore: [anchor] });

  if (hasFreshCache()) renderSkillStatus();
  else await loadSkillStatus();
}
