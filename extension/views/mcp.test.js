// @vitest-environment jsdom
/**
 * mcp.test.js — 本机 MCP 配置概况（jsdom）
 *
 * 覆盖：归一化（stats 由 servers 推导，不信 host 的统计字段）、结论行语气、
 * 渲染（server 行 / 坏配置行 / 四客户端入口含未创建 / 0 server 引导），
 * 以及 host 离线时的静默降级。
 */
import { describe, it, expect, vi } from 'vitest';
import { makePort, apiOk } from '../test-helpers.mjs';
import { ROUTES } from '../shared/protocol.js';

async function loadMcp(port) {
  vi.resetModules();
  const { setPort } = await import('../platform/index.js');
  setPort(port ?? makePort());
  document.body.innerHTML = `
    <button id="btn-mcp" class="mcp-btn is-unknown"></button>
    <div id="mcp-popover" class="hidden"></div>
    <div id="mcp-overall"></div>
    <ul id="mcp-server-list"></ul>
    <p id="mcp-guide" class="hidden">还没有配置任何 MCP server；把 [mcp_servers.名字] 或 mcpServers 条目加进下面任一文件后点刷新。</p>
    <ul id="mcp-client-list"></ul>
    <button id="btn-mcp-refresh"></button>
  `;
  return import('./mcp.js');
}

function sampleMcp() {
  return {
    servers: [
      {
        name: 'filesystem', transport: 'stdio', command: 'npx', url: null,
        sources: [{ client: 'claude', file: '~/.claude.json', scope: 'user' }],
      },
      {
        name: 'gitnexus', transport: 'http', command: null, url: 'http://127.0.0.1:4747/mcp',
        sources: [
          { client: 'claude', file: '~/.claude.json', scope: 'user' },
          { client: 'codex', file: '~/.codex/config.toml', scope: 'config' },
        ],
      },
    ],
    clients: [
      { client: 'claude', file: '~/.claude.json', exists: true },
      { client: 'codex', file: '~/.codex/config.toml', exists: true },
      { client: 'cursor', file: '~/.cursor/mcp.json', exists: false },
      { client: 'mcporter', file: '~/config/mcporter.json', exists: false },
    ],
    stats: { total: 2, clients: 2, stdio: 1, http: 1 },
    errors: [],
  };
}

describe('normalizeMcp', () => {
  it('stats 由 servers 重新推导（不信任 host 的统计字段）', async () => {
    const m = await loadMcp();
    const raw = sampleMcp();
    raw.stats = { total: 99, clients: 99, stdio: 0, http: 0 };
    const n = m.normalizeMcp(raw);
    expect(n.stats).toEqual({ total: 2, clients: 2, stdio: 1, http: 1 });
  });
  it('缺字段归一为空数组，不抛错', async () => {
    const m = await loadMcp();
    expect(m.normalizeMcp(null)).toBeNull();
    expect(m.normalizeMcp({})).toMatchObject({ servers: [], clients: [], errors: [], stats: { total: 0, clients: 0 } });
  });
});

describe('mcpSummary', () => {
  it('有 server 无错误 → ok；有坏文件 → warn；0 个 → bad；host 不可达 → unknown', async () => {
    const m = await loadMcp();
    const s = m.normalizeMcp(sampleMcp());
    expect(m.mcpSummary(s, null).tone).toBe('ok');
    expect(m.mcpSummary(s, null).text).toContain('2 个 server · 2 个客户端在用');
    expect(m.mcpSummary({ ...s, errors: [{ client: 'mcporter', file: 'x', error: 'bad json' }] }, null).tone).toBe('warn');
    expect(m.mcpSummary(m.normalizeMcp({ servers: [], clients: [], errors: [] }), null).tone).toBe('bad');
    expect(m.mcpSummary(null, 'HOST_OFFLINE').tone).toBe('unknown');
    expect(m.mcpSummary(null, 'HOST_OFFLINE').text).toContain('MCP 检测失败');
  });
});

describe('transportText', () => {
  it('只认 stdio / http，其余归 unknown', async () => {
    const m = await loadMcp();
    expect(m.transportText('stdio')).toBe('stdio');
    expect(m.transportText('http')).toBe('http');
    expect(m.transportText('sse')).toBe('unknown');
    expect(m.transportText(undefined)).toBe('unknown');
  });
});

describe('loadMcp → 渲染', () => {
  it('有数据：走 ROUTES.mcp，渲染 server / 来源 chip / 四客户端入口 + 灰色徽标转绿', async () => {
    const port = makePort();
    port._pushResponse(apiOk(sampleMcp()));
    const m = await loadMcp(port);
    await m.loadMcp();

    const call = port.calls.filter(c => c.kind === 'hostFetch').at(-1);
    expect(call.path).toBe(ROUTES.mcp);

    const list = document.getElementById('mcp-server-list');
    expect(list.children.length).toBe(2);
    expect(list.querySelectorAll('.mcp-transport.is-stdio').length).toBe(1);
    expect(list.querySelectorAll('.mcp-transport.is-http').length).toBe(1);
    // codex 的配置文件路径在 title 里（配置概览只展示 client chip）
    expect(list.querySelectorAll('.mcp-source-chip')[2].title).toContain('.codex/config.toml');

    const clients = document.getElementById('mcp-client-list');
    expect(clients.children.length).toBe(4);
    expect(clients.querySelectorAll('.mcp-client-item.is-missing').length).toBe(2);
    expect(clients.querySelectorAll('.mcp-client-path')[2].textContent).toContain('未创建');

    expect(document.getElementById('mcp-guide').classList.contains('hidden')).toBe(true);
    expect(document.getElementById('btn-mcp').className).toContain('is-ok');
    expect(m.hasFreshMcpCache()).toBe(true);
  });

  it('坏配置只记一行「解析失败」，其它 server 照常渲染', async () => {
    const port = makePort();
    const data = sampleMcp();
    data.errors = [{ client: 'mcporter', file: '~/config/mcporter.json', error: 'Unexpected token' }];
    port._pushResponse(apiOk(data));
    const m = await loadMcp(port);
    await m.loadMcp();
    const list = document.getElementById('mcp-server-list');
    expect(list.children.length).toBe(3, '2 个 server + 1 条解析失败');
    expect(list.textContent).toContain('mcporter · 解析失败');
    expect(document.getElementById('btn-mcp').className).toContain('is-warn');
  });

  it('0 个 server：显示引导文案 + 红色徽标', async () => {
    const port = makePort();
    port._pushResponse(apiOk({ servers: [], clients: sampleMcp().clients, errors: [] }));
    const m = await loadMcp(port);
    await m.loadMcp();
    const guide = document.getElementById('mcp-guide');
    expect(guide.classList.contains('hidden')).toBe(false);
    expect(guide.textContent).toContain('mcpServers');
    expect(document.getElementById('btn-mcp').className).toContain('is-bad');
  });

  it('host 离线：静默降级成灰徽标，不弹错', async () => {
    const m = await loadMcp(makePort());
    await m.loadMcp();
    expect(document.getElementById('btn-mcp').className).toContain('is-unknown');
    expect(document.getElementById('mcp-overall').dataset.tone).toBe('unknown');
    expect(document.getElementById('mcp-server-list').children.length).toBe(0);
  });
});
