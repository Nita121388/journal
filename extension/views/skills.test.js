// @vitest-environment jsdom
/**
 * skills.test.js — 本机 Skills 状态（jsdom）
 *
 * 覆盖纯逻辑分支（结论行语气、单位置徽标三态、归一化兜底、同步命令）
 * 与渲染链路（假端口注入 → loadSkillStatus → 弹窗条目 / 同步命令区 / header 状态点）。
 * 弹窗开关本身走 layer-stack（Esc / 外点），那部分由 dev-loop 端到端断言。
 */
import { describe, it, expect, vi } from 'vitest';
import { makePort, apiOk } from '../test-helpers.mjs';
import { ROUTES } from '../shared/protocol.js';

/** 干净加载：els 是模块级 DOM 引用，必须先在 document 里摆好再 import。
 * platform 端口在 resetModules 后会换新实例，必须在 reset 之后再注入。 */
async function loadSkills(port) {
  vi.resetModules();
  const { setPort } = await import('../platform/index.js');
  setPort(port ?? makePort());
  document.body.innerHTML = `
    <button id="btn-skills"></button>
    <div id="skills-popover" class="hidden"></div>
    <div id="skills-overall"></div>
    <ul id="skills-list"></ul>
    <div id="skills-sync" class="hidden"></div>
    <button id="btn-skills-refresh"></button>
    <button id="btn-skills-copy"></button>
  `;
  return import('./skills.js');
}

/** 一份典型的 host 回包（来源 344 行；Claude 落后；skillshare 未装；Pi 与 Codex junction 合并） */
function sampleStatus() {
  return {
    name: 'journal',
    sourceFile: '/repo/.agents/skills/journal/SKILL.md',
    sourceInstalled: true,
    sourceLines: 344,
    installed: true, installedCount: 3, total: 4, staleCount: 1,
    locations: [
      { platforms: ['Pi', 'Codex'], path: 'b/SKILL.md', installed: true, lines: 344, sameAsSource: true },
      { platforms: ['Claude'], path: 'c/SKILL.md', installed: true, lines: 125, sameAsSource: false },
      { platforms: ['skillshare'], path: 'e/SKILL.md', installed: false },
      { platforms: ['Codex'], path: 'd/SKILL.md', installed: true, lines: 344, sameAsSource: null },
    ],
  };
}

describe('skillSummary', () => {
  it('无缓存 → unknown（host 未连接）', async () => {
    const m = await loadSkills();
    expect(m.skillSummary(null)).toEqual({ text: '⚠️ host 未连接，无法检测', tone: 'unknown', installed: false });
  });
  it('全部一致 → ok；有落后 → stale 并计数', async () => {
    const m = await loadSkills();
    const ok = { ...sampleStatus(), staleCount: 0 };
    expect(m.skillSummary(ok).tone).toBe('ok');
    expect(m.skillSummary(ok).text).toContain('已安装（3/4）');
    const stale = m.skillSummary(sampleStatus());
    expect(stale.tone).toBe('stale');
    expect(stale.text).toContain('1 处落后于项目源');
  });
  it('已装但项目源不可读 → unknown，不冒充 ok/stale', async () => {
    const m = await loadSkills();
    const s = { installed: true, installedCount: 1, total: 1, staleCount: 0, sourceInstalled: false, locations: [] };
    const r = m.skillSummary(s);
    expect(r.tone).toBe('unknown');
    expect(r.text).toContain('项目源不可读');
  });
  it('一处都没装 → bad', async () => {
    const m = await loadSkills();
    expect(m.skillSummary({ installed: false, installedCount: 0, total: 5, staleCount: 0, locations: [] }).tone).toBe('bad');
  });
});

describe('skillItemBadge', () => {
  it('未装 → ❌；一致 → ✅；落后 → ⚠️ 且 title 带行数对比', async () => {
    const m = await loadSkills();
    expect(m.skillItemBadge({ installed: false }, 344).text).toBe('❌');
    expect(m.skillItemBadge({ installed: true, sameAsSource: true }, 344)).toEqual({ text: '✅', title: '与项目源一致' });
    const b = m.skillItemBadge({ installed: true, sameAsSource: false, lines: 125 }, 344);
    expect(b.text).toBe('⚠️');
    expect(b.title).toContain('125/344 行');
  });
  it('行数缺失 → title 用 ? 兜底，不抛错', async () => {
    const m = await loadSkills();
    expect(m.skillItemBadge({ installed: true, sameAsSource: false }, null).title).toContain('?/? 行');
  });
  it('sameAsSource === null（源缺失）→ ❔，不冒充一致也不冒充落后', async () => {
    const m = await loadSkills();
    const b = m.skillItemBadge({ installed: true, sameAsSource: null }, 344);
    expect(b.text).toBe('❔');
    expect(b.title).toContain('无法比对');
  });
});

describe('normalizeStatus', () => {
  it('缺字段归一：staleCount/total 兜底，locations 缺省空数组', async () => {
    const m = await loadSkills();
    expect(m.normalizeStatus(null)).toBeNull();
    const n = m.normalizeStatus({ installed: true, installedCount: 3 });
    expect(n).toMatchObject({
      installed: true, installedCount: 3, total: 0, staleCount: 0,
      sourceFile: null, sourceInstalled: null, sourceLines: null, locations: [],
    });
  });
  it('顶层 sourceFile / sourceLines 直取（项目源不再是 locations 里的一行）', async () => {
    const m = await loadSkills();
    const n = m.normalizeStatus(sampleStatus());
    expect(n.sourceLines).toBe(344);
    expect(n.sourceFile).toBe('/repo/.agents/skills/journal/SKILL.md');
  });
  it('旧 host 的单个 platform 字符串归一为 platforms 数组', async () => {
    const m = await loadSkills();
    const n = m.normalizeStatus({ locations: [{ platform: 'Pi', path: 'x', installed: true }] });
    expect(n.locations[0].platforms).toEqual(['Pi']);
  });
});

describe('platformLabel / syncCommand', () => {
  it('多入口合并成「A / B」展示名；未知 key 原样输出', async () => {
    const m = await loadSkills();
    expect(m.platformLabel(['Pi', 'Claude'])).toBe('Pi (.agents) / Claude Code');
    expect(m.platformLabel('Custom')).toBe('Custom');
    expect(m.platformLabel([])).toBe('');
  });
  it('目录从 SKILL.md 反推（Windows 反斜杠也支持）', async () => {
    const m = await loadSkills();
    expect(m.dirOfSkillMd('C:\\Users\\a\\.claude\\skills\\journal\\SKILL.md')).toBe('C:\\Users\\a\\.claude\\skills\\journal');
    expect(m.dirOfSkillMd('/home/a/.codex/skills/journal/SKILL.md')).toBe('/home/a/.codex/skills/journal');
  });
  it('同步命令可复制且不代执行；源缺失返回 null', async () => {
    const m = await loadSkills();
    expect(m.syncCommand('/repo/SKILL.md', '/home/a/.claude/skills/journal'))
      .toBe('mkdir -p "/home/a/.claude/skills/journal" && cp "/repo/SKILL.md" "/home/a/.claude/skills/journal/SKILL.md"');
    expect(m.syncCommand(null, '/home/a/x')).toBeNull();
  });
});

describe('loadSkillStatus → 渲染', () => {
  it('host 离线：总览提示 + header 点 is-unknown', async () => {
    const port = makePort(); // 无响应队列 → 离线
    const m = await loadSkills(port);
    await m.loadSkillStatus();
    const overall = document.getElementById('skills-overall');
    expect(overall.textContent).toBe('⚠️ host 未连接，无法检测');
    expect(overall.dataset.tone).toBe('unknown');
    expect(document.getElementById('btn-skills').className).toContain('is-unknown');
    expect(document.getElementById('skills-list').children.length).toBe(0);
  });

  it('有数据：走 ROUTES.skillStatus，渲染 4 条 + 落后/未装条目出同步命令 + header is-stale', async () => {
    const port = makePort();
    port._pushResponse(apiOk(sampleStatus()));
    const m = await loadSkills(port);
    await m.loadSkillStatus();

    const call = port.calls.filter(c => c.kind === 'hostFetch').at(-1);
    expect(call.path).toBe(ROUTES.skillStatus);

    const list = document.getElementById('skills-list');
    expect(list.children.length).toBe(4);
    expect(list.querySelectorAll('.skills-item-dot')[0].textContent).toBe('✅');
    expect(list.querySelectorAll('.skills-item-dot')[1].textContent).toBe('⚠️');
    expect(list.querySelectorAll('.skills-item-dot')[2].textContent).toBe('❌');
    expect(list.querySelectorAll('.skills-item-dot')[3].textContent).toBe('❔');
    // 多入口合并展示「Pi (.agents) / Codex」
    expect(list.querySelectorAll('.skills-item-name')[0].textContent).toBe('Pi (.agents) / Codex');
    expect(document.getElementById('skills-overall').dataset.tone).toBe('stale');
    expect(document.getElementById('btn-skills').className).toContain('is-stale');

    // 同步命令区：落后(Claude) + 未装(skillshare) 各一条
    const sync = document.getElementById('skills-sync');
    expect(sync.classList.contains('hidden')).toBe(false);
    const cmds = sync.querySelectorAll('.skills-sync-cmd');
    expect(cmds.length).toBe(2);
    expect(cmds[0].textContent).toContain('mkdir -p "c"');
    expect(cmds[1].textContent).toContain('mkdir -p "e"');
    expect(sync.querySelectorAll('.skills-copy-btn').length).toBe(2);

    expect(m.hasFreshCache()).toBe(true);
  });

  it('全部一致且都装了 → 同步命令区保持隐藏', async () => {
    const port = makePort();
    port._pushResponse(apiOk({
      name: 'journal', sourceFile: '/repo/SKILL.md', sourceInstalled: true, sourceLines: 344,
      installed: true, installedCount: 1, total: 1, staleCount: 0,
      locations: [{ platforms: ['Pi'], path: 'b/SKILL.md', installed: true, lines: 344, sameAsSource: true }],
    }));
    const m = await loadSkills(port);
    await m.loadSkillStatus();
    expect(document.getElementById('skills-sync').classList.contains('hidden')).toBe(true);
  });
});
