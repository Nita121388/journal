/**
 * cli.test.mjs — host/cli.mjs 缺陷回归（D-01/D-02/D-05/D-08/D-09/D-13）
 *
 * 为什么用「起真 host + spawn 真 CLI」：退出码、target 回显、服务端 ok:false 映射
 * 都发生在进程边界上，只有真跑一遍才验得到。探测回退（未设 JOURNAL_HOST）不在这里自动化 ——
 * 它依赖本机 8765/8766 是否有常驻 host，写进测试包会变成环境相关的假红/假绿。
 *
 * 运行：npm --prefix host test
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { startServer } from '../server.js';
import { isValidDate, hostOfflineMessage } from '../cli.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');
const silo = { debug() {}, info() {}, warn() {}, error() {} };
const dirs = [];
let host = null;

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jcli-'));
  dirs.push(dir);
  host = await startServer({ port: 0, dataDir: dir, logger: silo });
});

after(async () => {
  if (host) {
    await new Promise(r => host.server.close(r));
    await host.store.close();
  }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** 跑一次 CLI：返回 { code, json, stdout }。默认显式指定 JOURNAL_HOST（不回退、不碰生产库）。 */
function cli(argv, env = {}) {
  return new Promise(resolve => {
    execFile(
      process.execPath,
      [CLI, ...argv],
      { env: { ...process.env, JOURNAL_HOST: host.url, ...env }, windowsHide: true },
      (err, stdout) => {
        const text = String(stdout).trim();
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, json, stdout: text });
      },
    );
  });
}

/** 断言 CLI 成功：exit 0 + ok:true + target 回显本次指定 host。 */
function assertOk(r) {
  assert.equal(r.code, 0, `应 exit 0，实际 ${r.code}：${r.stdout}`);
  assert.equal(r.json?.ok, true, `应 ok:true：${r.stdout}`);
  assert.equal(r.json?.target, host.url, '所有成功输出都应回显 target');
}

function assertFails(r, code) {
  assert.equal(r.code, 1, `应 exit 1，实际 ${r.code}：${r.stdout}`);
  assert.equal(r.json?.ok, false, `应 ok:false：${r.stdout}`);
  if (code) assert.equal(r.json?.error?.code, code, r.stdout);
}

/* ─── 纯函数（不需要 host）────────────────────────────── */

test('isValidDate：形状合法但无效的日期一律拒绝（D-13）', () => {
  assert.equal(isValidDate(2026, 12, 6), true);
  assert.equal(isValidDate(2024, 2, 29), true, '闰年 2-29 有效');
  assert.equal(isValidDate(2026, 2, 29), false, '平年没有 2-29');
  assert.equal(isValidDate(2026, 13, 1), false, '没有 13 月');
  assert.equal(isValidDate(2026, 4, 31), false, '4 月没有 31 日');
  assert.equal(isValidDate(2026, 0, 10), false, '月份从 1 开始');
});

test('HOST_OFFLINE 文案：写命令必须写明不自动回退（D-01）', () => {
  const saved = process.env.JOURNAL_HOST;
  delete process.env.JOURNAL_HOST;
  try {
    const msg = hostOfflineMessage('http://127.0.0.1:8766');
    assert.match(msg, /写入命令不自动回退（防误写生产库）/);
    assert.match(msg, /node host\/server\.js/);
  } finally {
    if (saved !== undefined) process.env.JOURNAL_HOST = saved;
  }
  // 显式 JOURNAL_HOST 时不提回退（用户已经指定了目标），只给启动命令
  process.env.JOURNAL_HOST = 'http://127.0.0.1:9999';
  try {
    const msg = hostOfflineMessage('http://127.0.0.1:9999');
    assert.match(msg, /http:\/\/127\.0\.0\.1:9999/);
    assert.match(msg, /node host\/server\.js/);
    assert.doesNotMatch(msg, /不自动回退/);
  } finally {
    if (saved === undefined) delete process.env.JOURNAL_HOST;
    else process.env.JOURNAL_HOST = saved;
  }
});

/* ─── 用法 / 退出码（D-05、D-08）─────────────────────── */

test('--help 打印用法并 exit 0；无参 exit 1；未知命令 exit 1（D-05）', async () => {
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /用法：/);
  assert.match(help.stdout, /node cli\.mjs today/);
  assert.match(help.stdout, /node cli\.mjs card add/, '用法里必须列出 card 命令');

  const noArgs = await cli([]);
  assert.equal(noArgs.code, 1);
  assert.match(noArgs.stdout, /用法：/);

  const unknown = await cli(['bogus']);
  assertFails(unknown, 'CLI_ERROR');
  assert.match(unknown.json.error.message, /未知命令: bogus/);
});

test('服务端 ok:false 一律 exit 1（D-08）', async () => {
  const notFound = await cli(['todo', 'done', 'c_bogus_1']);
  assertFails(notFound, 'NOT_FOUND');

  const syncDisabled = await cli(['sync']);
  assertFails(syncDisabled, 'SYNC_DISABLED');

  const cardMissing = await cli(['card', 'delete', 'c_bogus_1', '--confirm']);
  assertFails(cardMissing, 'NOT_FOUND');
});

/* ─── 读 / 写 / todo / 热力图 ─────────────────────────── */

test('today 回显 target 与其他命令一致（D-09）', async () => {
  const r = await cli(['today']);
  assertOk(r);
  assert.equal(typeof r.json.data.day, 'string');
  assert.ok(Array.isArray(r.json.data.pendingTodos));
});

test('write → read → heatmap 往返，均带 target', async () => {
  const day = '2026-11-03';
  const w = await cli(['write', day, '--content', 'CLI 回归内容']);
  assertOk(w);

  const r = await cli(['read', day]);
  assertOk(r);
  assert.equal(r.json.data.content, 'CLI 回归内容');

  const h = await cli(['heatmap']);
  assertOk(h);
  assert.equal(h.json.data[day], 1);
});

test('无效日期在 read/write/delete 上都是 CLI_ERROR 且给合法示例（D-13）', async () => {
  for (const argv of [['read', '2026-13-99'], ['write', '2026-13-99', '--content', 'x'], ['delete', '2026-13-99']]) {
    const r = await cli(argv);
    assertFails(r, 'CLI_ERROR');
    assert.match(r.json.error.message, /日期无效: 2026-13-99/, argv.join(' '));
    assert.match(r.json.error.message, /合法示例: \d{4}-\d{2}-\d{2}/, argv.join(' '));
  }
});

test('todo add → list → done → delete 全链路', async () => {
  const add = await cli(['todo', 'add', 'CLI 待办', '--due', '2026-11-04', '--time', '09:30']);
  assertOk(add);
  const id = add.json.data.id;
  assert.equal(add.json.data.due, '2026-11-04');
  assert.equal(add.json.data.time, '09:30');

  const list = await cli(['todo', 'list', '--filter', 'active']);
  assertOk(list);
  assert.ok(list.json.data.todos.some(t => t.id === id), '新待办应出现在 active 列表');

  const done = await cli(['todo', 'done', id]);
  assertOk(done);
  assert.equal(done.json.data.done, true);

  const del = await cli(['todo', 'delete', id, '--confirm']);
  assertOk(del);
});

test('sync status 只读成功；sync config 脱敏成功', async () => {
  const status = await cli(['sync', 'status']);
  assertOk(status);
  assert.equal(status.json.data.provider, 'off');

  const config = await cli(['sync', 'config']);
  assertOk(config);
});

/* ─── card（D-02）────────────────────────────────────── */

test('card add → list --date → done → delete 全链路（D-02）', async () => {
  const day = '2026-11-05';
  const add = await cli(['card', 'add', 'R2 回归卡', '--date', day, '--time', '14:00', '--tags', 'journal', '--priority', 'high']);
  assertOk(add);
  const card = add.json.data;
  assert.equal(card.title, 'R2 回归卡');
  assert.equal(card.assignedDate, day);
  assert.equal(card.startTime, '14:00');
  assert.equal(card.endTime, '14:30', '时间线需要时长：默认 30 分钟块');
  assert.deepEqual(card.tags, ['journal']);
  assert.equal(card.priority, 'high');
  assert.equal(card.meta?.createdBy?.origin, 'agent-assisted', 'provenance 自动注入');

  const list = await cli(['card', 'list', '--date', day]);
  assertOk(list);
  assert.ok(list.json.data.cards.some(c => c.id === card.id), 'card list --date 应能看到刚建的卡');

  const done = await cli(['card', 'done', card.id]);
  assertOk(done);
  assert.equal(done.json.data.status, 'done');

  const del = await cli(['card', 'delete', card.id, '--confirm']);
  assertOk(del);

  const after = await cli(['card', 'list', '--date', day]);
  assertOk(after);
  assert.equal(after.json.data.cards.some(c => c.id === card.id), false, '删除后不应再出现');
});

test('card add 缺 title/--date/--time 或枚举越界 → CLI_ERROR；无 --confirm 不许删', async () => {
  const noTitle = await cli(['card', 'add', '--date', '2026-11-06', '--time', '10:00']);
  assertFails(noTitle, 'CLI_ERROR');

  const noDate = await cli(['card', 'add', '标题', '--time', '10:00']);
  assertFails(noDate, 'CLI_ERROR');
  assert.match(noDate.json.error.message, /--date 参数必填/);

  const badTime = await cli(['card', 'add', '标题', '--date', '2026-11-06', '--time', '25:00']);
  assertFails(badTime, 'CLI_ERROR');
  assert.match(badTime.json.error.message, /--time 参数必填/);

  const badStatus = await cli(['card', 'add', '标题', '--date', '2026-11-06', '--time', '10:00', '--status', 'blocked']);
  assertFails(badStatus, 'CLI_ERROR');
  assert.match(badStatus.json.error.message, /--status 只能是 todo\|doing\|done/);

  const badDate = await cli(['card', 'list', '--date', '2026-13-99']);
  assertFails(badDate, 'CLI_ERROR');
  assert.match(badDate.json.error.message, /日期无效: 2026-13-99/);

  const add = await cli(['card', 'add', '待删除卡', '--date', '2026-11-06', '--time', '10:00']);
  assertOk(add);
  const noConfirm = await cli(['card', 'delete', add.json.data.id]);
  assertFails(noConfirm, 'CLI_ERROR');
  assert.match(noConfirm.json.error.message, /--confirm/);
});

test('card add --status 建的是任务型卡（type=task），不带 --status 是文本卡', async () => {
  const task = await cli(['card', 'add', '任务卡', '--date', '2026-11-07', '--time', '08:00', '--status', 'doing']);
  assertOk(task);
  assert.equal(task.json.data.type, 'task');
  assert.equal(task.json.data.status, 'doing');

  const text = await cli(['card', 'add', '文本卡', '--date', '2026-11-07', '--time', '08:30']);
  assertOk(text);
  assert.equal(text.json.data.type, 'text');
  assert.equal(text.json.data.status, 'none');
});
