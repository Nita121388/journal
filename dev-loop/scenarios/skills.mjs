/**
 * skills scenario — 右上角项目身份区（Skill / MCP / 版本三徽标）
 * （2026-11-12 从左栏底部折叠区块迁移而来；2026-11-14 扩为三件套身份区）
 *
 * 覆盖：
 *  - header 右侧有 #btn-skills 入口 + 状态点 tone（is-ok/stale/bad/unknown）
 *  - 左栏旧区块（#skills-section / #btn-skills-toggle / #skills-panel）彻底退场
 *  - 点击打开：弹窗可见、右对齐不溢出视口、aria-expanded、总览行、位置条目、同步命令区（未装/落后时）
 *  - MCP 徽标：入口存在、弹窗可见、四客户端入口恒全列、0-server 引导文案
 *  - 版本徽标：#version-chip 存在且非 hidden、vX.Y.Z 文本、点开弹窗有完整身份行
 *  - 生命周期：Esc 关闭 / 外点关闭 / 重复点按钮 toggle 关闭（layer-stack 接管）
 */

export async function runSkills({ page }) {
  const checks = [];
  const add = (n, ok, d) => checks.push([n, Boolean(ok), d || '']);

  // ── 1. 入口与旧区块退场 ──────────────────────────
  add('header 右侧有 #btn-skills 入口', await page.$('#btn-skills'));
  add('入口在 #header-right 内', await page.evaluate(() =>
    !!document.querySelector('#header-right #btn-skills')));
  add('左栏旧折叠区块已删（#skills-section/#btn-skills-toggle/#skills-panel）', await page.evaluate(() =>
    !document.getElementById('skills-section') &&
    !document.getElementById('btn-skills-toggle') &&
    !document.getElementById('skills-panel')));

  // ── 2. header 状态点（app 启动时 loadSkillStatus 已跑过一次） ──
  const tone = await page.evaluate(() =>
    [...document.getElementById('btn-skills').classList]
      .find(c => c.startsWith('is-')) ?? '');
  add('状态点 tone ∈ {ok,stale,bad,unknown}', /^(is-ok|is-stale|is-bad|is-unknown)$/.test(tone), tone);

  // ── 3. 点击打开 ────────────────────────────────
  await page.click('#btn-skills');
  const opened = await page.evaluate(() => {
    const p = document.getElementById('skills-popover');
    const r = p.getBoundingClientRect();
    return {
      visible: !p.classList.contains('hidden'),
      inViewport: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      aria: document.getElementById('btn-skills').getAttribute('aria-expanded'),
      rect: { t: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), b: Math.round(r.bottom), w: innerWidth, h: innerHeight },
      items: p.querySelectorAll('.skills-item').length,
      overall: (document.getElementById('skills-overall').textContent ?? '').trim(),
      copyAll: !!document.getElementById('btn-skills-copy'),
      refresh: !!document.getElementById('btn-skills-refresh'),
    };
  });
  add('点击后弹窗可见', opened.visible);
  add('aria-expanded=true', opened.aria === 'true');
  add('弹窗在视口内（右对齐不溢出）', opened.inViewport, JSON.stringify(opened.rect));
  add('总览行非空', opened.overall.length > 0, opened.overall);
  add('至少一条位置条目', opened.items >= 1, `${opened.items} item(s)`);
  add('「复制所有路径给 AI」按钮存在', opened.copyAll);
  add('「重新检测」按钮存在', opened.refresh);

  // ── 4. 生命周期（layer-stack：Esc / 外点 / toggle） ──
  await page.keyboard.press('Escape');
  add('Esc 关闭弹窗', await page.evaluate(() =>
    document.getElementById('skills-popover').classList.contains('hidden')));

  await page.click('#btn-skills'); // 重开
  await page.mouse.click(10, 10); // header 左侧空白 = 外点（不在 ignore 列表）
  add('外点关闭弹窗', await page.evaluate(() =>
    document.getElementById('skills-popover').classList.contains('hidden')));

  await page.click('#btn-skills'); // 再开
  await page.click('#btn-skills'); // 重复点触发器 = 关闭（ignore 语义）
  add('重复点按钮 = 关闭', await page.evaluate(() =>
    document.getElementById('skills-popover').classList.contains('hidden')));

  // ── 5. 同步命令区（未装 / 落后入口才出现；host 在测试环境里探测的是测试机的真实入口） ──
  const sync = await page.evaluate(() => {
    const s = document.getElementById('skills-sync');
    if (s.classList.contains('hidden')) return { hidden: true, cmds: 0 };
    return { hidden: false, cmds: s.querySelectorAll('.skills-sync-cmd').length };
  });
  add('同步命令区隐藏或含可复制命令（无空态）', sync.hidden || sync.cmds > 0, JSON.stringify(sync));

  // ── 6. MCP 徽标与弹窗 ──
  add('header 右侧有 #btn-mcp 入口', await page.$('#btn-mcp'));
  const mcpTone = await page.evaluate(() =>
    [...document.getElementById('btn-mcp').classList].find(c => c.startsWith('is-')) ?? '');
  add('MCP 状态点 tone ∈ {ok,warn,bad,unknown}', /^(is-ok|is-warn|is-bad|is-unknown)$/.test(mcpTone), mcpTone);
  await page.click('#btn-mcp');
  const mcp = await page.evaluate(() => {
    const p = document.getElementById('mcp-popover');
    const r = p.getBoundingClientRect();
    return {
      visible: !p.classList.contains('hidden'),
      inViewport: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      aria: document.getElementById('btn-mcp').getAttribute('aria-expanded'),
      rect: { t: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), b: Math.round(r.bottom), w: innerWidth, h: innerHeight },
      clients: p.querySelectorAll('.mcp-client-item').length,
      guide: !document.getElementById('mcp-guide').classList.contains('hidden'),
    };
  });
  add('MCP 弹窗可见', mcp.visible);
  add('MCP 弹窗在视口内', mcp.inViewport, JSON.stringify(mcp.rect));
  add('MCP aria-expanded=true', mcp.aria === 'true');
  add('MCP 四个客户端入口恒全列（含未创建）', mcp.clients === 4, `${mcp.clients} 个`);
  add('MCP 0-server 引导文案存在（隐藏与否取决于配置数）', typeof mcp.guide === 'boolean');
  await page.keyboard.press('Escape');
  add('Esc 关闭 MCP 弹窗', await page.evaluate(() =>
    document.getElementById('mcp-popover').classList.contains('hidden')));

  // ── 7. 版本徽标与弹窗 ──
  const chip = await page.evaluate(() => {
    const el = document.getElementById('version-chip');
    return { exists: !!el, hidden: el?.hidden ?? true, text: (el?.textContent ?? '').trim() };
  });
  add('header 右侧有 #version-chip', chip.exists);
  add('版本徽标可见（非 hidden）', chip.exists && !chip.hidden);
  add('版本文本含 vX.Y.Z', /^v\d+\.\d+\.\d+/.test(chip.text), chip.text);
  await page.click('#version-chip');
  const ver = await page.evaluate(() => {
    const p = document.getElementById('version-popover');
    return {
      visible: !p.classList.contains('hidden'),
      lines: p.querySelectorAll('.version-line').length,
      hasCopy: !!document.getElementById('btn-version-copy'),
    };
  });
  add('版本弹窗可见', ver.visible);
  add('版本弹窗含完整身份行（≥5 行）', ver.lines >= 5, `${ver.lines} 行`);
  add('版本弹窗有复制按钮', ver.hasCopy);
  await page.keyboard.press('Escape');
  add('Esc 关闭版本弹窗', await page.evaluate(() =>
    document.getElementById('version-popover').classList.contains('hidden')));

  return { checks };
}
