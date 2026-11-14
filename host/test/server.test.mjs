/**
 * server.test.mjs — host REST 集成测试（临时数据目录 + 随机端口）
 * 运行：node --test host/test/server.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server.js';

const dir = mkdtempSync(join(tmpdir(), 'jserver-'));
const { server, store, url } = await startServer({ port: 0, dataDir: dir, logger: { debug(){}, info(){}, warn(){}, error(){} } });

after(async () => {
  await new Promise(r => server.close(r));
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function api(method, path, body) {
  const res = await fetch(url + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test('GET /api/health 返回运行状态与 sqlite 存储', async () => {
  const { status, json } = await api('GET', '/api/health');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.data.status, 'running');
  assert.equal(json.data.store, 'sqlite');
});

test('卡片 CRUD：创建→查询→更新→删除（墓碑隐藏）', async () => {
  const created = (await api('POST', '/api/cards', { content: '买咖啡', type: 'task', assignedDate: '2026-09-22', time: '09:00' })).json;
  assert.equal(created.ok, true);
  const id = created.data.id;

  let list = (await api('GET', '/api/cards')).json;
  assert.ok(list.data.some(c => c.id === id));

  const updated = (await api('PUT', `/api/cards/${id}`, { content: '买茶', done: true })).json;
  assert.equal(updated.data.content, '买茶');
  assert.equal(updated.data.done, true);

  assert.equal((await api('DELETE', `/api/cards/${id}`)).json.ok, true);
  list = (await api('GET', '/api/cards')).json;
  assert.equal(list.data.some(c => c.id === id), false);
});

test('校验：缺少 content 返回 400 VALIDATION_ERROR', async () => {
  const { status, json } = await api('POST', '/api/cards', { type: 'text' });
  assert.equal(status, 400);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'VALIDATION_ERROR');
});

test('GET /api/export 从权威库导出全量（JSON + Markdown）', async () => {
  await api('POST', '/api/cards', {
    content: '导出用卡片', title: '导出标题', type: 'task',
    assignedDate: '2026-10-06', startTime: '09:00', endTime: '10:00',
  });

  const json = (await api('GET', '/api/export')).json;
  assert.equal(json.ok, true);
  assert.equal(json.data._source, 'journal-host-sqlite');
  assert.ok(Array.isArray(json.data.cards));
  assert.ok(json.data.cards.some(c => c.title === '导出标题'), '带全量卡片');

  const mdRes = await fetch(url + '/api/export?format=markdown');
  assert.equal(mdRes.status, 200);
  assert.match(mdRes.headers.get('content-type') || '', /text\/markdown/);
  const md = await mdRes.text();
  assert.match(md, /# Journal 导出/);
  assert.match(md, /## 2026-10-06/);
  assert.match(md, /导出标题/);
});

test('GET /api/cards?q= 按标题/内容/标签子串检索', async () => {
  await api('POST', '/api/cards', { content: 'alpha 唯一词', tags: ['zzz'] });
  await api('POST', '/api/cards', { content: 'beta', title: 'Alpha 标题' });
  await api('POST', '/api/cards', { content: 'gamma', tags: ['alpha-tag'] });

  const hit = (await api('GET', '/api/cards?q=alpha')).json;
  assert.equal(hit.ok, true);
  assert.equal(hit.data.length, 3, '正文/标题/标签命中均应返回');

  const titleOnly = (await api('GET', '/api/cards?q=' + encodeURIComponent('Alpha 标题'))).json;
  assert.equal(titleOnly.data.length, 1);

  const none = (await api('GET', '/api/cards?q=nope-nope')).json;
  assert.equal(none.data.length, 0);

  const all = (await api('GET', '/api/cards')).json;
  assert.ok(all.data.length >= 3, '不带 q 时返回全部');
});

test('journals：PUT 写入、GET 读回、heatmap 计数', async () => {
  assert.equal((await api('PUT', '/api/journals/2026-09-08', { markdown: '今天的记录' })).json.ok, true);
  const got = (await api('GET', '/api/journals/2026-09-08')).json;
  assert.equal(got.data.content, '今天的记录');

  const heatmap = (await api('GET', '/api/heatmap')).json;
  assert.equal(heatmap.data['2026-09-08'], 1);
});

test('todos：POST 创建（带 --time 刻度）+ GET + done', async () => {
  const created = (await api('POST', '/api/todos', { title: '写周报', due: '2026-09-23', time: '14:00' })).json;
  assert.equal(created.ok, true);
  assert.equal(created.data.time, '14:00');
  assert.equal(created.data.title, '写周报');

  const list = (await api('GET', '/api/todos')).json;
  assert.ok(list.data.some(t => t.id === created.data.id));

  const done = (await api('PUT', `/api/todos/${created.data.id}`, { done: true })).json;
  assert.equal(done.data.done, true);
});

test('sync/status：默认关闭', async () => {
  const st = (await api('GET', '/api/sync/status')).json;
  assert.equal(st.ok, true);
  assert.equal(st.data.provider, 'off');
  assert.equal(st.data.enabled, false);
});

test('sync：配置 local provider → 手动同步 → 生成快照文件', async () => {
  const syncDir = join(dir, 'sync-target');
  const cfg = (await api('PUT', '/api/sync/config', { provider: 'local', local: { dir: syncDir } })).json;
  assert.equal(cfg.data.provider, 'local');

  const status = (await api('GET', '/api/sync/status')).json;
  assert.equal(status.data.provider, 'local');
  assert.equal(status.data.enabled, true);

  const now = (await api('POST', '/api/sync/now', { direction: 'auto' })).json;
  assert.equal(now.ok, true);
  assert.equal(now.data.provider, 'local');
  assert.ok(existsSync(join(syncDir, 'journal-sync.json')), '应生成快照文件');
});

test('sync/test：local provider 连接测试通过', async () => {
  const r = (await api('POST', '/api/sync/test')).json;
  assert.equal(r.ok, true);
  assert.equal(r.data.provider, 'local');
});

test('sync/config：密钥脱敏（token/password 不回传明文）', async () => {
  await api('PUT', '/api/sync/config', { provider: 'github', github: { owner: 'o', repo: 'r', token: 'secret123', branch: 'sync-data' } });
  const cfg = (await api('GET', '/api/sync/config')).json;
  assert.equal(cfg.data.github.token, '');
  assert.equal(cfg.data.github.tokenSet, true);
  // 留空 token 再更新，不应清空原 token
  await api('PUT', '/api/sync/config', { github: { owner: 'o', repo: 'r2', token: '' } });
  const cfg2 = (await api('GET', '/api/sync/config')).json;
  assert.equal(cfg2.data.github.tokenSet, true);
  assert.equal(cfg2.data.github.repo, 'r2');
});

test('sync/now：未配置 provider 时返回 SYNC_DISABLED', async () => {
  await api('PUT', '/api/sync/config', { provider: 'off' });
  const { status, json } = await api('POST', '/api/sync/now', {});
  assert.equal(status, 400);
  assert.equal(json.error.code, 'SYNC_DISABLED');
});

test('cards API：新增字段读写 + 状态推导（task done→done）', async () => {
  const created = (await api('POST', '/api/cards', { content: 'x', title: '标题', status: 'doing', progress: 70, props: { client: 'A' } })).json;
  assert.equal(created.ok, true);
  assert.equal(created.data.status, 'doing');
  assert.equal(created.data.title, '标题');
  assert.equal(created.data.progress, 70);
  assert.deepEqual(created.data.props, { client: 'A' });
  const t = (await api('POST', '/api/cards', { content: 'y', type: 'task', done: true })).json.data;
  assert.equal(t.status, 'done');
  assert.equal(t.progress, 100);
});

test('meta 端点：propertyLibrary / templates / savedViews 读写', async () => {
  const put = (await api('PUT', '/api/meta/savedViews', [{ id: 'v1', name: '待办', status: 'active', layout: 'list' }])).json;
  assert.equal(put.ok, true);
  const get = (await api('GET', '/api/meta/savedViews')).json;
  assert.equal(get.data.length, 1);
  assert.equal(get.data[0].name, '待办');
  const lib = (await api('PUT', '/api/meta/propertyLibrary', { client: { key: 'client', type: 'text' } })).json;
  assert.equal(lib.ok, true);
  assert.equal((await api('GET', '/api/meta/propertyLibrary')).json.data.client.type, 'text');
});

test('GET /api/version：报仓库 manifest 版本', async () => {
  const { status, json } = await api('GET', '/api/version');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(typeof json.data.repoVersion, 'string');
  assert.ok(/^\d+\.\d+\.\d+$/.test(json.data.repoVersion));
  assert.equal(json.data.projectDir.length > 0, true);
});

test('GET /api/mcp：只读返回 MCP 配置概况（四客户端入口恒全列）', async () => {
  const { status, json } = await api('GET', '/api/mcp');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  const { servers, clients, stats, errors } = json.data;
  assert.ok(Array.isArray(servers));
  assert.equal(clients.length, 4, '四个客户端入口全列（引导用）');
  assert.deepEqual(clients.map((c) => c.client).sort(), ['claude', 'codex', 'cursor', 'mcporter']);
  assert.equal(stats.total, servers.length);
  assert.equal(stats.stdio + stats.http <= stats.total, true);
  assert.ok(Array.isArray(errors), '坏配置只记 error 不崩');
});

test('GET /api/skill-status：三态口径（platforms 数组 + 源独立字段）', async () => {
  const { status, json } = await api('GET', '/api/skill-status');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  const d = json.data;
  assert.equal(d.name, 'journal');
  // 入口是 junction 时会合并成一行，所以 total 是 1..4（未装的行按路径保留，不去重）
  assert.ok(d.total >= 1 && d.total <= 4, `total 应在 1..4，实际 ${d.total}`);
  assert.equal(d.installed, d.installedCount > 0);
  assert.equal(d.staleCount, d.locations.filter((l) => l.installed && l.sameAsSource === false).length);
  for (const l of d.locations) {
    assert.ok(Array.isArray(l.platforms) && l.platforms.length > 0, 'platforms 是非空数组');
    // 比对用字段不外发
    assert.equal('hash' in l, false);
    assert.equal('real' in l, false);
  }
});
