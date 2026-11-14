/**
 * identity.mjs — 项目身份数据面（右上角徽标：本机 Skill 安装状态 + 本机 MCP 配置概况）
 *
 * 只读、零依赖、无子进程 —— 只 stat + 读文件，每次请求现算，代价几毫秒。
 * 移植自 loop/board 的 server/lib/identity.mjs（判定口径一致），差异只有一处：
 * 去重用 realpathSync 而不是 st.ino —— Windows 上 junction 的 ino 不稳定，
 * realpath 才是「同一物理文件」的可靠判据（journal host 既有做法）。
 *
 * 判定口径（宁可说「不知道」，不冒充结论）：
 *   sameStore    = 与 skillshare 正本指向同一物理文件（junction / 链接）
 *   sameAsSource = 内容 sha256 与项目源 SKILL.md 相同
 *   stale        = 独立副本且内容与项目源不同 → 需要重新同步
 *   源缺失 / 正本缺失 → 相应字段为 null（unknown），绝不把已装副本误报成 stale。
 */

import { statSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/* ───────────────────────── skill 安装状态 ───────────────────────── */

/**
 * 单个 SKILL.md 的 stat + 内容指纹（sha256）+ 物理路径。
 * 不存在 / 不是文件 → null。
 * @param {string} file
 * @returns {{installed:true, lines:number|null, mtime:string, ino:number, hash:string|null, real:string}|null}
 */
function fileInfo(file) {
    let st;
    try {
        st = statSync(file);
        if (!st.isFile()) return null;
    } catch {
        return null;
    }
    let real = file;
    try {
        // realpath 让 junction / 符号链接收敛到同一物理路径（去重依据）
        real = realpathSync(file);
    } catch {
        real = file;
    }
    let lines = null;
    let hash = null;
    try {
        const text = readFileSync(file, 'utf8');
        lines = text.split(/\r?\n/).length;
        hash = createHash('sha256').update(text).digest('hex');
    } catch {
        // 读不了内容时照报 installed，只是没有指纹（sameAsSource 会是 null，不误报）
    }
    return { installed: true, lines, mtime: st.mtime.toISOString(), ino: st.ino, hash, real };
}

/**
 * 项目 skill 的本机安装点（platform key 供前端映射展示名）。
 * 四个入口都从 homedir 推导，不把某个人的绝对路径写进源码。
 * @param {string} home
 * @param {string} [name]
 * @returns {{platform:string, path:string}[]}
 */
export function defaultSkillLocations(home, name = 'journal') {
    return [
        { platform: 'Pi', path: join(home, '.agents', 'skills', name, 'SKILL.md') },
        { platform: 'Claude', path: join(home, '.claude', 'skills', name, 'SKILL.md') },
        { platform: 'Codex', path: join(home, '.codex', 'skills', name, 'SKILL.md') },
        { platform: 'skillshare', path: join(home, 'AppData', 'Roaming', 'skillshare', 'skills', name, 'SKILL.md') },
    ];
}

/**
 * 项目 skill 在本机的安装 / 同步状态。
 * @param {{name?: string, sourceFile: string, locations: {platform:string, path:string}[]}} opts
 */
export function checkSkillStatus({ name = 'journal', sourceFile, locations }) {
    const source = fileInfo(sourceFile);
    const rows = locations.map((l) => ({
        platforms: [l.platform],
        path: l.path,
        ...(fileInfo(l.path) ?? { installed: false }),
    }));

    // 去重：多个入口若是 junction / 链接指向同一物理文件，合并为一行，避免「三行同容」的假象
    const seen = new Map();
    const uniq = [];
    for (const d of rows) {
        const key = d.installed ? `real:${String(d.real).toLowerCase()}` : `path:${String(d.path).toLowerCase()}`;
        const i = seen.get(key);
        if (i === undefined) {
            seen.set(key, uniq.length);
            uniq.push(d);
            continue;
        }
        uniq[i].platforms.push(...d.platforms);
    }

    const storeRow = rows.find((r) => r.platforms.includes('skillshare')) ?? null;
    for (const d of uniq) {
        d.sameStore = d.installed && storeRow?.installed
            ? String(d.real).toLowerCase() === String(storeRow.real).toLowerCase()
            : null;
        // 三态：源缺失 → null（unknown），绝不把「无法比对」冒充成 stale 或 ok
        d.sameAsSource = d.installed && source?.installed ? d.hash === source.hash : null;
        delete d.ino; // 比对用字段不外发
        delete d.hash;
        delete d.real;
    }

    const installedCount = uniq.filter((d) => d.installed).length;
    return {
        name,
        sourceFile,
        sourceInstalled: Boolean(source?.installed),
        sourceLines: source?.lines ?? null,
        installed: installedCount > 0,
        installedCount,
        total: uniq.length,
        staleCount: uniq.filter((d) => d.installed && d.sameAsSource === false).length,
        locations: uniq,
    };
}

/* ───────────────────────── MCP 配置概况 ───────────────────────── */

/**
 * 归一化一条 server 定义 → { command, url, transport }。
 * 只读配置文本，**绝不执行** command、**绝不连接** url。
 */
function normalizeServer(raw) {
    if (!raw || typeof raw !== 'object') return null;
    let command = null;
    if (typeof raw.command === 'string') command = raw.command;
    else if (Array.isArray(raw.command) && raw.command.length) command = String(raw.command[0]);
    const url = typeof raw.url === 'string' ? raw.url : typeof raw.serverUrl === 'string' ? raw.serverUrl : null;
    const transport = url ? 'http' : command ? 'stdio' : 'unknown';
    return { command: command || null, url, transport };
}

function stripQuotes(s) {
    let v = String(s).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    return v;
}

/** JSON 类配置（claude / cursor / mcporter）：mcpServers + claude 的 per-project 覆盖 */
function fromJsonFile(file, client) {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const groups = [];
    if (d && typeof d === 'object') {
        if (d.mcpServers && typeof d.mcpServers === 'object') groups.push({ scope: 'user', servers: d.mcpServers });
        if (d.projects && typeof d.projects === 'object') {
            for (const [proj, v] of Object.entries(d.projects)) {
                if (v && v.mcpServers && typeof v.mcpServers === 'object') groups.push({ scope: `project:${proj}`, servers: v.mcpServers });
            }
        }
        if (!groups.length && d.servers && typeof d.servers === 'object') groups.push({ scope: 'user', servers: d.servers });
    }
    const out = [];
    for (const g of groups) {
        for (const [name, raw] of Object.entries(g.servers || {})) {
            const n = normalizeServer(raw);
            if (n) out.push({ name, client, file, scope: g.scope, ...n });
        }
    }
    return out;
}

/** 极简 TOML：只抠 [mcp_servers.NAME] 段下的 command / url（Codex 实际用不到嵌套表） */
function fromTomlFile(file, client) {
    const text = readFileSync(file, 'utf8');
    const servers = {};
    let cur = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/\s+$/, '');
        const sec = /^\s*\[mcp_servers\.([A-Za-z0-9_.-]+)\]/.exec(line);
        if (sec) {
            cur = sec[1].split('.')[0]; // 子表 [mcp_servers.X.env] 归到 X
            if (!servers[cur]) servers[cur] = {};
            continue;
        }
        if (/^\s*\[/.test(line)) {
            cur = null; // 进了别的表段
            continue;
        }
        if (!cur) continue;
        const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
        if (!m) continue;
        if (m[1] === 'command') servers[cur].command = stripQuotes(m[2]);
        else if (m[1] === 'url') servers[cur].url = stripQuotes(m[2]);
    }
    const out = [];
    for (const [name, raw] of Object.entries(servers)) {
        const n = normalizeServer(raw);
        if (n) out.push({ name, client, file, scope: 'config', ...n });
    }
    return out;
}

/**
 * 本机各客户端的 MCP 配置概况（只读解析，绝不执行其中的 command、不连 url）。
 * clients 恒列全部四个入口（含不存在的），给「还没配 MCP」的引导用。
 * @param {{home: string}} opts
 */
export function buildMcp({ home }) {
    const sources = [
        { client: 'claude', file: join(home, '.claude.json'), kind: 'json' },
        { client: 'codex', file: join(home, '.codex', 'config.toml'), kind: 'toml' },
        { client: 'cursor', file: join(home, '.cursor', 'mcp.json'), kind: 'json' },
        { client: 'mcporter', file: join(home, 'config', 'mcporter.json'), kind: 'json' },
    ];
    const clients = sources.map((s) => ({ client: s.client, file: s.file, exists: existsSync(s.file) }));

    const raw = [];
    const errors = [];
    for (const s of sources) {
        if (!existsSync(s.file)) continue;
        try {
            raw.push(...(s.kind === 'toml' ? fromTomlFile(s.file, s.client) : fromJsonFile(s.file, s.client)));
        } catch (e) {
            // 坏配置文件只记 error 不崩：其余客户端的配置照常解析
            errors.push({ client: s.client, file: s.file, error: String(e?.message ?? e) });
        }
    }

    // 按 name 去重合并来源
    const map = new Map();
    for (const r of raw) {
        const e = map.get(r.name);
        if (!e) {
            map.set(r.name, {
                name: r.name,
                transport: r.transport,
                command: r.command,
                url: r.url,
                sources: [{ client: r.client, file: r.file, scope: r.scope }],
            });
            continue;
        }
        e.sources.push({ client: r.client, file: r.file, scope: r.scope });
        if (e.transport === 'unknown' && r.transport !== 'unknown') e.transport = r.transport;
        if (!e.command && r.command) e.command = r.command;
        if (!e.url && r.url) e.url = r.url;
    }

    const servers = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    const used = new Set();
    for (const s of servers) for (const src of s.sources) used.add(src.client);

    return {
        servers,
        clients,
        stats: {
            total: servers.length,
            clients: used.size,
            stdio: servers.filter((s) => s.transport === 'stdio').length,
            http: servers.filter((s) => s.transport === 'http').length,
        },
        errors,
        generatedAt: new Date().toISOString(),
    };
}
