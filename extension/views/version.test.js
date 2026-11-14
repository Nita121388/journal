// @vitest-environment jsdom
/**
 * version.test.js — 版本身份徽标（jsdom）
 *
 * 覆盖：版本比较、chip 模型三态（dev / stale↑ / ?）、渲染标记，
 * 以及 host 离线时徽标退化为 `?` 的静默降级。
 */
import { describe, it, expect, vi } from 'vitest';
import { makePort, apiOk } from '../test-helpers.mjs';
import { ROUTES } from '../shared/protocol.js';

async function loadVersion(port) {
  vi.resetModules();
  const { setPort } = await import('../platform/index.js');
  setPort(port ?? makePort());
  document.body.innerHTML = `
    <button id="version-chip" class="version-chip" hidden></button>
    <div id="version-popover" class="hidden"></div>
    <div id="version-body"></div>
    <button id="btn-version-copy"></button>
  `;
  return import('./version.js');
}

const RUNNING = { name: 'Journal (dev)', version: '0.2.0', version_name: '0.2.0 Quiet Desk' };
const RUNNING_PROD = { name: 'Journal', version: '0.2.0', version_name: '0.2.0 Quiet Desk' };

describe('cmpVersion', () => {
  it('数字段逐位比较；v 前缀与预发布后缀忽略', async () => {
    const m = await loadVersion();
    expect(m.cmpVersion('0.2.0', '0.1.9')).toBe(1);
    expect(m.cmpVersion('0.2.0', '0.10.0')).toBe(-1);
    expect(m.cmpVersion('v0.2.0', '0.2.0-beta')).toBe(0);
    expect(m.cmpVersion('1.0', '1.0.0')).toBe(0);
  });
});

describe('versionChipModel', () => {
  it('dev manifest → dev 标记；仓库更新 → stale=true；版本串可复制', async () => {
    const m = await loadVersion();
    const r = m.versionChipModel(RUNNING, { repoVersion: '0.3.0', repoName: 'Journal', projectDir: '/repo' });
    expect(r.label).toBe('v0.2.0');
    expect(r.dev).toBe(true);
    expect(r.stale).toBe(true);
    expect(r.title).toContain('落后于仓库');
    expect(r.copy).toContain('repo 0.3.0');
  });
  it('与仓库一致 → stale=false，不冒充不知道', async () => {
    const m = await loadVersion();
    const r = m.versionChipModel(RUNNING_PROD, { repoVersion: '0.2.0' });
    expect(r.stale).toBe(false);
    expect(r.dev).toBe(false);
    expect(r.title).toContain('与仓库版本一致');
  });
  it('host 不可达 / 仓库版本缺失 → stale=null（不知道），绝不冒充最新', async () => {
    const m = await loadVersion();
    expect(m.versionChipModel(RUNNING, null).stale).toBeNull();
    expect(m.versionChipModel(RUNNING, { repoVersion: null }).stale).toBeNull();
    expect(m.versionChipModel(RUNNING, null).title).toContain('不知道');
  });
  it('manifest 残缺 → label v?，不抛错', async () => {
    const m = await loadVersion();
    expect(m.versionChipModel({}, null).label).toBe('v?');
    expect(m.versionChipModel(null, null).label).toBe('v?');
  });
});

describe('renderVersionChip / loadVersion', () => {
  it('chip 渲染 v0.2.0 + dev + ?（host 离线时）并解除 hidden', async () => {
    const m = await loadVersion(makePort(), RUNNING);
    m.renderVersionChip(RUNNING, null);
    const el = document.getElementById('version-chip');
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain('v0.2.0');
    expect(el.textContent).toContain('dev');
    expect(el.textContent).toContain('?');
    expect(el.classList.contains('is-unknown')).toBe(true);
  });

  it('仓库落后 → chip 出 ↑ 且标 is-stale', async () => {
    const m = await loadVersion(makePort(), RUNNING);
    m.renderVersionChip(RUNNING, { repoVersion: '0.4.0' });
    const el = document.getElementById('version-chip');
    expect(el.textContent).toContain('↑');
    expect(el.classList.contains('is-stale')).toBe(true);
  });

  it('loadVersion：走 ROUTES.version，成功后仓库版本上屏且不冒充最新', async () => {
    const port = makePort();
    port.getManifest = () => RUNNING;
    port._pushResponse(apiOk({ repoVersion: '0.2.0', repoName: 'Journal (dev)', projectDir: '/repo' }));
    const m = await loadVersion(port, RUNNING);
    const info = await m.loadVersion();
    expect(port.calls.filter(c => c.kind === 'hostFetch').at(-1).path).toBe(ROUTES.version);
    expect(info.repoVersion).toBe('0.2.0');
    const el = document.getElementById('version-chip');
    expect(el.classList.contains('is-stale')).toBe(false);
    expect(el.textContent).toContain('v0.2.0');
    expect(el.textContent).not.toContain('?');
  });

  it('host 离线（ok:false）→ stale=null → ? 标记', async () => {
    const port = makePort();
    port.getManifest = () => RUNNING;
    const m = await loadVersion(port, RUNNING);
    const info = await m.loadVersion();
    expect(info).toBeNull();
    const el = document.getElementById('version-chip');
    expect(el.textContent).toContain('v0.2.0');
    expect(el.textContent).toContain('?');
  });
});
