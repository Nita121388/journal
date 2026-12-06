#!/usr/bin/env node
/**
 * cli.mjs — Journal CLI，供 agent 通过 skill 调用
 * 所有输出 JSON；ok:false 一律打印后 exit 1（自动化可直接用 $? 判定）。
 *
 * 用法：
 *   node cli.mjs today
 *   node cli.mjs read [day]
 *   node cli.mjs write <day> --content "..."
 *   node cli.mjs delete <day>
 *   node cli.mjs todo list [--filter active|all|done]
 *   node cli.mjs todo add <title> [--priority high|medium|low] [--due YYYY-MM-DD] [--time HH:MM]
 *   node cli.mjs todo done <id>
 *   node cli.mjs todo delete <id> --confirm
 *   node cli.mjs card list [--date YYYY-MM-DD]
 *   node cli.mjs card add <title> --date YYYY-MM-DD --time HH:MM [--content "..."] [--tags a,b] [--project <name>] [--status todo|doing|done] [--priority high|medium|low]
 *   node cli.mjs card done <id>
 *   node cli.mjs card delete <id> --confirm
 *   node cli.mjs heatmap
 *   node cli.mjs sync [status|config|push|pull|auto]
 *   node cli.mjs --help
 *
 * 端口规则：显式 JOURNAL_HOST → 只打它（不探测）；未设置 → 只读命令
 * （today/read/todo list/heatmap/sync status|config/card list）依次探测
 * [默认 8766, 127.0.0.1:8765] 取第一个活的；写命令只打默认 host、绝不回退
 * （防误写生产库）。所有输出都带 target，明确写到了哪个 host。
 */

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 端口单一真源：默认从扩展共享协议推导（与 host/server.js、platform/*.js 同一值），
// 可用 JOURNAL_HOST 显式覆盖。**不要**在这里硬编码某个端口或别人机器的路径 ——
// 曾经写死 8765 而本仓库 host 默认 8766，于是 README 宣传的 CLI 命令打不到自己的 host，
// 若用户的生产 host 恰在 8765，agent 还会静默写进生产库。
import { DEFAULT_HOST_BASE } from '../extension/shared/protocol.js';
// 时间换算复用 shared 叶子（与 host/server.js 同一实现），避免 CLI 自算 endTime 漂移
import { addMinutes } from '../extension/shared/model.js';

/**
 * 只读命令探测的第二个候选：本机常驻的生产 host（8765）。
 * 只读（GET）打它没有副作用；写命令**不得**回退到这里，否则会静默写生产库。
 */
const FALLBACK_READ_BASE = 'http://127.0.0.1:8765';

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CARD_STATUSES = ['todo', 'doing', 'done'];
const PRIORITIES = ['high', 'medium', 'low'];

/* ─── 端口解析 ────────────────────────────────────────── */

/** 本次调用实际打哪个 host（分发前解析一次，所有 request 共用）。 */
let BASE = null;
/** 当前命令是否只读（只读才允许探测回退；也决定 HOST_OFFLINE 文案）。 */
let readOnlyMode = false;

/** 健康探测（约 1s 超时）：只有 host 自己回 ok:true + status:running 才算活。 */
async function probeHealth(base) {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
    const json = await res.json();
    return json?.ok === true && json?.data?.status === 'running';
  } catch {
    return false;
  }
}

/**
 * 解析本次调用打哪个 host。
 * - JOURNAL_HOST 显式 → 只用它，不探测也不回退
 * - 未设置 + 只读命令 → 依次探测候选，用第一个活的；全挂返回 null
 * - 未设置 + 写命令 → 只打 DEFAULT_HOST_BASE（防误写生产库）
 * @returns {Promise<string|null>}
 */
async function resolveBase() {
  const explicit = process.env.JOURNAL_HOST;
  if (explicit) return explicit;
  if (!readOnlyMode) return DEFAULT_HOST_BASE;
  for (const candidate of [DEFAULT_HOST_BASE, FALLBACK_READ_BASE]) {
    if (await probeHealth(candidate)) return candidate;
  }
  return null;
}

/**
 * HOST_OFFLINE 文案。
 * 写命令必须写明「不自动回退」，否则 agent 会以为换个端口重试就行 —— 那会写进生产库。
 * @export 供 host/test 断言文案
 */
export function hostOfflineMessage(base) {
  if (process.env.JOURNAL_HOST) {
    return `host 未运行（目标 ${base}）。启动：node host/server.js`;
  }
  if (readOnlyMode) {
    return `host 未运行（已探测 ${DEFAULT_HOST_BASE} 与 ${FALLBACK_READ_BASE} 均无响应）。启动：node host/server.js`;
  }
  return `host 未运行（目标 ${base}）。写入命令不自动回退（防误写生产库）。`
    + `启动 dev host：node host/server.js（默认 ${DEFAULT_HOST_BASE}）；`
    + `若确实要写别的 host，用 JOURNAL_HOST=<base> 显式指定`;
}

/* ─── HTTP helpers ────────────────────────────────────── */

async function request(method, path, body = null) {
  const base = BASE;
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== null) opts.body = JSON.stringify(withProvenance(method, body));
  try {
    const res = await fetch(`${base}${path}`, opts);
    const json = await res.json();
    // 回显目标，避免「CLI 到底写了哪个 host」不明确（多环境时的真实风险）
    if (json && typeof json === 'object' && json.ok) json.target = base;
    return json;
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') {
      return { ok: false, error: { code: 'HOST_OFFLINE', message: hostOfflineMessage(base) } };
    }
    return { ok: false, error: { code: 'FETCH_ERROR', message: e.message } };
  }
}

/**
 * 统一出口：打印 JSON；`ok:false` → exit 1（D-08：服务端错误不再静默 exit 0）。
 * 命令体只负责组装结果，退出码只在这里决定。
 */
function out(result) {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result && result.ok === false) process.exit(1);
}

function fail(msg, code = 'CLI_ERROR') { out({ ok: false, error: { code, message: msg } }); }

/** 本地时区日期 key（不用 toISOString，避免 UTC+8 凌晨偏移一天） */
function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 日期有效性（Date roundtrip）：挡掉 `2026-13-99` 这类形状合法但根本不存在的日期 ——
 * 只查 `\d{2}` 形状时它会静默返回空日志，agent 会误判「这天没记录」。
 * @export 供 host/test 直接断言
 */
export function isValidDate(y, m, d) {
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 校验 day 为 YYYY-MM-DD 且真实存在；不合法直接 CLI_ERROR（附合法示例）。 */
function requireDay(day, usage) {
  const m = DATE_RE.exec(String(day ?? ''));
  if (m && isValidDate(Number(m[1]), Number(m[2]), Number(m[3]))) return day;
  fail(`日期无效: ${day}（须为真实存在的 YYYY-MM-DD，合法示例: ${todayKey()}）。${usage}`);
}

/**
 * 探测调用方来源上下文（provenance）。
 * - 在 Pi 会话内运行时：PI_CODING_AGENT / PI_MODEL / PI_PROVIDER 等环境变量由宿主注入 → agent-assisted
 * - 否则视为人类在终端直接执行 → human
 * 可用 --origin / --agent / --model / --project 显式覆盖。
 */
function detectProvenance() {
  const ctx = {
    origin: 'human',
    project: process.cwd(),
  };
  if (process.env.PI_CODING_AGENT) {
    ctx.origin = 'agent-assisted';
    ctx.agent = 'pi';
    ctx.model = process.env.PI_MODEL ?? null;
  } else if (process.env.CLAUDECODE) {
    ctx.origin = 'agent-assisted';
    ctx.agent = 'claude';
    ctx.model = process.env.ANTHROPIC_MODEL ?? null;
  }
  // 显式覆盖
  if (flags.origin) ctx.origin = flags.origin;
  if (flags.agent) ctx.agent = flags.agent;
  if (flags.model) ctx.model = flags.model;
  if (flags.project) ctx.project = flags.project;
  return ctx;
}

/**
 * 为写请求注入 provenance 上下文（GET/DELETE 不带）。
 */
function withProvenance(method, body) {
  if (!body || method === 'GET' || method === 'DELETE') return body;
  if (body.provenance) return body; // 已显式指定
  return { ...body, provenance: detectProvenance() };
}

/* ─── 参数解析 ────────────────────────────────────────── */

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else {
      args.push(argv[i]);
    }
  }
  return { args, flags };
}

/* ─── 命令 ────────────────────────────────────────────── */

const [,, cmd, sub] = process.argv;
const { args, flags } = parseArgs(process.argv);

async function cmdToday() {
  const day = todayKey();
  const [journalRes, todosRes] = await Promise.all([
    request('GET', `/api/journals/${day}`),
    request('GET', '/api/todos'),
  ]);
  if (!journalRes.ok) return out(journalRes);
  const todos = todosRes.ok ? todosRes.data.filter(t => !t.done) : [];
  out({
    ok: true,
    target: BASE,
    data: {
      day,
      journal: journalRes.data ?? '',
      pendingTodos: todos.map(t => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        due: t.due,
      })),
      pendingCount: todos.length,
    },
  });
}

async function cmdRead() {
  // args = [read, <day>] → 位置参数从 args[1] 开始
  const day = args[1] || todayKey();
  requireDay(day, '用法: read [day]（day 格式 YYYY-MM-DD）');
  const res = await request('GET', `/api/journals/${day}`);
  out(res);
}

async function cmdWrite() {
  // args = [write, <day>] → 位置参数从 args[1] 开始
  const day = args[1];
  const content = flags.content;
  const usage = '用法: write <day> --content "..."（day 格式 YYYY-MM-DD）';
  if (!day) fail(usage);
  requireDay(day, usage);
  if (content === undefined) fail('--content 参数必填');
  const res = await request('PUT', `/api/journals/${day}`, { markdown: content });
  out(res);
}

async function cmdDelete() {
  // args = [delete, <day>] → 位置参数从 args[1] 开始
  const day = args[1];
  const usage = '用法: delete <day>（day 格式 YYYY-MM-DD）';
  if (!day) fail(usage);
  requireDay(day, usage);
  const res = await request('DELETE', `/api/journals/${day}`);
  out(res);
}

async function cmdTodoList() {
  const filter = flags.filter || 'all';
  const res = await request('GET', '/api/todos');
  if (!res.ok) return out(res);
  const todos = res.data.filter(t =>
    filter === 'active' ? !t.done : filter === 'done' ? t.done : true
  );
  out({ ok: true, target: res.target, data: { todos, total: res.data.length, shown: todos.length } });
}

async function cmdTodoAdd() {
  // args = [todo, add, <title>] → 位置参数从 args[2] 开始
  const usage = '用法: todo add <title> [--priority high|medium|low] [--due YYYY-MM-DD] [--time HH:MM]';
  const title = args.slice(2).join(' ');
  if (!title) fail(usage);
  const body = {
    title,
    priority: PRIORITIES.includes(flags.priority) ? flags.priority : 'medium',
    due: typeof flags.due === 'string' ? requireDay(flags.due, usage) : null,
  };
  // 时间刻度：界面时间线只有 :00/:30 刻度，不打 --time 的待办会落进「全天」组
  if (typeof flags.time === 'string' && HHMM_RE.test(flags.time)) body.time = flags.time;
  const res = await request('POST', '/api/todos', body);
  out(res);
}

async function cmdTodoDone() {
  // args = [todo, done, <id>] → 位置参数从 args[2] 开始
  const id = args[2];
  if (!id) fail('用法: todo done <id>');
  const res = await request('PUT', `/api/todos/${id}`, { done: true });
  out(res);
}

async function cmdTodoDelete() {
  // args = [todo, delete, <id>] → 位置参数从 args[2] 开始
  const id = args[2];
  if (!id) fail('用法: todo delete <id>');
  if (!flags.confirm) fail('请加 --confirm 参数确认删除（防误操作）');
  const res = await request('DELETE', `/api/todos/${id}`);
  out(res);
}

/* ─── 卡片（界面时间线唯一可见的数据）─────────────────── */

/** card list [--date YYYY-MM-DD]：列出卡片，可选按 assignedDate 过滤。 */
async function cmdCardList() {
  const usage = '用法: card list [--date YYYY-MM-DD]';
  const date = flags.date;
  if (date !== undefined && typeof date !== 'string') fail(usage);
  if (date !== undefined) requireDay(date, usage);
  const res = await request('GET', '/api/cards');
  if (!res.ok) return out(res);
  const all = res.data;
  const cards = date === undefined ? all : all.filter(c => c.assignedDate === date);
  out({ ok: true, target: res.target, data: { date: date ?? null, cards, total: all.length, shown: cards.length } });
}

/** card add <title> --date <d> --time <t> [--content] [--tags] [--project] [--status] [--priority] */
async function cmdCardAdd() {
  // args = [card, add, <title>] → 位置参数从 args[2] 开始
  const usage = '用法: card add <title> --date YYYY-MM-DD --time HH:MM [--content "..."] '
    + '[--tags a,b] [--project <name>] [--status todo|doing|done] [--priority high|medium|low]';
  const title = args.slice(2).join(' ');
  if (!title) fail(usage);
  if (typeof flags.date !== 'string') fail(`--date 参数必填（YYYY-MM-DD）。${usage}`);
  requireDay(flags.date, usage);
  if (typeof flags.time !== 'string' || !HHMM_RE.test(flags.time)) fail(`--time 参数必填（HH:MM，如 14:00）。${usage}`);
  const status = flags.status === undefined ? null : flags.status;
  if (status !== null && !CARD_STATUSES.includes(status)) fail(`--status 只能是 ${CARD_STATUSES.join('|')}`);
  if (flags.priority !== undefined && !PRIORITIES.includes(flags.priority)) fail(`--priority 只能是 ${PRIORITIES.join('|')}`);
  const tags = typeof flags.tags === 'string'
    ? flags.tags.split(',').map(t => t.trim()).filter(Boolean)
    : undefined;
  const body = {
    title,
    content: typeof flags.content === 'string' ? flags.content : '',
    // 带 --status 的卡是「待办型」卡片；不带则按文本卡处理（status 由 host 推导）
    type: status ? 'task' : 'text',
    assignedDate: flags.date,
    time: flags.time,
    startTime: flags.time,
    // 与 todo add 一致：给 30 分钟默认块，界面时间线才画得出时长
    endTime: addMinutes(flags.time, 30),
    tags,
    project: typeof flags.project === 'string' ? flags.project : undefined,
    status: status ?? undefined,
    priority: PRIORITIES.includes(flags.priority) ? flags.priority : undefined,
  };
  const res = await request('POST', '/api/cards', body);
  out(res);
}

/** card done <id>：status 显式给 done（只改 done 时 host 会按 type+done 重推导，文本卡会退回 none）。 */
async function cmdCardDone() {
  const id = args[2];
  if (!id) fail('用法: card done <id>');
  const res = await request('PUT', `/api/cards/${id}`, { done: true, status: 'done' });
  out(res);
}

async function cmdCardDelete() {
  const id = args[2];
  if (!id) fail('用法: card delete <id> --confirm');
  if (!flags.confirm) fail('请加 --confirm 参数确认删除（防误操作）');
  const res = await request('DELETE', `/api/cards/${id}`);
  out(res);
}

async function cmdHeatmap() {
  const res = await request('GET', '/api/heatmap');
  out(res);
}

/** sync [status|config|push|pull|auto] — 触发或查看跨设备同步（由 host 执行） */
async function cmdSync() {
  // args = [sync, <sub>]
  const s = args[1];
  if (s === 'status') {
    const res = await request('GET', '/api/sync/status');
    return out(res);
  }
  if (s === 'config') {
    // 查看当前同步配置（已脱敏）
    const res = await request('GET', '/api/sync/config');
    return out(res);
  }
  const direction = ['push', 'pull', 'auto'].includes(s) ? s : 'auto';
  const res = await request('POST', '/api/sync/now', { direction });
  out(res);
}

/* ─── 分发 ────────────────────────────────────────────── */

/**
 * 命令表。`readOnly` 决定是否允许探测回退（写命令绝不打 8765）：
 * 布尔 = 固定；函数 = 按子命令判定（sync status/config 只读，其余写）。
 */
const commands = {
  today: { run: cmdToday, readOnly: true },
  read: { run: cmdRead, readOnly: true },
  write: { run: cmdWrite },
  delete: { run: cmdDelete },
  heatmap: { run: cmdHeatmap, readOnly: true },
  sync: { run: cmdSync, readOnly: (s) => s === 'status' || s === 'config' },
  todo: {
    list: { run: cmdTodoList, readOnly: true },
    add: { run: cmdTodoAdd },
    done: { run: cmdTodoDone },
    delete: { run: cmdTodoDelete },
  },
  card: {
    list: { run: cmdCardList, readOnly: true },
    add: { run: cmdCardAdd },
    done: { run: cmdCardDone },
    delete: { run: cmdCardDelete },
  },
};

/** 找到本次命令的条目（含子命令）；找不到返回 null。 */
function resolveEntry() {
  const group = commands[cmd];
  if (!group) return null;
  if (typeof group.run === 'function') return group;
  const entry = sub ? group[sub] : null;
  return entry && typeof entry.run === 'function' ? entry : null;
}

/** 用法清单 = 本文件头注释（唯一真源：改注释，--help 自动跟着变）。 */
function usageText() {
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const m = src.match(/^#![^\n]*\n\/\*\*([\s\S]*?)\*\//);
  const text = (m?.[1] ?? '')
    .split('\n')
    .map(line => line.replace(/^\s*\* ?/, ''))
    .join('\n')
    .trim();
  return text || '用法: node cli.mjs <command>（--help 查看用法）';
}

async function main() {
  if (cmd === '--help' || cmd === '-h') {
    process.stdout.write(usageText() + '\n');
    process.exit(0);
  }
  if (!cmd) {
    process.stdout.write(usageText() + '\n');
    process.exit(1);
  }

  const entry = resolveEntry();
  if (!entry) {
    fail(`未知命令: ${cmd}。可用命令: today, read, write, delete, todo, heatmap, sync, card（--help 查看用法）`);
  }

  readOnlyMode = typeof entry.readOnly === 'function' ? Boolean(entry.readOnly(sub)) : entry.readOnly === true;

  BASE = await resolveBase();
  if (!BASE) fail(hostOfflineMessage(DEFAULT_HOST_BASE), 'HOST_OFFLINE');

  await entry.run();
}

/** 直接执行（node cli.mjs ...）才跑 main；被测试 import 时只暴露纯函数。 */
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch(e => fail(e.message));
}
