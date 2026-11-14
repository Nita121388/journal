/**
 * identity.test.mjs — 项目身份数据面（Skill 安装状态 + MCP 配置概况）
 *
 * 测真实现，夹具在 host/test/fixtures/identity：
 *   skill/source  = 项目源（内容 A）
 *   skill/store   = 已安装且与源一致（内容 A）
 *   skill/stale   = 已安装但落后（内容 B）
 *   mcp/.claude.json            = 2 个 user 级 + 1 个 project 级 server
 *   mcp/.codex/config.toml      = 1 个 server（url → http，含干扰表段）
 *   mcp/config/mcporter.json    = 非法 JSON（必须只记 error 不崩）
 *   empty/                      = 什么都没配
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSkillStatus, buildMcp, defaultSkillLocations } from '../lib/identity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures', 'identity');
const SOURCE = join(FIX, 'skill', 'source', 'SKILL.md');

test('skill：已装且与项目源一致 → ok，不误报 stale', () => {
    const r = checkSkillStatus({
        sourceFile: SOURCE,
        locations: [{ platform: 'skillshare', path: join(FIX, 'skill', 'store', 'SKILL.md') }],
    });
    assert.equal(r.installed, true);
    assert.equal(r.installedCount, 1);
    assert.equal(r.staleCount, 0);
    assert.equal(r.sourceInstalled, true);
    assert.ok(r.sourceLines > 0);
    assert.equal(r.locations[0].sameAsSource, true);
});

test('skill：独立副本内容不同 → staleCount=1，sameAsSource=false', () => {
    const r = checkSkillStatus({
        sourceFile: SOURCE,
        locations: [
            { platform: 'skillshare', path: join(FIX, 'skill', 'store', 'SKILL.md') },
            { platform: 'Claude', path: join(FIX, 'skill', 'stale', 'SKILL.md') },
        ],
    });
    assert.equal(r.installedCount, 2);
    assert.equal(r.staleCount, 1);
    const stale = r.locations.find((d) => d.sameAsSource === false);
    assert.ok(stale, '应有一处被标为落后');
    assert.ok(Array.isArray(stale.platforms), 'platforms 应是数组');
    assert.equal(stale.platforms[0], 'Claude');
});

test('skill：项目源缺失 → sameAsSource=null（unknown），已装的不冒充 stale', () => {
    const r = checkSkillStatus({
        sourceFile: join(FIX, 'skill', 'no-such', 'SKILL.md'),
        locations: [{ platform: 'skillshare', path: join(FIX, 'skill', 'store', 'SKILL.md') }],
    });
    assert.equal(r.sourceInstalled, false);
    assert.equal(r.installed, true);
    assert.equal(r.staleCount, 0);
    assert.equal(r.locations[0].sameAsSource, null);
});

test('skill：同一物理文件的多个入口合并为一行', () => {
    const same = join(FIX, 'skill', 'store', 'SKILL.md');
    const r = checkSkillStatus({
        sourceFile: SOURCE,
        locations: [
            { platform: 'Pi', path: same },
            { platform: 'Claude', path: same },
            { platform: 'skillshare', path: same },
        ],
    });
    assert.equal(r.total, 1, '三个入口指向同一文件 → 只出一行');
    assert.deepEqual(r.locations[0].platforms.slice().sort(), ['Claude', 'Pi', 'skillshare']);
    assert.equal(r.locations[0].sameStore, true);
});

test('skill：一处都没装 → installed=false，不误报 stale', () => {
    const r = checkSkillStatus({
        sourceFile: SOURCE,
        locations: [
            { platform: 'Pi', path: join(FIX, 'skill', 'none-1', 'SKILL.md') },
            { platform: 'Claude', path: join(FIX, 'skill', 'none-2', 'SKILL.md') },
        ],
    });
    assert.equal(r.installed, false);
    assert.equal(r.installedCount, 0);
    assert.equal(r.staleCount, 0);
    assert.equal(r.locations[0].sameAsSource, null);
});

test('skill：比对用字段（hash/real/ino）不外发', () => {
    const r = checkSkillStatus({
        sourceFile: SOURCE,
        locations: [{ platform: 'skillshare', path: join(FIX, 'skill', 'store', 'SKILL.md') }],
    });
    for (const d of r.locations) {
        assert.equal('hash' in d, false);
        assert.equal('real' in d, false);
        assert.equal('ino' in d, false);
    }
});

test('defaultSkillLocations：四个入口都由传入的 home 推导', () => {
    const locs = defaultSkillLocations('C:\\Users\\someone', 'journal');
    assert.deepEqual(locs.map((l) => l.platform), ['Pi', 'Claude', 'Codex', 'skillshare']);
    assert.equal(locs[0].path, join('C:\\Users\\someone', '.agents', 'skills', 'journal', 'SKILL.md'));
    assert.equal(locs[3].path, join('C:\\Users\\someone', 'AppData', 'Roaming', 'skillshare', 'skills', 'journal', 'SKILL.md'));
});

test('mcp：claude(user+project) + codex 各解析出 server，mcporter 坏文件只报错不崩', () => {
    const r = buildMcp({ home: join(FIX, 'mcp') });
    // claude: filesystem(stdio) + gitnexus(http) + extra(project, stdio)；codex: playwright(http)
    assert.equal(r.stats.total, 4);
    assert.equal(r.stats.stdio, 2);
    assert.equal(r.stats.http, 2);
    assert.equal(r.stats.clients, 2, '只有 claude / codex 两家在用');
    const names = r.servers.map((s) => s.name).sort();
    assert.deepEqual(names, ['extra', 'filesystem', 'gitnexus', 'playwright']);
    assert.equal(r.servers.find((s) => s.name === 'playwright').transport, 'http');
    assert.equal(r.servers.find((s) => s.name === 'filesystem').transport, 'stdio');
    // extra 来自 claude 的 project 级配置，scope 要带上项目路径
    const extra = r.servers.find((s) => s.name === 'extra');
    assert.equal(extra.sources[0].client, 'claude');
    assert.match(extra.sources[0].scope, /^project:/);
    // TOML 干扰表段 [other_section] 下的 command 不得被算成 server
    assert.equal(r.servers.some((s) => s.name === 'other_section'), false);
    assert.equal(r.servers.some((s) => s.name === 'should-not-be-parsed'), false);
    // mcporter 坏文件 → 记 error；cursor 文件不存在 → clients 里 exists=false
    assert.equal(r.errors.length, 1);
    assert.equal(r.errors[0].client, 'mcporter');
    assert.equal(r.clients.length, 4, '引导用：四个客户端入口全列');
    assert.deepEqual(r.clients.map((c) => c.exists), [true, true, false, true]);
});

test('mcp：什么都没配 → total=0（引导安装态）', () => {
    const r = buildMcp({ home: join(FIX, 'empty') });
    assert.equal(r.stats.total, 0);
    assert.equal(r.stats.clients, 0);
    assert.deepEqual(r.errors, []);
    assert.equal(r.clients.length, 4, '四个入口仍要列出来（引导安装用）');
    assert.ok(r.clients.every((c) => !c.exists));
});
