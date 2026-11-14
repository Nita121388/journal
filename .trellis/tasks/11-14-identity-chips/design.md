# Design — 右上角项目身份区

## 数据面（host，零依赖）

新增 `host/lib/identity.mjs`（从 loop `board/server/lib/identity.mjs` 移植，改用 realpath 去重）：

```
checkSkillStatus({ name, sourceFile, locations }) -> {
  name, sourceFile, sourceInstalled, sourceLines,
  installed, installedCount, total, staleCount,
  locations: [{ platforms: string[], path, installed, lines, mtime,
                sameStore: boolean|null, sameAsSource: boolean|null }]
}
buildMcp({ home }) -> {
  servers: [{ name, transport: 'stdio'|'http'|'unknown', command, url,
              sources: [{ client, file, scope }] }],
  clients: [{ client, file, exists }],   // 恒 4 条，含不存在的
  stats: { total, clients, stdio, http },
  errors: [{ client, file, error }],
  generatedAt
}
```

关键实现点：

- `fileInfo(file)`：statSync + sha256（`createHash('sha256')`）+ realpathSync；不存在 → null。
- 去重 key：已装 → `real:<realpath 小写>`；未装 → `path:<path>`。合并行的 `platforms` 数组累加。跨平台路径大小写不敏感（Windows）。
- `sameStore`：与 `skillshare` 入口物理路径相同。
- `sameAsSource`：`installed && source?.installed ? hash === sourceHash : null` ← **三态**，源缺失必须 null。
- 比对字段 `hash` / `real` 在返回前 delete。
- `fromJsonFile`：`mcpServers`（user 级）+ `projects[*].mcpServers`（project: 级）+ 兜底 `servers`。
- `fromTomlFile`：逐行正则抠 `[mcp_servers.NAME]` 段下的 `command` / `url`，子表归父，遇其它表段清空 cur。
- 坏文件：单文件 try/catch → push 到 `errors`，不中断其它文件。

## 路由（host/server.js）

- `GET /api/skill-status`：改调 `checkSkillStatus`，locations 用 `homedir()` 推导（不再硬编码 `C:\Users\chemclin`）：
  - `项目自带` → `<PROJECT_DIR>/.agents/skills/journal/SKILL.md`（项目源）
  - `Pi` → `~/.agents/skills/journal/SKILL.md`
  - `Claude` → `~/.claude/skills/journal/SKILL.md`
  - `Codex` → `~/.codex/skills/journal/SKILL.md`
  - `skillshare全局` → `~/AppData/Roaming/skillshare/skills/journal/SKILL.md`（若存在，否则按 SKILLS_DIR）
  - 响应形状保持与现有前端兼容（platform 合并名 `A / B`），额外补 `platforms[]`、`sourceFile`。
- `GET /api/mcp`：`buildMcp({ home: homedir() })`。
- `GET /api/version`：`{ repoVersion, repoName, projectDir }` 读 `<PROJECT_DIR>/extension/manifest.json`；读不到 → `repoVersion: null`。
- → `extension/shared/protocol.js` 增 `ROUTES.mcp`、`ROUTES.version`。

## 前端（扩展 views 层）

- `views/skills.js`：
  - `normalizeStatus` 增 `sourceFile`，locations 保留 `sameAsSource` 三态。
  - `skillItemBadge`：`sameAsSource === false` → ⚠️；`=== true` → ✅；`=== null` → ✅?（灰，title「已装但无法比对项目源」）。用独立 unknown 态，不冒充。
  - 新增 `syncCommand(sourceFile, dir)` 纯函数 + 弹窗内 needSync 区块（code + 复制按钮）。
- `views/mcp.js`（新）：`normalizeMcp()`、`mcpSummary()`、`openMcpPopover()`、`loadMcp()`，结构对齐 skills.js（CACHE_TTL、layer-stack、右对齐锚定）。
- `views/version.js`（新）：`versionChipModel(running, repo)` 纯函数 → `{label, marks:{dev,stale,unknown}, title}`；`loadVersion()`（拉 `/api/version` + `getManifest()` 对比）；`openVersionPopover()`。
  - 语义：`repoVersion > runningVersion` → stale↑；`repoVersion == null` 或 host 不可达 → `?`；manifest name 含 `(dev)` → dev。
- `components/version-badge.js`：`formatVersion` 保留（options 页仍用），新增 dev 标记能力由 `views/version.js` 负责，避免破坏既有单测。
- DOM/绑定：`sidepanel.html` header-right 增 `#btn-mcp`、`#version-chip`，body 尾部增 `#mcp-popover`、`#version-popover`；删 `#app-version`（修 sidepanel.js 里 renderVersionBadge 调用点）；`dom-refs.js` 增 refs；`bind-views.js` 绑点击；`app.js` 加载时机（与 loadSkillStatus 并列，失败静默）。

## 样式

`extension/sidepanel.css` 复用 `.skills-popover` 视觉新增 `.mcp-popover` / `.version-popover`（或共用一个通用类 + 变体），`.version-chip` 用 mono tabular 小方块。改样式后 `npm run build:css` 重建 `extension/dist/sidepanel.css`（提交进仓库）。

## 兼容与回滚

- `/api/skill-status` 只增不删字段；旧前端读 `sameAsSource === false` 语义不变。
- 新路由独立，删除即回滚。前端三处入口都是增量 DOM，无迁移。
- 无数据库变更。

## 风险

| 风险 | 处置 |
|---|---|
| Windows realpath 对 junction 行为 | 现有 server.js 已用 realpathSync 去重且线上工作；沿用 |
| 测试里造 junction 需权限 | 夹具用「同一路径登记多次」+「复制出不同内容的独立副本」覆盖合并与落后，不依赖真实 junction |
| Tailwind dist 忘重建 | 验收清单包含 build:css 并检查 dist 变更 |
